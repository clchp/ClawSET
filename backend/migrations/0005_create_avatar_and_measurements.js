'use strict';

/**
 * Migración 0005 — Avatar y medidas corporales (módulo opcional).
 *
 * Implementa las tablas `avatares` y `medidas_corporales` según
 * `docs/05_modelo_datos.md` (Secciones 13 y 14):
 * - Relación 1:1 opcional por usuario (`UNIQUE (usuario_id)`).
 * - Tipo de avatar restringido a `generic` o `custom`.
 * - Altura opcional en centímetros acotada entre 50 y 260 cm.
 *
 * Nota de reversión (`down`):
 * - Elimina `medidas_corporales` y `avatares`, con pérdida de datos si existen
 *   registros persistidos.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE avatares (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      tipo VARCHAR(20) NOT NULL DEFAULT 'generic',
      configuracion JSONB NOT NULL DEFAULT '{}'::jsonb,
      fecha_actualizacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_avatares_usuario UNIQUE (usuario_id),
      CONSTRAINT fk_avatares_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT ck_avatares_tipo
        CHECK (tipo IN ('generic', 'custom'))
    );

    CREATE TABLE medidas_corporales (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      altura NUMERIC(5,2) NULL,
      otras_medidas JSONB NOT NULL DEFAULT '{}'::jsonb,
      fecha_actualizacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_medidas_corporales_usuario UNIQUE (usuario_id),
      CONSTRAINT fk_medidas_corporales_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT ck_medidas_corporales_altura
        CHECK (altura IS NULL OR (altura >= 50 AND altura <= 260))
    );
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS medidas_corporales;
    DROP TABLE IF EXISTS avatares;
  `);
};
