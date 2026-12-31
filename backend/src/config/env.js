'use strict';

const path = require('path');
const dotenv = require('dotenv');
const { validateExternalUrl } = require('../shared/security/ssrfGuard');

const BACKEND_ROOT = path.resolve(__dirname, '../..');

dotenv.config({
  path: path.resolve(BACKEND_ROOT, '.env'),
  quiet: true,
});

const ALLOWED_NODE_ENVS = new Set(['development', 'test', 'production']);
const ALLOWED_STORAGE_DRIVERS = new Set(['local']);
const ALLOWED_VISION_PROVIDERS = new Set(['disabled', 'gemini']);
const ALLOWED_EXTERNAL_PRODUCTS_PROVIDERS = new Set(['disabled', 'local_catalog']);
const DEFAULT_SESSION_TTL_HOURS = 24;
const MAX_SESSION_TTL_HOURS = 720;
const MIN_SESSION_SECRET_LENGTH = 32;
const DEFAULT_SESSION_COOKIE_NAME = 'clawset.sid';
const DEFAULT_STORAGE_DRIVER = 'local';
const DEFAULT_STORAGE_LOCAL_PATH = './private_storage';
const DEFAULT_MAX_IMAGE_SIZE_BYTES = 5242880; // 5 MB (coincide con CHECK de PostgreSQL)
const DEFAULT_TEMP_UPLOAD_TTL_MINUTES = 60;
const MAX_TEMP_UPLOAD_TTL_MINUTES = 1440;
const DEFAULT_VISION_PROVIDER = 'disabled';
const DEFAULT_VISION_MODEL = 'gemini-3.8-flash';
const DEFAULT_VISION_TIMEOUT_MS = 15000;
const MIN_VISION_TIMEOUT_MS = 3000;
const MAX_VISION_TIMEOUT_MS = 30000;
const VISION_MODEL_REGEX = /^[A-Za-z0-9._-]{1,100}$/;
const DEFAULT_EXTERNAL_PRODUCTS_PROVIDER = 'disabled';
const DEFAULT_EXTERNAL_PRODUCTS_TIMEOUT_MS = 5000;
const MIN_EXTERNAL_PRODUCTS_TIMEOUT_MS = 1000;
const MAX_EXTERNAL_PRODUCTS_TIMEOUT_MS = 15000;
const DEFAULT_EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES = 5242880; // 5 MB
const DEFAULT_EXTERNAL_PRODUCTS_MAX_REDIRECTS = 2;
const MAX_EXTERNAL_PRODUCTS_REDIRECTS = 2;

const FORBIDDEN_PRODUCTION_SECRET_PATTERNS = [
  /reemplazar/i,
  /changeme/i,
  /example/i,
  /^secret/i,
  /^password/i,
];

const PLACEHOLDER_API_KEY_PATTERNS = [
  /reemplazar/i,
  /changeme/i,
  /example/i,
  /placeholder/i,
  /your[_-]?api[_-]?key/i,
  /tu[_-]?api[_-]?key/i,
  /pega[_-]?aqui/i,
  /^<.*>$/,
];

function parsePort(rawPort) {
  if (!rawPort || String(rawPort).trim() === '') {
    return null;
  }

  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return null;
  }

  return parsed;
}

