'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');
const { Client, Pool } = require('pg');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const MIGRATE_BIN = path.join(BACKEND_ROOT, 'node_modules', 'node-pg-migrate', 'bin', 'node-pg-migrate.js');
const TEST_DB_NAME = 'clawset_test_auth_users';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const errorHandler = require('../src/middlewares/errorHandler');

function buildDatabaseUrl(baseUrl, targetDbName) {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${targetDbName}`;
  return parsed.toString();
}

function runMigrateUp(databaseUrl) {
  execFileSync(
    process.execPath,
    [MIGRATE_BIN, 'up', '-m', 'migrations', '-t', 'pgmigrations', '-d', 'DATABASE_URL'],
    {
      cwd: BACKEND_ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: 'utf8',
    }
  );
}

/**
 * Cliente HTTP ligero con cookie jar propio para simular sesiones independientes de navegador.
 */
class HttpSessionClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
    this.lastSetCookies = [];
  }

  getCookieHeader() {
    if (this.cookies.size === 0) {
      return undefined;
    }
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  getCookieValue(name) {
    return this.cookies.get(name);
  }

  captureCookies(response) {
    const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    this.lastSetCookies = setCookies;
    for (const raw of setCookies) {
      const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) continue;
      const name = pair.slice(0, eqIdx);
      const value = pair.slice(eqIdx + 1);
      const expiresPast = attrs.some((a) => /^expires=.*1970/i.test(a) || /^max-age=0$/i.test(a));
      if (expiresPast || value === '') {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  async request(method, routePath, { body, rawBody, headers = {}, csrfToken } = {}) {
    const reqHeaders = { ...headers };
    const cookieHeader = this.getCookieHeader();
    if (cookieHeader) {
      reqHeaders.Cookie = cookieHeader;
    }
    if (csrfToken) {
      reqHeaders['X-CSRF-Token'] = csrfToken;
    }

    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
      if (!reqHeaders['Content-Type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      reqHeaders['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${this.baseUrl}${routePath}`, {
      method,
      headers: reqHeaders,
      body: payload,
    });

    this.captureCookies(res);

    const text = await res.text();
    let json = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
    }

    return {
      status: res.status,
      headers: res.headers,
      setCookies: this.lastSetCookies,
      json,
      text,
    };
  }

  async fetchCsrfToken(extraHeaders = {}) {
    const res = await this.request('GET', '/api/v1/auth/csrf-token', { headers: extraHeaders });
    assert.equal(res.status, 200);
    assert.ok(res.json?.data?.csrfToken);
    return res;
  }
}

function listenOnEphemeralPort(app) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.on('error', reject);
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

