'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const AppError = require('../errors/AppError');

const SAFE_STORAGE_KEY_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i;

function createLocalStorageDriver({ baseDir }) {
  if (!baseDir || typeof baseDir !== 'string') {
    throw new Error('LocalStorageDriver requiere un directorio base absoluto válido.');
  }

  const resolvedBaseDir = path.resolve(baseDir);

  function resolveSafePath(storageKey) {
    if (typeof storageKey !== 'string' || !SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
      throw AppError.internal('Clave interna de almacenamiento inválida.');
    }

    const targetPath = path.resolve(resolvedBaseDir, storageKey);
    const expectedPrefix = resolvedBaseDir.endsWith(path.sep)
      ? resolvedBaseDir
      : `${resolvedBaseDir}${path.sep}`;

    if (!targetPath.startsWith(expectedPrefix)) {
      throw AppError.internal('Ruta de almacenamiento fuera del directorio privado permitido.');
    }

    return targetPath;
  }

  return {
    baseDir: resolvedBaseDir,

    async save(storageKey, buffer) {
      const targetPath = resolveSafePath(storageKey);
      await fsp.mkdir(resolvedBaseDir, { recursive: true });
      // flag 'wx' impide sobrescritura accidental y garantiza ausencia de colisiones
      await fsp.writeFile(targetPath, buffer, { flag: 'wx' });
      return storageKey;
    },

    async getReadStream(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      await fsp.access(targetPath, fs.constants.R_OK);
      return fs.createReadStream(targetPath);
    },

    async read(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      return fsp.readFile(targetPath);
    },

    async delete(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      try {
        await fsp.unlink(targetPath);
        return true;
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          return false;
        }
        throw err;
      }
    },

    async exists(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      try {
        await fsp.access(targetPath, fs.constants.F_OK);
        return true;
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          return false;
        }
        throw err;
      }
    },
  };
}

module.exports = {
  SAFE_STORAGE_KEY_REGEX,
  createLocalStorageDriver,
};
