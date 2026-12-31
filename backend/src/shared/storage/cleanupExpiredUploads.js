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

module.exports = {
  cleanupExpiredUploads,
};
