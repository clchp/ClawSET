'use strict';

const AppError = require('../../shared/errors/AppError');
const {
  listOutfitsQuerySchema,
  toggleFavoriteSchema,
  editOutfitElementsSchema,
  upsertRatingSchema,
  formatZodIssues,
} = require('./outfits.schemas');
const {
  toRatingReasonCatalogDto,
  toOutfitRatingDto,
  toOutfitSummaryDto,
  toOutfitDetailDto,
} = require('./outfits.mapper');
const {
  ALLOWED_SNAPSHOT_MIME_TYPES,
  normalizeExternalElementSpec,
  prepareOutfitsForPersistence,
  cleanupOrphanSnapshots,
} = require('./outfits.externalSnapshot');

function assertNumericId(raw, fieldName) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw AppError.validationError([
      { field: fieldName, message: 'El identificador debe ser una cadena numérica válida.' },
    ]);
  }
  return raw;
}

/**
 * Construye el plan determinista de transformación de elementos para `PATCH /api/v1/outfits/:id/elements`.
 * Aplica validaciones estrictas de dominio (422 VALIDATION_ERROR) antes de tocar la BD.
 */
function buildEditedElementsPlan({ baseOutfit, baseElements, name, operations }) {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw AppError.domainValidationError(
      [{ field: 'operations', message: 'Debes indicar al menos una operación de edición.' }],
      'La edición del outfit requiere al menos una operación.'
    );
  }

  const baseById = new Map();
  for (const el of baseElements) {
    baseById.set(String(el.id), el);
  }

  const replaceByElementId = new Map();
  const removedElementIds = new Set();
  const touchedElementIds = new Set();
  const addOperations = [];
  const addedGarmentIds = new Set();
  let reorderOperation = null;

  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i];

    if (op.action === 'replace') {
      const elemId = String(op.elementId);
      if (!baseById.has(elemId)) {
        throw AppError.domainValidationError([
          {
            field: `operations.${i}.elementId`,
            message: 'El elemento indicado no pertenece a esta versión del outfit.',
          },
        ]);
      }
      if (touchedElementIds.has(elemId)) {
        throw AppError.domainValidationError([
          {
            field: `operations.${i}.elementId`,
            message: 'No se permiten operaciones duplicadas o contradictorias sobre el mismo elemento.',
          },
        ]);
      }
      touchedElementIds.add(elemId);
      replaceByElementId.set(elemId, String(op.newGarmentId));
    } else if (op.action === 'remove') {
      const elemId = String(op.elementId);
      if (!baseById.has(elemId)) {
        throw AppError.domainValidationError([
          {
            field: `operations.${i}.elementId`,
            message: 'El elemento indicado no pertenece a esta versión del outfit.',
          },
        ]);
      }
      if (touchedElementIds.has(elemId)) {
        throw AppError.domainValidationError([
          {
            field: `operations.${i}.elementId`,
            message: 'No se permiten operaciones contradictorias sobre el mismo elemento.',
          },
        ]);
      }
      touchedElementIds.add(elemId);
      removedElementIds.add(elemId);
    } else if (op.action === 'add') {
      const gId = String(op.garmentId);
      if (addedGarmentIds.has(gId)) {
        throw AppError.domainValidationError([
          {
            field: `operations.${i}.garmentId`,
            message: 'No se puede agregar la misma prenda más de una vez en una misma edición.',
          },
        ]);
      }
      addedGarmentIds.add(gId);
      addOperations.push({
        garmentId: gId,
        position: op.position ?? null,
      });
    } else if (op.action === 'reorder') {
      if (reorderOperation !== null) {
        throw AppError.domainValidationError([
          {
            field: `operations.${i}`,
            message: 'Solo se permite una operación reorder por edición.',
          },
        ]);
      }
      reorderOperation = op;
    }
  }

  const newlyReferencedGarmentIds = new Set();
  for (const gId of replaceByElementId.values()) {
    newlyReferencedGarmentIds.add(gId);
  }
  for (const gId of addedGarmentIds) {
    newlyReferencedGarmentIds.add(gId);
  }

  // 1. Construir lista base tras aplicar `remove` y `replace`
  const workingItems = [];
  for (const el of baseElements) {
    const elemId = String(el.id);
    if (removedElementIds.has(elemId)) {
      continue;
    }

    if (replaceByElementId.has(elemId)) {
      const newGarmentId = replaceByElementId.get(elemId);
      workingItems.push({
        refKey: `replaced:${elemId}`,
        type: 'wardrobe_garment',
        garmentId: newGarmentId,
        isNewlyAddedOrReplaced: true,
      });
      continue;
    }

    if (el.tipo_elemento === 'wardrobe_garment') {
      workingItems.push({
        refKey: elemId,
        type: 'wardrobe_garment',
        garmentId: String(el.prenda_id),
        isNewlyAddedOrReplaced: false,
      });
    } else {
      // Preserva intactos futuros elementos `external_suggestion` y sus snapshots
      workingItems.push({
        refKey: elemId,
        type: 'external_suggestion',
        role: el.rol,
        externalSource: el,
        isNewlyAddedOrReplaced: false,
      });
    }
  }

  // 2. Aplicar operaciones `add` (respetando posición solicitada si no hay reorder)
  for (const addOp of addOperations) {
    const item = {
      refKey: `added:${addOp.garmentId}`,
      type: 'wardrobe_garment',
      garmentId: addOp.garmentId,
      isNewlyAddedOrReplaced: true,
    };
    if (addOp.position !== null && addOp.position >= 1 && addOp.position <= workingItems.length) {
      workingItems.splice(addOp.position - 1, 0, item);
    } else {
      workingItems.push(item);
    }
  }

  // 3. Validar duplicados de prendas propias en la composición resultante
  const seenGarmentIds = new Set();
  for (const item of workingItems) {
    if (item.type !== 'wardrobe_garment') continue;
    if (seenGarmentIds.has(item.garmentId)) {
      throw AppError.domainValidationError([
        {
          field: 'operations',
          garmentId: item.garmentId,
          message: 'No se permite repetir la misma prenda dentro de una versión del outfit.',
        },
      ]);
    }
    seenGarmentIds.add(item.garmentId);
  }

  // 4. Aplicar `reorder` si fue solicitado
  let orderedItems = workingItems;
  if (reorderOperation) {
    const itemByRef = new Map();
    for (const item of workingItems) {
      itemByRef.set(item.refKey, item);
    }

    const orderSpec = reorderOperation.elementOrder;
    if (orderSpec.length !== workingItems.length) {
      throw AppError.domainValidationError([
        {
          field: 'operations',
          message: 'La operación reorder debe incluir exactamente todos los elementos resultantes del outfit.',
        },
      ]);
    }

    const seenRefs = new Set();
    const seenPositions = new Set();
    const reorderedPairs = [];

    for (const entry of orderSpec) {
      if (seenRefs.has(entry.ref)) {
        throw AppError.domainValidationError([
          {
            field: 'operations',
            message: `Referencia duplicada "${entry.ref}" en la operación reorder.`,
          },
        ]);
      }
      if (!itemByRef.has(entry.ref)) {
        throw AppError.domainValidationError([
          {
            field: 'operations',
            message: `La referencia "${entry.ref}" no corresponde a ningún elemento resultante del outfit.`,
          },
        ]);
      }
      if (seenPositions.has(entry.position)) {
        throw AppError.domainValidationError([
          {
            field: 'operations',
            message: `La posición ${entry.position} está duplicada en la operación reorder.`,
          },
        ]);
      }
      if (entry.position < 1 || entry.position > workingItems.length) {
        throw AppError.domainValidationError([
          {
            field: 'operations',
            message: `Las posiciones de reorder deben ser consecutivas entre 1 y ${workingItems.length}.`,
          },
        ]);
      }
      seenRefs.add(entry.ref);
      seenPositions.add(entry.position);
      reorderedPairs.push({ position: entry.position, item: itemByRef.get(entry.ref) });
    }

    reorderedPairs.sort((a, b) => a.position - b.position);
    orderedItems = reorderedPairs.map((pair) => pair.item);
  }

  const nextName =
    typeof name === 'string' && name.trim().length > 0 ? name.trim() : baseOutfit.nombre;

  return {
    nextName,
    items: orderedItems,
    verifyGarments(garmentById) {
      // 1. Prendas agregadas o usadas como reemplazo que no existen o pertenecen a otra usuaria -> 404
      for (const newGId of newlyReferencedGarmentIds) {
        if (!garmentById.has(newGId)) {
          throw AppError.notFound('Una o más prendas indicadas no existen.');
        }
      }

      // 2. Decisión 1.2: TODAS las prendas propias de la nueva versión (nuevas o heredadas)
      //    deben estar activas y disponibles (`available` y sin `fecha_eliminacion`).
      const unavailableDetails = [];
      for (const item of orderedItems) {
        if (item.type !== 'wardrobe_garment') continue;
        const gRow = garmentById.get(item.garmentId);
        if (!gRow || gRow.estado !== 'available' || gRow.fecha_eliminacion !== null) {
          unavailableDetails.push({
            field: 'garmentId',
            garmentId: item.garmentId,
            message:
              gRow && gRow.fecha_eliminacion !== null
                ? `La prenda "${gRow.nombre}" fue eliminada del armario y debe reemplazarse antes de guardar la nueva versión.`
                : `La prenda "${gRow ? gRow.nombre : item.garmentId}" no está disponible y debe reemplazarse antes de guardar la nueva versión.`,
          });
        }
      }

      if (unavailableDetails.length > 0) {
        throw AppError.garmentUnavailable(
          'Todas las prendas propias de la nueva versión deben estar activas y disponibles.',
          unavailableDetails
        );
      }
    },
  };
}

