'use strict';

const { pool: defaultPool } = require('../../config/database');

async function loadElementsForOutfitIds(queryable, outfitIds, userId) {
  if (!Array.isArray(outfitIds) || outfitIds.length === 0) {
    return new Map();
  }

  const elemRes = await queryable.query(
    `SELECT
       oe.*,
       p.nombre AS prenda_nombre,
       p.categoria_id AS prenda_categoria_id,
       c.nombre AS prenda_categoria_nombre,
       p.color_principal AS prenda_color_principal,
       p.estado AS prenda_estado,
       p.fecha_eliminacion AS prenda_fecha_eliminacion
     FROM outfit_elementos oe
     LEFT JOIN prendas p
       ON p.id = oe.prenda_id
      AND p.usuario_id = oe.usuario_id
     LEFT JOIN categorias_prenda c
       ON c.id = p.categoria_id
     WHERE oe.outfit_id = ANY($1::bigint[])
       AND oe.usuario_id = $2
     ORDER BY oe.outfit_id ASC, oe.posicion ASC, oe.id ASC`,
    [outfitIds, userId]
  );

  const byOutfit = new Map();
  for (const row of elemRes.rows) {
    const key = String(row.outfit_id);
    if (!byOutfit.has(key)) {
      byOutfit.set(key, []);
    }
    byOutfit.get(key).push(row);
  }
  return byOutfit;
}

async function loadRatingsForOutfitIds(queryable, outfitIds, userId) {
  if (!Array.isArray(outfitIds) || outfitIds.length === 0) {
    return new Map();
  }

  const ratingsRes = await queryable.query(
    `SELECT
       id,
       usuario_id,
       outfit_id,
       puntuacion,
       le_gusta,
       comentario,
       fecha_valoracion,
       fecha_actualizacion
     FROM valoraciones_outfit
     WHERE outfit_id = ANY($1::bigint[])
       AND usuario_id = $2`,
    [outfitIds, userId]
  );

  if (ratingsRes.rows.length === 0) {
    return new Map();
  }

  const ratingIds = ratingsRes.rows.map((r) => r.id);
  const reasonsRes = await queryable.query(
    `SELECT
       vm.id,
       vm.valoracion_id,
       vm.outfit_id,
       vm.motivo_id,
       vm.outfit_elemento_id,
       m.codigo AS motivo_codigo,
       m.nombre AS motivo_nombre,
       m.polaridad AS motivo_polaridad
     FROM valoracion_motivos vm
     JOIN motivos_valoracion m
       ON m.id = vm.motivo_id
     WHERE vm.valoracion_id = ANY($1::bigint[])
     ORDER BY vm.valoracion_id ASC, vm.id ASC`,
    [ratingIds]
  );

  const reasonsByRatingId = new Map();
  for (const row of reasonsRes.rows) {
    const key = String(row.valoracion_id);
    if (!reasonsByRatingId.has(key)) {
      reasonsByRatingId.set(key, []);
    }
    reasonsByRatingId.get(key).push(row);
  }

  const byOutfitId = new Map();
  for (const ratingRow of ratingsRes.rows) {
    byOutfitId.set(String(ratingRow.outfit_id), {
      rating: ratingRow,
      reasons: reasonsByRatingId.get(String(ratingRow.id)) || [],
    });
  }

  return byOutfitId;
}

async function loadRecentRatingHistoryForPreferences(client, userId, limit = 100) {
  const ratingsRes = await client.query(
    `SELECT
       id,
       outfit_id,
       puntuacion,
       le_gusta,
       fecha_valoracion,
       fecha_actualizacion
     FROM valoraciones_outfit
     WHERE usuario_id = $1
     ORDER BY COALESCE(fecha_actualizacion, fecha_valoracion) DESC, id DESC
     LIMIT $2`,
    [userId, limit]
  );

  if (ratingsRes.rows.length === 0) {
    return [];
  }

  const ratingIds = ratingsRes.rows.map((r) => r.id);
  const outfitIds = Array.from(new Set(ratingsRes.rows.map((r) => r.outfit_id)));

  const [reasonsRes, elementsRes] = await Promise.all([
    client.query(
      `SELECT
         vm.valoracion_id,
         vm.outfit_elemento_id,
         m.codigo AS motivo_codigo
       FROM valoracion_motivos vm
       JOIN motivos_valoracion m
         ON m.id = vm.motivo_id
       WHERE vm.valoracion_id = ANY($1::bigint[])
       ORDER BY vm.valoracion_id ASC, vm.id ASC`,
      [ratingIds]
    ),
    client.query(
      `SELECT
         oe.id,
         oe.outfit_id,
         oe.tipo_elemento,
         oe.rol,
         p.color_principal,
         p.estilos_asociados
       FROM outfit_elementos oe
       LEFT JOIN prendas p
         ON p.id = oe.prenda_id
        AND p.usuario_id = oe.usuario_id
       WHERE oe.outfit_id = ANY($1::bigint[])
         AND oe.usuario_id = $2
       ORDER BY oe.outfit_id ASC, oe.posicion ASC, oe.id ASC`,
      [outfitIds, userId]
    ),
  ]);

  const reasonsByRatingId = new Map();
  for (const r of reasonsRes.rows) {
    const key = String(r.valoracion_id);
    if (!reasonsByRatingId.has(key)) {
      reasonsByRatingId.set(key, []);
    }
    reasonsByRatingId.get(key).push({
      code: r.motivo_codigo,
      outfitElementId:
        r.outfit_elemento_id !== null && r.outfit_elemento_id !== undefined
          ? String(r.outfit_elemento_id)
          : null,
    });
  }

  const elementsByOutfitId = new Map();
  for (const el of elementsRes.rows) {
    const key = String(el.outfit_id);
    if (!elementsByOutfitId.has(key)) {
      elementsByOutfitId.set(key, []);
    }
    elementsByOutfitId.get(key).push({
      id: String(el.id),
      type: el.tipo_elemento,
      role: el.rol,
      mainColor: el.color_principal ?? null,
      associatedStyles: Array.isArray(el.estilos_asociados) ? el.estilos_asociados : [],
    });
  }

  return ratingsRes.rows.map((r) => ({
    ratingId: String(r.id),
    outfitId: String(r.outfit_id),
    score: Number(r.puntuacion),
    liked: Boolean(r.le_gusta),
    ratedAt: r.fecha_valoracion,
    updatedAt: r.fecha_actualizacion,
    reasons: reasonsByRatingId.get(String(r.id)) || [],
    elements: elementsByOutfitId.get(String(r.outfit_id)) || [],
  }));
}