describe('Etapa 3 — Usuarios, autenticación, sesiones, CSRF, CORS y seguridad (base aislada)', () => {
  let adminUrl;
  let testDbUrl;
  let pool;
  let mainServer;
  let mainBaseUrl;
  let rateLimitServer;
  let rateLimitBaseUrl;

  const ALLOWED_ORIGIN = 'http://localhost:5500';
  const BLOCKED_ORIGIN = 'http://evil.example.com';
  const TEST_SECRET = 'clawset-test-session-secret-with-at-least-32-chars-0123456789';

  before(async () => {
    const baseUrl = process.env.DATABASE_URL;
    assert.ok(baseUrl, 'DATABASE_URL debe existir en el entorno');

    const parsedBase = new URL(baseUrl);
    assert.notEqual(
      parsedBase.pathname.replace(/^\//, ''),
      TEST_DB_NAME,
      'DATABASE_URL no debe apuntar directamente a la BD temporal de pruebas'
    );

    adminUrl = buildDatabaseUrl(baseUrl, 'postgres');
    testDbUrl = buildDatabaseUrl(baseUrl, TEST_DB_NAME);

    const adminClient = new Client({ connectionString: adminUrl });
    await adminClient.connect();
    try {
      await adminClient.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [TEST_DB_NAME]
      );
      await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME}`);
      await adminClient.query(`CREATE DATABASE ${TEST_DB_NAME}`);
    } finally {
      await adminClient.end();
    }

    runMigrateUp(testDbUrl);

    pool = new Pool({ connectionString: testDbUrl });

    const testEnv = loadEnv({
      PORT: '3000',
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      CORS_ORIGIN: `${ALLOWED_ORIGIN},http://127.0.0.1:5500`,
      SESSION_SECRET: TEST_SECRET,
      SESSION_TTL_HOURS: '24',
    });

    // Servidor principal con límites holgados para pruebas funcionales y de seguridad
    const mainApp = createApp({
      pool,
      envConfig: testEnv,
      rateLimitConfig: {
        loginIpMax: 200,
        loginEmailMax: 200,
        registerIpMax: 200,
        registerEmailMax: 200,
      },
    });
    const startedMain = await listenOnEphemeralPort(mainApp);
    mainServer = startedMain.server;
    mainBaseUrl = startedMain.baseUrl;

    // Servidor secundario con trustProxy=1 y límites estrictos para probar rate limit por IP y por correo
    const rateLimitEnv = loadEnv({
      PORT: '3000',
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      CORS_ORIGIN: ALLOWED_ORIGIN,
      SESSION_SECRET: TEST_SECRET,
      SESSION_TTL_HOURS: '24',
      TRUST_PROXY: '1',
    });
    const rlApp = createApp({
      pool,
      envConfig: rateLimitEnv,
      rateLimitConfig: {
        windowMs: 60 * 1000,
        loginIpMax: 3,
        loginEmailMax: 2,
        registerIpMax: 3,
        registerEmailMax: 2,
      },
    });
    const startedRl = await listenOnEphemeralPort(rlApp);
    rateLimitServer = startedRl.server;
    rateLimitBaseUrl = startedRl.baseUrl;
  });

  after(async () => {
    await closeServer(mainServer);
    await closeServer(rateLimitServer);
    if (pool) {
      await pool.end();
    }
    await closeDatabasePool();
    if (adminUrl) {
      const adminClient = new Client({ connectionString: adminUrl });
      await adminClient.connect();
      try {
        await adminClient.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [TEST_DB_NAME]
        );
        await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME}`);
      } finally {
        await adminClient.end();
      }
    }
  });

  it('valida estrictamente las reglas de entorno (CORS, SESSION_SECRET, producción)', () => {
    assert.throws(
      () =>
        loadEnv({
          PORT: '3000',
          NODE_ENV: 'development',
          DATABASE_URL: testDbUrl,
          CORS_ORIGIN: '*',
          SESSION_SECRET: TEST_SECRET,
        }),
      /comodines/
    );

    assert.throws(
      () =>
        loadEnv({
          PORT: '3000',
          NODE_ENV: 'production',
          DATABASE_URL: testDbUrl,
          CORS_ORIGIN: 'http://clawset.example.com',
          SESSION_SECRET: TEST_SECRET,
        }),
      /HTTPS/
    );

    assert.throws(
      () =>
        loadEnv({
          PORT: '3000',
          NODE_ENV: 'production',
          DATABASE_URL: testDbUrl,
          CORS_ORIGIN: 'https://clawset.example.com',
          SESSION_SECRET: 'corto',
        }),
      /SESSION_SECRET/
    );

    const prodEnv = loadEnv({
      PORT: '3000',
      NODE_ENV: 'production',
      DATABASE_URL: testDbUrl,
      CORS_ORIGIN: 'https://clawset.example.com',
      SESSION_SECRET: TEST_SECRET,
    });
    assert.equal(prodEnv.isProduction, true);
    assert.equal(prodEnv.trustProxy, 1);
  });

  it('emite token CSRF, cookie segura HttpOnly/SameSite=Lax y cabeceras Helmet sin X-Powered-By', async () => {
    const client = new HttpSessionClient(mainBaseUrl);
    const res = await client.fetchCsrfToken();

    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.json.data.csrfToken.length, 64);

    const cookieHeader = res.setCookies.find((c) => c.startsWith('clawset.sid='));
    assert.ok(cookieHeader, 'Debe emitir la cookie clawset.sid');
    assert.match(cookieHeader, /HttpOnly/i);
    assert.match(cookieHeader, /SameSite=Lax/i);
    assert.doesNotMatch(cookieHeader, /;\s*Secure/i);

    // Reinvocar en la misma sesión reutiliza el token actual
    const res2 = await client.fetchCsrfToken();
    assert.equal(res2.json.data.csrfToken, res.json.data.csrfToken);
  });

  it('flujo completo: registro atómico, Argon2id, regeneración de sesión, renovación CSRF, GET/PATCH /users/me y logout', async () => {
    const client = new HttpSessionClient(mainBaseUrl);
    const csrfRes1 = await client.fetchCsrfToken();
    const preAuthCsrf = csrfRes1.json.data.csrfToken;
    const preAuthSid = client.getCookieValue('clawset.sid');
    assert.ok(preAuthSid);

    // Frase de contraseña con espacios y Unicode (sin trim, sin exigir mayúsculas/números)
    const passphrase = '  mi frase secreta con ñ y café  ';
    const regRes = await client.request('POST', '/api/v1/auth/register', {
      csrfToken: preAuthCsrf,
      body: {
        name: '  Test ',
        lastName: ' User ',
        email: '  Test.User@Example.COM  ',
        password: passphrase,
      },
    });

    assert.equal(regRes.status, 201);
    const createdUser = regRes.json.data.user;
    assert.equal(typeof createdUser.id, 'string');
    assert.equal(createdUser.name, 'Test');
    assert.equal(createdUser.lastName, 'User');
    assert.equal(createdUser.email, 'test.user@example.com');
    assert.equal(createdUser.status, 'active');
    assert.equal(createdUser.onboardingCompleted, false);
    assert.equal(createdUser.questionnaireStatus, 'pending');
    assert.equal(createdUser.password, undefined);
    assert.equal(createdUser.password_hash, undefined);

    // Verificar regeneración de sid
    const postAuthSid = client.getCookieValue('clawset.sid');
    assert.ok(postAuthSid);
    assert.notEqual(postAuthSid, preAuthSid, 'El sid debe regenerarse tras el registro');

    // Verificar creación atómica de usuario + perfil y almacenamiento de hash Argon2id (nunca texto plano)
    const dbUser = (
      await pool.query('SELECT id, correo, password_hash, estado FROM usuarios WHERE id = $1', [createdUser.id])
    ).rows[0];
    assert.equal(dbUser.correo, 'test.user@example.com');
    assert.equal(dbUser.estado, 'active');
    assert.ok(dbUser.password_hash.startsWith('$argon2id$'));
    assert.notEqual(dbUser.password_hash, passphrase);

    const dbProfile = (
      await pool.query(
        'SELECT cuestionario_estado, preferencias_declaradas, preferencias_inferidas FROM perfiles_estilo WHERE usuario_id = $1',
        [createdUser.id]
      )
    ).rows[0];
    assert.equal(dbProfile.cuestionario_estado, 'pending');
    assert.deepEqual(dbProfile.preferencias_declaradas, {});
    assert.deepEqual(dbProfile.preferencias_inferidas, {});

    // Verificar que el token CSRF anterior quedó invalidado tras regenerate()
    const staleCsrfPatch = await client.request('PATCH', '/api/v1/users/me', {
      csrfToken: preAuthCsrf,
      body: { name: 'Intento con CSRF viejo' },
    });
    assert.equal(staleCsrfPatch.status, 403);
    assert.equal(staleCsrfPatch.json.error.code, 'CSRF_TOKEN_INVALID');

    // Solicitar nuevo token CSRF tras el registro
    const csrfRes2 = await client.fetchCsrfToken();
    const postAuthCsrf = csrfRes2.json.data.csrfToken;
    assert.notEqual(postAuthCsrf, preAuthCsrf);

    // GET /api/v1/users/me
    const meRes = await client.request('GET', '/api/v1/users/me');
    assert.equal(meRes.status, 200);
    assert.deepEqual(meRes.json.data, createdUser);

    // PATCH /api/v1/users/me devuelve exactamente la misma estructura que GET /users/me
    const patchRes = await client.request('PATCH', '/api/v1/users/me', {
      csrfToken: postAuthCsrf,
      body: { name: 'TestEdit', lastName: 'UserEdit' },
    });
    assert.equal(patchRes.status, 200);
    assert.deepEqual(Object.keys(patchRes.json.data).sort(), Object.keys(meRes.json.data).sort());
    assert.equal(patchRes.json.data.name, 'TestEdit');
    assert.equal(patchRes.json.data.lastName, 'UserEdit');
    assert.equal(patchRes.json.data.email, 'test.user@example.com');

    // Logout: elimina sesión de PostgreSQL y limpia cookie
    const logoutRes = await client.request('POST', '/api/v1/auth/logout', {
      csrfToken: postAuthCsrf,
    });
    assert.equal(logoutRes.status, 204);
    assert.equal(logoutRes.text, '');
    assert.equal(client.getCookieValue('clawset.sid'), undefined);

    const sessionsAfterLogout = await pool.query(`SELECT sid FROM sesiones WHERE (sess->>'userId') = $1`, [
      createdUser.id,
    ]);
    assert.equal(sessionsAfterLogout.rowCount, 0);

    // Verificar que la contraseña NO sufrió trim(): sin los espacios iniciales/finales debe fallar
    const loginClient = new HttpSessionClient(mainBaseUrl);
    const loginCsrf = (await loginClient.fetchCsrfToken()).json.data.csrfToken;
    const trimmedPassAttempt = await loginClient.request('POST', '/api/v1/auth/login', {
      csrfToken: loginCsrf,
      body: { email: 'test.user@example.com', password: passphrase.trim() },
    });
    assert.equal(trimmedPassAttempt.status, 401);
    assert.equal(trimmedPassAttempt.json.error.code, 'INVALID_CREDENTIALS');

    // Login exitoso con distinta capitalización y misma frase exacta con espacios
    const preLoginSid = loginClient.getCookieValue('clawset.sid');
    const loginRes = await loginClient.request('POST', '/api/v1/auth/login', {
      csrfToken: loginCsrf,
      body: { email: 'TEST.USER@EXAMPLE.COM', password: passphrase },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.data.user.id, createdUser.id);
    assert.notEqual(loginClient.getCookieValue('clawset.sid'), preLoginSid);

    // CSRF anterior al login debe quedar invalidado tras regenerate()
    const staleAfterLogin = await loginClient.request('POST', '/api/v1/auth/logout', {
      csrfToken: loginCsrf,
    });
    assert.equal(staleAfterLogin.status, 403);
    assert.equal(staleAfterLogin.json.error.code, 'CSRF_TOKEN_INVALID');
  });

  it('refleja exactamente los tres estados de onboarding (pending, skipped, completed)', async () => {
    const client = new HttpSessionClient(mainBaseUrl);
    const csrf1 = (await client.fetchCsrfToken()).json.data.csrfToken;

    const reg = await client.request('POST', '/api/v1/auth/register', {
      csrfToken: csrf1,
      body: {
        name: 'Sofía',
        lastName: 'Lima',
        email: 'sofia.onboarding@example.com',
        password: 'mi passphrase onboarding segura',
      },
    });
    assert.equal(reg.status, 201);
    const userId = reg.json.data.user.id;
    assert.equal(reg.json.data.user.questionnaireStatus, 'pending');
    assert.equal(reg.json.data.user.onboardingCompleted, false);

    // Estado skipped -> onboardingCompleted sigue siendo false
    await pool.query(`UPDATE perfiles_estilo SET cuestionario_estado = 'skipped' WHERE usuario_id = $1`, [userId]);
    const meSkipped = await client.request('GET', '/api/v1/users/me');
    assert.equal(meSkipped.status, 200);
    assert.equal(meSkipped.json.data.questionnaireStatus, 'skipped');
    assert.equal(meSkipped.json.data.onboardingCompleted, false);

    // Estado completed -> onboardingCompleted es true
    await pool.query(`UPDATE perfiles_estilo SET cuestionario_estado = 'completed' WHERE usuario_id = $1`, [userId]);
    const meCompleted = await client.request('GET', '/api/v1/users/me');
    assert.equal(meCompleted.status, 200);
    assert.equal(meCompleted.json.data.questionnaireStatus, 'completed');
    assert.equal(meCompleted.json.data.onboardingCompleted, true);
  });

  it('desactivación lógica invalida TODAS las sesiones, conserva usuario/perfil, bloquea re-registro y rechaza login', async () => {
    const email = 'multi.session@example.com';
    const password = 'contraseña larga para dos dispositivos';

    // Sesión A (registro)
    const clientA = new HttpSessionClient(mainBaseUrl);
    const csrfReg = (await clientA.fetchCsrfToken()).json.data.csrfToken;
    const reg = await clientA.request('POST', '/api/v1/auth/register', {
      csrfToken: csrfReg,
      body: { name: 'Lucía', lastName: 'Vega', email, password },
    });
    assert.equal(reg.status, 201);
    const userId = reg.json.data.user.id;
    const csrfA = (await clientA.fetchCsrfToken()).json.data.csrfToken;

    // Sesión B (segundo dispositivo)
    const clientB = new HttpSessionClient(mainBaseUrl);
    const csrfLoginB = (await clientB.fetchCsrfToken()).json.data.csrfToken;
    const loginB = await clientB.request('POST', '/api/v1/auth/login', {
      csrfToken: csrfLoginB,
      body: { email, password },
    });
    assert.equal(loginB.status, 200);

    // Confirmar 2 sesiones activas en PostgreSQL
    const activeSessions = await pool.query(`SELECT sid FROM sesiones WHERE (sess->>'userId') = $1`, [userId]);
    assert.equal(activeSessions.rowCount, 2);

    // Negativa: contraseña actual incorrecta al desactivar -> 401 INVALID_CREDENTIALS y cuenta sigue activa
    const badDeact = await clientA.request('DELETE', '/api/v1/users/me', {
      csrfToken: csrfA,
      body: { currentPassword: 'otra contraseña equivocada' },
    });
    assert.equal(badDeact.status, 401);
    assert.equal(badDeact.json.error.code, 'INVALID_CREDENTIALS');

    // Desactivación exitosa desde Sesión A
    const deactRes = await clientA.request('DELETE', '/api/v1/users/me', {
      csrfToken: csrfA,
      body: { currentPassword: password },
    });
    assert.equal(deactRes.status, 204);
    assert.equal(deactRes.text, '');

    // Verificar conservación lógica en usuarios y perfiles_estilo + 0 sesiones en PostgreSQL
    const dbUser = (await pool.query('SELECT estado, fecha_desactivacion FROM usuarios WHERE id = $1', [userId]))
      .rows[0];
    assert.equal(dbUser.estado, 'deactivated');
    assert.ok(dbUser.fecha_desactivacion);

    const dbProfile = await pool.query('SELECT id FROM perfiles_estilo WHERE usuario_id = $1', [userId]);
    assert.equal(dbProfile.rowCount, 1);

    const remainingSessions = await pool.query(`SELECT sid FROM sesiones WHERE (sess->>'userId') = $1`, [userId]);
    assert.equal(remainingSessions.rowCount, 0, 'No debe quedar ninguna sesión ni re-guardarse la actual');

    // Ni Sesión A ni Sesión B pueden acceder a /users/me
    const meA = await clientA.request('GET', '/api/v1/users/me');
    assert.equal(meA.status, 401);
    assert.equal(meA.json.error.code, 'UNAUTHENTICATED');

    const meB = await clientB.request('GET', '/api/v1/users/me');
    assert.equal(meB.status, 401);
    assert.equal(meB.json.error.code, 'UNAUTHENTICATED');

    // Cuenta desactivada no puede iniciar sesión (mismo 401 INVALID_CREDENTIALS sin filtrar estado)
    const clientC = new HttpSessionClient(mainBaseUrl);
    const csrfC = (await clientC.fetchCsrfToken()).json.data.csrfToken;
    const loginDeactivated = await clientC.request('POST', '/api/v1/auth/login', {
      csrfToken: csrfC,
      body: { email, password },
    });
    assert.equal(loginDeactivated.status, 401);
    assert.equal(loginDeactivated.json.error.code, 'INVALID_CREDENTIALS');

    // Correo de cuenta desactivada no puede reutilizarse para nuevo registro
    const reregister = await clientC.request('POST', '/api/v1/auth/register', {
      csrfToken: csrfC,
      body: { name: 'Nueva', lastName: 'Cuenta', email: email.toUpperCase(), password },
    });
    assert.equal(reregister.status, 409);
    assert.equal(reregister.json.error.code, 'EMAIL_ALREADY_EXISTS');
  });

  it('pruebas negativas: contraseñas, campos desconocidos, duplicados, cuentas bloqueadas/inexistentes, CSRF, sesión revocada, JSON y 404', async () => {
    const client = new HttpSessionClient(mainBaseUrl);
    const csrf = (await client.fetchCsrfToken()).json.data.csrfToken;

    // 1. Contraseña < 12 caracteres
    const shortPass = await client.request('POST', '/api/v1/auth/register', {
      csrfToken: csrf,
      body: { name: 'Ana', lastName: 'Sol', email: 'short@example.com', password: '12345678901' },
    });
    assert.equal(shortPass.status, 400);
    assert.equal(shortPass.json.error.code, 'VALIDATION_ERROR');
    assert.ok(shortPass.json.error.details.some((d) => d.field === 'password'));

    // 2. Contraseña > 128 caracteres
    const longPass = await client.request('POST', '/api/v1/auth/register', {
      csrfToken: csrf,
      body: { name: 'Ana', lastName: 'Sol', email: 'long@example.com', password: 'a'.repeat(129) },
    });
    assert.equal(longPass.status, 400);
    assert.equal(longPass.json.error.code, 'VALIDATION_ERROR');
    assert.ok(longPass.json.error.details.some((d) => d.field === 'password'));

    // 3. Campos desconocidos en registro
    const extraReg = await client.request('POST', '/api/v1/auth/register', {
      csrfToken: csrf,
      body: {
        name: 'Ana',
        lastName: 'Sol',
        email: 'extra@example.com',
        password: 'contraseña suficientemente larga',
        role: 'admin',
      },
    });
    assert.equal(extraReg.status, 400);
    assert.equal(extraReg.json.error.code, 'VALIDATION_ERROR');
    assert.ok(extraReg.json.error.details.some((d) => d.field === 'role'));

    // 4. Registrar usuario válido para probar duplicados y bloqueos
    const validEmail = 'negativos@example.com';
    const validPassword = 'mi contraseña larga valida';
    const okReg = await client.request('POST', '/api/v1/auth/register', {
      csrfToken: csrf,
      body: { name: 'Val', lastName: 'Test', email: validEmail, password: validPassword },
    });
    assert.equal(okReg.status, 201);
    const userId = okReg.json.data.user.id;
    const authCsrf = (await client.fetchCsrfToken()).json.data.csrfToken;

    // 5. Correo duplicado case-insensitive
    const clientDup = new HttpSessionClient(mainBaseUrl);
    const csrfDup = (await clientDup.fetchCsrfToken()).json.data.csrfToken;
    const dupRes = await clientDup.request('POST', '/api/v1/auth/register', {
      csrfToken: csrfDup,
      body: { name: 'Val2', lastName: 'Test', email: 'NEGATIVOS@Example.com', password: validPassword },
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.json.error.code, 'EMAIL_ALREADY_EXISTS');

    // 6. PATCH /users/me vacío y con campos no permitidos
    const emptyPatch = await client.request('PATCH', '/api/v1/users/me', {
      csrfToken: authCsrf,
      body: {},
    });
    assert.equal(emptyPatch.status, 400);
    assert.equal(emptyPatch.json.error.code, 'VALIDATION_ERROR');

    const forbiddenFieldPatch = await client.request('PATCH', '/api/v1/users/me', {
      csrfToken: authCsrf,
      body: { name: 'Val', email: 'hack@example.com', status: 'blocked' },
    });
    assert.equal(forbiddenFieldPatch.status, 400);
    assert.equal(forbiddenFieldPatch.json.error.code, 'VALIDATION_ERROR');
    assert.ok(forbiddenFieldPatch.json.error.details.some((d) => d.field === 'email'));
    assert.ok(forbiddenFieldPatch.json.error.details.some((d) => d.field === 'status'));

    // 7. CSRF ausente e incorrecto (diferente y misma longitud)
    const missingCsrf = await client.request('PATCH', '/api/v1/users/me', {
      body: { name: 'Sin CSRF' },
    });
    assert.equal(missingCsrf.status, 403);
    assert.equal(missingCsrf.json.error.code, 'CSRF_TOKEN_INVALID');

    const wrongLenCsrf = await client.request('PATCH', '/api/v1/users/me', {
      csrfToken: 'corto',
      body: { name: 'CSRF corto' },
    });
    assert.equal(wrongLenCsrf.status, 403);
    assert.equal(wrongLenCsrf.json.error.code, 'CSRF_TOKEN_INVALID');

    const wrongSameLenCsrf = await client.request('PATCH', '/api/v1/users/me', {
      csrfToken: '0'.repeat(64),
      body: { name: 'CSRF malo' },
    });
    assert.equal(wrongSameLenCsrf.status, 403);
    assert.equal(wrongSameLenCsrf.json.error.code, 'CSRF_TOKEN_INVALID');

    // 8. Rutas privadas sin sesión
    const anon = new HttpSessionClient(mainBaseUrl);
    assert.equal((await anon.request('GET', '/api/v1/users/me')).status, 401);
    assert.equal((await anon.request('PATCH', '/api/v1/users/me', { body: { name: 'X' } })).status, 401);
    assert.equal((await anon.request('DELETE', '/api/v1/users/me', { body: { currentPassword: 'x' } })).status, 401);
    assert.equal((await anon.request('POST', '/api/v1/auth/logout')).status, 401);

    // 9. Sesión viva en BD de una cuenta que pasa a blocked -> requireAuth consulta PostgreSQL y destruye sesión
    await pool.query(`UPDATE usuarios SET estado = 'blocked' WHERE id = $1`, [userId]);
    const blockedSessionRes = await client.request('GET', '/api/v1/users/me');
    assert.equal(blockedSessionRes.status, 401);
    assert.equal(blockedSessionRes.json.error.code, 'UNAUTHENTICATED');

    // 10. Login de cuenta bloqueada, cuenta inexistente y contraseña incorrecta devuelven exactamente el mismo 401
    const loginChecker = new HttpSessionClient(mainBaseUrl);
    const lcCsrf = (await loginChecker.fetchCsrfToken()).json.data.csrfToken;

    const blockedLogin = await loginChecker.request('POST', '/api/v1/auth/login', {
      csrfToken: lcCsrf,
      body: { email: validEmail, password: validPassword },
    });
    const nonexistentLogin = await loginChecker.request('POST', '/api/v1/auth/login', {
      csrfToken: lcCsrf,
      body: { email: 'no.existe@example.com', password: validPassword },
    });
    const wrongPassLogin = await loginChecker.request('POST', '/api/v1/auth/login', {
      csrfToken: lcCsrf,
      body: { email: validEmail, password: 'contraseña totalmente incorrecta' },
    });

    assert.equal(blockedLogin.status, 401);
    assert.equal(nonexistentLogin.status, 401);
    assert.equal(wrongPassLogin.status, 401);
    assert.deepEqual(blockedLogin.json, nonexistentLogin.json);
    assert.deepEqual(nonexistentLogin.json, wrongPassLogin.json);
    assert.equal(blockedLogin.json.error.code, 'INVALID_CREDENTIALS');

    // 11. JSON mal formado -> 400 VALIDATION_ERROR
    const badJson = await loginChecker.request('POST', '/api/v1/auth/login', {
      csrfToken: lcCsrf,
      rawBody: '{"email": "incompleto',
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.json.error.code, 'VALIDATION_ERROR');

    // 12. Ruta inexistente -> 404 RESOURCE_NOT_FOUND
    const notFoundRes = await loginChecker.request('GET', '/api/v1/ruta-inexistente');
    assert.equal(notFoundRes.status, 404);
    assert.equal(notFoundRes.json.error.code, 'RESOURCE_NOT_FOUND');
  });

  it('aplica política CORS (permite orígenes autorizados y rechaza no autorizados)', async () => {
    const client = new HttpSessionClient(mainBaseUrl);

    const allowed = await client.request('GET', '/api/v1/health', {
      headers: { Origin: ALLOWED_ORIGIN },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
    assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');

    const blocked = await client.request('GET', '/api/v1/health', {
      headers: { Origin: BLOCKED_ORIGIN },
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.error.code, 'FORBIDDEN');
    assert.equal(blocked.headers.get('access-control-allow-origin'), null);
  });

  it('aplica rate limiting independiente por correo normalizado (aunque cambie la IP) y por IP (aunque cambie el correo)', async () => {
    // 1. Límite por correo normalizado: cambiar IP (X-Forwarded-For) NO elude el límite de 2 intentos en login
    const targetEmail = 'victima.rl@example.com';
    const c1 = new HttpSessionClient(rateLimitBaseUrl);
    const t1 = (await c1.fetchCsrfToken({ 'X-Forwarded-For': '198.51.100.1' })).json.data.csrfToken;
    const r1 = await c1.request('POST', '/api/v1/auth/login', {
      csrfToken: t1,
      headers: { 'X-Forwarded-For': '198.51.100.1' },
      body: { email: targetEmail, password: 'contraseña invalida larga' },
    });
    assert.equal(r1.status, 401);

    const c2 = new HttpSessionClient(rateLimitBaseUrl);
    const t2 = (await c2.fetchCsrfToken({ 'X-Forwarded-For': '198.51.100.2' })).json.data.csrfToken;
    const r2 = await c2.request('POST', '/api/v1/auth/login', {
      csrfToken: t2,
      headers: { 'X-Forwarded-For': '198.51.100.2' },
      body: { email: targetEmail.toUpperCase(), password: 'contraseña invalida larga' },
    });
    assert.equal(r2.status, 401);

    // Tercer intento al mismo correo desde una tercera IP -> bloqueado por límite de correo (429)
    const c3 = new HttpSessionClient(rateLimitBaseUrl);
    const t3 = (await c3.fetchCsrfToken({ 'X-Forwarded-For': '198.51.100.3' })).json.data.csrfToken;
    const r3 = await c3.request('POST', '/api/v1/auth/login', {
      csrfToken: t3,
      headers: { 'X-Forwarded-For': '198.51.100.3' },
      body: { email: `  ${targetEmail}  `, password: 'contraseña invalida larga' },
    });
    assert.equal(r3.status, 429);
    assert.equal(r3.json.error.code, 'RATE_LIMIT_EXCEEDED');

    // 2. Límite por IP: cambiar el correo NO elude el límite de 3 intentos desde la misma IP en register
    const fixedIp = '203.0.113.50';
    const cIp = new HttpSessionClient(rateLimitBaseUrl);
    const tIp = (await cIp.fetchCsrfToken({ 'X-Forwarded-For': fixedIp })).json.data.csrfToken;

    for (let i = 1; i <= 3; i += 1) {
      const res = await cIp.request('POST', '/api/v1/auth/register', {
        csrfToken: tIp,
        headers: { 'X-Forwarded-For': fixedIp },
        body: { name: 'Bot', lastName: 'Test', email: `bot${i}@example.com`, password: 'corta' },
      });
      assert.equal(res.status, 400);
    }

    const fourthSameIp = await cIp.request('POST', '/api/v1/auth/register', {
      csrfToken: tIp,
      headers: { 'X-Forwarded-For': fixedIp },
      body: { name: 'Bot', lastName: 'Test', email: 'bot4@example.com', password: 'corta' },
    });
    assert.equal(fourthSameIp.status, 429);
    assert.equal(fourthSameIp.json.error.code, 'RATE_LIMIT_EXCEEDED');
  });

  it('el errorHandler devuelve 500 INTERNAL_ERROR sin filtrar SQL, secretos ni trazas ante errores inesperados', () => {
    let statusCode = null;
    let body = null;
    const fakeReq = { method: 'GET', path: '/api/v1/internal-test' };
    const fakeRes = {
      headersSent: false,
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };

    const sensitiveError = new Error('SELECT password_hash FROM usuarios WHERE secret=SUPER_SECRET_123');
    sensitiveError.code = 'XX000';

    errorHandler(sensitiveError, fakeReq, fakeRes, () => {});

    assert.equal(statusCode, 500);
    assert.deepEqual(body, {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Ocurrió un error interno inesperado.',
      },
    });
    assert.doesNotMatch(JSON.stringify(body), /SELECT|password_hash|SUPER_SECRET_123/);
  });
});
