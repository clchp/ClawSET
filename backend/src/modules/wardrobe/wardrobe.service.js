'use strict';

const env = require('../../config/env');
const AppError = require('../../shared/errors/AppError');
const { formatZodIssues } = require('../../middlewares/validate');
const { detectImageMimeFromMagicBytes } = require('../../shared/storage/imageProcessor');
const { VisionProviderError, VISION_ERROR_CODES } = require('../intelligence/providers/visionProvider.contract');
const { createDisabledVisionProvider } = require('../intelligence/providers/disabledVision.provider');
const { createGarmentVisionService } = require('../intelligence/vision/garmentVision.service');
const { listGarmentsQuerySchema } = require('./wardrobe.schemas');
const {
  toCategoryDto,
  toSubcategoryDto,
  toTempUploadDto,
  toGarmentDto,
} = require('./wardrobe.mapper');

function assertNumericId(raw, fieldName) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw AppError.validationError([
      { field: fieldName, message: 'El identificador debe ser una cadena numérica válida.' },
    ]);
  }
  return raw;
}

function createWardrobeService({
  wardrobeRepository,
  storageService,
  garmentVisionService = createGarmentVisionService({
    visionProvider: createDisabledVisionProvider(),
  }),
  envConfig = env,
}) {
  return {
    // ── Categorías y subcategorías ──────────────────────────────────────────

    async listCategories() {
      const rows = await wardrobeRepository.findAllActiveCategories();
      return rows.map(toCategoryDto);
    },

    async listSubcategoriesByCategory(categoryId, userId) {
      assertNumericId(categoryId, 'categoryId');

      const category = await wardrobeRepository.findActiveCategoryById(categoryId);
      if (!category) {
        throw AppError.categoryNotFound();
      }

      const rows = await wardrobeRepository.findVisibleSubcategoriesByCategory(categoryId, userId);
      return rows.map(toSubcategoryDto);
    },

    async createSubcategory(userId, { categoryId, name }) {
      const category = await wardrobeRepository.findActiveCategoryById(categoryId);
      if (!category) {
        throw AppError.categoryNotFound();
      }

      const conflict = await wardrobeRepository.existsConflictingSubcategoryName({
        categoryId,
        userId,
        name,
      });
      if (conflict) {
        throw AppError.subcategoryAlreadyExists();
      }

      try {
        const created = await wardrobeRepository.createCustomSubcategory({
          categoryId,
          userId,
          name,
        });
        return toSubcategoryDto(created);
      } catch (err) {
        if (err && err.code === '23505' && (err.constraint === 'uq_subcat_custom' || err.constraint === 'uq_subcat_default')) {
          throw AppError.subcategoryAlreadyExists();
        }
        throw err;
      }
    },

    async updateSubcategory(userId, subcategoryId, { name }) {
      assertNumericId(subcategoryId, 'id');

      const existing = await wardrobeRepository.findSubcategoryById(subcategoryId);
      if (!existing || !existing.activa) {
        throw AppError.notFound();
      }

      if (existing.es_predeterminada) {
        throw AppError.forbidden('No puedes modificar una subcategoría predeterminada de ClawSET.');
      }

      if (String(existing.usuario_id) !== String(userId)) {
        throw AppError.notFound();
      }

      const conflict = await wardrobeRepository.existsConflictingSubcategoryName({
        categoryId: existing.categoria_id,
        userId,
        name,
        excludeId: existing.id,
      });
      if (conflict) {
        throw AppError.subcategoryAlreadyExists();
      }

      try {
        const updated = await wardrobeRepository.updateCustomSubcategoryName({
          id: existing.id,
          userId,
          name,
        });
        if (!updated) {
          throw AppError.notFound();
        }
        return toSubcategoryDto(updated);
      } catch (err) {
        if (err && err.code === '23505' && (err.constraint === 'uq_subcat_custom' || err.constraint === 'uq_subcat_default')) {
          throw AppError.subcategoryAlreadyExists();
        }
        throw err;
      }
    },

    async deleteSubcategory(userId, subcategoryId) {
      assertNumericId(subcategoryId, 'id');

      const existing = await wardrobeRepository.findSubcategoryById(subcategoryId);
      if (!existing || !existing.activa) {
        throw AppError.notFound();
      }

      if (existing.es_predeterminada) {
        throw AppError.forbidden('No puedes eliminar una subcategoría predeterminada de ClawSET.');
      }

      if (String(existing.usuario_id) !== String(userId)) {
        throw AppError.notFound();
      }

      const deactivated = await wardrobeRepository.deactivateCustomSubcategory({
        id: existing.id,
        userId,
      });
      if (!deactivated) {
        throw AppError.notFound();
      }
    },

    // ── Archivos temporales ─────────────────────────────────────────────────

    async uploadTemporaryGarmentImage(userId, rawBuffer) {
      const maxPendingUploads = envConfig.maxPendingTempUploadsPerUser || 0;
      if (
        maxPendingUploads > 0 &&
        typeof wardrobeRepository.countActivePendingTemporaryUploads === 'function'
      ) {
        const pendingCount = await wardrobeRepository.countActivePendingTemporaryUploads(userId);
        if (pendingCount >= maxPendingUploads) {
          throw AppError.domainValidationError(
            [],
            'Has alcanzado el límite de cargas temporales pendientes. Guarda tus prendas o espera a que expiren antes de subir más.'
          );
        }
      }

      const saved = await storageService.processAndSaveImage(rawBuffer);
      const expiresAt = new Date(Date.now() + envConfig.tempUploadTtlMinutes * 60 * 1000);

      try {
        const row = await wardrobeRepository.createTemporaryUpload({
          userId,
          storageKey: saved.storageKey,
          mimeType: saved.mimeType,
          sizeBytes: saved.sizeBytes,
          expiresAt,
        });
        return toTempUploadDto(row);
      } catch (err) {
        // Si falla PostgreSQL tras escribir en disco, limpiar inmediatamente el binario huérfano
        try {
          await storageService.delete(saved.storageKey);
        } catch {
          // No ocultar el error original de base de datos
        }
        throw err;
      }
    },

    async getTemporaryUploadImageStream(userId, uploadId) {
      assertNumericId(uploadId, 'uploadId');

      const row = await wardrobeRepository.findValidTemporaryUploadForUser({
        uploadId,
        userId,
      });
      if (!row) {
        throw AppError.notFound();
      }

      try {
        const stream = await storageService.getReadStream(row.storage_key);
        return {
          stream,
          mimeType: row.mime_type,
        };
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          throw AppError.notFound();
        }
        throw err;
      }
    },

    async analyzeTemporaryGarmentImage(userId, uploadId) {
      assertNumericId(uploadId, 'uploadId');

      const assertUsableUpload = async () => {
        const row = await wardrobeRepository.findUploadForAnalysis({ uploadId, userId });
        if (!row) {
          throw AppError.notFound();
        }
        if (
          row.proposito !== 'garment_image' ||
          row.estado !== 'temporary' ||
          !row.not_expired
        ) {
          throw AppError.uploadNotAvailable();
        }
        return row;
      };

      // Verificar propiedad, propósito, estado y expiración antes de invocar cualquier lógica de visión
      await assertUsableUpload();

      try {
        const analysis = await garmentVisionService.analyzeGarmentWithCache({
          cacheKey: `${String(userId)}:${String(uploadId)}`,
          readCached: async () => {
            const current = await assertUsableUpload();
            return current.atributos_ia_preliminares || null;
          },
          loadInput: async () => {
            const current = await assertUsableUpload();
            let buffer;
            try {
              buffer = await storageService.read(current.storage_key);
            } catch (err) {
              if (err && err.code === 'ENOENT') {
                throw AppError.notFound();
              }
              throw err;
            }

            const detectedMime = detectImageMimeFromMagicBytes(buffer);
            if (!detectedMime || detectedMime !== current.mime_type) {
              throw AppError.unsupportedMediaType(
                'El archivo almacenado no corresponde a una imagen JPEG, PNG o WebP válida.'
              );
            }

            const categories = await this.listCategories();
            return {
              buffer,
              mimeType: detectedMime,
              categories,
            };
          },
          saveCached: async (normalizedAttributes) => {
            const saved = await wardrobeRepository.savePreliminaryAiAttributes({
              uploadId,
              userId,
              aiAttributes: normalizedAttributes,
            });
            if (!saved) {
              throw AppError.uploadNotAvailable();
            }
          },
        });

        return {
          uploadId: String(uploadId),
          suggestedAttributes: analysis.suggestedAttributes,
          requiresUserConfirmation: true,
        };
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        if (err instanceof VisionProviderError) {
          if (err.code === VISION_ERROR_CODES.PROVIDER_DISABLED) {
            throw AppError.imageAnalysisFailed(
              'El análisis visual con IA está desactivado en este entorno. Puedes completar los atributos de la prenda manualmente.'
            );
          }
          throw AppError.imageAnalysisFailed();
        }
        throw AppError.imageAnalysisFailed();
      }
    },

    // ── Prendas ─────────────────────────────────────────────────────────────

    async createGarment(userId, payload) {
      const maxGarments = envConfig.maxGarmentsPerUser || 0;
      const created = await wardrobeRepository.createGarmentWithUploadTransaction({
        userId,
        uploadId: payload.uploadId,
        garmentData: payload,
        onValidateGarmentQuota:
          maxGarments > 0
            ? (activeCount) => {
                if (activeCount >= maxGarments) {
                  throw AppError.domainValidationError(
                    [],
                    `Has alcanzado el límite máximo de ${maxGarments} prendas activas permitidas en tu cuenta.`
                  );
                }
              }
            : undefined,
        onValidateCategory(category) {
          if (!category) {
            throw AppError.categoryNotFound();
          }
        },
        onValidateSubcategory(subcategory) {
          if (!subcategory) {
            throw AppError.invalidSubcategory();
          }
        },
        onValidateUpload(uploadRow) {
          if (!uploadRow) {
            throw AppError.notFound();
          }
          if (
            uploadRow.proposito !== 'garment_image' ||
            uploadRow.estado !== 'temporary' ||
            !uploadRow.not_expired
          ) {
            throw AppError.uploadNotAvailable();
          }
        },
      });

      return toGarmentDto(created, { includeAiAttributes: true });
    },

    async listGarments(userId, rawQuery) {
      const parsed = listGarmentsQuerySchema.safeParse(rawQuery || {});
      if (!parsed.success) {
        throw AppError.validationError(formatZodIssues(parsed.error.issues || []));
      }

      const page = parsed.data.page ?? 1;
      const limit = parsed.data.limit ?? 20;

      const { rows, total } = await wardrobeRepository.listActiveGarments({
        userId,
        page,
        limit,
        categoryId: parsed.data.categoryId,
        subcategoryId: parsed.data.subcategoryId,
        status: parsed.data.status,
        color: parsed.data.color,
        search: parsed.data.search,
      });

      return {
        data: rows.map((r) => toGarmentDto(r, { includeAiAttributes: false })),
        pagination: {
          page,
          limit,
          total,
          totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        },
      };
    },

    async getGarmentById(userId, garmentId) {
      assertNumericId(garmentId, 'id');

      const row = await wardrobeRepository.findActiveGarmentById({ garmentId, userId });
      if (!row) {
        throw AppError.notFound();
      }

      return toGarmentDto(row, { includeAiAttributes: true });
    },

    async getGarmentImageStream(userId, garmentId) {
      assertNumericId(garmentId, 'id');

      const row = await wardrobeRepository.findGarmentImageForUser({ garmentId, userId });
      if (!row) {
        throw AppError.notFound();
      }

      try {
        const stream = await storageService.getReadStream(row.storage_key);
        return {
          stream,
          mimeType: row.mime_type,
        };
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          throw AppError.notFound();
        }
        throw err;
      }
    },

    async analyzeTemporaryGarmentImage(userId, uploadId) {
      assertNumericId(uploadId, 'uploadId');

      const assertUsableUpload = async () => {
        const row = await wardrobeRepository.findUploadForAnalysis({ uploadId, userId });
        if (!row) {
          throw AppError.notFound();
        }
        if (
          row.proposito !== 'garment_image' ||
          row.estado !== 'temporary' ||
          !row.not_expired
        ) {
          throw AppError.uploadNotAvailable();
        }
        return row;
      };

      // Verificar propiedad, propósito, estado y expiración antes de invocar cualquier lógica de visión
      await assertUsableUpload();

      try {
        const analysis = await garmentVisionService.analyzeGarmentWithCache({
          cacheKey: `${String(userId)}:${String(uploadId)}`,
          readCached: async () => {
            const current = await assertUsableUpload();
            return current.atributos_ia_preliminares || null;
          },
          loadInput: async () => {
            const current = await assertUsableUpload();
            let buffer;
            try {
              buffer = await storageService.read(current.storage_key);
            } catch (err) {
              if (err && err.code === 'ENOENT') {
                throw AppError.notFound();
              }
              throw err;
            }

            const detectedMime = detectImageMimeFromMagicBytes(buffer);
            if (!detectedMime || detectedMime !== current.mime_type) {
              throw AppError.unsupportedMediaType(
                'El archivo almacenado no corresponde a una imagen JPEG, PNG o WebP válida.'
              );
            }

            const categories = await this.listCategories();
            return {
              buffer,
              mimeType: detectedMime,
              categories,
            };
          },
          saveCached: async (normalizedAttributes) => {
            const saved = await wardrobeRepository.savePreliminaryAiAttributes({
              uploadId,
              userId,
              aiAttributes: normalizedAttributes,
            });
            if (!saved) {
              throw AppError.uploadNotAvailable();
            }
          },
        });

        return {
          uploadId: String(uploadId),
          suggestedAttributes: analysis.suggestedAttributes,
          requiresUserConfirmation: true,
        };
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        if (err instanceof VisionProviderError) {
          if (err.code === VISION_ERROR_CODES.PROVIDER_DISABLED) {
            throw AppError.imageAnalysisFailed(
              'El análisis visual con IA está desactivado en este entorno. Puedes completar los atributos de la prenda manualmente.'
            );
          }
          throw AppError.imageAnalysisFailed();
        }
        throw AppError.imageAnalysisFailed();
      }
    },

    async updateGarment(userId, garmentId, payload) {
      assertNumericId(garmentId, 'id');

      const updated = await wardrobeRepository.updateActiveGarment({
        garmentId,
        userId,
        garmentData: payload,
        onValidateCategory(category) {
          if (!category) {
            throw AppError.categoryNotFound();
          }
        },
        onValidateSubcategory(subcategory) {
          if (!subcategory) {
            throw AppError.invalidSubcategory();
          }
        },
      });

      if (!updated) {
        throw AppError.notFound();
      }

      return toGarmentDto(updated, { includeAiAttributes: true });
    },

    async updateGarmentStatus(userId, garmentId, { status }) {
      assertNumericId(garmentId, 'id');

      const updated = await wardrobeRepository.updateActiveGarmentStatus({
        garmentId,
        userId,
        status,
      });

      if (!updated) {
        throw AppError.notFound();
      }

      return {
        id: String(updated.id),
        status: updated.estado,
      };
    },

    async deleteGarment(userId, garmentId) {
      assertNumericId(garmentId, 'id');

      const deleted = await wardrobeRepository.softDeleteGarment({ garmentId, userId });
      if (!deleted) {
        throw AppError.notFound();
      }
    },

    // ── Interfaces internas para M4 Estilista (Etapa 7) ─────────────────────

    async getInternalAvailableGarmentsForStylist(userId) {
      const rows = await wardrobeRepository.findAvailableGarmentsWithRoleByUserId(userId);
      return rows.map((row) => ({
        id: String(row.id),
        userId: String(row.usuario_id),
        name: row.nombre,
        description: row.descripcion ?? null,
        categoryId: String(row.categoria_id),
        categoryCode: row.categoria_codigo,
        categoryName: row.categoria_nombre,
        subcategoryId:
          row.subcategoria_id !== null && row.subcategoria_id !== undefined
            ? String(row.subcategoria_id)
            : null,
        outfitRole: row.rol_outfit,
        mainColor: row.color_principal,
        secondaryColors: Array.isArray(row.colores_secundarios) ? row.colores_secundarios : [],
        pattern: row.estampado ?? null,
        material: row.material ?? null,
        seasons: Array.isArray(row.temporadas) ? row.temporadas : [],
        associatedStyles: Array.isArray(row.estilos_asociados) ? row.estilos_asociados : [],
        status: row.estado,
        isDeleted: row.fecha_eliminacion !== null && row.fecha_eliminacion !== undefined,
        imageUrl: `/api/v1/garments/${String(row.id)}/image`,
      }));
    },

    async getInternalGarmentsByIdsForStylist(userId, garmentIds) {
      const rows = await wardrobeRepository.findGarmentsWithRoleByIdsForUser({ userId, garmentIds });
      return rows.map((row) => ({
        id: String(row.id),
        userId: String(row.usuario_id),
        name: row.nombre,
        description: row.descripcion ?? null,
        categoryId: String(row.categoria_id),
        categoryCode: row.categoria_codigo,
        categoryName: row.categoria_nombre,
        subcategoryId:
          row.subcategoria_id !== null && row.subcategoria_id !== undefined
            ? String(row.subcategoria_id)
            : null,
        outfitRole: row.rol_outfit,
        mainColor: row.color_principal,
        secondaryColors: Array.isArray(row.colores_secundarios) ? row.colores_secundarios : [],
        pattern: row.estampado ?? null,
        material: row.material ?? null,
        seasons: Array.isArray(row.temporadas) ? row.temporadas : [],
        associatedStyles: Array.isArray(row.estilos_asociados) ? row.estilos_asociados : [],
        status: row.estado,
        isDeleted: row.fecha_eliminacion !== null && row.fecha_eliminacion !== undefined,
        imageUrl: `/api/v1/garments/${String(row.id)}/image`,
      }));
    },
  };
}

module.exports = {
  createWardrobeService,
};
