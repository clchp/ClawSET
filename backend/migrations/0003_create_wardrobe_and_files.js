'use strict';

/**
 * Migración 0003 — Categorías, subcategorías, archivos subidos y prendas.
 *
 * Implementa las tablas `categorias_prenda`, `subcategorias_prenda`,
 * `archivos_subidos` y `prendas` según `docs/05_modelo_datos.md` (Secciones 7, 8 y 18):
 * - Siete categorías principales fijas con `rol_outfit`.
 * - Subcategorías predeterminadas (usuario_id NULL) y personalizadas (usuario_id NOT NULL),
 *   con índices únicos parciales case-insensitive.
 * - Control estricto de archivos: límite de 5 MB (5242880 bytes), solo JPEG/PNG/WebP
 *   (SVG rechazado), ciclo de vida `temporary` -> `attached` / `expired` -> `deleted`.
 * - `UNIQUE (archivo_id)` y FKs compuestas en `prendas` para impedir referencias cruzadas
 *   entre usuarios y asignaciones de subcategorías de otra categoría principal.
 *
 * Nota de reversión (`down`):
 * - Elimina las 4 tablas en orden inverso a sus dependencias, con pérdida de datos
 *   si existen registros persistidos.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE categorias_prenda (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      codigo VARCHAR(50) NOT NULL,
      nombre VARCHAR(100) NOT NULL,
      rol_outfit VARCHAR(30) NOT NULL,
      descripcion TEXT NULL,
      activa BOOLEAN NOT NULL DEFAULT TRUE,
      CONSTRAINT uq_categorias_prenda_codigo UNIQUE (codigo),
      CONSTRAINT uq_categorias_prenda_nombre UNIQUE (nombre),
      CONSTRAINT ck_categorias_prenda_rol
        CHECK (rol_outfit IN ('upper_body', 'lower_body', 'full_body', 'outerwear', 'footwear', 'accessory'))
    );

    CREATE TABLE subcategorias_prenda (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      categoria_id BIGINT NOT NULL,
      usuario_id BIGINT NULL,
      nombre VARCHAR(100) NOT NULL,
      es_predeterminada BOOLEAN NOT NULL DEFAULT FALSE,
      activa BOOLEAN NOT NULL DEFAULT TRUE,
      CONSTRAINT uq_subcategorias_prenda_id_categoria UNIQUE (id, categoria_id),
      CONSTRAINT fk_subcategorias_prenda_categoria
        FOREIGN KEY (categoria_id) REFERENCES categorias_prenda (id) ON DELETE RESTRICT,
      CONSTRAINT fk_subcategorias_prenda_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT ck_subcategorias_prenda_propietario
        CHECK (
          (es_predeterminada = TRUE AND usuario_id IS NULL)
          OR
          (es_predeterminada = FALSE AND usuario_id IS NOT NULL)
        )
    );

    CREATE UNIQUE INDEX uq_subcat_default
      ON subcategorias_prenda (categoria_id, LOWER(nombre))
      WHERE es_predeterminada = TRUE AND activa = TRUE;

    CREATE UNIQUE INDEX uq_subcat_custom
      ON subcategorias_prenda (categoria_id, usuario_id, LOWER(nombre))
      WHERE es_predeterminada = FALSE AND activa = TRUE;

    CREATE TABLE archivos_subidos (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      storage_key TEXT NOT NULL,
      proposito VARCHAR(30) NOT NULL,
      mime_type VARCHAR(30) NOT NULL,
      tamano_bytes INTEGER NOT NULL,
      estado VARCHAR(20) NOT NULL DEFAULT 'temporary',
      atributos_ia_preliminares JSONB NULL,
      entidad_tipo VARCHAR(30) NULL,
      entidad_id BIGINT NULL,
      fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fecha_expiracion TIMESTAMPTZ NULL,
      CONSTRAINT uq_archivos_subidos_storage_key UNIQUE (storage_key),
      CONSTRAINT uq_archivos_subidos_id_usuario UNIQUE (id, usuario_id),
      CONSTRAINT fk_archivos_subidos_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT ck_archivos_subidos_proposito
        CHECK (proposito IN ('garment_image', 'external_snapshot')),
      CONSTRAINT ck_archivos_subidos_mime_type
        CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
      CONSTRAINT ck_archivos_subidos_tamano
        CHECK (tamano_bytes > 0 AND tamano_bytes <= 5242880),
      CONSTRAINT ck_archivos_subidos_estado
        CHECK (estado IN ('temporary', 'attached', 'expired', 'deleted')),
      CONSTRAINT ck_archivos_subidos_entidad_tipo
        CHECK (entidad_tipo IS NULL OR entidad_tipo IN ('garment', 'outfit_element')),
      CONSTRAINT ck_archivos_subidos_temporal_expiracion
        CHECK (
          (estado = 'temporary' AND fecha_expiracion IS NOT NULL)
          OR
          estado <> 'temporary'
        ),
      CONSTRAINT ck_archivos_subidos_asociado_entidad
        CHECK (
          (estado = 'attached' AND entidad_tipo IS NOT NULL AND entidad_id IS NOT NULL)
          OR
          estado <> 'attached'
        )
    );

    CREATE INDEX idx_archivos_subidos_temporales_expiracion
      ON archivos_subidos (estado, fecha_expiracion)
      WHERE estado = 'temporary';

    CREATE INDEX idx_archivos_subidos_usuario_estado
      ON archivos_subidos (usuario_id, estado);

    CREATE TABLE prendas (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario_id BIGINT NOT NULL,
      categoria_id BIGINT NOT NULL,
      subcategoria_id BIGINT NULL,
      archivo_id BIGINT NOT NULL,
      nombre VARCHAR(150) NOT NULL,
      descripcion TEXT NULL,
      color_principal VARCHAR(50) NOT NULL,
      colores_secundarios JSONB NOT NULL DEFAULT '[]'::jsonb,
      estampado VARCHAR(100) NULL,
      material VARCHAR(100) NULL,
      temporadas JSONB NOT NULL DEFAULT '[]'::jsonb,
      estilos_asociados JSONB NOT NULL DEFAULT '[]'::jsonb,
      atributos_ia JSONB NULL,
      estado VARCHAR(20) NOT NULL DEFAULT 'available',
      fecha_registro TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fecha_actualizacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fecha_eliminacion TIMESTAMPTZ NULL,
      CONSTRAINT uq_prendas_id_usuario UNIQUE (id, usuario_id),
      CONSTRAINT uq_prendas_archivo_id UNIQUE (archivo_id),
      CONSTRAINT fk_prendas_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
      CONSTRAINT fk_prendas_categoria
        FOREIGN KEY (categoria_id) REFERENCES categorias_prenda (id) ON DELETE RESTRICT,
      CONSTRAINT fk_prendas_subcategoria_categoria
        FOREIGN KEY (subcategoria_id, categoria_id)
        REFERENCES subcategorias_prenda (id, categoria_id)
        MATCH SIMPLE
        ON DELETE RESTRICT,
      CONSTRAINT fk_prendas_archivo_usuario
        FOREIGN KEY (archivo_id, usuario_id)
        REFERENCES archivos_subidos (id, usuario_id)
        ON DELETE RESTRICT,
      CONSTRAINT ck_prendas_estado
        CHECK (estado IN ('available', 'unavailable'))
    );

    CREATE INDEX idx_prendas_armario_activo
      ON prendas (usuario_id, estado, categoria_id, fecha_registro DESC)
      WHERE fecha_eliminacion IS NULL;

    CREATE INDEX idx_prendas_usuario_subcategoria_activa
      ON prendas (usuario_id, subcategoria_id)
      WHERE fecha_eliminacion IS NULL;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS prendas;
    DROP TABLE IF EXISTS archivos_subidos;
    DROP TABLE IF EXISTS subcategorias_prenda;
    DROP TABLE IF EXISTS categorias_prenda;
  `);
};
