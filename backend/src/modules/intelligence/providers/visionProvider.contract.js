'use strict';

/**
 * Contrato común y clasificación de errores para proveedores de visión artificial (M5/providers).
 * Sin dependencias de Express ni PostgreSQL.
 */

const VISION_ERROR_CODES = Object.freeze({
  PROVIDER_DISABLED: 'PROVIDER_DISABLED',
  AUTH_ERROR: 'AUTH_ERROR',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  PROVIDER_UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  TIMEOUT: 'TIMEOUT',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
});

class VisionProviderError extends Error {
  constructor(code, message, { provider = 'unknown', httpStatus = null } = {}) {
    super(message);
    this.name = 'VisionProviderError';
    this.code = code;
    this.provider = provider;
    this.httpStatus = httpStatus;
  }
}

function assertValidVisionProvider(provider) {
  if (!provider || typeof provider.analyzeGarmentImage !== 'function') {
    throw new Error('El proveedor de visión debe implementar analyzeGarmentImage({ buffer, mimeType, categories }).');
  }
  return provider;
}

module.exports = {
  VISION_ERROR_CODES,
  VisionProviderError,
  assertValidVisionProvider,
};
