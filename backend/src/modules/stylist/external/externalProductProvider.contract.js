'use strict';

/**
 * Contrato común para proveedores de productos externos (Etapa 10.2).
 *
 * Permite consultar sugerencias externas sin acoplar M4 ni M6 a ningún proveedor concreto
 * y garantizando que jamás se envíen datos personales de la usuaria (ni imágenes privadas,
 * nombres, correos ni perfil) a proveedores externos.
 */

const AppError = require('../../../shared/errors/AppError');
const {
  OUTFIT_ROLE_VALUES,
  COLOR_VALUES,
  STYLE_VALUES,
  SEASON_VALUES,
  OCCASION_VALUES,
} = require('../../../shared/catalogs/fashion.catalogs');
const { validateExternalUrl } = require('../../../shared/security/ssrfGuard');

const OUTFIT_ROLE_SET = new Set(OUTFIT_ROLE_VALUES);
const COLOR_SET = new Set(COLOR_VALUES);
const STYLE_SET = new Set(STYLE_VALUES);
const SEASON_SET = new Set(SEASON_VALUES);
const OCCASION_SET = new Set(OCCASION_VALUES);

const EXTERNAL_PRODUCT_PROVIDER_IDS = Object.freeze(['disabled', 'local_catalog']);
const EXTERNAL_PRODUCT_AVAILABILITY_VALUES = Object.freeze([
  'available',
  'unavailable',
  'unknown',
]);
const AVAILABILITY_SET = new Set(EXTERNAL_PRODUCT_AVAILABILITY_VALUES);

const DEFAULT_SEARCH_LIMIT = 5;
const MIN_SEARCH_LIMIT = 1;
const MAX_SEARCH_LIMIT = 20;
const MAX_TEXT_FILTER_LENGTH = 60;

const ALLOWED_SEARCH_CONTEXT_KEYS = new Set([
  'outfitRole',
  'compatibleColors',
  'avoidColors',
  'associatedStyles',
  'occasion',
  'seasons',
  'material',
  'pattern',
  'limit',
]);

const FORBIDDEN_PERSONAL_DATA_KEYS = new Set([
  'userid',
  'usuarioid',
  'email',
  'correo',
  'name',
  'username',
  'lastname',
  'fullname',
  'profile',
  'userprofile',
  'imagebuffer',
  'garmentimage',
  'photo',
  'avatar',
  'bodymeasurements',
  'sessionid',
  'ipaddress',
]);

const EXTERNAL_PRODUCT_ERROR_CODES = Object.freeze({
  PROVIDER_DISABLED: 'EXTERNAL_PROVIDER_DISABLED',
  INVALID_QUERY: 'EXTERNAL_PRODUCT_INVALID_QUERY',
  PROVIDER_UNAVAILABLE: 'EXTERNAL_PROVIDER_UNAVAILABLE',
  TIMEOUT: 'EXTERNAL_PROVIDER_TIMEOUT',
  INVALID_RESPONSE: 'EXTERNAL_PROVIDER_INVALID_RESPONSE',
  UNSUPPORTED_PROVIDER: 'UNSUPPORTED_EXTERNAL_PROVIDER',
});

class ExternalProductProviderError extends Error {
  constructor(code, message, { provider = null, details = undefined } = {}) {
    super(message);
    this.name = 'ExternalProductProviderError';
    this.code = code;
    this.provider = provider;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }

  toSafeAppError() {
    switch (this.code) {
      case EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY:
        return AppError.validationError(
          Array.isArray(this.details) ? this.details : [],
          'Los criterios de búsqueda de productos externos no son válidos.'
        );
      case EXTERNAL_PRODUCT_ERROR_CODES.PROVIDER_DISABLED:
      case EXTERNAL_PRODUCT_ERROR_CODES.PROVIDER_UNAVAILABLE:
      case EXTERNAL_PRODUCT_ERROR_CODES.TIMEOUT:
      case EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE:
      case EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER:
      default:
        return AppError.externalProviderUnavailable(
          'Las sugerencias de productos externos no se encuentran disponibles en este momento.'
        );
    }
  }
}

