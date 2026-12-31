'use strict';

/**
 * Normalización de elementos externos (`external_suggestion`) y preparación
 * de imágenes snapshot fuera de transacción SQL para M6 (Etapa 10.3).
 *
 * Reutiliza estrictamente:
 * - `normalizeExternalProduct` del contrato común de proveedores (`stylist/external`).
 * - `externalImageSnapshotService` (`fetchAndStoreProductSnapshot` y `deleteOrphanSnapshot`).
 *
 * Garantías:
 * - Rechaza estructuras externas inválidas antes de abrir transacciones o descargar imágenes.
 * - Nunca persiste `imageUrl` externa ni `storageKey` dentro de `datos_snapshot` (cero hotlinking).
 * - Registra únicamente claves de archivos creados en la operación actual para rollback seguro
 *   sin eliminar jamás snapshots reutilizados por versiones anteriores.
 */

const AppError = require('../../shared/errors/AppError');
const {
  normalizeExternalProduct,
  ExternalProductProviderError,
} = require('../stylist/external/externalProductProvider.contract');

const ALLOWED_SNAPSHOT_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_SNAPSHOT_BYTES = 5242880;
const SAFE_STORAGE_KEY_REGEX = /^[A-Za-z0-9._-]{1,120}$/;

function normalizeOptionalIsoTimestamp(rawValue, fallbackWhenKnown) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return fallbackWhenKnown ? new Date().toISOString() : null;
  }
  const date = rawValue instanceof Date ? rawValue : new Date(rawValue);
  if (Number.isNaN(date.getTime())) {
    throw AppError.domainValidationError(
      [{ field: 'availabilityCheckedAt', message: 'La fecha de verificación de disponibilidad no es válida.' }],
      'La fecha de verificación de disponibilidad no es válida.'
    );
  }
  return date.toISOString();
}

function validateSnapshotDescriptor(rawSnapshot) {
  if (rawSnapshot === undefined || rawSnapshot === null) {
    return null;
  }
  if (typeof rawSnapshot !== 'object' || Array.isArray(rawSnapshot)) {
    throw AppError.domainValidationError(
      [{ field: 'snapshot', message: 'El descriptor de imagen snapshot debe ser un objeto válido.' }],
      'El descriptor de imagen snapshot no es válido.'
    );
  }

  const storageKey =
    typeof rawSnapshot.storageKey === 'string' ? rawSnapshot.storageKey.trim() : '';
  if (
    !storageKey ||
    storageKey.includes('..') ||
    storageKey.includes('/') ||
    storageKey.includes('\\') ||
    !SAFE_STORAGE_KEY_REGEX.test(storageKey)
  ) {
    throw AppError.domainValidationError(
      [{ field: 'snapshot.storageKey', message: 'La clave de almacenamiento del snapshot no es válida.' }],
      'El descriptor de imagen snapshot no es válido.'
    );
  }

  const mimeType = typeof rawSnapshot.mimeType === 'string' ? rawSnapshot.mimeType.trim() : '';
  if (!ALLOWED_SNAPSHOT_MIME_TYPES.has(mimeType)) {
    throw AppError.domainValidationError(
      [{ field: 'snapshot.mimeType', message: 'El tipo MIME del snapshot no está permitido.' }],
      'El descriptor de imagen snapshot no es válido.'
    );
  }

  const sizeBytes = rawSnapshot.sizeBytes;
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_SNAPSHOT_BYTES) {
    throw AppError.domainValidationError(
      [{ field: 'snapshot.sizeBytes', message: 'El tamaño del snapshot debe estar entre 1 byte y 5 MB.' }],
      'El descriptor de imagen snapshot no es válido.'
    );
  }

  return Object.freeze({
    storageKey,
    mimeType,
    sizeBytes,
    purpose: 'external_snapshot',
  });
}

/**
 * Valida un elemento `external_suggestion` contra el contrato común de productos externos
 * y construye el objeto inmutable `datosSnapshot` listo para persistirse en `outfit_elementos`.
 */
