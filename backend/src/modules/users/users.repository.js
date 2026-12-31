'use strict';

const { pool: defaultPool } = require('../../config/database');

function createUsersRepository(pgPool = defaultPool) {
  return {
    async findAuthStateById(userId) {
      const result = await pgPool.query(
        `SELECT id, estado
         FROM usuarios
         WHERE id = $1`,
        [userId]
      );
      return result.rows[0] || null;
    },

    async findByNormalizedEmail(normalizedEmail) {
      const result = await pgPool.query(
        `SELECT
           u.id,
           u.nombre,
           u.apellido,
           u.correo,
           u.password_hash,
           u.estado,
           p.cuestionario_estado
         FROM usuarios u
         LEFT JOIN perfiles_estilo p ON p.usuario_id = u.id
         WHERE LOWER(u.correo) = $1`,
        [normalizedEmail]
      );
      return result.rows[0] || null;
    },

    async findPublicById(userId) {
      const result = await pgPool.query(
        `SELECT
           u.id,
           u.nombre,
           u.apellido,
           u.correo,
           u.estado,
           p.cuestionario_estado
         FROM usuarios u
         LEFT JOIN perfiles_estilo p ON p.usuario_id = u.id
         WHERE u.id = $1`,
        [userId]
      );
      return result.rows[0] || null;
    },

    async findByIdWithPassword(userId) {
      const result = await pgPool.query(
        `SELECT id, password_hash, estado
         FROM usuarios
         WHERE id = $1`,
        [userId]
      );
      return result.rows[0] || null;
    },

    async createUserWithProfile({ name, lastName, email, passwordHash }) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        const userResult = await client.query(
          `INSERT INTO usuarios (nombre, apellido, correo, password_hash, estado)
           VALUES ($1, $2, $3, $4, 'active')
           RETURNING id, nombre, apellido, correo, estado`,
          [name, lastName, email, passwordHash]
        );

        const createdUser = userResult.rows[0];

        const profileResult = await client.query(
          `INSERT INTO perfiles_estilo (
             usuario_id,
             cuestionario_estado,
             preferencias_declaradas,
             preferencias_inferidas
           )
           VALUES ($1, 'pending', '{}'::jsonb, '{}'::jsonb)
           RETURNING cuestionario_estado`,
          [createdUser.id]
        );

        await client.query('COMMIT');

        return {
          ...createdUser,
          cuestionario_estado: profileResult.rows[0].cuestionario_estado,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async updateBasicInfo(userId, { name, lastName }) {
      const result = await pgPool.query(
        `UPDATE usuarios u
         SET
           nombre = COALESCE($2, u.nombre),
           apellido = COALESCE($3, u.apellido)
         WHERE u.id = $1 AND u.estado = 'active'
         RETURNING
           u.id,
           u.nombre,
           u.apellido,
           u.correo,
           u.estado,
           (
             SELECT p.cuestionario_estado
             FROM perfiles_estilo p
             WHERE p.usuario_id = u.id
           ) AS cuestionario_estado`,
        [userId, name ?? null, lastName ?? null]
      );

      return result.rows[0] || null;
    },

    async deactivateAccountAndRevokeSessions(userId) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        const updateResult = await client.query(
          `UPDATE usuarios
           SET estado = 'deactivated', fecha_desactivacion = NOW()
           WHERE id = $1 AND estado = 'active'
           RETURNING id`,
          [userId]
        );

        if (updateResult.rowCount === 0) {
          await client.query('ROLLBACK');
          return { deactivated: false, revokedSessionsCount: 0 };
        }

        const deleteSessionsResult = await client.query(
          `DELETE FROM sesiones
           WHERE (sess->>'userId') = $1`,
          [String(userId)]
        );

        await client.query('COMMIT');

        return {
          deactivated: true,
          revokedSessionsCount: deleteSessionsResult.rowCount,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

module.exports = {
  createUsersRepository,
};