function normalizeStringArrayFromCatalog(rawValue, allowedSet, fieldName) {
  if (rawValue === undefined || rawValue === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(rawValue)) {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
      `El campo ${fieldName} debe ser un arreglo.`,
      { details: [{ field: fieldName, message: `${fieldName} debe ser una lista válida.` }] }
    );
  }

  const normalized = [];
  const seen = new Set();

  for (const item of rawValue) {
    if (typeof item !== 'string') {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        `El campo ${fieldName} contiene valores no textuales.`,
        { details: [{ field: fieldName, message: `Valor inválido en ${fieldName}.` }] }
      );
    }
    const clean = item.trim().toLowerCase();
    if (!allowedSet.has(clean)) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        `El campo ${fieldName} contiene un valor fuera de catálogo: "${clean}".`,
        { details: [{ field: fieldName, message: `Valor no permitido en ${fieldName}.` }] }
      );
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
  }

  return Object.freeze(normalized);
}

function normalizeOptionalShortString(rawValue, fieldName) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return null;
  }
  if (typeof rawValue !== 'string') {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
      `El campo ${fieldName} debe ser texto.`,
      { details: [{ field: fieldName, message: `${fieldName} debe ser texto.` }] }
    );
  }
  const trimmed = rawValue.trim().toLowerCase();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_TEXT_FILTER_LENGTH) {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
      `El campo ${fieldName} supera el máximo de ${MAX_TEXT_FILTER_LENGTH} caracteres.`,
      { details: [{ field: fieldName, message: `${fieldName} es demasiado largo.` }] }
    );
  }
  return trimmed;
}

/**
 * Valida y normaliza el contexto genérico de estilismo enviado a un proveedor externo.
 * Rechaza cualquier campo personal de usuaria o clave fuera del contrato permitido.
 */
function validateSearchContext(rawQuery = {}) {
  if (rawQuery === null || typeof rawQuery !== 'object' || Array.isArray(rawQuery)) {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
      'El contexto de búsqueda debe ser un objeto.'
    );
  }

  for (const key of Object.keys(rawQuery)) {
    const lowerKey = key.toLowerCase();
    if (FORBIDDEN_PERSONAL_DATA_KEYS.has(lowerKey)) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        `No está permitido enviar datos personales o privados (${key}) a proveedores externos.`,
        { details: [{ field: key, message: 'Campo privado prohibido en búsquedas externas.' }] }
      );
    }
    if (!ALLOWED_SEARCH_CONTEXT_KEYS.has(key)) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        `Campo de contexto no permitido en búsqueda externa: "${key}".`,
        { details: [{ field: key, message: 'Campo no soportado en el contrato de búsqueda.' }] }
      );
    }
  }

  let outfitRole = null;
  if (rawQuery.outfitRole !== undefined && rawQuery.outfitRole !== null && rawQuery.outfitRole !== '') {
    if (typeof rawQuery.outfitRole !== 'string') {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        'outfitRole debe ser una cadena de texto válida.'
      );
    }
    const cleanRole = rawQuery.outfitRole.trim().toLowerCase();
    if (!OUTFIT_ROLE_SET.has(cleanRole)) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        `outfitRole no pertenece al catálogo oficial: "${cleanRole}".`
      );
    }
    outfitRole = cleanRole;
  }

  const compatibleColors = normalizeStringArrayFromCatalog(
    rawQuery.compatibleColors,
    COLOR_SET,
    'compatibleColors'
  );
  const avoidColors = normalizeStringArrayFromCatalog(
    rawQuery.avoidColors,
    COLOR_SET,
    'avoidColors'
  );
  const associatedStyles = normalizeStringArrayFromCatalog(
    rawQuery.associatedStyles,
    STYLE_SET,
    'associatedStyles'
  );
  const seasons = normalizeStringArrayFromCatalog(rawQuery.seasons, SEASON_SET, 'seasons');

  let occasion = null;
  if (rawQuery.occasion !== undefined && rawQuery.occasion !== null && rawQuery.occasion !== '') {
    if (typeof rawQuery.occasion !== 'string') {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        'occasion debe ser una cadena de texto válida.'
      );
    }
    const cleanOccasion = rawQuery.occasion.trim().toLowerCase();
    if (!OCCASION_SET.has(cleanOccasion)) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        `occasion no pertenece al catálogo oficial: "${cleanOccasion}".`
      );
    }
    occasion = cleanOccasion;
  }

  const material = normalizeOptionalShortString(rawQuery.material, 'material');
  const pattern = normalizeOptionalShortString(rawQuery.pattern, 'pattern');

  let limit = DEFAULT_SEARCH_LIMIT;
  if (rawQuery.limit !== undefined && rawQuery.limit !== null) {
    if (
      typeof rawQuery.limit !== 'number' ||
      !Number.isInteger(rawQuery.limit) ||
      rawQuery.limit < MIN_SEARCH_LIMIT ||
      rawQuery.limit > MAX_SEARCH_LIMIT
    ) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        `limit debe ser un número entero entre ${MIN_SEARCH_LIMIT} y ${MAX_SEARCH_LIMIT}.`
      );
    }
    limit = rawQuery.limit;
  }

  return Object.freeze({
    outfitRole,
    compatibleColors,
    avoidColors,
    associatedStyles,
    occasion,
    seasons,
    material,
    pattern,
    limit,
  });
}

