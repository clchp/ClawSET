'use strict';

const env = require('../../config/env');
const { pool, closeDatabasePool } = require('../../config/database');
const { createStorageService } = require('./storage.service');
const { cleanupExpiredUploads } = require('./cleanupExpiredUploads');

async function main() {
  const storageService = createStorageService({ envConfig: env });
  const summary = await cleanupExpiredUploads({
    pool,
    storageService,
    retryExpired: true,
  });

  console.log(
    JSON.stringify({
      event: 'cleanup_expired_uploads_completed',
      claimedCount: summary.claimedCount,
      deletedCount: summary.deletedCount,
      failedCount: summary.failedCount,
    })
  );

  if (summary.failedCount > 0) {
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('[cleanup:uploads] Error durante la limpieza de temporales:', err.code || err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await closeDatabasePool();
    } catch {
      // Ignorar error secundario al cerrar el pool
    }
  });
