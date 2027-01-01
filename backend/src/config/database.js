'use strict';

const { Pool } = require('pg');
const env = require('./env');

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const VERIFIED_SSL_QUERY_MODES = new Set(['require', 'verify-ca', 'verify-full']);
const SSL_OVERRIDE_QUERY_PARAMS = ['sslmode', 'ssl', 'uselibpqcompat'];

function isLocalDatabaseHost(hostname) {
  if (!hostname || typeof hostname !== 'string') {
    return false;
  }
  return LOCAL_DB_HOSTS.has(hostname.trim().toLowerCase());
}

/**
 * Elimina de la copia de `connectionString` los parámetros de query SSL (`sslmode`,
 * `ssl`, `uselibpqcompat`) una vez que `resolveDatabaseSslConfig` validó y resolvió
 * la política TLS efectiva. Esto impide que `pg-connection-string` sobrescriba
 * `config.ssl` dentro de `new ConnectionParameters(config)`.
 */
function stripConflictingSslParams(databaseUrl) {
  try {
    const parsed = new URL(databaseUrl);
    for (const param of SSL_OVERRIDE_QUERY_PARAMS) {
      parsed.searchParams.delete(param);
    }
    return parsed.toString();
  } catch {
    return databaseUrl;
  }
}

/**
 * Determina la configuración TLS efectiva para pg.Pool compatible con Neon y PostgreSQL gestionado.
 *
 * Principios de seguridad:
 * - Nunca utiliza `{ rejectUnauthorized: false }` ni permite parámetros URL que lo activen
 *   (`sslmode=no-verify`, `ssl=no-verify`, `uselibpqcompat=true` sin `verify-full`).
 * - Impide contradicciones entre `DATABASE_SSL` y parámetros SSL en `DATABASE_URL`
 *   (`sslmode=disable`, `ssl=0`, `ssl=false`).
 * - En producción contra hosts remotos (p. ej. Neon), exige siempre `{ rejectUnauthorized: true }`.
 * - En localhost/127.0.0.1 en desarrollo/pruebas sin TLS solicitado, retorna `false` explícito
 *   para mantener compatibilidad local y evitar heredar `PGSSLMODE=no-verify`.
 */
function resolveDatabaseSslConfig({ databaseUrl, databaseSsl = 'auto', isProduction = false }) {
  const mode = String(databaseSsl || 'auto').trim().toLowerCase();

  let parsedUrl = null;
  try {
    parsedUrl = new URL(databaseUrl);
  } catch {
    parsedUrl = null;
  }

  const host = parsedUrl ? parsedUrl.hostname : '';
  const isRemoteHost = !isLocalDatabaseHost(host);
  const querySslMode = parsedUrl
    ? String(parsedUrl.searchParams.get('sslmode') || '').trim().toLowerCase()
    : '';
  const querySsl = parsedUrl
    ? String(parsedUrl.searchParams.get('ssl') || '').trim().toLowerCase()
    : '';
  const useLibpqCompat = parsedUrl
    ? String(parsedUrl.searchParams.get('uselibpqcompat') || '').trim().toLowerCase()
    : '';

  if (querySslMode === 'no-verify' || querySsl === 'no-verify') {
    throw new Error(
      'No se permite sslmode=no-verify ni ssl=no-verify en DATABASE_URL.'
    );
  }

  if (useLibpqCompat === 'true' && querySslMode !== 'verify-full') {
    throw new Error(
      'No se permite uselibpqcompat=true sin sslmode=verify-full porque desactiva la verificación de certificados.'
    );
  }

  const disablesTlsInUrl =
    querySslMode === 'disable' || querySsl === '0' || querySsl === 'false';
  const enablesTlsInUrl =
    VERIFIED_SSL_QUERY_MODES.has(querySslMode) || querySsl === 'true' || querySsl === '1';

  if (mode === 'require' || mode === 'verify-full') {
    if (disablesTlsInUrl) {
      throw new Error(
        'DATABASE_URL desactiva TLS en contradicción con DATABASE_SSL.'
      );
    }
    return { rejectUnauthorized: true };
  }

  if (mode === 'disable') {
    if (isProduction && isRemoteHost) {
      throw new Error(
        'No se permite deshabilitar TLS en PostgreSQL remoto en producción.'
      );
    }
    return false;
  }

  // mode === 'auto'
  if (disablesTlsInUrl) {
    if (isProduction && isRemoteHost) {
      throw new Error(
        'No se permite desactivar TLS en DATABASE_URL en producción para PostgreSQL remoto.'
      );
    }
    return false;
  }

  if (enablesTlsInUrl) {
    return { rejectUnauthorized: true };
  }

  if (isProduction && isRemoteHost) {
    return { rejectUnauthorized: true };
  }

  // Host local sin TLS solicitado explícitamente: `false` evita caer en PGSSLMODE=no-verify
  return false;
}

function buildDatabasePoolConfig(envConfig = env) {
  const ssl = resolveDatabaseSslConfig({
    databaseUrl: envConfig.databaseUrl,
    databaseSsl: envConfig.databaseSsl,
    isProduction: envConfig.isProduction,
  });

  return {
    connectionString: stripConflictingSslParams(envConfig.databaseUrl),
    ssl,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  };
}

const pool = new Pool(buildDatabasePoolConfig(env));

pool.on('error', (err) => {
  console.error(
    '[PostgreSQL] Error inesperado en un cliente inactivo del pool:',
    err.code || err.message
  );
});

async function checkDatabaseConnection() {
  await pool.query('SELECT 1');
  return true;
}

async function closeDatabasePool() {
  await pool.end();
}

module.exports = {
  pool,
  checkDatabaseConnection,
  closeDatabasePool,
  isLocalDatabaseHost,
  stripConflictingSslParams,
  resolveDatabaseSslConfig,
  buildDatabasePoolConfig,
};