function normalizeOptionalUrl(rawUrl, fieldName, provider) {
  if (rawUrl === undefined || rawUrl === null || rawUrl === '') {
    return null;
  }
  if (typeof rawUrl !== 'string') {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
      `El campo ${fieldName} devuelto por el proveedor debe ser una URL válida o null.`,
      { provider }
    );
  }
  try {
    const validated = validateExternalUrl(rawUrl);
    return validated.url.href;
  } catch {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
      `El campo ${fieldName} devuelto por el proveedor no cumple la política HTTPS/SSRF.`,
      { provider }
    );
  }
}

/**
 * Normaliza un producto externo a la estructura común definida por ClawSET.
 * Garantiza tipos, catálogos válidos, permiso de imagen booleano explícito y URLs seguras.
 */
function normalizeExternalProduct(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
      'Cada producto externo debe ser un objeto válido.'
    );
  }

  const provider =
    typeof raw.provider === 'string' && raw.provider.trim().length > 0
      ? raw.provider.trim().toLowerCase()
      : null;
  if (!provider) {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
      'El producto externo debe incluir el identificador de proveedor.'
    );
  }

  const id = typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : null;
  const providerProductId =
    typeof raw.providerProductId === 'string' && raw.providerProductId.trim().length > 0
      ? raw.providerProductId.trim()
      : null;
  const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim() : null;

  if (!id || !providerProductId || !name) {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
      'El producto externo debe incluir id, providerProductId y name.',
      { provider }
    );
  }

  const outfitRole =
    typeof raw.outfitRole === 'string' ? raw.outfitRole.trim().toLowerCase() : '';
  if (!OUTFIT_ROLE_SET.has(outfitRole)) {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
      `El producto externo tiene un outfitRole inválido: "${outfitRole}".`,
      { provider }
    );
  }

  let mainColor = null;
  if (raw.mainColor !== undefined && raw.mainColor !== null && raw.mainColor !== '') {
    const cleanColor = String(raw.mainColor).trim().toLowerCase();
    if (!COLOR_SET.has(cleanColor)) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
        `El producto externo tiene un mainColor inválido: "${cleanColor}".`,
        { provider }
      );
    }
    mainColor = cleanColor;
  }

  const associatedStyles = Array.isArray(raw.associatedStyles)
    ? Object.freeze(
        Array.from(
          new Set(
            raw.associatedStyles
              .filter((s) => typeof s === 'string')
              .map((s) => s.trim().toLowerCase())
              .filter((s) => STYLE_SET.has(s))
          )
        )
      )
    : Object.freeze([]);

  const seasons = Array.isArray(raw.seasons)
    ? Object.freeze(
        Array.from(
          new Set(
            raw.seasons
              .filter((s) => typeof s === 'string')
              .map((s) => s.trim().toLowerCase())
              .filter((s) => SEASON_SET.has(s))
          )
        )
      )
    : Object.freeze([]);

  const brand =
    typeof raw.brand === 'string' && raw.brand.trim().length > 0 ? raw.brand.trim() : null;
  const store =
    typeof raw.store === 'string' && raw.store.trim().length > 0 ? raw.store.trim() : null;
  const material =
    typeof raw.material === 'string' && raw.material.trim().length > 0
      ? raw.material.trim().toLowerCase()
      : null;
  const pattern =
    typeof raw.pattern === 'string' && raw.pattern.trim().length > 0
      ? raw.pattern.trim().toLowerCase()
      : null;

  let priceAtRecommendation = null;
  if (raw.priceAtRecommendation !== undefined && raw.priceAtRecommendation !== null) {
    if (
      typeof raw.priceAtRecommendation !== 'number' ||
      !Number.isFinite(raw.priceAtRecommendation) ||
      raw.priceAtRecommendation < 0
    ) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
        'priceAtRecommendation debe ser un número no negativo o null.',
        { provider }
      );
    }
    priceAtRecommendation = Math.round(raw.priceAtRecommendation * 100) / 100;
  }

  let currency = null;
  if (priceAtRecommendation !== null) {
    if (typeof raw.currency !== 'string' || !/^[A-Z]{3}$/.test(raw.currency.trim().toUpperCase())) {
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE,
        'currency debe ser un código ISO-4217 de 3 letras cuando existe priceAtRecommendation.',
        { provider }
      );
    }
    currency = raw.currency.trim().toUpperCase();
  }

  const originalUrl = normalizeOptionalUrl(raw.originalUrl, 'originalUrl', provider);
  const imageUrl = normalizeOptionalUrl(raw.imageUrl, 'imageUrl', provider);
  const imagePermission = raw.imagePermission === true;

  const rawAvailability =
    typeof raw.availability === 'string' ? raw.availability.trim().toLowerCase() : 'unknown';
  const availability = AVAILABILITY_SET.has(rawAvailability) ? rawAvailability : 'unknown';

  const isDemo = raw.isDemo === true;

  return Object.freeze({
    id,
    name,
    brand,
    outfitRole,
    mainColor,
    associatedStyles,
    seasons,
    material,
    pattern,
    priceAtRecommendation,
    currency,
    store,
    originalUrl,
    imageUrl,
    imagePermission,
    availability,
    provider,
    providerProductId,
    isDemo,
  });
}

