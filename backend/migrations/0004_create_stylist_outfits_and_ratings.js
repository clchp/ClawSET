'use strict';

/**
 * Migración 0004 — Solicitudes al estilista, outfits versionados, elementos y valoraciones.
 *
 * Implementa las tablas `solicitudes_outfit`, `outfits`, `outfit_elementos`,
 * `valoraciones_outfit`, `motivos_valoracion` y `valoracion_motivos`
 * según `docs/05_modelo_datos.md` (Secciones 9, 10, 11, 12 y 18):
 * - Historial versionado de outfits con integridad estricta de linaje (`outfit_raiz_id`,
 *   `outfit_padre_id`, `numero_version`, `es_version_vigente`), FK diferible sobre la raíz
 *   para inserción de V1 (`nextval` + `OVERRIDING SYSTEM VALUE`) y prohibición de
 *   autorreferencias o saltos entre cadenas/usuarios.
 * - Separación estricta entre `wardrobe_garment` y `external_suggestion` en `outfit_elementos`,
 *   sin `UNIQUE` sobre `archivo_snapshot_id` para permitir reutilización en versiones históricas.
 * - `valoracion_motivos` con clave primaria sustituta `id`, FKs compuestas hacia el outfit
 *   valorado y `UNIQUE NULLS NOT DISTINCT (valoracion_id, motivo_id, outfit_elemento_id)`.
 *
 * Nota de reversión (`down`):
 * - Elimina las 6 tablas en orden inverso a sus dependencias, con pérdida de datos
 *   si existen registros persistidos.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE solicitudes_outfit (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      ocasion VARCHAR(150) NOT NULL,
      estilo_deseado VARCHAR(100) NULL,
      clima JSONB NOT NULL DEFAULT '{}'::jsonb,
      preferencias_adicionales JSONB NOT NULL DEFAULT '{}'::jsonb,
      incluir_sugerencias_externas BOOLEAN NOT NULL DEFAULT FALSE,
      estado VARCHAR(20) NOT NULL DEFAULT 'pending',
      fecha_solicitud TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_solicitudes_outfit_id_usuario UNIQUE (id, usuario_id),
      CONSTRAINT fk_solicitudes_outfit_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT ck_solicitudes_outfit_estado
        CHECK (estado IN ('pending', 'processing', 'completed', 'failed'))
    );

    CREATE INDEX idx_solicitudes_outfit_usuario_fecha
      ON solicitudes_outfit (usuario_id, fecha_solicitud DESC);

    CREATE TABLE outfits (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      origen VARCHAR(20) NOT NULL DEFAULT 'stylist',
      solicitud_id BIGINT NULL,
      outfit_raiz_id BIGINT NOT NULL,
      outfit_padre_id BIGINT NULL,
      numero_version INTEGER NOT NULL DEFAULT 1,
      es_version_vigente BOOLEAN NOT NULL DEFAULT TRUE,
      nombre VARCHAR(150) NOT NULL,
      explicacion TEXT NULL,
      puntuacion_compatibilidad NUMERIC(5,2) NULL,
      es_favorito BOOLEAN NOT NULL DEFAULT FALSE,
      fecha_generacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fecha_actualizacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_outfits_id_usuario UNIQUE (id, usuario_id),
      CONSTRAINT uq_outfits_id_raiz_usuario UNIQUE (id, outfit_raiz_id, usuario_id),
      CONSTRAINT uq_outfits_raiz_numero_version UNIQUE (outfit_raiz_id, numero_version),
      CONSTRAINT fk_outfits_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT fk_outfits_solicitud_usuario
        FOREIGN KEY (solicitud_id, usuario_id)
        REFERENCES solicitudes_outfit (id, usuario_id)
        MATCH SIMPLE
        ON DELETE RESTRICT,
      CONSTRAINT fk_outfits_raiz_usuario
        FOREIGN KEY (outfit_raiz_id, usuario_id)
        REFERENCES outfits (id, usuario_id)
        ON DELETE RESTRICT
        DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT fk_outfits_padre_raiz_usuario
        FOREIGN KEY (outfit_padre_id, outfit_raiz_id, usuario_id)
        REFERENCES outfits (id, outfit_raiz_id, usuario_id)
        MATCH SIMPLE
        ON DELETE RESTRICT,
      CONSTRAINT ck_outfits_origen
        CHECK (origen IN ('stylist', 'manual')),
      CONSTRAINT ck_outfits_origen_solicitud
        CHECK (
          (origen = 'stylist' AND solicitud_id IS NOT NULL)
          OR
          (origen = 'manual' AND solicitud_id IS NULL)
        ),
      CONSTRAINT ck_outfits_numero_version
        CHECK (numero_version >= 1),
      CONSTRAINT ck_outfits_version_raiz
        CHECK (
          (numero_version = 1 AND outfit_padre_id IS NULL AND outfit_raiz_id = id)
          OR
          (numero_version > 1 AND outfit_padre_id IS NOT NULL AND outfit_raiz_id <> id)
        ),
      CONSTRAINT ck_outfits_no_auto_padre
        CHECK (outfit_padre_id IS NULL OR outfit_padre_id <> id),
      CONSTRAINT ck_outfits_puntuacion_compatibilidad
        CHECK (
          puntuacion_compatibilidad IS NULL
          OR
          (puntuacion_compatibilidad >= 0 AND puntuacion_compatibilidad <= 100)
        )
    );

    CREATE UNIQUE INDEX uq_outfits_version_vigente
      ON outfits (outfit_raiz_id)
      WHERE es_version_vigente = TRUE;

    CREATE INDEX idx_outfits_usuario_fecha
      ON outfits (usuario_id, fecha_generacion DESC);

    CREATE INDEX idx_outfits_usuario_vigente_fecha
      ON outfits (usuario_id, es_version_vigente, fecha_generacion DESC);

    CREATE INDEX idx_outfits_usuario_favoritos_fecha
      ON outfits (usuario_id, fecha_generacion DESC)
      WHERE es_favorito = TRUE;

    CREATE INDEX idx_outfits_solicitud_id
      ON outfits (solicitud_id);

    CREATE TABLE outfit_elementos (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      outfit_id BIGINT NOT NULL,
      tipo_elemento VARCHAR(30) NOT NULL,
      prenda_id BIGINT NULL,
      archivo_snapshot_id BIGINT NULL,
      datos_snapshot JSONB NULL,
      tienda_nombre VARCHAR(150) NULL,
      url_producto TEXT NULL,
      estado_disponibilidad VARCHAR(20) NOT NULL DEFAULT 'unknown',
      fecha_verificacion TIMESTAMPTZ NULL,
      posicion INTEGER NOT NULL,
      rol VARCHAR(30) NOT NULL,
      fecha_registro TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_outfit_elementos_id_outfit UNIQUE (id, outfit_id),
      CONSTRAINT uq_outfit_elementos_outfit_posicion UNIQUE (outfit_id, posicion),
      CONSTRAINT fk_outfit_elementos_outfit_usuario
        FOREIGN KEY (outfit_id, usuario_id)
        REFERENCES outfits (id, usuario_id)
        ON DELETE RESTRICT,
      CONSTRAINT fk_outfit_elementos_prenda_usuario
        FOREIGN KEY (prenda_id, usuario_id)
        REFERENCES prendas (id, usuario_id)
        MATCH SIMPLE
        ON DELETE RESTRICT,
      CONSTRAINT fk_outfit_elementos_archivo_usuario
        FOREIGN KEY (archivo_snapshot_id, usuario_id)
        REFERENCES archivos_subidos (id, usuario_id)
        MATCH SIMPLE
        ON DELETE RESTRICT,
      CONSTRAINT ck_outfit_elementos_tipo
        CHECK (tipo_elemento IN ('wardrobe_garment', 'external_suggestion')),
      CONSTRAINT ck_outfit_elementos_disponibilidad
        CHECK (estado_disponibilidad IN ('available', 'unavailable', 'unknown')),
      CONSTRAINT ck_outfit_elementos_posicion
        CHECK (posicion >= 1),
      CONSTRAINT ck_outfit_elementos_rol
        CHECK (rol IN ('upper_body', 'lower_body', 'full_body', 'outerwear', 'footwear', 'accessory')),
      CONSTRAINT ck_outfit_elementos_coherencia_tipo
        CHECK (
          (tipo_elemento = 'wardrobe_garment' AND prenda_id IS NOT NULL AND url_producto IS NULL AND tienda_nombre IS NULL)
          OR
          (tipo_elemento = 'external_suggestion' AND prenda_id IS NULL AND datos_snapshot IS NOT NULL)
        )
    );

    CREATE INDEX idx_outfit_elementos_prenda_id
      ON outfit_elementos (prenda_id)
      WHERE prenda_id IS NOT NULL;

    CREATE TABLE valoraciones_outfit (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      outfit_id BIGINT NOT NULL,
      puntuacion INTEGER NOT NULL,
      le_gusta BOOLEAN NOT NULL,
      comentario TEXT NULL,
      fecha_valoracion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fecha_actualizacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_valoraciones_outfit_usuario_outfit UNIQUE (usuario_id, outfit_id),
      CONSTRAINT uq_valoraciones_outfit_id_outfit UNIQUE (id, outfit_id),
      CONSTRAINT fk_valoraciones_outfit_outfit_usuario
        FOREIGN KEY (outfit_id, usuario_id)
        REFERENCES outfits (id, usuario_id)
        ON DELETE RESTRICT,
      CONSTRAINT ck_valoraciones_outfit_puntuacion
        CHECK (puntuacion BETWEEN 1 AND 5)
    );

    CREATE INDEX idx_valoraciones_outfit_usuario_fecha
      ON valoraciones_outfit (usuario_id, fecha_valoracion DESC);

    CREATE TABLE motivos_valoracion (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      codigo VARCHAR(60) NOT NULL,
      nombre VARCHAR(100) NOT NULL,
      descripcion TEXT NULL,
      polaridad VARCHAR(20) NOT NULL,
      activa BOOLEAN NOT NULL DEFAULT TRUE,
      CONSTRAINT uq_motivos_valoracion_codigo UNIQUE (codigo),
      CONSTRAINT ck_motivos_valoracion_polaridad
        CHECK (polaridad IN ('positive', 'negative', 'neutral'))
    );

    CREATE TABLE valoracion_motivos (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      valoracion_id BIGINT NOT NULL,
      outfit_id BIGINT NOT NULL,
      motivo_id BIGINT NOT NULL,
      outfit_elemento_id BIGINT NULL,
      CONSTRAINT fk_valoracion_motivos_valoracion_outfit
        FOREIGN KEY (valoracion_id, outfit_id)
        REFERENCES valoraciones_outfit (id, outfit_id)
        ON DELETE CASCADE,
      CONSTRAINT fk_valoracion_motivos_motivo
        FOREIGN KEY (motivo_id)
        REFERENCES motivos_valoracion (id)
        ON DELETE RESTRICT,
      CONSTRAINT fk_valoracion_motivos_elemento_outfit
        FOREIGN KEY (outfit_elemento_id, outfit_id)
        REFERENCES outfit_elementos (id, outfit_id)
        MATCH SIMPLE
        ON DELETE RESTRICT,
      CONSTRAINT uq_valoracion_motivo_elemento
        UNIQUE NULLS NOT DISTINCT (valoracion_id, motivo_id, outfit_elemento_id)
    );
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS valoracion_motivos;
    DROP TABLE IF EXISTS motivos_valoracion;
    DROP TABLE IF EXISTS valoraciones_outfit;
    DROP TABLE IF EXISTS outfit_elementos;
    DROP TABLE IF EXISTS outfits;
    DROP TABLE IF EXISTS solicitudes_outfit;
  `);
};