function isValidPostgresUrl(rawUrl) {
  if (!rawUrl || String(rawUrl).trim() === '') {
    return false;
  }

  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

function parseCorsOrigins(rawOrigins, isProduction, errors) {
  if (!rawOrigins || String(rawOrigins).trim() === '') {
    errors.push('CORS_ORIGIN es obligatoria y debe contener uno o más orígenes válidos separados por comas.');
    return [];
  }

  const items = String(rawOrigins)
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (items.length === 0) {
    errors.push('CORS_ORIGIN debe contener al menos un origen válido.');
    return [];
  }

  const normalized = [];
  for (const raw of items) {
    if (raw === '*' || raw.includes('*')) {
      errors.push('CORS_ORIGIN no puede contener comodines (*) cuando se utilizan cookies con credenciales.');
      continue;
    }

    try {
      const parsed = new URL(raw);
      const validProtocol = isProduction
        ? parsed.protocol === 'https:'
        : parsed.protocol === 'http:' || parsed.protocol === 'https:';

      if (!validProtocol) {
        errors.push(
          isProduction
            ? `CORS_ORIGIN en producción solo admite orígenes HTTPS: "${raw}".`
            : `CORS_ORIGIN contiene un protocolo no permitido: "${raw}".`
        );
        continue;
      }

      if (parsed.origin !== raw) {
        errors.push(`CORS_ORIGIN debe indicar únicamente el origen sin rutas ni parámetros: "${raw}".`);
        continue;
      }

      if (!normalized.includes(parsed.origin)) {
        normalized.push(parsed.origin);
      }
    } catch {
      errors.push(`CORS_ORIGIN contiene una URL inválida: "${raw}".`);
    }
  }

  return normalized;
}

function parseSessionSecret(rawSecret, isProduction, errors) {
  const secret = typeof rawSecret === 'string' ? rawSecret.trim() : '';

  if (secret.length < MIN_SESSION_SECRET_LENGTH) {
    errors.push(
      `SESSION_SECRET es obligatoria y debe tener al menos ${MIN_SESSION_SECRET_LENGTH} caracteres.`
    );
    return '';
  }

  if (isProduction) {
    for (const pattern of FORBIDDEN_PRODUCTION_SECRET_PATTERNS) {
      if (pattern.test(secret)) {
        errors.push('SESSION_SECRET en producción no puede usar valores de ejemplo o marcadores.');
        break;
      }
    }
  }

  return secret;
}

function parseSessionTtlHours(rawTtl, errors) {
  if (rawTtl === undefined || rawTtl === null || String(rawTtl).trim() === '') {
    return DEFAULT_SESSION_TTL_HOURS;
  }

  const parsed = Number(rawTtl);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_SESSION_TTL_HOURS) {
    errors.push(`SESSION_TTL_HOURS debe ser un número positivo entre 1 y ${MAX_SESSION_TTL_HOURS}.`);
    return DEFAULT_SESSION_TTL_HOURS;
  }

  return parsed;
}

function parseTrustProxy(rawTrustProxy, isProduction, errors) {
  if (rawTrustProxy === undefined || rawTrustProxy === null || String(rawTrustProxy).trim() === '') {
    return isProduction ? 1 : false;
  }

  const normalized = String(rawTrustProxy).trim().toLowerCase();
  if (normalized === 'false' || normalized === '0') {
    return false;
  }

  const hops = Number(normalized);
  if (Number.isInteger(hops) && hops >= 1 && hops <= 10) {
    return hops;
  }

  errors.push('TRUST_PROXY debe ser "false", "0" o un número entero positivo de saltos (1..10).');
  return false;
}

function parseStorageDriver(rawDriver, errors) {
  const driver =
    rawDriver === undefined || rawDriver === null || String(rawDriver).trim() === ''
      ? DEFAULT_STORAGE_DRIVER
      : String(rawDriver).trim().toLowerCase();

  if (!ALLOWED_STORAGE_DRIVERS.has(driver)) {
    errors.push(`STORAGE_DRIVER debe ser uno de: ${Array.from(ALLOWED_STORAGE_DRIVERS).join(', ')}.`);
  }

  return driver;
}

function parseStorageLocalPath(rawPath, errors) {
  const candidate =
    rawPath === undefined || rawPath === null || String(rawPath).trim() === ''
      ? DEFAULT_STORAGE_LOCAL_PATH
      : String(rawPath).trim();

  if (candidate.includes('\0')) {
    errors.push('STORAGE_LOCAL_PATH contiene caracteres inválidos.');
    return path.resolve(BACKEND_ROOT, DEFAULT_STORAGE_LOCAL_PATH);
  }

  return path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(BACKEND_ROOT, candidate);
}

function parseMaxImageSizeBytes(rawSize, errors) {
  if (rawSize === undefined || rawSize === null || String(rawSize).trim() === '') {
    return DEFAULT_MAX_IMAGE_SIZE_BYTES;
  }

  const parsed = Number(rawSize);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > DEFAULT_MAX_IMAGE_SIZE_BYTES) {
    errors.push(
      `MAX_IMAGE_SIZE_BYTES debe ser un entero positivo entre 1 y ${DEFAULT_MAX_IMAGE_SIZE_BYTES} (5 MB).`
    );
    return DEFAULT_MAX_IMAGE_SIZE_BYTES;
  }

  return parsed;
}

