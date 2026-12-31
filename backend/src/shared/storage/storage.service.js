'use strict';

const crypto = require('node:crypto');
const env = require('../../config/env');
const { createLocalStorageDriver } = require('./localStorage.driver');
const { createS3StorageDriver } = require('./s3Storage.driver');
const { processImage } = require('./imageProcessor');

function createStorageService(options = {}) {
  const envConfig = options.envConfig || env;
  const maxBytes = options.maxBytes || envConfig.maxImageSizeBytes;

  let driver = options.driver;
  if (!driver) {
    if (envConfig.storageDriver === 'local') {
      driver = createLocalStorageDriver({
        baseDir: options.baseDir || envConfig.storageLocalPath,
      });
    } else if (envConfig.storageDriver === 's3') {
      driver = createS3StorageDriver({
        ...(envConfig.s3Storage || {}),
        ...(options.s3Config || {}),
        client: options.s3Client || undefined,
      });
    } else {
      throw new Error(`Driver de almacenamiento no soportado: ${envConfig.storageDriver}`);
    }
  }

  return {
    driver,

    async processAndSaveImage(rawBuffer) {
      const processed = await processImage(rawBuffer, { maxBytes });
      const storageKey = `${crypto.randomUUID()}.${processed.extension}`;

      await driver.save(storageKey, processed.buffer);

      return {
        storageKey,
        mimeType: processed.mimeType,
        sizeBytes: processed.sizeBytes,
      };
    },

    async getReadStream(storageKey) {
      return driver.getReadStream(storageKey);
    },

    async read(storageKey) {
      return driver.read(storageKey);
    },

    async delete(storageKey) {
      return driver.delete(storageKey);
    },

    async exists(storageKey) {
      return driver.exists(storageKey);
    },
  };
}

module.exports = {
  createStorageService,
};
