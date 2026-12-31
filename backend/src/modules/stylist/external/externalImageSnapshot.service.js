'use strict';

/**
 * Servicio separado para descarga segura y procesamiento de imágenes snapshot
 * de productos externos (Etapa 10.2).
 *
 * Reutiliza estrictamente:
 * - `ssrfGuard.safeFetchExternalResource` (HTTPS 443, DNS pinning, máx. 2 redirecciones,
 *   timeout y límite real de 5 MB en streaming).
 * - `imageProcessor.js` (rechazo de SVG, detección por magic bytes, Sharp sin EXIF/GPS).
 * - `storage.service.js` (procesamiento + almacenamiento privado bajo clave opaca UUID).
 *
 * No inserta registros en `archivos_subidos` ni modifica `outfit_elementos`.
 * Devuelve un descriptor listo para que M6 lo persista dentro de su transacción en fases futuras.
 */

const env = require('../../../config/env');
const AppError = require('../../../shared/errors/AppError');
const { createStorageService } = require('../../../shared/storage/storage.service');
const {
  looksLikeSvg,
  detectImageMimeFromMagicBytes,
} = require('../../../shared/storage/imageProcessor');
const {
  SSRF_ERROR_CODES,
  SsrfGuardError,
  validateExternalUrl,
  safeFetchExternalResource,
} = require('../../../shared/security/ssrfGuard');

const SNAPSHOT_RESULT_REASONS = Object.freeze({
  NO_IMAGE_PERMISSION: 'NO_IMAGE_PERMISSION',
  NO_IMAGE_URL: 'NO_IMAGE_URL',
  INVALID_URL: 'INVALID_URL',
  SSRF_BLOCKED: 'SSRF_BLOCKED',
  TIMEOUT: 'TIMEOUT',
  ABORTED: 'ABORTED',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  SVG_REJECTED: 'SVG_REJECTED',
  INVALID_IMAGE_MIME: 'INVALID_IMAGE_MIME',
  DOWNLOAD_FAILED: 'DOWNLOAD_FAILED',
  STORAGE_ERROR: 'STORAGE_ERROR',
});

function mapErrorToSafeReason(err) {
  if (err instanceof SsrfGuardError) {
    switch (err.code) {
      case SSRF_ERROR_CODES.INVALID_URL:
        return SNAPSHOT_RESULT_REASONS.INVALID_URL;
      case SSRF_ERROR_CODES.SSRF_BLOCKED:
      case SSRF_ERROR_CODES.TOO_MANY_REDIRECTS:
      case SSRF_ERROR_CODES.REDIRECT_LOOP:
        return SNAPSHOT_RESULT_REASONS.SSRF_BLOCKED;
      case SSRF_ERROR_CODES.TIMEOUT:
        return SNAPSHOT_RESULT_REASONS.TIMEOUT;
      case SSRF_ERROR_CODES.ABORTED:
        return SNAPSHOT_RESULT_REASONS.ABORTED;
      case SSRF_ERROR_CODES.SIZE_EXCEEDED:
        return SNAPSHOT_RESULT_REASONS.FILE_TOO_LARGE;
      case SSRF_ERROR_CODES.DNS_LOOKUP_FAILED:
      case SSRF_ERROR_CODES.HTTP_STATUS_ERROR:
      case SSRF_ERROR_CODES.CONNECTION_ERROR:
      default:
        return SNAPSHOT_RESULT_REASONS.DOWNLOAD_FAILED;
    }
  }

  if (err instanceof AppError) {
    if (err.code === 'FILE_TOO_LARGE') {
      return SNAPSHOT_RESULT_REASONS.FILE_TOO_LARGE;
    }
    if (err.code === 'UNSUPPORTED_MEDIA_TYPE') {
      return SNAPSHOT_RESULT_REASONS.INVALID_IMAGE_MIME;
    }
    return SNAPSHOT_RESULT_REASONS.STORAGE_ERROR;
  }

  return SNAPSHOT_RESULT_REASONS.STORAGE_ERROR;
}