function normalizeExternalElementSpec(rawElement) {
  if (!rawElement || typeof rawElement !== 'object' || Array.isArray(rawElement)) {
    throw AppError.domainValidationError(
      [{ field: 'elements', message: 'El elemento externo debe ser un objeto válido.' }],
      'La estructura del elemento externo no es válida.'
    );
  }

  if (rawElement.garmentId !== undefined && rawElement.garmentId !== null) {
    throw AppError.domainValidationError(
      [
        {
          field: 'elements',
          message: 'Un elemento external_suggestion no puede referenciar una prenda del armario (garmentId).',
        },
      ],
      'Un producto externo no puede asociarse a prenda_id.'
    );
  }

  const rawProduct = rawElement.product || rawElement.externalProduct || null;
  if (!rawProduct || typeof rawProduct !== 'object') {
    throw AppError.domainValidationError(
      [{ field: 'elements.product', message: 'El elemento externo debe incluir el producto normalizado.' }],
      'La estructura del producto externo es obligatoria.'
    );
  }

  let normalizedProduct;
  try {
    normalizedProduct = normalizeExternalProduct(rawProduct);
  } catch (err) {
    if (err instanceof ExternalProductProviderError) {
      throw AppError.domainValidationError(
        [{ field: 'elements.product', message: err.message }],
        'Los datos del producto externo no cumplen el contrato normalizado.'
      );
    }
    throw err;
  }

  if (
    rawElement.role !== undefined &&
    rawElement.role !== null &&
    String(rawElement.role).trim().toLowerCase() !== normalizedProduct.outfitRole
  ) {
    throw AppError.domainValidationError(
      [
        {
          field: 'elements.role',
          message: 'El rol del elemento externo no coincide con el outfitRole del producto.',
        },
      ],
      'Inconsistencia entre el rol del elemento y el producto externo.'
    );
  }

  const availabilityCheckedAt = normalizeOptionalIsoTimestamp(
    rawElement.availabilityCheckedAt ?? rawProduct.availabilityCheckedAt,
    normalizedProduct.availability !== 'unknown'
  );

  const preloadedSnapshot = validateSnapshotDescriptor(rawElement.snapshot);

  // `datos_snapshot` inmutable: conserva toda la metadata normalizada del producto
  // sin almacenar `imageUrl` externa ni `storageKey` (nunca hotlinking ni exposición interna).
  const datosSnapshot = Object.freeze({
    id: normalizedProduct.id,
    provider: normalizedProduct.provider,
    providerProductId: normalizedProduct.providerProductId,
    name: normalizedProduct.name,
    brand: normalizedProduct.brand,
    outfitRole: normalizedProduct.outfitRole,
    mainColor: normalizedProduct.mainColor,
    associatedStyles: Object.freeze([...normalizedProduct.associatedStyles]),
    seasons: Object.freeze([...normalizedProduct.seasons]),
    material: normalizedProduct.material,
    pattern: normalizedProduct.pattern,
    priceAtRecommendation: normalizedProduct.priceAtRecommendation,
    currency: normalizedProduct.currency,
    store: normalizedProduct.store,
    originalUrl: normalizedProduct.originalUrl,
    availability: normalizedProduct.availability,
    isDemo: normalizedProduct.isDemo,
    availabilityCheckedAt,
  });

  return Object.freeze({
    type: 'external_suggestion',
    role: normalizedProduct.outfitRole,
    normalizedProduct,
    datosSnapshot,
    storeName: normalizedProduct.store,
    originalUrl: normalizedProduct.originalUrl,
    availability: normalizedProduct.availability,
    availabilityCheckedAt,
    preloadedSnapshot,
  });
}

/**
 * Construye una clave de deduplicación segura y libre de colisiones de separador
 * únicamente cuando el producto cuenta con permiso explícito de imagen y URL válida.
 */
function buildDownloadDedupKey(normalizedProduct) {
  if (
    !normalizedProduct ||
    normalizedProduct.imagePermission !== true ||
    typeof normalizedProduct.imageUrl !== 'string' ||
    normalizedProduct.imageUrl.length === 0
  ) {
    return null;
  }
  return JSON.stringify([
    normalizedProduct.provider,
    normalizedProduct.providerProductId,
    normalizedProduct.imageUrl,
  ]);
}

/**
 * Descarga y procesa fuera de la transacción SQL los snapshots visuales permitidos
 * de todos los elementos `external_suggestion` incluidos en un conjunto de outfits.
 *
 * Propiedad estricta de archivos huérfanos:
 * - `newlyStoredSnapshotKeys` registra EXCLUSIVAMENTE claves creadas físicamente
 *   durante esta llamada por `fetchAndStoreProductSnapshot`.
 * - Un `preloadedSnapshot` recibido por M6 jamás se añade a `newlyStoredSnapshotKeys`,
 *   evitando borrar archivos preexistentes en `archivos_subidos` ante un rollback.
 *
 * Deduplicación en lote:
 * - Solo aplica cuando `imagePermission === true` y `imageUrl` es válida.
 * - Usa `(provider, providerProductId, imageUrl)` dentro de una única operación y usuario.
 * - Nunca cachea la ausencia de imagen por falta de permiso.
 */
