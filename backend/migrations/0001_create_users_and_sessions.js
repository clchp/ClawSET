'use strict';

/**
 * Migración 0001 — Usuarios y sesiones.
 *
 * Implementa las tablas `usuarios` y `sesiones` según `docs/05_modelo_datos.md` (Sección 4):
 * - Correo único case-insensitive (aplica también sobre cuentas desactivadas).
 * - Desactivación lógica controlada mediante estado y fecha_desactivacion.
 * - Tabla `sesiones` compatible con `express-session` + `connect-pg-simple`
 *   (`tableName: 'sesiones'`, `createTableIfMissing: false`).
 * - Índice de expiración e índice funcional sobre `(sess->>'userId')` para invalidar
 *   todas las sesiones de una cuenta al desactivarla o bloquearla.
 *
 * Nota de reversión (`down`):
 * - Elimina `sesiones` y `usuarios`, lo cual implica pérdida de datos si existen
 *   registros persistidos. Solo debe ejecutarse en entornos controlados o pruebas.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE usuarios (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      nombre VARCHAR(100) NOT NULL,
      apellido VARCHAR(100) NOT NULL,
      correo VARCHAR(255) NOT NULL,
      password_hash TEXT NOT NULL,
      estado VARCHAR(20) NOT NULL DEFAULT 'active',
      fecha_desactivacion TIMESTAMPTZ NULL,
      fecha_registro TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fecha_actualizacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT ck_usuarios_estado
        CHECK (estado IN ('active', 'deactivated', 'blocked')),
      CONSTRAINT ck_usuarios_desactivacion
        CHECK (
          (estado = 'deactivated' AND fecha_desactivacion IS NOT NULL)
          OR
          (estado <> 'deactivated' AND fecha_desactivacion IS NULL)
        )
    );

    CREATE UNIQUE INDEX uq_usuarios_correo_lower
      ON usuarios (LOWER(correo));

    CREATE TABLE sesiones (
      sid VARCHAR PRIMARY KEY,
      sess JSON NOT NULL,
      expire TIMESTAMPTZ NOT NULL
    );

    CREATE INDEX idx_sesiones_expire
      ON sesiones (expire);

    CREATE INDEX idx_sesiones_user_id
      ON sesiones ((sess->>'userId'));
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS sesiones;
    DROP TABLE IF EXISTS usuarios;
  `);
};