function parseTempUploadTtlMinutes(rawTtl, errors) {
  if (rawTtl === undefined || rawTtl === null || String(rawTtl).trim() === '') {
    return DEFAULT_TEMP_UPLOAD_TTL_MINUTES;
  }

  const parsed = Number(rawTtl);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_TEMP_UPLOAD_TTL_MINUTES) {
    errors.push(
      `TEMP_UPLOAD_TTL_MINUTES debe ser un entero positivo entre 1 y ${MAX_TEMP_UPLOAD_TTL_MINUTES}.`
    );
    return DEFAULT_TEMP_UPLOAD_TTL_MINUTES;
  }

  return parsed;
}

function isPlaceholderApiKey(value) {
  return PLACEHOLDER_API_KEY_PATTERNS.some((pattern) => pattern.test(value));
}

function parseVisionConfig(source, { isProduction, isDevelopment }, errors) {
  const rawProvider =
    source.AI_VISION_PROVIDER === undefined ||
    source.AI_VISION_PROVIDER === null ||
    String(source.AI_VISION_PROVIDER).trim() === ''
      ? DEFAULT_VISION_PROVIDER
      : String(source.AI_VISION_PROVIDER).trim().toLowerCase();

  if (!ALLOWED_VISION_PROVIDERS.has(rawProvider)) {
    errors.push(
      `AI_VISION_PROVIDER debe ser uno de: ${Array.from(ALLOWED_VISION_PROVIDERS).join(', ')}.`
    );
  }

  const rawModel =
    source.AI_VISION_MODEL === undefined ||
    source.AI_VISION_MODEL === null ||
    String(source.AI_VISION_MODEL).trim() === ''
      ? DEFAULT_VISION_MODEL
      : String(source.AI_VISION_MODEL).trim();

  if (!VISION_MODEL_REGEX.test(rawModel)) {
    errors.push(
      'AI_VISION_MODEL contiene caracteres inválidos o excede 100 caracteres (solo letras, números, ".", "_" y "-").'
    );
  }

  let timeoutMs = DEFAULT_VISION_TIMEOUT_MS;
  if (
    source.AI_VISION_TIMEOUT_MS !== undefined &&
    source.AI_VISION_TIMEOUT_MS !== null &&
    String(source.AI_VISION_TIMEOUT_MS).trim() !== ''
  ) {
    const parsedTimeout = Number(source.AI_VISION_TIMEOUT_MS);
    if (
      !Number.isInteger(parsedTimeout) ||
      parsedTimeout < MIN_VISION_TIMEOUT_MS ||
      parsedTimeout > MAX_VISION_TIMEOUT_MS
    ) {
      errors.push(
        `AI_VISION_TIMEOUT_MS debe ser un entero entre ${MIN_VISION_TIMEOUT_MS} y ${MAX_VISION_TIMEOUT_MS} ms.`
      );
    } else {
      timeoutMs = parsedTimeout;
    }
  }

  const rawKey =
    typeof source.AI_VISION_PROVIDER_API_KEY === 'string'
      ? source.AI_VISION_PROVIDER_API_KEY.trim()
      : '';

  let enabled = false;
  let apiKey = null;

  if (rawProvider === 'gemini') {
    const hasValidKey = rawKey.length > 0 && !isPlaceholderApiKey(rawKey);
    if (!hasValidKey) {
      if (isProduction) {
        errors.push(
          'AI_VISION_PROVIDER_API_KEY es obligatoria y no puede usar un marcador de ejemplo cuando AI_VISION_PROVIDER=gemini en producción.'
        );
      } else {
        enabled = false;
        apiKey = null;
        if (isDevelopment) {
          console.warn(
            '[VisionConfig] AI_VISION_PROVIDER=gemini sin una clave válida; el análisis visual permanecerá desactivado de forma segura.'
          );
        }
      }
    } else {
      enabled = true;
      apiKey = rawKey;
    }
  }

  return Object.freeze({
    provider: ALLOWED_VISION_PROVIDERS.has(rawProvider) ? rawProvider : DEFAULT_VISION_PROVIDER,
    enabled,
    apiKey,
    model: rawModel,
    timeoutMs,
  });
}

