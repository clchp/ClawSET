'use strict';

const { pool: defaultPool } = require('../../config/database');

function createAvatarRepository(pgPool = defaultPool) {
  return {
    async findAvatarByUserId(userId) {
      const result = await pgPool.query(
        `SELECT
           id,
           usuario_id,
           tipo,
           configuracion,
           fecha_actualizacion
         FROM avatares
         WHERE usuario_id = $1`,
        [userId]
      );
      return result.rows[0] || null;
    },

    async upsertAvatar(userId, { type, configuration }) {
      const result = await pgPool.query(
        `INSERT INTO avatares (usuario_id, tipo, configuracion)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (usuario_id)
         DO UPDATE SET
           tipo = EXCLUDED.tipo,
           configuracion = EXCLUDED.configuracion
         RETURNING
           id,
           usuario_id,
           tipo,
           configuracion,
           fecha_actualizacion`,
        [userId, type, JSON.stringify(configuration)]
      );
      return result.rows[0];
    },

    async deleteAvatarByUserId(userId) {
      const result = await pgPool.query(
        `DELETE FROM avatares
         WHERE usuario_id = $1`,
        [userId]
      );
      return result.rowCount > 0;
    },

    async findMeasurementsByUserId(userId) {
      const result = await pgPool.query(
        `SELECT
           id,
           usuario_id,
           altura,
           otras_medidas,
           fecha_actualizacion
         FROM medidas_corporales
         WHERE usuario_id = $1`,
        [userId]
      );
      return result.rows[0] || null;
    },

    /**
     * Upsert atómico de medidas corporales con semántica de actualización parcial:
     * - Si `hasHeight` es false, conserva `medidas_corporales.altura` en actualizaciones
     *   (o inserta NULL si no existía fila).
     * - Si `hasHeight` es true, actualiza `altura` al valor recibido (número o NULL).
     * - En `otras_medidas`: elimina primero las claves en `removeOtherKeys` (enviadas como null)
     *   y luego fusiona las claves numéricas en `setOtherMeasurements` sin borrar claves omitidas.
     *
     * Ejecutar la operación en una única sentencia INSERT ... ON CONFLICT DO UPDATE garantiza
     * atomicidad a nivel de fila en PostgreSQL y elimina condiciones de carrera en inserciones
     * o actualizaciones parciales concurrentes.
     */
    async upsertMeasurementsPartial(
      userId,
      { hasHeight, heightValue, setOtherMeasurements, removeOtherKeys }
    ) {
      const result = await pgPool.query(
        `INSERT INTO medidas_corporales (usuario_id, altura, otras_medidas)
         VALUES (
           $1,
           CASE WHEN $2::boolean THEN $3::numeric(5,2) ELSE NULL END,
           $4::jsonb
         )
         ON CONFLICT (usuario_id)
         DO UPDATE SET
           altura = CASE
             WHEN $2::boolean THEN $3::numeric(5,2)
             ELSE medidas_corporales.altura
           END,
           otras_medidas = (medidas_corporales.otras_medidas - $5::text[]) || $4::jsonb
         RETURNING
           id,
           usuario_id,
           altura,
           otras_medidas,
           fecha_actualizacion`,
        [
          userId,
          Boolean(hasHeight),
          hasHeight ? heightValue : null,
          JSON.stringify(setOtherMeasurements),
          removeOtherKeys,
        ]
      );
      return result.rows[0];
    },

    async deleteMeasurementsByUserId(userId) {
      const result = await pgPool.query(
        `DELETE FROM medidas_corporales
         WHERE usuario_id = $1`,
        [userId]
      );
      return result.rowCount > 0;
    },
  };
}

module.exports = {
  createAvatarRepository,
};
