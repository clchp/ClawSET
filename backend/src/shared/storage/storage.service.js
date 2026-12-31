'use strict';

const crypto = require('node:crypto');
const env = require('../../config/env');
const { createLocalStorageDriver } = require('./localStorage.driver');
const { processImage } = require('./imageProcessor');

function createStorageService(options = {}) {
  const envConfig = options.envConfig || env;
  const maxBytes = options.maxBytes || envConfig.maxImageSizeBytes;

  let driver = options.driver;
  if (!driver) {
    if (envConfig.storageDriver !== 'local') {
      throw new Error(`Driver de almacenamiento no soportado: ${envConfig.storageDriver}`);
    }
    driver = createLocalStorageDriver({
      baseDir: options.baseDir || envConfig.storageLocalPath,
    });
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
