'use strict';

const { pool: defaultPool } = require('../../config/database');

function escapeLikePattern(raw) {
  return raw.replace(/[\\%_]/g, '\\$&');
}

function createWardrobeRepository(pgPool = defaultPool) {
  return {
    // ── Categorías fijas ────────────────────────────────────────────────────

    async findAllActiveCategories() {
      const result = await pgPool.query(
        `SELECT id, codigo, nombre, rol_outfit
         FROM categorias_prenda
         WHERE activa = TRUE
         ORDER BY id ASC`
      );
      return result.rows;
    },

    async findActiveCategoryById(categoryId, queryable = pgPool) {
      const result = await queryable.query(
        `SELECT id, codigo, nombre, rol_outfit
         FROM categorias_prenda
         WHERE id = $1 AND activa = TRUE`,
        [categoryId]
      );
      return result.rows[0] || null;
    },

    // ── Subcategorías ───────────────────────────────────────────────────────

    async findVisibleSubcategoriesByCategory(categoryId, userId) {
      const result = await pgPool.query(
        `SELECT id, categoria_id, usuario_id, nombre, es_predeterminada, activa
         FROM subcategorias_prenda
         WHERE categoria_id = $1
           AND activa = TRUE
           AND (es_predeterminada = TRUE OR usuario_id = $2)
         ORDER BY es_predeterminada DESC, LOWER(nombre) ASC, id ASC`,
        [categoryId, userId]
      );
      return result.rows;
    },

    async findSubcategoryById(subcategoryId, queryable = pgPool) {
      const result = await queryable.query(
        `SELECT id, categoria_id, usuario_id, nombre, es_predeterminada, activa
         FROM subcategorias_prenda
         WHERE id = $1`,
        [subcategoryId]
      );
      return result.rows[0] || null;
    },

    async findUsableSubcategoryForUser({ subcategoryId, categoryId, userId }, queryable = pgPool) {
      const result = await queryable.query(
        `SELECT id, categoria_id, usuario_id, nombre, es_predeterminada, activa
         FROM subcategorias_prenda
         WHERE id = $1
           AND categoria_id = $2
           AND activa = TRUE
           AND (es_predeterminada = TRUE OR usuario_id = $3)`,
        [subcategoryId, categoryId, userId]
      );
      return result.rows[0] || null;
    },

    async existsConflictingSubcategoryName({ categoryId, userId, name, excludeId = null }, queryable = pgPool) {
      const result = await queryable.query(
        `SELECT 1
         FROM subcategorias_prenda
         WHERE categoria_id = $1
           AND activa = TRUE
           AND LOWER(nombre) = LOWER($2)
           AND (es_predeterminada = TRUE OR usuario_id = $3)
           AND ($4::bigint IS NULL OR id <> $4)
         LIMIT 1`,
        [categoryId, name, userId, excludeId]
      );
      return result.rowCount > 0;
    },

    async createCustomSubcategory({ categoryId, userId, name }) {
      const result = await pgPool.query(
        `INSERT INTO subcategorias_prenda (categoria_id, usuario_id, nombre, es_predeterminada, activa)
         VALUES ($1, $2, $3, FALSE, TRUE)
         RETURNING id, categoria_id, usuario_id, nombre, es_predeterminada, activa`,
        [categoryId, userId, name]
      );
      return result.rows[0];
    },

    async updateCustomSubcategoryName({ id, userId, name }) {
      const result = await pgPool.query(
        `UPDATE subcategorias_prenda
         SET nombre = $3
         WHERE id = $1
           AND usuario_id = $2
           AND es_predeterminada = FALSE
           AND activa = TRUE
         RETURNING id, categoria_id, usuario_id, nombre, es_predeterminada, activa`,
        [id, userId, name]
      );
      return result.rows[0] || null;
    },

    async deactivateCustomSubcategory({ id, userId }) {
      const result = await pgPool.query(
        `UPDATE subcategorias_prenda
         SET activa = FALSE
         WHERE id = $1
           AND usuario_id = $2
           AND es_predeterminada = FALSE
           AND activa = TRUE
         RETURNING id`,
        [id, userId]
      );
      return result.rowCount === 1;
    },

    // ── Archivos temporales ─────────────────────────────────────────────────

    async createTemporaryUpload({ userId, storageKey, mimeType, sizeBytes, expiresAt }) {
      const result = await pgPool.query(
        `INSERT INTO archivos_subidos (
           usuario_id,
           storage_key,
           proposito,
           mime_type,
           tamano_bytes,
           estado,
           fecha_expiracion
         )
         VALUES ($1, $2, 'garment_image', $3, $4, 'temporary', $5)
         RETURNING id, usuario_id, storage_key, proposito, mime_type, tamano_bytes, estado, fecha_creacion, fecha_expiracion`,
        [userId, storageKey, mimeType, sizeBytes, expiresAt]
      );
      return result.rows[0];
    },

    async countActivePendingTemporaryUploads(userId) {
      const result = await pgPool.query(
        `SELECT COUNT(*)::int AS total
         FROM archivos_subidos
         WHERE usuario_id = $1
           AND proposito = 'garment_image'
           AND estado = 'temporary'
           AND fecha_expiracion > NOW()`,
        [userId]
      );
      return result.rows[0] ? result.rows[0].total : 0;
    },

    async countActiveGarmentsForUser(userId, queryable = pgPool) {
      const result = await queryable.query(
        `SELECT COUNT(*)::int AS total
         FROM prendas
         WHERE usuario_id = $1
           AND estado <> 'deleted'`,
        [userId]
      );
      return result.rows[0] ? result.rows[0].total : 0;
    },

    async findValidTemporaryUploadForUser({ uploadId, userId }) {
      const result = await pgPool.query(
        `SELECT id, usuario_id, storage_key, mime_type, tamano_bytes, estado, fecha_expiracion
         FROM archivos_subidos
         WHERE id = $1
           AND usuario_id = $2
           AND proposito = 'garment_image'
           AND estado = 'temporary'
           AND fecha_expiracion > NOW()`,
        [uploadId, userId]
      );
      return result.rows[0] || null;
    },

    async findUploadForAnalysis({ uploadId, userId }) {
      const result = await pgPool.query(
        `SELECT
           id,
           usuario_id,
           storage_key,
           proposito,
           mime_type,
           tamano_bytes,
           estado,
           atributos_ia_preliminares,
           (fecha_expiracion IS NOT NULL AND fecha_expiracion > NOW()) AS not_expired
         FROM archivos_subidos
         WHERE id = $1
           AND usuario_id = $2`,
        [uploadId, userId]
      );
      return result.rows[0] || null;
    },

    async savePreliminaryAiAttributes({ uploadId, userId, aiAttributes }) {
      const result = await pgPool.query(
        `UPDATE archivos_subidos
         SET atributos_ia_preliminares = COALESCE(atributos_ia_preliminares, $3::jsonb)
         WHERE id = $1
           AND usuario_id = $2
           AND proposito = 'garment_image'
           AND estado = 'temporary'
           AND fecha_expiracion > NOW()
         RETURNING id, atributos_ia_preliminares`,
        [uploadId, userId, JSON.stringify(aiAttributes)]
      );
      return result.rows[0] || null;
    },

    // ── Prendas ─────────────────────────────────────────────────────────────

    async createGarmentWithUploadTransaction({
      userId,
      uploadId,
      garmentData,
      onValidateUpload,
      onValidateCategory,
      onValidateSubcategory,
      onValidateGarmentQuota,
    }) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        // 0. Validar cuota opcional de prendas activas por cuenta (si está configurada)
        if (typeof onValidateGarmentQuota === 'function') {
          const activeCount = await this.countActiveGarmentsForUser(userId, client);
          onValidateGarmentQuota(activeCount);
        }

        // 1. Validar categoría fija activa
        const category = await this.findActiveCategoryById(garmentData.categoryId, client);
        onValidateCategory(category);

        // 2. Validar subcategoría (pertenencia a categoría + predeterminada o propia)
        if (garmentData.subcategoryId !== null && garmentData.subcategoryId !== undefined) {
          const subcategory = await this.findUsableSubcategoryForUser(
            {
              subcategoryId: garmentData.subcategoryId,
              categoryId: garmentData.categoryId,
              userId,
            },
            client
          );
          onValidateSubcategory(subcategory);
        }

        // 3. Bloquear archivo temporal de la usuaria para diferenciar 404 vs 409 y serializar concurrencia
        const uploadResult = await client.query(
          `SELECT
             id,
             estado,
             proposito,
             atributos_ia_preliminares,
             (fecha_expiracion IS NOT NULL AND fecha_expiracion > NOW()) AS not_expired
           FROM archivos_subidos
           WHERE id = $1 AND usuario_id = $2
           FOR UPDATE`,
          [uploadId, userId]
        );
        const uploadRow = uploadResult.rows[0] || null;
        onValidateUpload(uploadRow);

        // 4. Insertar prenda (copiando atributos_ia_preliminares si existieran)
        const garmentResult = await client.query(
          `INSERT INTO prendas (
             usuario_id,
             categoria_id,
             subcategoria_id,
             archivo_id,
             nombre,
             descripcion,
             color_principal,
             colores_secundarios,
             estampado,
             material,
             temporadas,
             estilos_asociados,
             atributos_ia,
             estado
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, 'available'
           )
           RETURNING *`,
          [
            userId,
            garmentData.categoryId,
            garmentData.subcategoryId ?? null,
            uploadId,
            garmentData.name,
            garmentData.description ?? null,
            garmentData.mainColor,
            JSON.stringify(garmentData.secondaryColors ?? []),
            garmentData.pattern ?? null,
            garmentData.material ?? null,
            JSON.stringify(garmentData.seasons ?? []),
            JSON.stringify(garmentData.associatedStyles ?? []),
            uploadRow.atributos_ia_preliminares
              ? JSON.stringify(uploadRow.atributos_ia_preliminares)
              : null,
          ]
        );
        const createdGarment = garmentResult.rows[0];

        // 5. Transición atómica y condicional del archivo temporal a 'attached'
        const attachResult = await client.query(
          `UPDATE archivos_subidos
           SET
             estado = 'attached',
             entidad_tipo = 'garment',
             entidad_id = $3,
             fecha_expiracion = NULL
           WHERE id = $1
             AND usuario_id = $2
             AND estado = 'temporary'
             AND fecha_expiracion > NOW()`,
          [uploadId, userId, createdGarment.id]
        );

        if (attachResult.rowCount !== 1) {
          onValidateUpload({ ...uploadRow, estado: 'expired', not_expired: false });
        }

        await client.query('COMMIT');
        return createdGarment;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async listActiveGarments({
      userId,
      page,
      limit,
      categoryId,
      subcategoryId,
      status,
      color,
      search,
    }) {
      const conditions = ['usuario_id = $1', 'fecha_eliminacion IS NULL'];
      const params = [userId];

      if (categoryId) {
        params.push(categoryId);
        conditions.push(`categoria_id = $${params.length}`);
      }

      if (subcategoryId) {
        params.push(subcategoryId);
        conditions.push(`subcategoria_id = $${params.length}`);
      }

      if (status) {
        params.push(status);
        conditions.push(`estado = $${params.length}`);
      }

      if (color) {
        params.push(color);
        const idx = params.length;
        conditions.push(`(color_principal = $${idx} OR colores_secundarios ? $${idx})`);
      }

      if (search && search.length > 0) {
        params.push(`%${escapeLikePattern(search)}%`);
        const idx = params.length;
        conditions.push(
          `(nombre ILIKE $${idx} ESCAPE '\\' OR COALESCE(descripcion, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(material, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(estampado, '') ILIKE $${idx} ESCAPE '\\')`
        );
      }

      const whereClause = conditions.join(' AND ');

      const countResult = await pgPool.query(
        `SELECT COUNT(*)::int AS total
         FROM prendas
         WHERE ${whereClause}`,
        params
      );
      const total = countResult.rows[0].total;

      const offset = (page - 1) * limit;
      const listParams = [...params, limit, offset];

      const listResult = await pgPool.query(
        `SELECT *
         FROM prendas
         WHERE ${whereClause}
         ORDER BY fecha_registro DESC, id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        listParams
      );

      return {
        rows: listResult.rows,
        total,
      };
    },

    async findActiveGarmentById({ garmentId, userId }) {
      const result = await pgPool.query(
        `SELECT *
         FROM prendas
         WHERE id = $1
           AND usuario_id = $2
           AND fecha_eliminacion IS NULL`,
        [garmentId, userId]
      );
      return result.rows[0] || null;
    },

    async findGarmentImageForUser({ garmentId, userId }) {
      // Permite servir la imagen de prendas eliminadas lógicamente para conservar outfits históricos de la misma usuaria
      const result = await pgPool.query(
        `SELECT
           p.id AS prenda_id,
           a.storage_key,
           a.mime_type
         FROM prendas p
         JOIN archivos_subidos a
           ON a.id = p.archivo_id
          AND a.usuario_id = p.usuario_id
         WHERE p.id = $1
           AND p.usuario_id = $2
           AND a.estado = 'attached'`,
        [garmentId, userId]
      );
      return result.rows[0] || null;
    },

    async updateActiveGarment({ garmentId, userId, garmentData, onValidateCategory, onValidateSubcategory }) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        const category = await this.findActiveCategoryById(garmentData.categoryId, client);
        onValidateCategory(category);

        if (garmentData.subcategoryId !== null && garmentData.subcategoryId !== undefined) {
          const subcategory = await this.findUsableSubcategoryForUser(
            {
              subcategoryId: garmentData.subcategoryId,
              categoryId: garmentData.categoryId,
              userId,
            },
            client
          );
          onValidateSubcategory(subcategory);
        }

        const result = await client.query(
          `UPDATE prendas
           SET
             categoria_id = $3,
             subcategoria_id = $4,
             nombre = $5,
             descripcion = $6,
             color_principal = $7,
             colores_secundarios = $8::jsonb,
             estampado = $9,
             material = $10,
             temporadas = $11::jsonb,
             estilos_asociados = $12::jsonb
           WHERE id = $1
             AND usuario_id = $2
             AND fecha_eliminacion IS NULL
           RETURNING *`,
          [
            garmentId,
            userId,
            garmentData.categoryId,
            garmentData.subcategoryId ?? null,
            garmentData.name,
            garmentData.description ?? null,
            garmentData.mainColor,
            JSON.stringify(garmentData.secondaryColors ?? []),
            garmentData.pattern ?? null,
            garmentData.material ?? null,
            JSON.stringify(garmentData.seasons ?? []),
            JSON.stringify(garmentData.associatedStyles ?? []),
          ]
        );

        await client.query('COMMIT');
        return result.rows[0] || null;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async updateActiveGarmentStatus({ garmentId, userId, status }) {
      const result = await pgPool.query(
        `UPDATE prendas
         SET estado = $3
         WHERE id = $1
           AND usuario_id = $2
           AND fecha_eliminacion IS NULL
         RETURNING id, estado`,
        [garmentId, userId, status]
      );
      return result.rows[0] || null;
    },

    async softDeleteGarment({ garmentId, userId }) {
      const result = await pgPool.query(
        `UPDATE prendas
         SET fecha_eliminacion = NOW()
         WHERE id = $1
           AND usuario_id = $2
           AND fecha_eliminacion IS NULL
         RETURNING id`,
        [garmentId, userId]
      );
      return result.rowCount === 1;
    },

    // ── Interfaces internas para M4 Estilista (nunca expuestas en rutas públicas) ──

    async findAvailableGarmentsWithRoleByUserId(userId) {
      const result = await pgPool.query(
        `SELECT
           p.id,
           p.usuario_id,
           p.categoria_id,
           p.subcategoria_id,
           p.nombre,
           p.descripcion,
           p.color_principal,
           p.colores_secundarios,
           p.estampado,
           p.material,
           p.temporadas,
           p.estilos_asociados,
           p.estado,
           p.fecha_registro,
           p.fecha_eliminacion,
           c.codigo AS categoria_codigo,
           c.nombre AS categoria_nombre,
           c.rol_outfit
         FROM prendas p
         JOIN categorias_prenda c
           ON c.id = p.categoria_id
          AND c.activa = TRUE
         WHERE p.usuario_id = $1
           AND p.estado = 'available'
           AND p.fecha_eliminacion IS NULL
         ORDER BY p.id ASC`,
        [userId]
      );
      return result.rows;
    },

    async findGarmentsWithRoleByIdsForUser({ userId, garmentIds }) {
      if (!Array.isArray(garmentIds) || garmentIds.length === 0) {
        return [];
      }
      const result = await pgPool.query(
        `SELECT
           p.id,
           p.usuario_id,
           p.categoria_id,
           p.subcategoria_id,
           p.nombre,
           p.descripcion,
           p.color_principal,
           p.colores_secundarios,
           p.estampado,
           p.material,
           p.temporadas,
           p.estilos_asociados,
           p.estado,
           p.fecha_registro,
           p.fecha_eliminacion,
           c.codigo AS categoria_codigo,
           c.nombre AS categoria_nombre,
           c.rol_outfit
         FROM prendas p
         JOIN categorias_prenda c
           ON c.id = p.categoria_id
          AND c.activa = TRUE
         WHERE p.usuario_id = $1
           AND p.id = ANY($2::bigint[])
         ORDER BY p.id ASC`,
        [userId, garmentIds]
      );
      return result.rows;
    },
  };
}

module.exports = {
  createWardrobeRepository,
};