function createOutfitsService({
  outfitsRepository,
  intelligenceService,
  profileService,
  storageService = null,
  externalImageSnapshotService = null,
}) {
  return {
    /**
     * Persiste atómicamente los outfits V1 generados para una solicitud de M4
     * (solo prendas propias o mixtos con `external_suggestion`).
     *
     * Descarga y procesa imágenes snapshot permitidas FUERA de la transacción SQL;
     * ante fallo o rollback SQL limpia todos los archivos huérfanos creados en esta operación.
     */
    async createGeneratedOutfitsForRequest({
      userId,
      requestId,
      generatedOutfits,
      snapshotOptions,
    }) {
      if (!Array.isArray(generatedOutfits) || generatedOutfits.length === 0) {
        throw AppError.invalidOutfitStructure([], 'No hay outfits válidos para persistir.');
      }

      const { preparedOutfits, newlyStoredSnapshotKeys } = await prepareOutfitsForPersistence({
        generatedOutfits,
        externalImageSnapshotService,
        snapshotOptions,
      });

      try {
        const result = await outfitsRepository.createGeneratedOutfitsForRequest({
          userId,
          requestId,
          generatedOutfits: preparedOutfits,
          onGarmentUnavailable(garmentId) {
            throw AppError.garmentUnavailable(
              'Una o más prendas seleccionadas dejaron de estar disponibles durante la generación.',
              [
                {
                  field: 'garmentId',
                  garmentId: String(garmentId),
                  message: 'La prenda ya no está disponible o fue eliminada.',
                },
              ]
            );
          },
          onInvalidOutfit(reason) {
            throw AppError.invalidOutfitStructure([{ field: 'elements', message: reason }]);
          },
          validateStructure:
            intelligenceService && typeof intelligenceService.validateOutfitStructure === 'function'
              ? (elements) => {
                  const check = intelligenceService.validateOutfitStructure(elements);
                  if (!check.valid) {
                    throw AppError.invalidOutfitStructure(
                      [{ field: 'elements', message: check.reason }],
                      check.reason
                    );
                  }
                }
              : undefined,
        });

        return {
          request: result.request,
          outfits: result.outfits.map(({ outfit, elements }) =>
            toOutfitDetailDto(outfit, elements, null)
          ),
        };
      } catch (err) {
        await cleanupOrphanSnapshots(newlyStoredSnapshotKeys, {
          externalImageSnapshotService,
          storageService,
        });
        throw err;
      }
    },

    /**
     * Historial paginado y filtrado de outfits (`GET /api/v1/outfits`).
     * `currentVersionOnly` es `false` por defecto (Decisión 1.1).
     */
    async listOutfits(userId, rawQuery) {
      const parsed = listOutfitsQuerySchema.safeParse(rawQuery || {});
      if (!parsed.success) {
        throw AppError.validationError(formatZodIssues(parsed.error.issues || []));
      }

      const page = parsed.data.page ?? 1;
      const limit = parsed.data.limit ?? 20;
      const currentVersionOnly = parsed.data.currentVersionOnly ?? false;

      const { rows, elementsByOutfitId, total } = await outfitsRepository.listOutfitsByUser({
        userId,
        page,
        limit,
        favorite: parsed.data.favorite,
        occasion: parsed.data.occasion,
        currentVersionOnly,
        rootOutfitId: parsed.data.rootOutfitId,
      });

      return {
        data: rows.map((row) =>
          toOutfitSummaryDto(row, elementsByOutfitId.get(String(row.id)) || [])
        ),
        pagination: {
          page,
          limit,
          total,
          totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        },
      };
    },

    /**
     * Detalle completo de una versión de outfit (`GET /api/v1/outfits/:id`).
     * Respeta aislamiento estricto: devuelve 404 para recursos inexistentes o ajenos.
     */
    async getOutfitById(userId, outfitId) {
      assertNumericId(outfitId, 'id');

      const record = await outfitsRepository.findOutfitWithElementsById({ outfitId, userId });
      if (!record) {
        throw AppError.notFound('El outfit solicitado no existe.');
      }

      const ratingDto = record.rating
        ? toOutfitRatingDto(record.rating, record.ratingReasons)
        : null;

      return toOutfitDetailDto(record.outfit, record.elements, ratingDto);
    },

    /**
     * Interfaz interna para M4 (`GET /api/v1/stylist/requests/:id`).
     * Devuelve exclusivamente las versiones originales (`numero_version = 1`).
     */
    async getOutfitsByRequestId(userId, requestId) {
      const rows = await outfitsRepository.findOutfitsWithElementsByRequestId({
        requestId,
        userId,
      });
      return rows.map(({ outfit, elements, rating, ratingReasons }) =>
        toOutfitDetailDto(
          outfit,
          elements,
          rating ? toOutfitRatingDto(rating, ratingReasons) : null
        )
      );
    },

    /**
     * Marca o quita favorito exclusivamente en la versión `:id` (`PATCH /api/v1/outfits/:id/favorite`).
     */
    async toggleFavorite(userId, outfitId, rawBody) {
      assertNumericId(outfitId, 'id');

      const parsed = toggleFavoriteSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validationError(formatZodIssues(parsed.error.issues || []));
      }

      const updated = await outfitsRepository.updateOutfitFavorite({
        outfitId,
        userId,
        isFavorite: parsed.data.isFavorite,
      });

      if (!updated) {
        throw AppError.notFound('El outfit solicitado no existe.');
      }

      return {
        id: String(updated.id),
        isFavorite: Boolean(updated.es_favorito),
      };
    },

    /**
     * Edita elementos de cualquier versión de la cadena creando una NUEVA versión atómica
     * (`PATCH /api/v1/outfits/:id/elements`) sin modificar jamás las versiones anteriores.
     */
    async editOutfitElements(userId, outfitId, rawBody) {
      assertNumericId(outfitId, 'id');

      const parsed = editOutfitElementsSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validationError(formatZodIssues(parsed.error.issues || []));
      }

      const { name, operations } = parsed.data;

      // Validar operaciones vacías con 422 VALIDATION_ERROR antes de abrir transacción
      if (operations.length === 0) {
        throw AppError.domainValidationError(
          [{ field: 'operations', message: 'Debes indicar al menos una operación de edición.' }],
          'La edición del outfit requiere al menos una operación.'
        );
      }

      const created = await outfitsRepository.createEditedOutfitVersionTransaction({
        outfitId,
        userId,
        preparePlan({ baseOutfit, baseElements }) {
          return buildEditedElementsPlan({
            baseOutfit,
            baseElements,
            name,
            operations,
          });
        },
        validateStructure(finalElements) {
          const check = intelligenceService.validateOutfitStructure(finalElements);
          if (!check.valid) {
            throw AppError.invalidOutfitStructure(
              [{ field: 'elements', message: check.reason }],
              check.reason
            );
          }
        },
      });

      if (!created) {
        throw AppError.notFound('El outfit solicitado no existe.');
      }

      // La nueva versión siempre nace sin valoración (`currentRating: null`),
      // con `explicacion = NULL`, `puntuacion_compatibilidad = NULL` y favorito heredado.
      return toOutfitDetailDto(created.outfit, created.elements, null);
    },

    /**
     * Crea atómicamente una nueva versión de outfit sustituyendo un elemento existente
     * por una nueva sugerencia externa normalizada (`external_suggestion`), preservando
     * intactas todas las versiones históricas y sus snapshots previos.
     *
     * Descarga el nuevo snapshot fuera de la transacción SQL y limpia únicamente los archivos
     * recién creados en esta operación si ocurre un rollback.
     */
    async replaceElementWithExternalProduct(
      userId,
      outfitId,
      {
        elementId,
        externalProduct,
        snapshot = null,
        availabilityCheckedAt,
        name,
        snapshotOptions,
      }
    ) {
      assertNumericId(outfitId, 'id');
      assertNumericId(String(elementId), 'elementId');

      const normalizedExternal = normalizeExternalElementSpec({
        type: 'external_suggestion',
        product: externalProduct,
        snapshot,
        availabilityCheckedAt,
      });

      // Solo se registran claves creadas físicamente por esta operación mediante `fetchAndStoreProductSnapshot`;
      // un `preloadedSnapshot` jamás se añade a `newlyStoredSnapshotKeys`.
      const newlyStoredSnapshotKeys = [];
      let resolvedSnapshotFile = normalizedExternal.preloadedSnapshot || null;

      if (
        !resolvedSnapshotFile &&
        externalImageSnapshotService &&
        normalizedExternal.normalizedProduct.imagePermission === true &&
        typeof normalizedExternal.normalizedProduct.imageUrl === 'string' &&
        normalizedExternal.normalizedProduct.imageUrl.length > 0
      ) {
        const outcome = await externalImageSnapshotService.fetchAndStoreProductSnapshot(
          normalizedExternal.normalizedProduct,
          snapshotOptions
        );
        if (outcome && outcome.stored === true && outcome.snapshot) {
          resolvedSnapshotFile = outcome.snapshot;
          newlyStoredSnapshotKeys.push(resolvedSnapshotFile.storageKey);
        }
      }

      const externalSpec = {
        ...normalizedExternal,
        snapshotFile: resolvedSnapshotFile,
      };

      try {
        const created = await outfitsRepository.createEditedOutfitVersionTransaction({
          outfitId,
          userId,
          preparePlan({ baseOutfit, baseElements }) {
            const targetId = String(elementId);
            const hasTarget = baseElements.some((el) => String(el.id) === targetId);
            if (!hasTarget) {
              throw AppError.domainValidationError([
                {
                  field: 'elementId',
                  message: 'El elemento indicado no pertenece a esta versión del outfit.',
                },
              ]);
            }

            const items = baseElements.map((el) => {
              if (String(el.id) === targetId) {
                return {
                  refKey: `replaced:${targetId}`,
                  type: 'external_suggestion',
                  role: externalSpec.role,
                  externalSpec,
                };
              }
              if (el.tipo_elemento === 'wardrobe_garment') {
                return {
                  refKey: String(el.id),
                  type: 'wardrobe_garment',
                  garmentId: String(el.prenda_id),
                };
              }
              return {
                refKey: String(el.id),
                type: 'external_suggestion',
                role: el.rol,
                externalSource: el,
              };
            });

            // Impedir duplicar el mismo producto externo en la nueva versión
            const seenExternals = new Set();
            for (const item of items) {
              if (item.type !== 'external_suggestion') continue;
              const snap = item.externalSpec
                ? item.externalSpec.datosSnapshot
                : item.externalSource && item.externalSource.datos_snapshot;
              if (snap && snap.provider && snap.providerProductId) {
                const key = `${snap.provider}:${snap.providerProductId}`;
                if (seenExternals.has(key)) {
                  throw AppError.domainValidationError([
                    {
                      field: 'externalProduct',
                      message: 'No se permite repetir el mismo producto externo dentro de una versión del outfit.',
                    },
                  ]);
                }
                seenExternals.add(key);
              }
            }

            const nextName =
              typeof name === 'string' && name.trim().length > 0 ? name.trim() : baseOutfit.nombre;

            return {
              nextName,
              items,
              verifyGarments(garmentById) {
                const unavailableDetails = [];
                for (const item of items) {
                  if (item.type !== 'wardrobe_garment') continue;
                  const gRow = garmentById.get(item.garmentId);
                  if (!gRow || gRow.estado !== 'available' || gRow.fecha_eliminacion !== null) {
                    unavailableDetails.push({
                      field: 'garmentId',
                      garmentId: item.garmentId,
                      message:
                        gRow && gRow.fecha_eliminacion !== null
                          ? `La prenda "${gRow.nombre}" fue eliminada del armario y debe reemplazarse antes de guardar la nueva versión.`
                          : `La prenda "${gRow ? gRow.nombre : item.garmentId}" no está disponible y debe reemplazarse antes de guardar la nueva versión.`,
                    });
                  }
                }
                if (unavailableDetails.length > 0) {
                  throw AppError.garmentUnavailable(
                    'Todas las prendas propias de la nueva versión deben estar activas y disponibles.',
                    unavailableDetails
                  );
                }
              },
            };
          },
          validateStructure(finalElements) {
            const check = intelligenceService.validateOutfitStructure(finalElements);
            if (!check.valid) {
              throw AppError.invalidOutfitStructure(
                [{ field: 'elements', message: check.reason }],
                check.reason
              );
            }
          },
        });

        if (!created) {
          throw AppError.notFound('El outfit solicitado no existe.');
        }

        return toOutfitDetailDto(created.outfit, created.elements, null);
      } catch (err) {
        // Camino único de limpieza de archivos nuevos creados en esta operación
        await cleanupOrphanSnapshots(newlyStoredSnapshotKeys, {
          externalImageSnapshotService,
          storageService,
        });
        throw err;
      }
    },

    /**
     * Entrega controlada de la imagen snapshot privada de un elemento externo de outfit
     * (`GET /api/v1/outfit-elements/:id/image`).
     *
     * Verifica pertenencia estricta al usuario autenticado, tipo `external_suggestion`,
     * existencia de `archivo_snapshot_id` adjunto con propósito `external_snapshot` y MIME válido.
     * Nunca expone `storageKey` ni rutas físicas.
     */
    async getOutfitElementImageStream(userId, elementId) {
      assertNumericId(elementId, 'id');

      if (!storageService) {
        throw AppError.notFound('La imagen solicitada no está disponible.');
      }

      const row = await outfitsRepository.findOutfitElementSnapshotImageForUser({
        elementId,
        userId,
      });
      if (!row || !ALLOWED_SNAPSHOT_MIME_TYPES.has(row.mime_type)) {
        throw AppError.notFound('La imagen solicitada no existe.');
      }

      try {
        const stream = await storageService.getReadStream(row.storage_key);
        return {
          stream,
          mimeType: row.mime_type,
        };
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          throw AppError.notFound('La imagen solicitada no existe.');
        }
        throw err;
      }
    },

    /**
     * Catálogo de motivos activos de valoración (`GET /api/v1/rating-reasons`).
     */
    async listRatingReasons() {
      const rows = await outfitsRepository.listActiveRatingReasons();
      return rows.map(toRatingReasonCatalogDto);
    },

    /**
     * Consulta la valoración vigente de una versión de outfit (`GET /api/v1/outfits/:id/ratings`).
     */
    async getOutfitRating(userId, outfitId) {
      assertNumericId(outfitId, 'id');

      const record = await outfitsRepository.findRatingByOutfitId({ outfitId, userId });
      if (!record.outfitExists) {
        throw AppError.notFound('El outfit solicitado no existe.');
      }

      return record.rating ? toOutfitRatingDto(record.rating, record.reasons) : null;
    },

    /**
     * Registra o actualiza atómicamente la valoración de una versión de outfit y recalcula
     * de forma determinista e idempotente `preferencias_inferidas` en M2 (`PUT /api/v1/outfits/:id/ratings`).
     */
    async upsertOutfitRating(userId, outfitId, rawBody) {
      assertNumericId(outfitId, 'id');

      const parsed = upsertRatingSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validationError(formatZodIssues(parsed.error.issues || []));
      }

      const normalizedReasons = (parsed.data.reasons || []).map((item) => ({
        reasonId: String(item.reasonId),
        outfitElementId:
          item.outfitElementId !== undefined && item.outfitElementId !== null
            ? String(item.outfitElementId)
            : null,
      }));

      // Validar duplicados en `reasons` (422 VALIDATION_ERROR)
      const seenReasonKeys = new Set();
      for (let i = 0; i < normalizedReasons.length; i += 1) {
        const item = normalizedReasons[i];
        const key = `${item.reasonId}:${item.outfitElementId ?? ''}`;
        if (seenReasonKeys.has(key)) {
          throw AppError.domainValidationError([
            {
              field: `reasons.${i}`,
              message: 'No se permiten motivos duplicados en una misma valoración.',
            },
          ]);
        }
        seenReasonKeys.add(key);
      }

      const result = await outfitsRepository.upsertRatingAndUpdatePreferencesTransaction({
        outfitId,
        userId,
        score: parsed.data.score,
        liked: parsed.data.liked,
        comment: parsed.data.comment ?? null,
        reasons: normalizedReasons,
        onInvalidReason(reasonId, message) {
          throw AppError.domainValidationError([
            { field: 'reasons', reasonId: String(reasonId), message },
          ]);
        },
        onInvalidElement(elementId, message) {
          throw AppError.domainValidationError([
            { field: 'reasons', outfitElementId: String(elementId), message },
          ]);
        },
        recalculateInferredPreferences(ratingRecords) {
          return intelligenceService.recalculateInferredPreferences(ratingRecords);
        },
        persistInferredPreferences(targetUserId, nextInferredPrefs, txOptions) {
          return profileService.updateInferredPreferencesInternal(
            targetUserId,
            nextInferredPrefs,
            txOptions
          );
        },
      });

      if (!result) {
        throw AppError.notFound('El outfit solicitado no existe.');
      }

      return toOutfitRatingDto(result.rating, result.reasons);
    },
  };
}

module.exports = {
  createOutfitsService,
  buildEditedElementsPlan,
};
