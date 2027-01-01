'use strict';

const { Readable } = require('node:stream');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} = require('@aws-sdk/client-s3');
const AppError = require('../errors/AppError');
const { SAFE_STORAGE_KEY_REGEX } = require('./localStorage.driver');

const EXTENSION_MIME_MAP = Object.freeze({
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
});

function inferContentTypeFromStorageKey(storageKey) {
  const ext = storageKey.split('.').pop().toLowerCase();
  return EXTENSION_MIME_MAP[ext] || 'application/octet-stream';
}

function isS3NotFoundError(err) {
  if (!err || typeof err !== 'object') {
    return false;
  }

  const name = String(err.name || err.Code || err.code || '');
  const status = err.$metadata && err.$metadata.httpStatusCode;
  return (
    name === 'NoSuchKey' ||
    name === 'NotFound' ||
    name === 'ENOENT' ||
    status === 404
  );
}

function createNotFoundEnoentError(storageKey) {
  const err = new Error(`Objeto privado no encontrado: ${storageKey}`);
  err.code = 'ENOENT';
  return err;
}

function isS3AlreadyExistsError(err) {
  if (!err || typeof err !== 'object') {
    return false;
  }

  const name = String(err.name || err.Code || err.code || '');
  const status = err.$metadata && err.$metadata.httpStatusCode;
  return (
    name === 'PreconditionFailed' ||
    name === 'ConditionalRequestConflict' ||
    status === 412 ||
    status === 409
  );
}

function createAlreadyExistsError(storageKey) {
  const err = new Error(`La clave de almacenamiento ya existe: ${storageKey}`);
  err.code = 'EEXIST';
  return err;
}

function toNodeReadableStream(body) {
  if (!body) {
    throw AppError.internal('El proveedor de almacenamiento devolvió un cuerpo vacío.');
  }

  if (body instanceof Readable || typeof body.pipe === 'function') {
    return body;
  }

  if (typeof body.transformToWebStream === 'function') {
    return Readable.fromWeb(body.transformToWebStream());
  }

  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    return Readable.from([Buffer.from(body)]);
  }

  if (typeof body[Symbol.asyncIterator] === 'function') {
    return Readable.from(body);
  }

  throw AppError.internal('Formato de stream no compatible desde el almacenamiento S3/R2.');
}

async function bodyToBuffer(body) {
  if (!body) {
    throw AppError.internal('El proveedor de almacenamiento devolvió un cuerpo vacío.');
  }

  if (Buffer.isBuffer(body)) {
    return body;
  }

  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }

  if (typeof body.transformToByteArray === 'function') {
    const bytes = await body.transformToByteArray();
    return Buffer.from(bytes);
  }

  const stream = toNodeReadableStream(body);
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function buildS3ClientConfig({ endpoint, region = 'auto', accessKeyId, secretAccessKey }) {
  return {
    region,
    endpoint,
    forcePathStyle: true,
    // Requerido por Cloudflare R2 con @aws-sdk/client-s3 >= 3.729 para evitar cabeceras de checksum incompatibles
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  };
}

/**
 * Driver privado compatible con S3 / Cloudflare R2.
 *
 * Seguridad:
 * - Bucket privado sin ACL público ni URLs firmadas expuestas al cliente.
 * - Valida estrictamente cada storageKey con SAFE_STORAGE_KEY_REGEX (UUID opaco + extensión permitida).
 * - Toda lectura pasa por el backend tras verificar autenticación y propiedad de la usuaria.
 * - Normaliza objetos inexistentes (NoSuchKey / 404) a `err.code = 'ENOENT'` para paridad exacta
 *   con LocalStorageDriver.
 */
function createS3StorageDriver(config = {}) {
  const {
    endpoint,
    bucket,
    region = 'auto',
    accessKeyId,
    secretAccessKey,
    keyPrefix = '',
    client: injectedClient = null,
  } = config;

  if (!bucket || typeof bucket !== 'string') {
    throw new Error('S3StorageDriver requiere un nombre de bucket válido.');
  }

  if (!injectedClient) {
    if (!endpoint || !accessKeyId || !secretAccessKey) {
      throw new Error(
        'S3StorageDriver requiere endpoint, accessKeyId y secretAccessKey cuando no se inyecta un cliente.'
      );
    }
  }

  const normalizedPrefix = keyPrefix
    ? `${String(keyPrefix).replace(/^\/+|\/+$/g, '')}/`
    : '';

  const s3Client =
    injectedClient ||
    new S3Client(
      buildS3ClientConfig({
        region,
        endpoint,
        accessKeyId,
        secretAccessKey,
      })
    );

  function resolveObjectKey(storageKey) {
    if (typeof storageKey !== 'string' || !SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
      throw AppError.internal('Clave interna de almacenamiento inválida.');
    }
    return `${normalizedPrefix}${storageKey}`;
  }

  return {
    bucket,
    keyPrefix: normalizedPrefix,

    async save(storageKey, buffer) {
      const objectKey = resolveObjectKey(storageKey);
      const contentType = inferContentTypeFromStorageKey(storageKey);

      try {
        await s3Client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: objectKey,
            Body: buffer,
            ContentType: contentType,
            CacheControl: 'private, no-store',
            IfNoneMatch: '*',
          })
        );
      } catch (err) {
        if (isS3AlreadyExistsError(err)) {
          throw createAlreadyExistsError(storageKey);
        }
        throw err;
      }

      return storageKey;
    },

    async getReadStream(storageKey) {
      const objectKey = resolveObjectKey(storageKey);

      try {
        const response = await s3Client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: objectKey,
          })
        );
        return toNodeReadableStream(response && response.Body);
      } catch (err) {
        if (isS3NotFoundError(err)) {
          throw createNotFoundEnoentError(storageKey);
        }
        throw err;
      }
    },

    async read(storageKey) {
      const objectKey = resolveObjectKey(storageKey);

      try {
        const response = await s3Client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: objectKey,
          })
        );
        return await bodyToBuffer(response && response.Body);
      } catch (err) {
        if (isS3NotFoundError(err)) {
          throw createNotFoundEnoentError(storageKey);
        }
        throw err;
      }
    },

    async delete(storageKey) {
      const objectKey = resolveObjectKey(storageKey);

      try {
        await s3Client.send(
          new DeleteObjectCommand({
            Bucket: bucket,
            Key: objectKey,
          })
        );
        return true;
      } catch (err) {
        if (isS3NotFoundError(err)) {
          return false;
        }
        throw err;
      }
    },

    async exists(storageKey) {
      const objectKey = resolveObjectKey(storageKey);

      try {
        await s3Client.send(
          new HeadObjectCommand({
            Bucket: bucket,
            Key: objectKey,
          })
        );
        return true;
      } catch (err) {
        if (isS3NotFoundError(err)) {
          return false;
        }
        throw err;
      }
    },
  };
}

module.exports = {
  createS3StorageDriver,
  buildS3ClientConfig,
  inferContentTypeFromStorageKey,
};