function defaultSafeWarn(entry) {
  // Registro seguro: únicamente metadatos no sensibles (sin URLs, IPs, credenciales ni trazas)
  console.warn(
    `[ExternalImageSnapshot] Omitiendo snapshot (${entry.reason}) para proveedor=${entry.provider} producto=${entry.productId}`
  );
}

function createExternalImageSnapshotService(options = {}) {
  const externalConfig = options.externalProductsConfig || env.externalProducts;
  const storageService = options.storageService || createStorageService();
  const fetcher = options.safeFetchExternalResource || safeFetchExternalResource;
  const logger = typeof options.logger === 'function' ? options.logger : defaultSafeWarn;

  const defaultTimeoutMs = externalConfig.timeoutMs;
  const defaultMaxBytes = Math.min(externalConfig.maxDownloadBytes, env.maxImageSizeBytes);
  const defaultMaxRedirects = externalConfig.maxRedirects;

  function logSafeFailure(product, reason) {
    try {
      logger({
        provider: product && typeof product.provider === 'string' ? product.provider : 'unknown',
        productId: product && typeof product.id === 'string' ? product.id : 'unknown',
        reason,
      });
    } catch {
      // Un fallo en el logger jamás debe interrumpir el flujo principal
    }
  }

  /**
   * Obtiene, valida, procesa (sin EXIF/GPS, máx. 1600 px) y guarda localmente una imagen snapshot
   * SOLO si el producto declara explícitamente `imagePermission === true` y tiene URL válida.
   *
   * Ante cualquier rechazo de seguridad, timeout, tamaño, MIME o fallo de almacenamiento,
   * devuelve `{ stored: false, reason, snapshot: null, product }` sin interrumpir la búsqueda
   * y sin habilitar hotlinking.
   */
  async function fetchAndStoreProductSnapshot(product, callOptions = {}) {
    if (!product || typeof product !== 'object') {
      return Object.freeze({
        stored: false,
        reason: SNAPSHOT_RESULT_REASONS.NO_IMAGE_URL,
        snapshot: null,
        product: product || null,
      });
    }

    // Condición 1: permiso explícito del proveedor
    if (product.imagePermission !== true) {
      return Object.freeze({
        stored: false,
        reason: SNAPSHOT_RESULT_REASONS.NO_IMAGE_PERMISSION,
        snapshot: null,
        product,
      });
    }

    // Condición 2: URL presente
    if (typeof product.imageUrl !== 'string' || product.imageUrl.trim().length === 0) {
      return Object.freeze({
        stored: false,
        reason: SNAPSHOT_RESULT_REASONS.NO_IMAGE_URL,
        snapshot: null,
        product,
      });
    }

    // Condición 3: validación sintáctica SSRF previa (HTTPS 443, sin credenciales, sin hosts locales)
    let validated;
    try {
      validated = validateExternalUrl(product.imageUrl);
    } catch (err) {
      const reason = mapErrorToSafeReason(err);
      logSafeFailure(product, reason);
      return Object.freeze({
        stored: false,
        reason,
        snapshot: null,
        product,
      });
    }

    const timeoutMs =
      Number.isInteger(callOptions.timeoutMs) && callOptions.timeoutMs > 0
        ? callOptions.timeoutMs
        : defaultTimeoutMs;
    const maxBytes =
      Number.isInteger(callOptions.maxBytes) &&
      callOptions.maxBytes > 0 &&
      callOptions.maxBytes <= defaultMaxBytes
        ? callOptions.maxBytes
        : defaultMaxBytes;
    const maxRedirects =
      Number.isInteger(callOptions.maxRedirects) &&
      callOptions.maxRedirects >= 0 &&
      callOptions.maxRedirects <= defaultMaxRedirects
        ? callOptions.maxRedirects
        : defaultMaxRedirects;

    // Condición 4: descarga segura con DNS pinning, redirecciones manuales, timeout y límite <= 5 MB
    let download;
    try {
      download = await fetcher(validated.url.href, {
        method: 'GET',
        headers: {
          Accept: 'image/jpeg, image/png, image/webp',
        },
        timeoutMs,
        maxBytes,
        maxRedirects,
        signal: callOptions.signal,
        dnsLookup: callOptions.dnsLookup,
        requestFn: callOptions.requestFn,
      });
    } catch (err) {
      const reason = mapErrorToSafeReason(err);
      logSafeFailure(product, reason);
      return Object.freeze({
        stored: false,
        reason,
        snapshot: null,
        product,
      });
    }

    const rawBuffer = download && download.body;
    if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
      logSafeFailure(product, SNAPSHOT_RESULT_REASONS.DOWNLOAD_FAILED);
      return Object.freeze({
        stored: false,
        reason: SNAPSHOT_RESULT_REASONS.DOWNLOAD_FAILED,
        snapshot: null,
        product,
      });
    }

    if (rawBuffer.length > maxBytes) {
      logSafeFailure(product, SNAPSHOT_RESULT_REASONS.FILE_TOO_LARGE);
      return Object.freeze({
        stored: false,
        reason: SNAPSHOT_RESULT_REASONS.FILE_TOO_LARGE,
        snapshot: null,
        product,
      });
    }

    // Condición 5a: rechazo explícito de SVG y validación de MIME real por magic bytes
    // (nunca se confía en la extensión de la URL ni en la cabecera HTTP Content-Type)
    if (looksLikeSvg(rawBuffer)) {
      logSafeFailure(product, SNAPSHOT_RESULT_REASONS.SVG_REJECTED);
      return Object.freeze({
        stored: false,
        reason: SNAPSHOT_RESULT_REASONS.SVG_REJECTED,
        snapshot: null,
        product,
      });
    }

    const realMime = detectImageMimeFromMagicBytes(rawBuffer);
    if (!realMime) {
      logSafeFailure(product, SNAPSHOT_RESULT_REASONS.INVALID_IMAGE_MIME);
      return Object.freeze({
        stored: false,
        reason: SNAPSHOT_RESULT_REASONS.INVALID_IMAGE_MIME,
        snapshot: null,
        product,
      });
    }

    // Condición 5b: procesamiento completo con Sharp (límite de píxeles, redimensionado <= 1600 px,
    // eliminación de EXIF/GPS) y almacenamiento privado bajo clave opaca UUID
    let saved;
    try {
      saved = await storageService.processAndSaveImage(rawBuffer);
    } catch (err) {
      const reason = mapErrorToSafeReason(err);
      logSafeFailure(product, reason);
      return Object.freeze({
        stored: false,
        reason,
        snapshot: null,
        product,
      });
    }

    return Object.freeze({
      stored: true,
      reason: null,
      snapshot: Object.freeze({
        storageKey: saved.storageKey,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        purpose: 'external_snapshot',
        sourceProvider: product.provider || null,
        providerProductId: product.providerProductId || null,
      }),
      product,
    });
  }

  /**
   * Procesa en lote un conjunto de productos normalizados sin que un fallo individual
   * de descarga o procesamiento aborte el resto de los resultados.
   */
  async function fetchSnapshotsForProducts(products = [], callOptions = {}) {
    if (!Array.isArray(products)) {
      return Object.freeze([]);
    }
    const results = [];
    for (const product of products) {
      const outcome = await fetchAndStoreProductSnapshot(product, callOptions);
      results.push(outcome);
    }
    return Object.freeze(results);
  }

  /**
   * Auxiliar seguro para que futuras transacciones de M6 limpien archivos huérfanos
   * si falla el registro en `archivos_subidos`.
   */
  async function deleteOrphanSnapshot(storageKey) {
    if (typeof storageKey !== 'string' || storageKey.trim().length === 0) {
      return false;
    }
    try {
      await storageService.delete(storageKey);
      return true;
    } catch {
      return false;
    }
  }

  return Object.freeze({
    fetchAndStoreProductSnapshot,
    fetchSnapshotsForProducts,
    deleteOrphanSnapshot,
  });
}

module.exports = {
  SNAPSHOT_RESULT_REASONS,
  createExternalImageSnapshotService,
};
