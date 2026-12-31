'use strict';

const { pool: defaultPool } = require('../../config/database');

function createStylistRepository(pgPool = defaultPool) {
  return {
    async createRequest({
      userId,
      occasion,
      desiredStyle = null,
      weather = {},
      additionalPreferences = {},
      includeExternalSuggestions = false,
    }) {
      const result = await pgPool.query(
        `INSERT INTO solicitudes_outfit (
           usuario_id,
           ocasion,
           estilo_deseado,
           clima,
           preferencias_adicionales,
           incluir_sugerencias_externas,
           estado
         )
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, 'processing')
         RETURNING *`,
        [
          userId,
          occasion,
          desiredStyle,
          JSON.stringify(weather),
          JSON.stringify(additionalPreferences),
          Boolean(includeExternalSuggestions),
        ]
      );
      return result.rows[0];
    },

    async markRequestFailed({ requestId, userId }) {
      const result = await pgPool.query(
        `UPDATE solicitudes_outfit
         SET estado = 'failed'
         WHERE id = $1
           AND usuario_id = $2
           AND estado = 'processing'
         RETURNING *`,
        [requestId, userId]
      );
      return result.rows[0] || null;
    },

    async listRequestsByUser({ userId, page, limit }) {
      const countRes = await pgPool.query(
        `SELECT COUNT(*)::int AS total
         FROM solicitudes_outfit
         WHERE usuario_id = $1`,
        [userId]
      );
      const total = countRes.rows[0].total;

      const offset = (page - 1) * limit;
      const listRes = await pgPool.query(
        `SELECT
           s.*,
           (
             SELECT COUNT(*)::int
             FROM outfits o
             WHERE o.solicitud_id = s.id
               AND o.usuario_id = s.usuario_id
               AND o.numero_version = 1
           ) AS outfits_count
         FROM solicitudes_outfit s
         WHERE s.usuario_id = $1
         ORDER BY s.fecha_solicitud DESC, s.id DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );

      return {
        rows: listRes.rows,
        total,
      };
    },

    async findRequestByIdForUser({ requestId, userId }) {
      const result = await pgPool.query(
        `SELECT *
         FROM solicitudes_outfit
         WHERE id = $1
           AND usuario_id = $2`,
        [requestId, userId]
      );
      return result.rows[0] || null;
    },
  };
}

module.exports = {
  createStylistRepository,
};
