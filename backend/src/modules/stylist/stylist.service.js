'use strict';

const AppError = require('../../shared/errors/AppError');
const { formatZodIssues } = require('../../middlewares/validate');
const { listStylistRequestsQuerySchema } = require('./stylist.schemas');
const { toStylistRequestDto } = require('./stylist.mapper');
const {
  createDisabledExternalProductsProvider,
} = require('./external/disabledExternalProducts.provider');
const {
  EXTERNAL_SUGGESTIONS_STATUS,
  analyzeWardrobeSufficiency,
  coordinateExternalCandidates,
  buildExternalSuggestionsMetadata,
} = require('./stylist.externalCoordinator');

function assertNumericId(raw, fieldName) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw AppError.validationError([
      { field: fieldName, message: 'El identificador debe ser una cadena numérica válida.' },
    ]);
  }
  return raw;
}

function normalizeWeather(rawWeather = {}) {
  const weather = {};
  if (rawWeather && typeof rawWeather === 'object') {
    if (typeof rawWeather.temperature === 'number') {
      weather.temperature = rawWeather.temperature;
    }
    if (typeof rawWeather.condition === 'string' && rawWeather.condition.length > 0) {
      weather.condition = rawWeather.condition;
    }
  }
  return weather;
}

function normalizeAdditionalPreferences(rawPrefs = {}) {
  const prefs = rawPrefs && typeof rawPrefs === 'object' ? rawPrefs : {};
  return {
    preferredColors: Array.isArray(prefs.preferredColors) ? prefs.preferredColors : [],
    avoidColors: Array.isArray(prefs.avoidColors) ? prefs.avoidColors : [],
    includedGarmentIds: Array.isArray(prefs.includedGarmentIds) ? prefs.includedGarmentIds : [],
    excludedGarmentIds: Array.isArray(prefs.excludedGarmentIds) ? prefs.excludedGarmentIds : [],
    notes: typeof prefs.notes === 'string' && prefs.notes.length > 0 ? prefs.notes : null,
  };
}

