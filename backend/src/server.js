'use strict';

const env = require('./config/env');
const { pool, checkDatabaseConnection, closeDatabasePool } = require('./config/database');
const { createStorageService } = require('./shared/storage/storage.service');
const {
  createExpiredUploadsCleanupScheduler,
} = require('./shared/storage/cleanupExpiredUploads');
const app = require('./app');

const BIND_HOST = '0.0.0.0';

let server = null;
let cleanupScheduler = null;
let isShuttingDown = false;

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
    await checkDatabaseConnection();
    console.log('[Server] Conexión a PostgreSQL verificada correctamente.');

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

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer();
