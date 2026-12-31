'use strict';

/**
 * Migración 0006 — Función y triggers reutilizables para `fecha_actualizacion`.
 *
 * Implementa una función trigger reutilizable (`actualizar_fecha_actualizacion`)
 * aplicada exclusivamente a las 7 tablas del modelo que poseen la columna
 * `fecha_actualizacion`:
 * 1. `usuarios`
 * 2. `perfiles_estilo`
 * 3. `prendas`
 * 4. `outfits`
 * 5. `valoraciones_outfit`
 * 6. `avatares`
 * 7. `medidas_corporales`
 *
 * No altera fechas inmutables (`fecha_registro`, `fecha_creacion`,
 * `fecha_generacion`, `fecha_solicitud`, `fecha_envio`, `fecha_respuesta`,
 * `fecha_valoracion`).
 *
 * Nota de reversión (`down`):
 * - Totalmente reversible sin pérdida de datos: elimina los 7 triggers y la función.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION actualizar_fecha_actualizacion()
    RETURNS TRIGGER
    LANGUAGE plpgsql
    AS $$
    BEGIN
      NEW.fecha_actualizacion := NOW();
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER trg_usuarios_fecha_actualizacion
      BEFORE UPDATE ON usuarios
      FOR EACH ROW
      EXECUTE FUNCTION actualizar_fecha_actualizacion();

    CREATE TRIGGER trg_perfiles_estilo_fecha_actualizacion
      BEFORE UPDATE ON perfiles_estilo
      FOR EACH ROW
      EXECUTE FUNCTION actualizar_fecha_actualizacion();

    CREATE TRIGGER trg_prendas_fecha_actualizacion
      BEFORE UPDATE ON prendas
      FOR EACH ROW
      EXECUTE FUNCTION actualizar_fecha_actualizacion();

    CREATE TRIGGER trg_outfits_fecha_actualizacion
      BEFORE UPDATE ON outfits
      FOR EACH ROW
      EXECUTE FUNCTION actualizar_fecha_actualizacion();

    CREATE TRIGGER trg_valoraciones_outfit_fecha_actualizacion
      BEFORE UPDATE ON valoraciones_outfit
      FOR EACH ROW
      EXECUTE FUNCTION actualizar_fecha_actualizacion();

    CREATE TRIGGER trg_avatares_fecha_actualizacion
      BEFORE UPDATE ON avatares
      FOR EACH ROW
      EXECUTE FUNCTION actualizar_fecha_actualizacion();

    CREATE TRIGGER trg_medidas_corporales_fecha_actualizacion
      BEFORE UPDATE ON medidas_corporales
      FOR EACH ROW
      EXECUTE FUNCTION actualizar_fecha_actualizacion();
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS trg_medidas_corporales_fecha_actualizacion ON medidas_corporales;
    DROP TRIGGER IF EXISTS trg_avatares_fecha_actualizacion ON avatares;
    DROP TRIGGER IF EXISTS trg_valoraciones_outfit_fecha_actualizacion ON valoraciones_outfit;
    DROP TRIGGER IF EXISTS trg_outfits_fecha_actualizacion ON outfits;
    DROP TRIGGER IF EXISTS trg_prendas_fecha_actualizacion ON prendas;
    DROP TRIGGER IF EXISTS trg_perfiles_estilo_fecha_actualizacion ON perfiles_estilo;
    DROP TRIGGER IF EXISTS trg_usuarios_fecha_actualizacion ON usuarios;
    DROP FUNCTION IF EXISTS actualizar_fecha_actualizacion();
  `);
};
