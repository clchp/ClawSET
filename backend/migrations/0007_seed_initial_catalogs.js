'use strict';

/**
 * Migración 0007 — Precarga idempotente de catálogos iniciales documentados.
 *
 * Precarga únicamente los catálogos definidos formalmente en `docs/05_modelo_datos.md`
 * y `docs/07_contratos_api.md`:
 * 1. Las 7 categorías principales fijas (`categorias_prenda`) con su `rol_outfit`.
 * 2. Los 7 motivos de valoración documentados (`motivos_valoracion`).
 *
 * Notas de alcance respetadas:
 * - NO se inventan subcategorías predeterminadas: `docs/05_modelo_datos.md` no enumera
 *   una lista aprobada de subcategorías predeterminadas por categoría. Cuando producto
 *   apruebe el catálogo oficial de subcategorías predeterminadas, podrá agregarse en una
 *   migración seed idempotente dedicada antes de la Etapa 5.
 * - NO se precargan preguntas ni opciones del cuestionario (`preguntas_cuestionario`,
 *   `opciones_cuestionario`): su contenido queda pendiente hasta antes de la Etapa 4.
 *
 * Nota de reversión (`down`):
 * - Elimina únicamente los registros sembrados por sus claves estables (`codigo`).
 * - Si ya existen prendas, subcategorías o valoraciones que referencian estos registros,
 *   la reversión fallará de forma segura por `ON DELETE RESTRICT` para evitar pérdida
 *   de integridad referencial.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    INSERT INTO categorias_prenda (codigo, nombre, rol_outfit, descripcion, activa)
    VALUES
      ('tops_blouses',      'Polos y blusas',       'upper_body', NULL, TRUE),
      ('pants_jeans',       'Pantalones y jeans',   'lower_body', NULL, TRUE),
      ('skirts_shorts',     'Faldas y shorts',      'lower_body', NULL, TRUE),
      ('dresses_jumpsuits', 'Vestidos y enterizos', 'full_body',  NULL, TRUE),
      ('jackets_coats',     'Chaquetas y abrigos',  'outerwear',  NULL, TRUE),
      ('footwear',          'Calzado',              'footwear',   NULL, TRUE),
      ('accessories',       'Accesorios',           'accessory',  NULL, TRUE)
    ON CONFLICT (codigo) DO NOTHING;

    INSERT INTO motivos_valoracion (codigo, nombre, descripcion, polaridad, activa)
    VALUES
      ('like_combination',    'Me gusta la combinación',          NULL, 'positive', TRUE),
      ('comfortable',         'Es cómodo',                        NULL, 'positive', TRUE),
      ('not_my_style',        'No representa mi estilo',          NULL, 'negative', TRUE),
      ('unsuitable_occasion', 'No es adecuado para la ocasión',   NULL, 'negative', TRUE),
      ('unsuitable_weather',  'No se adapta al clima',            NULL, 'negative', TRUE),
      ('dislike_colors',      'No me gustan esos colores',        NULL, 'negative', TRUE),
      ('dislike_item',        'No me gusta una de las prendas',   NULL, 'negative', TRUE)
    ON CONFLICT (codigo) DO NOTHING;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DELETE FROM motivos_valoracion
    WHERE codigo IN (
      'like_combination',
      'comfortable',
      'not_my_style',
      'unsuitable_occasion',
      'unsuitable_weather',
      'dislike_colors',
      'dislike_item'
    );

    DELETE FROM categorias_prenda
    WHERE codigo IN (
      'tops_blouses',
      'pants_jeans',
      'skirts_shorts',
      'dresses_jumpsuits',
      'jackets_coats',
      'footwear',
      'accessories'
    );
  `);
};