function buildProviderSearchResult({
  ok,
  provider,
  enabled,
  products = [],
  errorCode = null,
  errorMessage = null,
  metadata = {},
}) {
  return Object.freeze({
    ok: Boolean(ok),
    provider,
    enabled: Boolean(enabled),
    errorCode: errorCode || null,
    errorMessage: errorMessage || null,
    products: Object.freeze([...products]),
    metadata: Object.freeze({
      provider,
      enabled: Boolean(enabled),
      isDemoCatalog: Boolean(metadata.isDemoCatalog),
      supportsLiveAvailability: Boolean(metadata.supportsLiveAvailability),
      totalMatched: Number.isInteger(metadata.totalMatched) ? metadata.totalMatched : products.length,
      returnedCount: products.length,
    }),
  });
}

function assertValidExternalProductProvider(provider) {
  if (!provider || typeof provider !== 'object') {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER,
      'El adaptador de productos externos no implementa un objeto válido.'
    );
  }
  if (typeof provider.id !== 'string' || provider.id.trim().length === 0) {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER,
      'El adaptador de productos externos debe definir un identificador `id`.'
    );
  }
  if (typeof provider.isEnabled !== 'function') {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER,
      `El adaptador "${provider.id}" debe implementar isEnabled().`
    );
  }
  if (typeof provider.getMetadata !== 'function') {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER,
      `El adaptador "${provider.id}" debe implementar getMetadata().`
    );
  }
  if (typeof provider.searchProducts !== 'function') {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER,
      `El adaptador "${provider.id}" debe implementar searchProducts(context, options).`
    );
  }
  return provider;
}

module.exports = {
  EXTERNAL_PRODUCT_PROVIDER_IDS,
  EXTERNAL_PRODUCT_AVAILABILITY_VALUES,
  EXTERNAL_PRODUCT_ERROR_CODES,
  DEFAULT_SEARCH_LIMIT,
  MIN_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  ExternalProductProviderError,
  validateSearchContext,
  normalizeExternalProduct,
  buildProviderSearchResult,
  assertValidExternalProductProvider,
};