function buildReasonsSignature(reasons = []) {
  return reasons
    .map((r) => `${String(r.reasonId)}:${r.outfitElementId ? String(r.outfitElementId) : ''}`)
    .sort()
    .join('|');
}

/**
 * Inserta un elemento `external_suggestion` y, si incluye una imagen snapshot descargada
 * en esta operación, registra su metadato en `archivos_subidos` (`proposito = 'external_snapshot'`,
 * `estado = 'attached'`, `entidad_tipo = 'outfit_element'`, `entidad_id = elem.id`) dentro
 * de la misma transacción SQL sin duplicar filas si varios elementos comparten el mismo `storageKey`.
 *
 * Semántica de relación 1:N (`archivos_subidos` -> `outfit_elementos`):
 * - Múltiples registros en `outfit_elementos` (versiones históricas u outfits de un mismo lote)
 *   pueden referenciar el mismo `archivo_snapshot_id`.
 * - `archivos_subidos.entidad_id` identifica únicamente el `outfit_elementos.id` creador/origen
 *   del archivo (satisfaciendo `ck_archivos_subidos_asociado_entidad`), NO la lista completa de consumidores.
 * - La fuente de verdad sobre qué elementos usan un snapshot es siempre `outfit_elementos.archivo_snapshot_id`.
 * - Cualquier futura eliminación o recolección de basura debe verificar antes que no existan referencias
 *   en `outfit_elementos` (`SELECT EXISTS (SELECT 1 FROM outfit_elementos WHERE archivo_snapshot_id = $1)`)
 *   antes de eliminar el registro o el archivo físico.
 */
