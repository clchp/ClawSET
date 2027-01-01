'use strict';

const env = require('./config/env');
const { pool, checkDatabaseConnection, closeDatabasePool } = require('./config/database');
const { createStorageService } = require('./shared/storage/storage.service');
const {
  createExpiredUploadsCleanupScheduler,
} = require('./shared/storage/cleanupExpiredUploads');
const app = require('./app');

const BIND_HOST = '0.0.0.0';
const DB_CONNECT_MAX_ATTEMPTS = 3;
const DB_CONNECT_RETRY_DELAY_MS = 2000;

let server = null;
let cleanupScheduler = null;
let isShuttingDown = false;

function waitMs(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  });
}

/**
 * Comprueba la conexión inicial con PostgreSQL usando reintentos acotados
 * (p. ej. para tolerar cold starts de Neon Free sin reintentos infinitos).
 */
async function connectDatabaseWithRetry(options = {}) {
  const checkFn = options.checkFn || checkDatabaseConnection;
  const maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts >= 1
    ? options.maxAttempts
    : DB_CONNECT_MAX_ATTEMPTS;
  const delayMs = Number.isFinite(options.delayMs) && options.delayMs >= 0
    ? options.delayMs
    : DB_CONNECT_RETRY_DELAY_MS;
  const shouldAbort = options.shouldAbort || (() => isShuttingDown);
  const waitFn = options.waitFn || waitMs;
  const logger = options.logger || console;

  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (shouldAbort()) {
      throw lastError || new Error('Inicio cancelado por apagado del servidor.');
    }

    try {
      await checkFn();
      return attempt;
    } catch (err) {
      lastError = err;
      const reason = (err && (err.code || err.message)) || 'Error desconocido';

      if (attempt < maxAttempts && !shouldAbort()) {
        logger.warn(
          `[Server] Intento ${attempt}/${maxAttempts} de conexión a PostgreSQL fallido (${reason}). Reintentando en ${delayMs} ms...`
        );
        await waitFn(delayMs);
      }
    }
  }

  throw lastError;
}

function stopBackgroundResources() {
  if (cleanupScheduler) {
    cleanupScheduler.stop();
    cleanupScheduler = null;
  }

  if (app.locals && app.locals.sessionStore && typeof app.locals.sessionStore.close === 'function') {
    app.locals.sessionStore.close();
  }
}

async function shutdown(signal) {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.log(`[Server] Señal ${signal} recibida. Cerrando servidor y recursos...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[Server] Tiempo de espera agotado al cerrar el servidor. Finalizando proceso.');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  try {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      console.log('[Server] Servidor HTTP cerrado correctamente.');
    }

    stopBackgroundResources();

    await closeDatabasePool();
    console.log('[Server] Pool de PostgreSQL cerrado correctamente.');
    clearTimeout(forceExitTimer);
    process.exit(0);
  } catch (err) {
    console.error('[Server] Error durante el cierre ordenado:', err.code || err.message);
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
}

async function startServer() {
  try {
    const attemptUsed = await connectDatabaseWithRetry({
      checkFn: checkDatabaseConnection,
      maxAttempts: DB_CONNECT_MAX_ATTEMPTS,
      delayMs: DB_CONNECT_RETRY_DELAY_MS,
      shouldAbort: () => isShuttingDown,
    });
    console.log(
      `[Server] Conexión a PostgreSQL verificada correctamente (intento ${attemptUsed}/${DB_CONNECT_MAX_ATTEMPTS}).`
    );

    if (isShuttingDown) {
      return;
    }

    if (env.tempUploadCleanupIntervalMinutes > 0) {
      const storageService = createStorageService({ envConfig: env });
      cleanupScheduler = createExpiredUploadsCleanupScheduler({
        pool,
        storageService,
        intervalMinutes: env.tempUploadCleanupIntervalMinutes,
      });
      cleanupScheduler.start();
    }

    server = app.listen(env.port, BIND_HOST, () => {
      if (env.isProduction) {
        console.log(
          `[Server] ClawSET escuchando en ${BIND_HOST}:${env.port} ` +
            `(env=${env.nodeEnv}, storage=${env.storageDriver}, ` +
            `vision=${env.vision.provider}, external=${env.externalProducts.provider})`
        );
      } else {
        console.log(
          `Servidor ClawSET listo en http://localhost:${env.port} (${env.nodeEnv}, bind=${BIND_HOST})`
        );
      }
    });

    server.on('error', async (err) => {
      console.error('[Server] Error al iniciar el servidor HTTP:', err.code || err.message);
      try {
        stopBackgroundResources();
        await closeDatabasePool();
      } catch {
        // Ignorar error secundario al cerrar el pool tras fallo de inicio
      }
      process.exit(1);
    });
  } catch (err) {
    console.error(
      '[Server] No se pudo iniciar el servidor debido a un error de conexión con PostgreSQL:',
      err.code || err.message
    );
    try {
      stopBackgroundResources();
      await closeDatabasePool();
    } catch {
      // Ignorar error secundario al cerrar el pool tras fallo de inicio
    }
    process.exit(1);
  }
}

if (require.main === module) {
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  startServer();
}

module.exports = {
  DB_CONNECT_MAX_ATTEMPTS,
  DB_CONNECT_RETRY_DELAY_MS,
  connectDatabaseWithRetry,
};
