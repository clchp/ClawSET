'use strict';

/**
 * Migración 0008 — Catálogo inmutable del cuestionario v1, unicidad de opciones y snapshots históricos.
 *
 * Cambios incrementales sobre el esquema existente (sin recrear tablas ni borrar datos):
 * 1. Ajusta la unicidad de `preguntas_cuestionario` de `UNIQUE (codigo)` a
 *    `UNIQUE (version_cuestionario, codigo)` para permitir futuras versiones inmutables
 *    del cuestionario (v2+) sin sobrescribir ni alterar la versión 1 histórica.
 * 2. Comprueba ausencia de duplicados en `opciones_cuestionario` y añade
 *    `UNIQUE (pregunta_id, valor)` (si no existe una restricción equivalente).
 * 3. Añade columnas `pregunta_snapshot JSONB NULL` y `opcion_snapshot JSONB NULL` en
 *    `respuestas_cuestionario` para garantizar la reconstrucción fiel de envíos históricos
 *    aunque se publiquen nuevas versiones del cuestionario.
 * 4. Precarga de forma 100% idempotente las 11 preguntas y 82 opciones del cuestionario v1
 *    definidas oficialmente para la Etapa 4 (`M2`).
 *
 * Nota de reversión (`down`):
 * - No borra datos de usuario ni respuestas históricas: si existen registros en
 *   `respuestas_cuestionario` que referencien las preguntas/opciones v1, la reversión
 *   fallará de forma segura por `ON DELETE RESTRICT`.
 * - Nunca ejecutar `down` sobre `clawset_dev`.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    -- 1. Permitir múltiples versiones inmutables con los mismos códigos lógicos
    ALTER TABLE preguntas_cuestionario
      DROP CONSTRAINT IF EXISTS uq_preguntas_cuestionario_codigo;

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'uq_preguntas_cuestionario_version_codigo'
          AND conrelid = 'preguntas_cuestionario'::regclass
      ) THEN
        ALTER TABLE preguntas_cuestionario
          ADD CONSTRAINT uq_preguntas_cuestionario_version_codigo
          UNIQUE (version_cuestionario, codigo);
      END IF;
    END $$;

    -- 2. Verificar duplicados existentes antes de crear UNIQUE (pregunta_id, valor) en opciones_cuestionario
    DO $$
    DECLARE
      v_duplicates INTEGER;
    BEGIN
      SELECT COUNT(*) INTO v_duplicates
      FROM (
        SELECT pregunta_id, valor
        FROM opciones_cuestionario
        GROUP BY pregunta_id, valor
        HAVING COUNT(*) > 1
      ) dup;

      IF v_duplicates > 0 THEN
        RAISE EXCEPTION 'No se puede crear uq_opciones_cuestionario_pregunta_valor: existen % grupos duplicados.', v_duplicates;
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'uq_opciones_cuestionario_pregunta_valor'
          AND conrelid = 'opciones_cuestionario'::regclass
      ) THEN
        ALTER TABLE opciones_cuestionario
          ADD CONSTRAINT uq_opciones_cuestionario_pregunta_valor
          UNIQUE (pregunta_id, valor);
      END IF;
    END $$;

    -- 3. Snapshots históricos inmutables en respuestas_cuestionario
    ALTER TABLE respuestas_cuestionario
      ADD COLUMN IF NOT EXISTS pregunta_snapshot JSONB NULL,
      ADD COLUMN IF NOT EXISTS opcion_snapshot JSONB NULL;

    -- 4. Precarga idempotente de las 11 preguntas del cuestionario v1
    INSERT INTO preguntas_cuestionario (codigo, enunciado, tipo_respuesta, orden, activa, version_cuestionario)
    VALUES
      ('main_style',          '¿Cuál es tu estilo principal?',                                              'single_choice',   1,  TRUE, 1),
      ('secondary_styles',    '¿Qué estilos secundarios también te representan?',                           'multiple_choice', 2,  TRUE, 1),
      ('desired_feelings',    '¿Cómo quieres sentirte al vestir?',                                          'multiple_choice', 3,  TRUE, 1),
      ('preferred_colors',    '¿Cuáles son tus colores favoritos para vestir?',                             'multiple_choice', 4,  TRUE, 1),
      ('avoided_colors',      '¿Qué colores prefieres evitar?',                                             'multiple_choice', 5,  TRUE, 1),
      ('avoided_styles',      '¿Qué estilos prefieres evitar?',                                             'multiple_choice', 6,  TRUE, 1),
      ('comfort_level',       '¿Qué tan importante es la comodidad para ti al vestir?',                     'single_choice',   7,  TRUE, 1),
      ('preferred_fits',      '¿Qué ajustes y cortes de prendas prefieres?',                                'multiple_choice', 8,  TRUE, 1),
      ('avoided_details',     '¿Hay prendas, materiales o estampados que prefieras evitar?',                'free_text',       9,  TRUE, 1),
      ('frequent_occasions',  '¿Para qué ocasiones te vistes con mayor frecuencia?',                        'multiple_choice', 10, TRUE, 1),
      ('style_goal',          '¿Qué te gustaría conseguir con tu forma de vestir?',                         'free_text',       11, TRUE, 1)
    ON CONFLICT (version_cuestionario, codigo) DO NOTHING;

    -- 5. Precarga idempotente de opciones v1: estilos (preguntas 1, 2 y 6)
    INSERT INTO opciones_cuestionario (pregunta_id, valor, texto, orden)
    SELECT p.id, o.valor, o.texto, o.orden
    FROM preguntas_cuestionario p
    CROSS JOIN (
      VALUES
        ('casual',     'Casual',      1),
        ('minimalist', 'Minimalista', 2),
        ('classic',    'Clásico',     3),
        ('elegant',    'Elegante',    4),
        ('romantic',   'Romántico',   5),
        ('streetwear', 'Urbano',      6),
        ('sporty',     'Deportivo',   7),
        ('bohemian',   'Bohemio',     8),
        ('edgy',       'Alternativo', 9),
        ('preppy',     'Preppy',      10)
    ) AS o(valor, texto, orden)
    WHERE p.version_cuestionario = 1
      AND p.codigo IN ('main_style', 'secondary_styles', 'avoided_styles')
    ON CONFLICT (pregunta_id, valor) DO NOTHING;

    -- 6. Opciones v1: pregunta 3 (desired_feelings)
    INSERT INTO opciones_cuestionario (pregunta_id, valor, texto, orden)
    SELECT p.id, o.valor, o.texto, o.orden
    FROM preguntas_cuestionario p
    CROSS JOIN (
      VALUES
        ('elegant_sophisticated', 'Elegante y sofisticada', 1),
        ('comfortable_relaxed',   'Cómoda y relajada',      2),
        ('confident_authentic',   'Segura y auténtica',     3),
        ('creative_original',     'Creativa y original',    4),
        ('modern_trendy',         'Moderna y a la moda',    5),
        ('classic_timeless',      'Clásica y atemporal',    6),
        ('feminine_delicate',     'Femenina y delicada',    7),
        ('bold_striking',         'Atrevida y llamativa',   8)
    ) AS o(valor, texto, orden)
    WHERE p.version_cuestionario = 1
      AND p.codigo = 'desired_feelings'
    ON CONFLICT (pregunta_id, valor) DO NOTHING;

    -- 7. Opciones v1: colores (preguntas 4 y 5)
    INSERT INTO opciones_cuestionario (pregunta_id, valor, texto, orden)
    SELECT p.id, o.valor, o.texto, o.orden
    FROM preguntas_cuestionario p
    CROSS JOIN (
      VALUES
        ('black',  'Negro',    1),
        ('white',  'Blanco',   2),
        ('gray',   'Gris',     3),
        ('beige',  'Beige',    4),
        ('brown',  'Marrón',   5),
        ('blue',   'Azul',     6),
        ('green',  'Verde',    7),
        ('red',    'Rojo',     8),
        ('pink',   'Rosado',   9),
        ('purple', 'Morado',   10),
        ('yellow', 'Amarillo', 11),
        ('orange', 'Naranja',  12)
    ) AS o(valor, texto, orden)
    WHERE p.version_cuestionario = 1
      AND p.codigo IN ('preferred_colors', 'avoided_colors')
    ON CONFLICT (pregunta_id, valor) DO NOTHING;

    -- 8. Opciones v1: pregunta 7 (comfort_level)
    INSERT INTO opciones_cuestionario (pregunta_id, valor, texto, orden)
    SELECT p.id, o.valor, o.texto, o.orden
    FROM preguntas_cuestionario p
    CROSS JOIN (
      VALUES
        ('high',   'Muy importante',                                1),
        ('medium', 'Importante, pero puedo priorizar el estilo',    2),
        ('low',    'Prefiero priorizar el estilo',                  3)
    ) AS o(valor, texto, orden)
    WHERE p.version_cuestionario = 1
      AND p.codigo = 'comfort_level'
    ON CONFLICT (pregunta_id, valor) DO NOTHING;

    -- 9. Opciones v1: pregunta 8 (preferred_fits)
    INSERT INTO opciones_cuestionario (pregunta_id, valor, texto, orden)
    SELECT p.id, o.valor, o.texto, o.orden
    FROM preguntas_cuestionario p
    CROSS JOIN (
      VALUES
        ('relaxed',       'Prendas holgadas',              1),
        ('fitted',        'Prendas ajustadas',             2),
        ('oversized',     'Prendas oversized',             3),
        ('straight_cut',  'Cortes rectos',                 4),
        ('tailored',      'Cortes entallados',             5),
        ('high_rise',     'Pantalones de tiro alto',       6),
        ('mid_rise',      'Pantalones de tiro medio',      7),
        ('cropped',       'Prendas cortas',                8),
        ('full_length',   'Prendas de largo completo',     9),
        ('more_coverage', 'Prendas con mayor cobertura',   10)
    ) AS o(valor, texto, orden)
    WHERE p.version_cuestionario = 1
      AND p.codigo = 'preferred_fits'
    ON CONFLICT (pregunta_id, valor) DO NOTHING;

    -- 10. Opciones v1: pregunta 10 (frequent_occasions)
    INSERT INTO opciones_cuestionario (pregunta_id, valor, texto, orden)
    SELECT p.id, o.valor, o.texto, o.orden
    FROM preguntas_cuestionario p
    CROSS JOIN (
      VALUES
        ('daily',         'Día a día',              1),
        ('work_study',    'Trabajo o estudios',     2),
        ('formal_events', 'Eventos formales',       3),
        ('parties',       'Fiestas y salidas',      4),
        ('dates',         'Citas',                  5),
        ('sports',        'Actividades deportivas', 6),
        ('travel',        'Viajes',                 7)
    ) AS o(valor, texto, orden)
    WHERE p.version_cuestionario = 1
      AND p.codigo = 'frequent_occasions'
    ON CONFLICT (pregunta_id, valor) DO NOTHING;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    -- No elimina datos de usuario; si existen respuestas asociadas, ON DELETE RESTRICT detiene la reversión.
    DELETE FROM opciones_cuestionario
    WHERE pregunta_id IN (
      SELECT id FROM preguntas_cuestionario
      WHERE version_cuestionario = 1
        AND codigo IN (
          'main_style', 'secondary_styles', 'desired_feelings',
          'preferred_colors', 'avoided_colors', 'avoided_styles',
          'comfort_level', 'preferred_fits', 'avoided_details',
          'frequent_occasions', 'style_goal'
        )
    );

    DELETE FROM preguntas_cuestionario
    WHERE version_cuestionario = 1
      AND codigo IN (
        'main_style', 'secondary_styles', 'desired_feelings',
        'preferred_colors', 'avoided_colors', 'avoided_styles',
        'comfort_level', 'preferred_fits', 'avoided_details',
        'frequent_occasions', 'style_goal'
      );

    ALTER TABLE respuestas_cuestionario
      DROP COLUMN IF EXISTS opcion_snapshot,
      DROP COLUMN IF EXISTS pregunta_snapshot;

    ALTER TABLE opciones_cuestionario
      DROP CONSTRAINT IF EXISTS uq_opciones_cuestionario_pregunta_valor;

    ALTER TABLE preguntas_cuestionario
      DROP CONSTRAINT IF EXISTS uq_preguntas_cuestionario_version_codigo;

    ALTER TABLE preguntas_cuestionario
      ADD CONSTRAINT uq_preguntas_cuestionario_codigo UNIQUE (codigo);
  `);
};