function parseExternalProductsConfig(source, { isProduction }, errors) {
  const rawProvider =
    source.EXTERNAL_PRODUCTS_PROVIDER === undefined ||
    source.EXTERNAL_PRODUCTS_PROVIDER === null ||
    String(source.EXTERNAL_PRODUCTS_PROVIDER).trim() === ''
      ? DEFAULT_EXTERNAL_PRODUCTS_PROVIDER
      : String(source.EXTERNAL_PRODUCTS_PROVIDER).trim().toLowerCase();

  if (!ALLOWED_EXTERNAL_PRODUCTS_PROVIDERS.has(rawProvider)) {
    errors.push(
      `EXTERNAL_PRODUCTS_PROVIDER debe ser uno de: ${Array.from(ALLOWED_EXTERNAL_PRODUCTS_PROVIDERS).join(', ')}.`
    );
  }

  let timeoutMs = DEFAULT_EXTERNAL_PRODUCTS_TIMEOUT_MS;
  if (
    source.EXTERNAL_PRODUCTS_TIMEOUT_MS !== undefined &&
    source.EXTERNAL_PRODUCTS_TIMEOUT_MS !== null &&
    String(source.EXTERNAL_PRODUCTS_TIMEOUT_MS).trim() !== ''
  ) {
    const parsedTimeout = Number(source.EXTERNAL_PRODUCTS_TIMEOUT_MS);
    if (
      !Number.isInteger(parsedTimeout) ||
      parsedTimeout < MIN_EXTERNAL_PRODUCTS_TIMEOUT_MS ||
      parsedTimeout > MAX_EXTERNAL_PRODUCTS_TIMEOUT_MS
    ) {
      errors.push(
        `EXTERNAL_PRODUCTS_TIMEOUT_MS debe ser un entero entre ${MIN_EXTERNAL_PRODUCTS_TIMEOUT_MS} y ${MAX_EXTERNAL_PRODUCTS_TIMEOUT_MS} ms.`
      );
    } else {
      timeoutMs = parsedTimeout;
    }
  }

  let maxDownloadBytes = DEFAULT_EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES;
  if (
    source.EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES !== undefined &&
    source.EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES !== null &&
    String(source.EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES).trim() !== ''
  ) {
    const parsedMaxBytes = Number(source.EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES);
    if (
      !Number.isInteger(parsedMaxBytes) ||
      parsedMaxBytes <= 0 ||
      parsedMaxBytes > DEFAULT_EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES
    ) {
      errors.push(
        `EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES debe ser un entero positivo entre 1 y ${DEFAULT_EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES} (5 MB).`
      );
    } else {
      maxDownloadBytes = parsedMaxBytes;
    }
  }

  let maxRedirects = DEFAULT_EXTERNAL_PRODUCTS_MAX_REDIRECTS;
  if (
    source.EXTERNAL_PRODUCTS_MAX_REDIRECTS !== undefined &&
    source.EXTERNAL_PRODUCTS_MAX_REDIRECTS !== null &&
    String(source.EXTERNAL_PRODUCTS_MAX_REDIRECTS).trim() !== ''
  ) {
    const parsedRedirects = Number(source.EXTERNAL_PRODUCTS_MAX_REDIRECTS);
    if (
      !Number.isInteger(parsedRedirects) ||
      parsedRedirects < 0 ||
      parsedRedirects > MAX_EXTERNAL_PRODUCTS_REDIRECTS
    ) {
      errors.push(
        `EXTERNAL_PRODUCTS_MAX_REDIRECTS debe ser un entero entre 0 y ${MAX_EXTERNAL_PRODUCTS_REDIRECTS}.`
      );
    } else {
      maxRedirects = parsedRedirects;
    }
  }

  let apiBaseUrl = null;
  const rawBaseUrl =
    typeof source.EXTERNAL_PRODUCTS_API_BASE_URL === 'string'
      ? source.EXTERNAL_PRODUCTS_API_BASE_URL.trim()
      : '';
  if (rawBaseUrl.length > 0) {
    try {
      const validated = validateExternalUrl(rawBaseUrl);
      apiBaseUrl = validated.url.href;
    } catch {
      errors.push(
        'EXTERNAL_PRODUCTS_API_BASE_URL debe ser una URL HTTPS pública válida en puerto 443 sin credenciales ni destinos locales.'
      );
    }
  }

  const rawApiKey =
    typeof source.EXTERNAL_PRODUCTS_API_KEY === 'string'
      ? source.EXTERNAL_PRODUCTS_API_KEY.trim()
      : '';
  let apiKey = null;
  if (rawApiKey.length > 0) {
    if (isProduction && isPlaceholderApiKey(rawApiKey)) {
      errors.push(
        'EXTERNAL_PRODUCTS_API_KEY en producción no puede usar un marcador de ejemplo.'
      );
    } else if (!isPlaceholderApiKey(rawApiKey)) {
      apiKey = rawApiKey;
    }
  }

  const resolvedProvider = ALLOWED_EXTERNAL_PRODUCTS_PROVIDERS.has(rawProvider)
    ? rawProvider
    : DEFAULT_EXTERNAL_PRODUCTS_PROVIDER;

  return Object.freeze({
    provider: resolvedProvider,
    enabled: resolvedProvider !== 'disabled',
    timeoutMs,
    maxDownloadBytes,
    maxRedirects,
    apiBaseUrl,
    apiKey,
  });
}