async function prepareOutfitsForPersistence({
  generatedOutfits,
  externalImageSnapshotService,
  snapshotOptions,
}) {
  const newlyStoredSnapshotKeys = [];
  const downloadedByProductKey = new Map();
  const preparedOutfits = [];

  try {
    // 1. Validar primero todas las estructuras externas antes de descargar cualquier archivo
    const normalizedOutfits = generatedOutfits.map((outfitSpec) => {
      if (!outfitSpec || typeof outfitSpec !== 'object') {
        throw AppError.invalidOutfitStructure([], 'Cada outfit debe ser un objeto válido.');
      }
      const rawElements = Array.isArray(outfitSpec.elements) ? outfitSpec.elements : [];
      if (rawElements.length === 0) {
        throw AppError.invalidOutfitStructure([], 'El outfit no contiene elementos.');
      }

      const normalizedElements = rawElements.map((el) => {
        const elementType = el && el.type ? el.type : 'wardrobe_garment';
        if (elementType === 'wardrobe_garment') {
          if (
            !el ||
            el.garmentId === undefined ||
            el.garmentId === null ||
            !/^\d+$/.test(String(el.garmentId))
          ) {
            throw AppError.invalidOutfitStructure(
              [{ field: 'elements.garmentId', message: 'Cada prenda propia debe tener un garmentId numérico válido.' }],
              'Prenda propia inválida en la composición del outfit.'
            );
          }
          return {
            type: 'wardrobe_garment',
            garmentId: String(el.garmentId),
            role: el.role ?? null,
          };
        }

        if (elementType === 'external_suggestion') {
          return normalizeExternalElementSpec(el);
        }

        throw AppError.domainValidationError(
          [{ field: 'elements.type', message: `Tipo de elemento no soportado: "${elementType}".` }],
          'Tipo de elemento de outfit no válido.'
        );
      });

      return {
        ...outfitSpec,
        elements: normalizedElements,
      };
    });

    // 2. Descargar y procesar imágenes snapshot permitidas fuera de la transacción SQL
    for (const outfitSpec of normalizedOutfits) {
      const preparedElements = [];

      for (const el of outfitSpec.elements) {
        if (el.type === 'wardrobe_garment') {
          preparedElements.push(el);
          continue;
        }

        // Un snapshot precargado jamás entra en `newlyStoredSnapshotKeys` porque no fue creado por esta operación
        let snapshotFile = el.preloadedSnapshot || null;

        if (!snapshotFile && externalImageSnapshotService) {
          const downloadDedupKey = buildDownloadDedupKey(el.normalizedProduct);
          if (downloadDedupKey !== null) {
            if (downloadedByProductKey.has(downloadDedupKey)) {
              snapshotFile = downloadedByProductKey.get(downloadDedupKey);
            } else {
              const outcome = await externalImageSnapshotService.fetchAndStoreProductSnapshot(
                el.normalizedProduct,
                snapshotOptions
              );
              snapshotFile =
                outcome && outcome.stored === true && outcome.snapshot ? outcome.snapshot : null;
              downloadedByProductKey.set(downloadDedupKey, snapshotFile);
              if (snapshotFile && !newlyStoredSnapshotKeys.includes(snapshotFile.storageKey)) {
                newlyStoredSnapshotKeys.push(snapshotFile.storageKey);
              }
            }
          }
        }

        preparedElements.push({
          ...el,
          snapshotFile,
        });
      }

      preparedOutfits.push({
        ...outfitSpec,
        elements: preparedElements,
      });
    }

    return {
      preparedOutfits,
      newlyStoredSnapshotKeys,
    };
  } catch (err) {
    await cleanupOrphanSnapshots(newlyStoredSnapshotKeys, { externalImageSnapshotService });
    throw err;
  }
}

/**
 * Elimina de forma segura todos los archivos snapshot huérfanos creados en la operación actual
 * si falla la transacción SQL. Nunca lanza excepciones ni expone datos sensibles.
 */
async function cleanupOrphanSnapshots(
  storageKeys = [],
  { externalImageSnapshotService, storageService } = {}
) {
  if (!Array.isArray(storageKeys) || storageKeys.length === 0) {
    return;
  }

  const uniqueKeys = Array.from(new Set(storageKeys.filter((k) => typeof k === 'string' && k.length > 0)));
  for (const key of uniqueKeys) {
    try {
      if (externalImageSnapshotService && typeof externalImageSnapshotService.deleteOrphanSnapshot === 'function') {
        await externalImageSnapshotService.deleteOrphanSnapshot(key);
      } else if (storageService && typeof storageService.delete === 'function') {
        await storageService.delete(key);
      }
    } catch {
      console.warn('[OutfitsSnapshotCleanup] No se pudo eliminar un archivo snapshot huérfano tras rollback.');
    }
  }
}

module.exports = {
  ALLOWED_SNAPSHOT_MIME_TYPES,
  normalizeExternalElementSpec,
  prepareOutfitsForPersistence,
  cleanupOrphanSnapshots,
};
