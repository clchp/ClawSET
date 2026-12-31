'use strict';

/**
 * Migración 0002 — Perfil de estilo y estructura de cuestionarios.
 *
 * Implementa las tablas `perfiles_estilo`, `preguntas_cuestionario`,
 * `opciones_cuestionario`, `envios_cuestionario` y `respuestas_cuestionario`
 * según `docs/05_modelo_datos.md` (Secciones 5 y 6):
 * - Separación física entre `preferencias_declaradas` y `preferencias_inferidas`.
 * - Cuestionario omitible (`pending`, `skipped`, `completed`).
 * - Historial de envíos de cuestionario con un máximo de un envío vigente por usuario.
 * - Aislamiento relacional entre usuarios y coherencia pregunta-opción mediante FKs compuestas.
 *
 * Nota de alcance:
 * - No se precargan preguntas ni opciones del cuestionario en esta etapa
 *   (su contenido se definirá antes de la Etapa 4).
 *
 * Nota de reversión (`down`):
 * - Elimina las 5 tablas en orden inverso a sus dependencias, con pérdida de datos
 *   si existen registros persistidos.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE perfiles_estilo (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      estilo_principal VARCHAR(100) NULL,
      estilos_secundarios JSONB NOT NULL DEFAULT '[]'::jsonb,
      preferencias_declaradas JSONB NOT NULL DEFAULT '{}'::jsonb,
      preferencias_inferidas JSONB NOT NULL DEFAULT '{}'::jsonb,
      cuestionario_estado VARCHAR(20) NOT NULL DEFAULT 'pending',
      version_perfil INTEGER NOT NULL DEFAULT 1,
      fecha_actualizacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_perfiles_estilo_usuario UNIQUE (usuario_id),
      CONSTRAINT fk_perfiles_estilo_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT ck_perfiles_estilo_cuestionario_estado
        CHECK (cuestionario_estado IN ('pending', 'skipped', 'completed')),
      CONSTRAINT ck_perfiles_estilo_version
        CHECK (version_perfil >= 1)
    );

    CREATE TABLE preguntas_cuestionario (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      codigo VARCHAR(80) NOT NULL,
      enunciado TEXT NOT NULL,
      tipo_respuesta VARCHAR(30) NOT NULL,
      orden INTEGER NOT NULL DEFAULT 1,
      activa BOOLEAN NOT NULL DEFAULT TRUE,
      version_cuestionario INTEGER NOT NULL DEFAULT 1,
      CONSTRAINT uq_preguntas_cuestionario_codigo UNIQUE (codigo),
      CONSTRAINT ck_preguntas_cuestionario_tipo
        CHECK (tipo_respuesta IN ('single_choice', 'multiple_choice', 'free_text', 'scale')),
      CONSTRAINT ck_preguntas_cuestionario_version
        CHECK (version_cuestionario >= 1)
    );

    CREATE TABLE opciones_cuestionario (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      pregunta_id BIGINT NOT NULL,
      texto VARCHAR(255) NOT NULL,
      valor VARCHAR(100) NOT NULL,
      orden INTEGER NOT NULL DEFAULT 1,
      CONSTRAINT uq_opciones_cuestionario_id_pregunta UNIQUE (id, pregunta_id),
      CONSTRAINT fk_opciones_cuestionario_pregunta
        FOREIGN KEY (pregunta_id) REFERENCES preguntas_cuestionario (id) ON DELETE RESTRICT
    );

    CREATE INDEX idx_opciones_cuestionario_pregunta_orden
      ON opciones_cuestionario (pregunta_id, orden);

    CREATE TABLE envios_cuestionario (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      version_cuestionario INTEGER NOT NULL,
      es_vigente BOOLEAN NOT NULL DEFAULT TRUE,
      fecha_envio TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_envios_cuestionario_id_usuario UNIQUE (id, usuario_id),
      CONSTRAINT fk_envios_cuestionario_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT ck_envios_cuestionario_version
        CHECK (version_cuestionario >= 1)
    );

    CREATE UNIQUE INDEX uq_envios_cuestionario_vigente
      ON envios_cuestionario (usuario_id)
      WHERE es_vigente = TRUE;

    CREATE INDEX idx_envios_cuestionario_usuario_fecha
      ON envios_cuestionario (usuario_id, fecha_envio DESC);

    CREATE TABLE respuestas_cuestionario (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      envio_id BIGINT NOT NULL,
      usuario_id BIGINT NOT NULL,
      pregunta_id BIGINT NOT NULL,
      opcion_id BIGINT NULL,
      respuesta_texto TEXT NULL,
      fecha_respuesta TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT fk_respuestas_cuestionario_envio_usuario
        FOREIGN KEY (envio_id, usuario_id)
        REFERENCES envios_cuestionario (id, usuario_id)
        ON DELETE RESTRICT,
      CONSTRAINT fk_respuestas_cuestionario_pregunta
        FOREIGN KEY (pregunta_id)
        REFERENCES preguntas_cuestionario (id)
        ON DELETE RESTRICT,
      CONSTRAINT fk_respuestas_cuestionario_opcion_pregunta
        FOREIGN KEY (opcion_id, pregunta_id)
        REFERENCES opciones_cuestionario (id, pregunta_id)
        MATCH SIMPLE
        ON DELETE RESTRICT,
      CONSTRAINT ck_respuestas_cuestionario_contenido
        CHECK (
          opcion_id IS NOT NULL
          OR
          (respuesta_texto IS NOT NULL AND LENGTH(TRIM(respuesta_texto)) > 0)
        )
    );

    CREATE INDEX idx_respuestas_cuestionario_envio
      ON respuestas_cuestionario (envio_id);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS respuestas_cuestionario;
    DROP TABLE IF EXISTS envios_cuestionario;
    DROP TABLE IF EXISTS opciones_cuestionario;
    DROP TABLE IF EXISTS preguntas_cuestionario;
    DROP TABLE IF EXISTS perfiles_estilo;
  `);
};