function loadEnv(source = process.env) {
  const errors = [];

  const port = parsePort(source.PORT);
  if (port === null) {
    errors.push('PORT debe ser un número entero válido entre 1 y 65535.');
  }

  const nodeEnv = (source.NODE_ENV || '').trim();
  if (!ALLOWED_NODE_ENVS.has(nodeEnv)) {
    errors.push('NODE_ENV debe ser uno de: development, test, production.');
  }

  const isProduction = nodeEnv === 'production';
  const isTest = nodeEnv === 'test';
  const isDevelopment = nodeEnv === 'development';

  const databaseUrl = (source.DATABASE_URL || '').trim();
  if (!isValidPostgresUrl(databaseUrl)) {
    errors.push('DATABASE_URL es obligatoria y debe ser una URL válida de PostgreSQL (postgresql://...).');
  }

  const corsOrigins = parseCorsOrigins(source.CORS_ORIGIN, isProduction, errors);
  const sessionSecret = parseSessionSecret(source.SESSION_SECRET, isProduction, errors);
  const sessionTtlHours = parseSessionTtlHours(source.SESSION_TTL_HOURS, errors);
  const trustProxy = parseTrustProxy(source.TRUST_PROXY, isProduction, errors);

  const sessionCookieName = (source.SESSION_COOKIE_NAME || DEFAULT_SESSION_COOKIE_NAME).trim();
  if (!/^[A-Za-z0-9._-]+$/.test(sessionCookieName)) {
    errors.push('SESSION_COOKIE_NAME contiene caracteres inválidos.');
  }

  const storageDriver = parseStorageDriver(source.STORAGE_DRIVER, errors);
  const storageLocalPath = parseStorageLocalPath(source.STORAGE_LOCAL_PATH, errors);
  const maxImageSizeBytes = parseMaxImageSizeBytes(source.MAX_IMAGE_SIZE_BYTES, errors);
  const tempUploadTtlMinutes = parseTempUploadTtlMinutes(source.TEMP_UPLOAD_TTL_MINUTES, errors);
  const vision = parseVisionConfig(source, { isProduction, isDevelopment }, errors);
  const externalProducts = parseExternalProductsConfig(source, { isProduction }, errors);

  if (errors.length > 0) {
    throw new Error(`Error en la configuración de variables de entorno:\n- ${errors.join('\n- ')}`);
  }

  return Object.freeze({
    port,
    nodeEnv,
    isProduction,
    isTest,
    isDevelopment,
    databaseUrl,
    corsOrigins: Object.freeze(corsOrigins),
    sessionSecret,
    sessionTtlHours,
    sessionCookieName,
    trustProxy,
    storageDriver,
    storageLocalPath,
    maxImageSizeBytes,
    tempUploadTtlMinutes,
    vision,
    externalProducts,
  });
}

const env = loadEnv();

module.exports = Object.freeze({
  ...env,
  loadEnv,
});