function createStylistService({
  stylistRepository,
  profileService,
  wardrobeService,
  intelligenceService,
  outfitsService,
  externalProductsProvider = createDisabledExternalProductsProvider(),
}) {
  return {
    /**
     * Orquesta POST /api/v1/stylist/requests (Etapas 7, 8B.3 y 10.4):
     * M4 -> M2 (perfil), M3 (prendas disponibles + validación IDs), M5/rules (reglas obligatorias),
     * M4/external (opcional solo si includeExternalSuggestions=true), M5/fuzzy (motor difuso v1.1),
     * M6 (persistencia atómica V1 + snapshots).
     */
    async createStylistRequest(userId, payload) {
      const normalizedWeather = normalizeWeather(payload.weather);
      const normalizedPrefs = normalizeAdditionalPreferences(payload.additionalPreferences);
      const desiredStyle = payload.desiredStyle ?? null;
      const includeExternalSuggestions = payload.includeExternalSuggestions === true;

      // 1. Persistir la intención solicitada fuera de la transacción de outfits para conservar trazabilidad de fallos
      const createdRequest = await stylistRepository.createRequest({
        userId,
        occasion: payload.occasion,
        desiredStyle,
        weather: normalizedWeather,
        additionalPreferences: normalizedPrefs,
        includeExternalSuggestions,
      });

      try {
        // 2. Obtener perfil (M2) y prendas disponibles con rol_outfit (M3)
        const [profile, availableGarments] = await Promise.all([
          profileService.getInternalProfileByUserId(userId),
          wardrobeService.getInternalAvailableGarmentsForStylist(userId),
        ]);

        // 3. Validar IDs incluidos y excluidos sin revelar prendas de otras cuentas
        const referencedIds = Array.from(
          new Set([
            ...normalizedPrefs.includedGarmentIds,
            ...normalizedPrefs.excludedGarmentIds,
          ])
        );

        let includedGarments = [];
        if (referencedIds.length > 0) {
          const foundGarments = await wardrobeService.getInternalGarmentsByIdsForStylist(
            userId,
            referencedIds
          );
          const foundById = new Map(foundGarments.map((g) => [String(g.id), g]));

          for (const refId of referencedIds) {
            if (!foundById.has(String(refId))) {
              throw AppError.notFound('Una o más prendas indicadas no existen.');
            }
          }

          const unavailableDetails = [];
          for (const incId of normalizedPrefs.includedGarmentIds) {
            const g = foundById.get(String(incId));
            if (g.status !== 'available' || g.isDeleted) {
              unavailableDetails.push({
                field: 'additionalPreferences.includedGarmentIds',
                garmentId: String(g.id),
                message: `La prenda "${g.name}" no está disponible o fue eliminada.`,
              });
            } else {
              includedGarments.push(g);
            }
          }

          if (unavailableDetails.length > 0) {
            throw AppError.garmentUnavailable(
              'Una o más prendas obligatorias no están disponibles o fueron eliminadas.',
              unavailableDetails
            );
          }
        }

        const internalRequest = {
          occasion: payload.occasion,
          desiredStyle,
          weather: normalizedWeather,
          includeExternalSuggestions,
          additionalPreferences: normalizedPrefs,
        };

        const generatorFn =
          typeof intelligenceService.generateOutfits === 'function'
            ? intelligenceService.generateOutfits.bind(intelligenceService)
            : intelligenceService.generateRuleBasedOutfits.bind(intelligenceService);

        let generationResult;
        let coordination = null;

        if (!includeExternalSuggestions) {
          // Caso A: includeExternalSuggestions = false -> cero consultas externas, comportamiento 100 % idéntico
          generationResult = generatorFn({
            userId,
            request: internalRequest,
            profile,
            availableGarments,
            includedGarments,
          });
        } else {
          // Caso B: includeExternalSuggestions = true
          // 4a. Ejecutar primero las reglas obligatorias de M5 sobre el armario propio
          const rulesResult =
            typeof intelligenceService.evaluateMandatoryRules === 'function'
              ? intelligenceService.evaluateMandatoryRules({
                  userId,
                  availableGarments,
                  includedGarments,
                  request: internalRequest,
                })
              : null;

          if (rulesResult && !rulesResult.ok) {
            if (rulesResult.errorCode === 'INVALID_OUTFIT_STRUCTURE') {
              throw AppError.invalidOutfitStructure(rulesResult.details, rulesResult.message);
            }
            throw AppError.stylistGenerationFailed();
          }

          const sufficiency = rulesResult
            ? analyzeWardrobeSufficiency(rulesResult)
            : { hasAnyEligibleOwnGarment: false, hasOwnSufficient: false, missingCoreRoles: [] };

          // Regla estricta: si no hay ninguna prenda propia elegible, jamás consultar proveedor ni generar 100 % externo
          if (!sufficiency.hasAnyEligibleOwnGarment) {
            throw AppError.insufficientWardrobe(
              [],
              'Tu armario disponible no cuenta con al menos una prenda propia elegible para combinar.'
            );
          }

          // 4b. Coordinar consulta externa acotada
          coordination = await coordinateExternalCandidates({
            externalProductsProvider,
            rulesResult,
            request: internalRequest,
            sufficiency,
          });

          // 4c. Matriz oficial de fallback cuando el armario propio es insuficiente
          if (!sufficiency.hasOwnSufficient) {
            if (
              coordination.providerState === EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_DISABLED ||
              coordination.providerState === EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_UNAVAILABLE
            ) {
              throw AppError.externalProviderUnavailable(
                coordination.providerState === EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_DISABLED
                  ? 'Tu armario necesita sugerencias externas para completar un outfit, pero el proveedor externo está desactivado en este entorno.'
                  : 'Tu armario necesita sugerencias externas para completar un outfit, pero el proveedor externo no está disponible temporalmente.'
              );
            }

            if (coordination.totalCandidates === 0) {
              throw AppError.insufficientWardrobe(
                [],
                'Tu armario disponible no cubre la estructura mínima y no se encontraron sugerencias externas compatibles para completarla.'
              );
            }
          }

          // 4d. Invocar M5 con prendas propias + candidatos externos validados (motor difuso v1.1 intacto)
          generationResult = generatorFn({
            userId,
            request: internalRequest,
            profile,
            availableGarments,
            includedGarments,
            precomputedRules: rulesResult,
            externalByRole: coordination.externalByRole,
            externalMode: coordination.externalMode,
          });

          if (
            !generationResult.ok &&
            !sufficiency.hasOwnSufficient &&
            coordination.hadProviderUnavailable
          ) {
            throw AppError.externalProviderUnavailable(
              'Tu armario necesita sugerencias externas para completar un outfit, pero el proveedor externo no estuvo disponible para todos los roles necesarios.'
            );
          }
        }

        if (!generationResult.ok) {
          if (generationResult.errorCode === 'INSUFFICIENT_WARDROBE') {
            throw AppError.insufficientWardrobe(
              generationResult.details,
              generationResult.message
            );
          }
          if (generationResult.errorCode === 'INVALID_OUTFIT_STRUCTURE') {
            throw AppError.invalidOutfitStructure(
              generationResult.details,
              generationResult.message
            );
          }
          throw AppError.stylistGenerationFailed();
        }

        // 5. Delegar en M6 la persistencia atómica de outfits V1 (propios o mixtos) + estado 'completed'
        const persisted = await outfitsService.createGeneratedOutfitsForRequest({
          userId,
          requestId: createdRequest.id,
          generatedOutfits: generationResult.outfits,
        });

        const includedExternalCount = persisted.outfits.reduce(
          (acc, outfit) =>
            acc + (outfit.elements || []).filter((el) => el.type === 'external_suggestion').length,
          0
        );

        let effectiveExternalStatus = EXTERNAL_SUGGESTIONS_STATUS.NOT_REQUESTED;
        if (includeExternalSuggestions) {
          if (includedExternalCount > 0) {
            effectiveExternalStatus = EXTERNAL_SUGGESTIONS_STATUS.APPLIED;
          } else if (
            coordination &&
            coordination.providerState === EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_DISABLED
          ) {
            effectiveExternalStatus = EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_DISABLED;
          } else if (
            coordination &&
            coordination.providerState === EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_UNAVAILABLE
          ) {
            effectiveExternalStatus = EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_UNAVAILABLE;
          } else {
            effectiveExternalStatus = EXTERNAL_SUGGESTIONS_STATUS.NO_MATCHES;
          }
        }

        const externalSuggestions = buildExternalSuggestionsMetadata({
          requested: includeExternalSuggestions,
          consulted: coordination ? coordination.consulted : false,
          status: effectiveExternalStatus,
          providerId: coordination ? coordination.providerId : null,
          includedCount: includedExternalCount,
          isDemoCatalog: coordination ? coordination.isDemoCatalog : false,
          ownWardrobeCoversComplementary: Boolean(
            coordination && coordination.ownWardrobeCoversComplementary
          ),
        });

        return {
          request: toStylistRequestDto(persisted.request),
          outfits: persisted.outfits,
          externalSuggestions,
        };
      } catch (err) {
        // Marcar la solicitud como failed sin ocultar el error original
        try {
          await stylistRepository.markRequestFailed({
            requestId: createdRequest.id,
            userId,
          });
        } catch (markErr) {
          console.error('[Stylist] No se pudo marcar la solicitud como failed:', {
            requestId: String(createdRequest.id),
            code: typeof markErr?.code === 'string' ? markErr.code : undefined,
          });
        }

        if (err instanceof AppError) {
          throw err;
        }

        console.error('[Stylist] Error inesperado durante la generación de outfits:', {
          requestId: String(createdRequest.id),
          name: err?.name || 'Error',
          code: typeof err?.code === 'string' ? err.code : undefined,
        });

        throw AppError.stylistGenerationFailed();
      }
    },

    async listStylistRequests(userId, rawQuery) {
      const parsed = listStylistRequestsQuerySchema.safeParse(rawQuery || {});
      if (!parsed.success) {
        throw AppError.validationError(formatZodIssues(parsed.error.issues || []));
      }

      const page = parsed.data.page ?? 1;
      const limit = parsed.data.limit ?? 20;

      const { rows, total } = await stylistRepository.listRequestsByUser({
        userId,
        page,
        limit,
      });

      return {
        data: rows.map(toStylistRequestDto),
        pagination: {
          page,
          limit,
          total,
          totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        },
      };
    },

    async getStylistRequestById(userId, requestId) {
      assertNumericId(requestId, 'id');

      const requestRow = await stylistRepository.findRequestByIdForUser({
        requestId,
        userId,
      });
      if (!requestRow) {
        throw AppError.notFound('La solicitud al estilista indicada no existe.');
      }

      const outfits = await outfitsService.getOutfitsByRequestId(userId, requestRow.id);

      return {
        request: toStylistRequestDto(requestRow),
        outfits,
      };
    },
  };
}

module.exports = {
  createStylistService,
};