async function insertExternalElementWithSnapshot(
  client,
  { userId, outfitId, position, el, snapshotFileIdByStorageKey }
) {
  let archivoSnapshotId = null;
  let newlyCreatedFileId = null;

  if (el.snapshotFile) {
    const { storageKey, mimeType, sizeBytes } = el.snapshotFile;
    if (snapshotFileIdByStorageKey.has(storageKey)) {
      archivoSnapshotId = snapshotFileIdByStorageKey.get(storageKey);
    } else {
      const fileRes = await client.query(
        `INSERT INTO archivos_subidos (
           usuario_id,
           storage_key,
           proposito,
           mime_type,
           tamano_bytes,
           estado,
           fecha_expiracion
         )
         VALUES ($1, $2, 'external_snapshot', $3, $4, 'temporary', NOW() + INTERVAL '10 minutes')
         RETURNING id`,
        [userId, storageKey, mimeType, sizeBytes]
      );
      archivoSnapshotId = fileRes.rows[0].id;
      newlyCreatedFileId = archivoSnapshotId;
      snapshotFileIdByStorageKey.set(storageKey, archivoSnapshotId);
    }
  }

  const elemRes = await client.query(
    `INSERT INTO outfit_elementos (
       usuario_id,
       outfit_id,
       tipo_elemento,
       prenda_id,
       archivo_snapshot_id,
       datos_snapshot,
       tienda_nombre,
       url_producto,
       estado_disponibilidad,
       fecha_verificacion,
       posicion,
       rol
     )
     VALUES ($1, $2, 'external_suggestion', NULL, $3, $4::jsonb, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      userId,
      outfitId,
      archivoSnapshotId,
      JSON.stringify(el.datosSnapshot),
      el.storeName ?? null,
      el.originalUrl ?? null,
      el.availability ?? 'unknown',
      el.availabilityCheckedAt ?? null,
      position,
      el.role,
    ]
  );

  const insertedRow = elemRes.rows[0];

  if (newlyCreatedFileId !== null) {
    await client.query(
      `UPDATE archivos_subidos
       SET estado = 'attached',
           entidad_tipo = 'outfit_element',
           entidad_id = $2,
           fecha_expiracion = NULL
       WHERE id = $1
         AND usuario_id = $3`,
      [newlyCreatedFileId, insertedRow.id, userId]
    );
  }

  return insertedRow;
}

function createOutfitsRepository(pgPool = defaultPool) {
  return {
    /**
     * Persiste atómicamente todos los outfits V1 generados para una solicitud,
     * sus elementos en `outfit_elementos` (propios `wardrobe_garment` y externos
     * `external_suggestion` con snapshots opcionales en `archivos_subidos`) y la
     * transición de `solicitudes_outfit` a `completed` dentro de una única transacción PostgreSQL.
     */
    async createGeneratedOutfitsForRequest({
      userId,
      requestId,
      generatedOutfits,
      onGarmentUnavailable,
      onInvalidOutfit,
      validateStructure,
    }) {
      const uniqueGarmentIds = Array.from(
        new Set(
          generatedOutfits.flatMap((outfit) =>
            (outfit.elements || [])
              .filter((el) => (el.type || 'wardrobe_garment') === 'wardrobe_garment')
              .map((el) => String(el.garmentId))
          )
        )
      ).sort((a, b) => Number(a) - Number(b));

      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        // 1. Re-verificar y bloquear prendas propias seleccionadas (FOR SHARE) en orden determinista
        const garmentById = new Map();
        if (uniqueGarmentIds.length > 0) {
          const garmentsResult = await client.query(
            `SELECT
               p.id,
               p.usuario_id,
               p.categoria_id,
               p.nombre,
               p.color_principal,
               p.estado,
               p.fecha_eliminacion,
               c.nombre AS categoria_nombre,
               c.rol_outfit
             FROM prendas p
             JOIN categorias_prenda c
               ON c.id = p.categoria_id
              AND c.activa = TRUE
             WHERE p.id = ANY($1::bigint[])
               AND p.usuario_id = $2
             ORDER BY p.id ASC
             FOR SHARE OF p`,
            [uniqueGarmentIds, userId]
          );

          for (const row of garmentsResult.rows) {
            garmentById.set(String(row.id), row);
          }

          for (const gId of uniqueGarmentIds) {
            const row = garmentById.get(gId);
            if (!row || row.estado !== 'available' || row.fecha_eliminacion !== null) {
              onGarmentUnavailable(gId);
            }
          }
        }

        const persistedOutfits = [];
        const snapshotFileIdByStorageKey = new Map();

        // 2. Insertar cada outfit como Versión 1 usando nextval + OVERRIDING SYSTEM VALUE
        for (const outfitSpec of generatedOutfits) {
          const seenGarmentsInOutfit = new Set();
          const seenExternalsInOutfit = new Set();
          const elements = outfitSpec.elements || [];

          const resolvedElementsForStructure = elements.map((el, idx) => {
            const elementType = el.type || 'wardrobe_garment';
            const position = idx + 1;

            if (elementType === 'wardrobe_garment') {
              const gId = String(el.garmentId);
              if (seenGarmentsInOutfit.has(gId)) {
                onInvalidOutfit('No se permite duplicar una prenda dentro del mismo outfit.');
              }
              seenGarmentsInOutfit.add(gId);
              const garmentRow = garmentById.get(gId);
              return {
                type: 'wardrobe_garment',
                garmentId: gId,
                role: garmentRow.rol_outfit,
                position,
                garmentRow,
              };
            }

            const extKey = `${el.datosSnapshot.provider}:${el.datosSnapshot.providerProductId}`;
            if (seenExternalsInOutfit.has(extKey)) {
              onInvalidOutfit('No se permite duplicar el mismo producto externo dentro del mismo outfit.');
            }
            seenExternalsInOutfit.add(extKey);

            return {
              type: 'external_suggestion',
              role: el.role,
              position,
              externalSpec: el,
            };
          });

          if (typeof validateStructure === 'function') {
            validateStructure(resolvedElementsForStructure);
          }

          const seqRes = await client.query(
            `SELECT nextval(pg_get_serial_sequence('outfits', 'id')) AS new_id`
          );
          const newOutfitId = seqRes.rows[0].new_id;

          const persistedExplanation =
            typeof outfitSpec.explanation === 'string' && outfitSpec.explanation.trim().length > 0
              ? outfitSpec.explanation.trim()
              : null;
          const persistedScore =
            typeof outfitSpec.compatibilityScore === 'number' &&
            Number.isFinite(outfitSpec.compatibilityScore)
              ? outfitSpec.compatibilityScore
              : null;

          const outfitRes = await client.query(
            `INSERT INTO outfits (
               id,
               usuario_id,
               origen,
               solicitud_id,
               outfit_raiz_id,
               outfit_padre_id,
               numero_version,
               es_version_vigente,
               nombre,
               explicacion,
               puntuacion_compatibilidad,
               es_favorito
             )
             OVERRIDING SYSTEM VALUE
             VALUES ($1, $2, 'stylist', $3, $1, NULL, 1, TRUE, $4, $5, $6, FALSE)
             RETURNING *`,
            [newOutfitId, userId, requestId, outfitSpec.name, persistedExplanation, persistedScore]
          );
          const outfitRow = outfitRes.rows[0];

          const insertedElements = [];
          for (const el of resolvedElementsForStructure) {
            if (el.type === 'wardrobe_garment') {
              const garmentRow = el.garmentRow;
              const elemRes = await client.query(
                `INSERT INTO outfit_elementos (
                   usuario_id,
                   outfit_id,
                   tipo_elemento,
                   prenda_id,
                   estado_disponibilidad,
                   posicion,
                   rol
                 )
                 VALUES ($1, $2, 'wardrobe_garment', $3, 'available', $4, $5)
                 RETURNING *`,
                [userId, outfitRow.id, garmentRow.id, el.position, garmentRow.rol_outfit]
              );

              insertedElements.push({
                ...elemRes.rows[0],
                prenda_nombre: garmentRow.nombre,
                prenda_categoria_id: garmentRow.categoria_id,
                prenda_categoria_nombre: garmentRow.categoria_nombre,
                prenda_color_principal: garmentRow.color_principal,
                prenda_estado: garmentRow.estado,
                prenda_fecha_eliminacion: garmentRow.fecha_eliminacion,
              });
            } else {
              const insertedExtRow = await insertExternalElementWithSnapshot(client, {
                userId,
                outfitId: outfitRow.id,
                position: el.position,
                el: el.externalSpec,
                snapshotFileIdByStorageKey,
              });
              insertedElements.push(insertedExtRow);
            }
          }

          persistedOutfits.push({
            outfit: { ...outfitRow, versions_count: 1 },
            elements: insertedElements,
          });
        }

        // 3. Actualizar la solicitud a completed dentro de la misma transacción
        const reqUpdate = await client.query(
          `UPDATE solicitudes_outfit
           SET estado = 'completed'
           WHERE id = $1
             AND usuario_id = $2
             AND estado = 'processing'
           RETURNING *`,
          [requestId, userId]
        );

        if (reqUpdate.rowCount !== 1) {
          throw new Error('No se pudo actualizar la solicitud a estado completed.');
        }

        const requestRow = reqUpdate.rows[0];
        for (const item of persistedOutfits) {
          item.outfit.solicitud_ocasion = requestRow.ocasion ?? null;
        }

        await client.query('COMMIT');

        return {
          request: requestRow,
          outfits: persistedOutfits,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    /**
     * Consulta paginada y filtrada del historial de outfits de la usuaria.
     * Calcula `versions_count` en una sola consulta con CTE (cero N+1) y carga
     * los elementos en lote mediante un único `ANY($1::bigint[])`.
     */
    async listOutfitsByUser({
      userId,
      page = 1,
      limit = 20,
      favorite,
      occasion,
      currentVersionOnly = false,
      rootOutfitId,
    }) {
      const conditions = ['o.usuario_id = $1'];
      const params = [userId];

      if (favorite !== undefined) {
        params.push(favorite);
        conditions.push(`o.es_favorito = $${params.length}`);
      }

      if (occasion !== undefined) {
        params.push(occasion);
        conditions.push(`s.ocasion = $${params.length}`);
      }

      if (currentVersionOnly === true) {
        conditions.push('o.es_version_vigente = TRUE');
      }

      if (rootOutfitId !== undefined) {
        params.push(rootOutfitId);
        conditions.push(`o.outfit_raiz_id = $${params.length}`);
      }

      const whereSql = conditions.join(' AND ');

      const countRes = await pgPool.query(
        `SELECT COUNT(*)::int AS total
         FROM outfits o
         LEFT JOIN solicitudes_outfit s
           ON s.id = o.solicitud_id
          AND s.usuario_id = o.usuario_id
         WHERE ${whereSql}`,
        params
      );
      const total = countRes.rows[0].total;

      if (total === 0) {
        return { rows: [], elementsByOutfitId: new Map(), total: 0 };
      }

      const offset = (page - 1) * limit;
      const listParams = [...params, limit, offset];
      const limitPlaceholder = `$${listParams.length - 1}`;
      const offsetPlaceholder = `$${listParams.length}`;

      const orderSql =
        rootOutfitId !== undefined
          ? 'o.numero_version DESC, o.id DESC'
          : 'o.fecha_generacion DESC, o.id DESC';

      const listRes = await pgPool.query(
        `WITH chain_counts AS (
           SELECT outfit_raiz_id, COUNT(*)::int AS versions_count
           FROM outfits
           WHERE usuario_id = $1
           GROUP BY outfit_raiz_id
         )
         SELECT
           o.*,
           s.ocasion AS solicitud_ocasion,
           COALESCE(cc.versions_count, 1) AS versions_count
         FROM outfits o
         LEFT JOIN solicitudes_outfit s
           ON s.id = o.solicitud_id
          AND s.usuario_id = o.usuario_id
         LEFT JOIN chain_counts cc
           ON cc.outfit_raiz_id = o.outfit_raiz_id
         WHERE ${whereSql}
         ORDER BY ${orderSql}
         LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        listParams
      );

      const outfitIds = listRes.rows.map((r) => r.id);
      const elementsByOutfitId = await loadElementsForOutfitIds(pgPool, outfitIds, userId);

      return {
        rows: listRes.rows,
        elementsByOutfitId,
        total,
      };
    },

    async findOutfitWithElementsById({ outfitId, userId }) {
      const outfitRes = await pgPool.query(
        `SELECT
           o.*,
           s.ocasion AS solicitud_ocasion,
           (
             SELECT COUNT(*)::int
             FROM outfits c
             WHERE c.outfit_raiz_id = o.outfit_raiz_id
               AND c.usuario_id = o.usuario_id
           ) AS versions_count
         FROM outfits o
         LEFT JOIN solicitudes_outfit s
           ON s.id = o.solicitud_id
          AND s.usuario_id = o.usuario_id
         WHERE o.id = $1
           AND o.usuario_id = $2`,
        [outfitId, userId]
      );

      const outfitRow = outfitRes.rows[0];
      if (!outfitRow) {
        return null;
      }

      const [elementsByOutfitId, ratingsByOutfitId] = await Promise.all([
        loadElementsForOutfitIds(pgPool, [outfitRow.id], userId),
        loadRatingsForOutfitIds(pgPool, [outfitRow.id], userId),
      ]);

      const ratingBundle = ratingsByOutfitId.get(String(outfitRow.id)) || null;

      return {
        outfit: outfitRow,
        elements: elementsByOutfitId.get(String(outfitRow.id)) || [],
        rating: ratingBundle ? ratingBundle.rating : null,
        ratingReasons: ratingBundle ? ratingBundle.reasons : [],
      };
    },

    /**
     * Consulta únicamente las versiones originales (`numero_version = 1`) generadas
     * para una solicitud del estilista (`GET /api/v1/stylist/requests/:id`).
     */
    async findOutfitsWithElementsByRequestId({ requestId, userId }) {
      const outfitsRes = await pgPool.query(
        `SELECT
           o.*,
           s.ocasion AS solicitud_ocasion,
           (
             SELECT COUNT(*)::int
             FROM outfits c
             WHERE c.outfit_raiz_id = o.outfit_raiz_id
               AND c.usuario_id = o.usuario_id
           ) AS versions_count
         FROM outfits o
         LEFT JOIN solicitudes_outfit s
           ON s.id = o.solicitud_id
          AND s.usuario_id = o.usuario_id
         WHERE o.solicitud_id = $1
           AND o.usuario_id = $2
           AND o.numero_version = 1
         ORDER BY o.puntuacion_compatibilidad DESC NULLS LAST, o.id ASC`,
        [requestId, userId]
      );

      if (outfitsRes.rows.length === 0) {
        return [];
      }

      const outfitIds = outfitsRes.rows.map((r) => r.id);
      const [elementsByOutfitId, ratingsByOutfitId] = await Promise.all([
        loadElementsForOutfitIds(pgPool, outfitIds, userId),
        loadRatingsForOutfitIds(pgPool, outfitIds, userId),
      ]);

      return outfitsRes.rows.map((outfit) => {
        const ratingBundle = ratingsByOutfitId.get(String(outfit.id)) || null;
        return {
          outfit,
          elements: elementsByOutfitId.get(String(outfit.id)) || [],
          rating: ratingBundle ? ratingBundle.rating : null,
          ratingReasons: ratingBundle ? ratingBundle.reasons : [],
        };
      });
    },

    /**
     * Actualiza `es_favorito` exclusivamente en la versión indicada (nunca borra del historial
     * ni altera automáticamente otras versiones de la cadena).
     */
    async updateOutfitFavorite({ outfitId, userId, isFavorite }) {
      const res = await pgPool.query(
        `UPDATE outfits
         SET es_favorito = $3
         WHERE id = $1
           AND usuario_id = $2
         RETURNING id, es_favorito`,
        [outfitId, userId, isFavorite]
      );
      return res.rows[0] || null;
    },

    /**
     * Crea atómicamente una nueva versión de outfit a partir de cualquier versión de la cadena.
     * Orden estricto de bloqueos para evitar colisiones y deadlocks:
     * 1. Bloquear fila raíz de la cadena en `outfits` con `FOR UPDATE`.
     * 2. Bloquear todas las prendas propias resultantes en `prendas` ordenadas por `id ASC` con `FOR SHARE OF p`.
     */
    async createEditedOutfitVersionTransaction({ outfitId, userId, preparePlan, validateStructure }) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        // 1. Localizar la versión base y verificar pertenencia
        const lookupRes = await client.query(
          `SELECT id, outfit_raiz_id
           FROM outfits
           WHERE id = $1
             AND usuario_id = $2`,
          [outfitId, userId]
        );
        const lookupRow = lookupRes.rows[0];
        if (!lookupRow) {
          await client.query('ROLLBACK');
          return null;
        }

        // 2. Bloquear la fila raíz de toda la cadena para serializar ediciones simultáneas
        await client.query(
          `SELECT id
           FROM outfits
           WHERE id = $1
             AND usuario_id = $2
           FOR UPDATE`,
          [lookupRow.outfit_raiz_id, userId]
        );

        // 3. Releer la versión base y sus elementos bajo el bloqueo de cadena
        const baseOutfitRes = await client.query(
          `SELECT o.*, s.ocasion AS solicitud_ocasion
           FROM outfits o
           LEFT JOIN solicitudes_outfit s
             ON s.id = o.solicitud_id
            AND s.usuario_id = o.usuario_id
           WHERE o.id = $1
             AND o.usuario_id = $2`,
          [outfitId, userId]
        );
        const baseOutfit = baseOutfitRes.rows[0];

        const baseElemRes = await client.query(
          `SELECT *
           FROM outfit_elementos
           WHERE outfit_id = $1
             AND usuario_id = $2
           ORDER BY posicion ASC, id ASC`,
          [outfitId, userId]
        );
        const baseElements = baseElemRes.rows;

        // 4. Aplicar operaciones (replace/add/remove/reorder) y construir plan candidato
        const plan = preparePlan({ baseOutfit, baseElements });

        // 5. Bloquear en orden determinista todas las prendas propias presentes en la nueva versión
        const garmentIdsToLock = Array.from(
          new Set(
            plan.items
              .filter((item) => item.type === 'wardrobe_garment')
              .map((item) => String(item.garmentId))
          )
        ).sort((a, b) => Number(a) - Number(b));

        const garmentById = new Map();
        if (garmentIdsToLock.length > 0) {
          const garmentsRes = await client.query(
            `SELECT
               p.id,
               p.usuario_id,
               p.categoria_id,
               p.nombre,
               p.color_principal,
               p.estado,
               p.fecha_eliminacion,
               c.nombre AS categoria_nombre,
               c.rol_outfit
             FROM prendas p
             JOIN categorias_prenda c
               ON c.id = p.categoria_id
              AND c.activa = TRUE
             WHERE p.id = ANY($1::bigint[])
               AND p.usuario_id = $2
             ORDER BY p.id ASC
             FOR SHARE OF p`,
            [garmentIdsToLock, userId]
          );
          for (const row of garmentsRes.rows) {
            garmentById.set(String(row.id), row);
          }
        }

        // 6. Validar pertenencia (404 para nuevas ajenas/inexistentes) y disponibilidad (422 para toda prenda inactiva/eliminada)
        plan.verifyGarments(garmentById);

        // 7. Derivar rol obligatoriamente desde `categorias_prenda.rol_outfit` y validar estructura final
        const finalElements = plan.items.map((item, idx) => {
          const position = idx + 1;
          if (item.type === 'wardrobe_garment') {
            const gRow = garmentById.get(String(item.garmentId));
            return {
              type: 'wardrobe_garment',
              garmentId: String(gRow.id),
              role: gRow.rol_outfit,
              position,
              garmentRow: gRow,
            };
          }
          // Preservación íntegra de elementos `external_suggestion` heredados o sustituidos
          return {
            type: 'external_suggestion',
            role: item.role,
            position,
            externalSource: item.externalSource || null,
            externalSpec: item.externalSpec || null,
          };
        });

        validateStructure(finalElements);

        // 8. Calcular MAX(numero_version) + 1 de TODA la cadena bajo el bloqueo FOR UPDATE
        const maxVerRes = await client.query(
          `SELECT MAX(numero_version)::int AS max_version
           FROM outfits
           WHERE outfit_raiz_id = $1
             AND usuario_id = $2`,
          [baseOutfit.outfit_raiz_id, userId]
        );
        const nextVersionNumber = Number(maxVerRes.rows[0].max_version) + 1;

        // 9. Desmarcar la versión vigente previa de la cadena (sin alterar sus datos ni elementos)
        await client.query(
          `UPDATE outfits
           SET es_version_vigente = FALSE
           WHERE outfit_raiz_id = $1
             AND usuario_id = $2
             AND es_version_vigente = TRUE`,
          [baseOutfit.outfit_raiz_id, userId]
        );

        // 10. Insertar la nueva versión (explicacion = NULL, puntuacion_compatibilidad = NULL, es_favorito heredado)
        const insertOutfitRes = await client.query(
          `INSERT INTO outfits (
             usuario_id,
             origen,
             solicitud_id,
             outfit_raiz_id,
             outfit_padre_id,
             numero_version,
             es_version_vigente,
             nombre,
             explicacion,
             puntuacion_compatibilidad,
             es_favorito
           )
           VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, NULL, NULL, $8)
           RETURNING *`,
          [
            userId,
            baseOutfit.origen,
            baseOutfit.solicitud_id,
            baseOutfit.outfit_raiz_id,
            baseOutfit.id,
            nextVersionNumber,
            plan.nextName,
            Boolean(baseOutfit.es_favorito),
          ]
        );
        const newOutfitRow = insertOutfitRes.rows[0];
        newOutfitRow.solicitud_ocasion = baseOutfit.solicitud_ocasion ?? null;
        newOutfitRow.versions_count = nextVersionNumber;

        // 11. Insertar elementos de la nueva versión
        const insertedElements = [];
        const snapshotFileIdByStorageKey = new Map();
        for (const el of finalElements) {
          if (el.type === 'wardrobe_garment') {
            const gRow = el.garmentRow;
            const elemRes = await client.query(
              `INSERT INTO outfit_elementos (
                 usuario_id,
                 outfit_id,
                 tipo_elemento,
                 prenda_id,
                 estado_disponibilidad,
                 posicion,
                 rol
               )
               VALUES ($1, $2, 'wardrobe_garment', $3, 'available', $4, $5)
               RETURNING *`,
              [userId, newOutfitRow.id, gRow.id, el.position, gRow.rol_outfit]
            );
            insertedElements.push({
              ...elemRes.rows[0],
              prenda_nombre: gRow.nombre,
              prenda_categoria_id: gRow.categoria_id,
              prenda_categoria_nombre: gRow.categoria_nombre,
              prenda_color_principal: gRow.color_principal,
              prenda_estado: gRow.estado,
              prenda_fecha_eliminacion: gRow.fecha_eliminacion,
            });
          } else if (el.externalSpec) {
            // Elemento externo nuevo o sustituido: registra su propio snapshot si corresponde
            // sin alterar ni eliminar los snapshots de versiones anteriores.
            const insertedExtRow = await insertExternalElementWithSnapshot(client, {
              userId,
              outfitId: newOutfitRow.id,
              position: el.position,
              el: el.externalSpec,
              snapshotFileIdByStorageKey,
            });
            insertedElements.push(insertedExtRow);
          } else {
            // Elemento externo heredado sin cambios: reutiliza `archivo_snapshot_id` sin duplicar archivo físico
            const ext = el.externalSource;
            const elemRes = await client.query(
              `INSERT INTO outfit_elementos (
                 usuario_id,
                 outfit_id,
                 tipo_elemento,
                 prenda_id,
                 archivo_snapshot_id,
                 datos_snapshot,
                 tienda_nombre,
                 url_producto,
                 estado_disponibilidad,
                 fecha_verificacion,
                 posicion,
                 rol
               )
               VALUES ($1, $2, 'external_suggestion', NULL, $3, $4::jsonb, $5, $6, $7, $8, $9, $10)
               RETURNING *`,
              [
                userId,
                newOutfitRow.id,
                ext.archivo_snapshot_id ?? null,
                JSON.stringify(ext.datos_snapshot ?? {}),
                ext.tienda_nombre ?? null,
                ext.url_producto ?? null,
                ext.estado_disponibilidad ?? 'unknown',
                ext.fecha_verificacion ?? null,
                el.position,
                el.role,
              ]
            );
            insertedElements.push(elemRes.rows[0]);
          }
        }

        await client.query('COMMIT');

        return {
          outfit: newOutfitRow,
          elements: insertedElements,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async listActiveRatingReasons() {
      const res = await pgPool.query(
        `SELECT id, codigo, nombre, descripcion, polaridad
         FROM motivos_valoracion
         WHERE activa = TRUE
         ORDER BY id ASC`
      );
      return res.rows;
    },

    async findRatingByOutfitId({ outfitId, userId }) {
      const outfitRes = await pgPool.query(
        `SELECT id
         FROM outfits
         WHERE id = $1
           AND usuario_id = $2`,
        [outfitId, userId]
      );
      if (outfitRes.rowCount !== 1) {
        return { outfitExists: false, rating: null, reasons: [] };
      }

      const ratingsByOutfit = await loadRatingsForOutfitIds(pgPool, [outfitId], userId);
      const bundle = ratingsByOutfit.get(String(outfitId)) || null;
      return {
        outfitExists: true,
        rating: bundle ? bundle.rating : null,
        reasons: bundle ? bundle.reasons : [],
      };
    },

    /**
     * Upsert atómico de valoración + reemplazo de motivos + recálculo determinista
     * e idempotente de `preferencias_inferidas` en M2 dentro de la MISMA transacción.
     *
     * Orden determinista de bloqueos:
     * 1. `perfiles_estilo` (`FOR UPDATE`) — serializa valoraciones concurrentes de la misma usuaria.
     * 2. `outfits` (`FOR SHARE`) — verifica existencia y pertenencia sin colisionar con ediciones.
     */
    async upsertRatingAndUpdatePreferencesTransaction({
      outfitId,
      userId,
      score,
      liked,
      comment,
      reasons,
      onInvalidReason,
      onInvalidElement,
      recalculateInferredPreferences,
      persistInferredPreferences,
    }) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        // 1. Bloquear el perfil del usuario primero para serializar valoraciones concurrentes
        const profileLock = await client.query(
          `SELECT id
           FROM perfiles_estilo
           WHERE usuario_id = $1
           FOR UPDATE`,
          [userId]
        );
        if (profileLock.rowCount !== 1) {
          await client.query('ROLLBACK');
          return null;
        }

        // 2. Verificar que el outfit existe y pertenece a la usuaria
        const outfitCheck = await client.query(
          `SELECT id
           FROM outfits
           WHERE id = $1
             AND usuario_id = $2
           FOR SHARE`,
          [outfitId, userId]
        );
        if (outfitCheck.rowCount !== 1) {
          await client.query('ROLLBACK');
          return null;
        }

        // 3. Validar motivos activos y restricción estricta `outfitElementId` solo para `dislike_item`
        const uniqueReasonIds = Array.from(new Set(reasons.map((r) => String(r.reasonId))));
        const reasonById = new Map();
        if (uniqueReasonIds.length > 0) {
          const reasonsCatalogRes = await client.query(
            `SELECT id, codigo, nombre, polaridad
             FROM motivos_valoracion
             WHERE id = ANY($1::bigint[])
               AND activa = TRUE`,
            [uniqueReasonIds]
          );
          for (const row of reasonsCatalogRes.rows) {
            reasonById.set(String(row.id), row);
          }
        }

        for (const item of reasons) {
          const catalogRow = reasonById.get(String(item.reasonId));
          if (!catalogRow) {
            onInvalidReason(
              item.reasonId,
              'El motivo de valoración indicado no existe o no está activo.'
            );
          }
          if (item.outfitElementId !== null && catalogRow.codigo !== 'dislike_item') {
            onInvalidElement(
              item.outfitElementId,
              'El campo outfitElementId solo está permitido para el motivo "No me gusta una de las prendas" (dislike_item).'
            );
          }
        }

        // 4. Validar que cada `outfitElementId` pertenezca exactamente a este outfit `:id`
        const requestedElementIds = Array.from(
          new Set(reasons.filter((r) => r.outfitElementId !== null).map((r) => String(r.outfitElementId)))
        );
        if (requestedElementIds.length > 0) {
          const validElemsRes = await client.query(
            `SELECT id
             FROM outfit_elementos
             WHERE id = ANY($1::bigint[])
               AND outfit_id = $2
               AND usuario_id = $3`,
            [requestedElementIds, outfitId, userId]
          );
          const validElemSet = new Set(validElemsRes.rows.map((r) => String(r.id)));
          for (const elemId of requestedElementIds) {
            if (!validElemSet.has(elemId)) {
              onInvalidElement(
                elemId,
                'El elemento indicado no pertenece a esta versión del outfit.'
              );
            }
          }
        }

        // 5. Detectar si el PUT es exactamente idéntico al estado actual para preservar idempotencia total
        const existingRatingRes = await client.query(
          `SELECT id, puntuacion, le_gusta, comentario, fecha_valoracion, fecha_actualizacion
           FROM valoraciones_outfit
           WHERE usuario_id = $1
             AND outfit_id = $2`,
          [userId, outfitId]
        );
        const existingRating = existingRatingRes.rows[0] || null;
        let ratingRow = existingRating;
        let ratingChanged = true;

        if (existingRating) {
          const existingMotivesRes = await client.query(
            `SELECT motivo_id, outfit_elemento_id
             FROM valoracion_motivos
             WHERE valoracion_id = $1`,
            [existingRating.id]
          );
          const existingSig = buildReasonsSignature(
            existingMotivesRes.rows.map((r) => ({
              reasonId: r.motivo_id,
              outfitElementId: r.outfit_elemento_id,
            }))
          );
          const nextSig = buildReasonsSignature(reasons);

          if (
            Number(existingRating.puntuacion) === score &&
            Boolean(existingRating.le_gusta) === liked &&
            (existingRating.comentario ?? null) === (comment ?? null) &&
            existingSig === nextSig
          ) {
            ratingChanged = false;
          }
        }

        if (ratingChanged) {
          const upsertRes = await client.query(
            `INSERT INTO valoraciones_outfit (usuario_id, outfit_id, puntuacion, le_gusta, comentario)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (usuario_id, outfit_id)
             DO UPDATE SET
               puntuacion = EXCLUDED.puntuacion,
               le_gusta = EXCLUDED.le_gusta,
               comentario = EXCLUDED.comentario
             RETURNING *`,
            [userId, outfitId, score, liked, comment ?? null]
          );
          ratingRow = upsertRes.rows[0];

          await client.query(
            `DELETE FROM valoracion_motivos
             WHERE valoracion_id = $1`,
            [ratingRow.id]
          );

          for (const item of reasons) {
            await client.query(
              `INSERT INTO valoracion_motivos (valoracion_id, outfit_id, motivo_id, outfit_elemento_id)
               VALUES ($1, $2, $3, $4)`,
              [ratingRow.id, outfitId, item.reasonId, item.outfitElementId ?? null]
            );
          }
        }

        // 6. Recalcular `preferencias_inferidas` de forma determinista desde las últimas 100 valoraciones
        const recentRatings = await loadRecentRatingHistoryForPreferences(client, userId, 100);
        const nextInferredPreferences = recalculateInferredPreferences(recentRatings);

        // 7. Persistir `preferencias_inferidas` en M2 dentro de la MISMA transacción
        const updatedProfile = await persistInferredPreferences(userId, nextInferredPreferences, {
          client,
        });
        if (!updatedProfile) {
          throw new Error('No se pudo actualizar preferencias_inferidas en el perfil.');
        }

        // 8. Leer motivos finales ordenados para la respuesta
        const finalReasonsRes = await client.query(
          `SELECT
             vm.id,
             vm.valoracion_id,
             vm.outfit_id,
             vm.motivo_id,
             vm.outfit_elemento_id,
             m.codigo AS motivo_codigo,
             m.nombre AS motivo_nombre,
             m.polaridad AS motivo_polaridad
           FROM valoracion_motivos vm
           JOIN motivos_valoracion m
             ON m.id = vm.motivo_id
           WHERE vm.valoracion_id = $1
           ORDER BY vm.id ASC`,
          [ratingRow.id]
        );

        await client.query('COMMIT');

        return {
          rating: ratingRow,
          reasons: finalReasonsRes.rows,
          inferredPreferences: nextInferredPreferences,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    /**
     * Recupera los metadatos del archivo snapshot privado asociado a un elemento externo
     * de un outfit perteneciente a la usuaria autenticada (`GET /api/v1/outfit-elements/:id/image`).
     * Excluye prendas propias, elementos sin snapshot, archivos ajenos o no adjuntos.
     */
    async findOutfitElementSnapshotImageForUser({ elementId, userId }) {
      const res = await pgPool.query(
        `SELECT
           oe.id AS element_id,
           oe.outfit_id,
           oe.tipo_elemento,
           oe.archivo_snapshot_id,
           a.storage_key,
           a.mime_type,
           a.proposito,
           a.estado AS archivo_estado
         FROM outfit_elementos oe
         JOIN outfits o
           ON o.id = oe.outfit_id
          AND o.usuario_id = oe.usuario_id
         JOIN archivos_subidos a
           ON a.id = oe.archivo_snapshot_id
          AND a.usuario_id = oe.usuario_id
         WHERE oe.id = $1
           AND oe.usuario_id = $2
           AND oe.tipo_elemento = 'external_suggestion'
           AND oe.archivo_snapshot_id IS NOT NULL
           AND a.proposito = 'external_snapshot'
           AND a.estado = 'attached'`,
        [elementId, userId]
      );
      return res.rows[0] || null;
    },
  };
}

module.exports = {
  createOutfitsRepository,
};
