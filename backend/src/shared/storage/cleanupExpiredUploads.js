'use strict';

const { pool: defaultPool } = require('../../config/database');
const { createStorageService } = require('./storage.service');

/**
 * Limpieza segura, atómica y repetible de archivos temporales expirados.
 *
 * 1. Reclama atómicamente en PostgreSQL los registros `temporary` vencidos pasando
 *    su estado a `expired` (`RETURNING id, storage_key`), evitando doble reclamo
 *    ante ejecuciones concurrentes.
 * 2. Elimina físicamente los binarios correspondientes (ENOENT se trata como ya eliminado).
 * 3. Marca `deleted` únicamente después de confirmar el borrado físico; si ocurre un
 *    fallo de I/O, el registro permanece en `expired` para reintentarse en otra ejecución.
 * 4. Opcionalmente (`retryExpired: true`) reintenta registros que quedaron en `expired`
 *    usando `FOR UPDATE SKIP LOCKED` para mantener seguridad ante concurrencia.
 */
async function cleanupExpiredUploads(options = {}) {
  const pgPool = options.pool || defaultPool;
  const storageService = options.storageService || createStorageService();
  const retryExpired = Boolean(options.retryExpired);

  // Paso 1: reclamo atómico de temporales expirados
  const claimResult = await pgPool.query(
    `UPDATE archivos_subidos
     SET estado = 'expired'
     WHERE estado = 'temporary'
       AND fecha_expiracion <= NOW()
     RETURNING id, storage_key`
  );

  const claimedRows = claimResult.rows;
  let deletedCount = 0;
  const failedIds = [];

  for (const row of claimedRows) {
    try {
      await storageService.delete(row.storage_key);
      await pgPool.query(
        `UPDATE archivos_subidos
         SET estado = 'deleted'
         WHERE id = $1 AND estado = 'expired'`,
        [row.id]
      );
      deletedCount += 1;
    } catch {
      // Conservar estado 'expired' para reintento seguro posterior
      failedIds.push(String(row.id));
    }
  }

  let retriedDeletedCount = 0;

  // Paso opcional: reintentar registros previamente atascados en 'expired' por fallos previos de I/O
  if (retryExpired) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const stuckResult = await client.query(
        `SELECT id, storage_key
         FROM archivos_subidos
         WHERE estado = 'expired'
         FOR UPDATE SKIP LOCKED`
      );

      for (const row of stuckResult.rows) {
        if (failedIds.includes(String(row.id))) {
          continue;
        }
        try {
          await storageService.delete(row.storage_key);
          await client.query(
            `UPDATE archivos_subidos
             SET estado = 'deleted'
             WHERE id = $1 AND estado = 'expired'`,
            [row.id]
          );
          retriedDeletedCount += 1;
        } catch {
          failedIds.push(String(row.id));
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    claimedCount: claimedRows.length,
    deletedCount: deletedCount + retriedDeletedCount,
    failedCount: failedIds.length,
    failedIds,
  };
}

/**
 * Planificador periódico seguro para limpieza de cargas temporales expiradas.
 *
 * - Garantiza un único temporizador activo (evita múltiples timers duplicados).
 * - Utiliza `timer.unref()` para no impedir el cierre limpio del proceso Node.js.
 * - Evita solapamiento mediante guardia `isRunning`.
 * - Solo invoca `cleanupExpiredUploads`, que nunca toca imágenes permanentes (`attached`).
 */
function createExpiredUploadsCleanupScheduler(options = {}) {
  const pgPool = options.pool || defaultPool;
  const storageService = options.storageService || createStorageService();
  const intervalMinutes = Number(options.intervalMinutes ?? 60);
  const cleanupFn = options.cleanupFn || cleanupExpiredUploads;
  const logger = options.logger || console;

  let activeTimer = null;
  let isRunning = false;

  async function runNow() {
    if (isRunning) {
      return { skipped: true, reason: 'already_running' };
    }

    isRunning = true;
    try {
      const summary = await cleanupFn({
        pool: pgPool,
        storageService,
        retryExpired: true,
      });

      if (summary.claimedCount > 0 || summary.deletedCount > 0 || summary.failedCount > 0) {
        logger.log(
          JSON.stringify({
            event: 'periodic_cleanup_expired_uploads',
            claimedCount: summary.claimedCount,
            deletedCount: summary.deletedCount,
            failedCount: summary.failedCount,
          })
        );
      }

      return summary;
    } catch (err) {
      logger.error(
        '[CleanupScheduler] Error durante la limpieza periódica de temporales:',
        (err && (err.code || err.message)) || 'Error desconocido'
      );
      return {
        claimedCount: 0,
        deletedCount: 0,
        failedCount: 1,
        failedIds: [],
      };
    } finally {
      isRunning = false;
    }
  }

  function start() {
    if (activeTimer || !Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
      return false;
    }

    const intervalMs = Math.round(intervalMinutes * 60 * 1000);
    activeTimer = setInterval(() => {
      void runNow();
    }, intervalMs);

    if (typeof activeTimer.unref === 'function') {
      activeTimer.unref();
    }

    return true;
  }

  function stop() {
    if (!activeTimer) {
      return false;
    }

    clearInterval(activeTimer);
    activeTimer = null;
    return true;
  }

  function isScheduled() {
    return activeTimer !== null;
  }

  return {
    start,
    stop,
    runNow,
    isScheduled,
  };
}

module.exports = {
  cleanupExpiredUploads,
  createExpiredUploadsCleanupScheduler,
};
