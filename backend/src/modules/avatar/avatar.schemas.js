'use strict';

const { z } = require('zod');
const {
  AVATAR_TYPE_VALUES,
  SKIN_TONE_VALUES,
  HAIR_STYLE_VALUES,
  HAIR_COLOR_VALUES,
  FACE_SHAPE_VALUES,
  BODY_PROPORTIONS_VALUES,
  APPROXIMATE_HEIGHT_VALUES,
  AVATAR_ACCESSORY_VALUES,
  MAX_AVATAR_ACCESSORIES,
  HEIGHT_RANGE,
  OTHER_MEASUREMENT_RANGES,
} = require('./avatar.catalogs');

const avatarTypeEnum = z.enum(AVATAR_TYPE_VALUES, {
  error: 'El tipo de avatar debe ser "generic" o "custom".',
});

const skinToneEnum = z.enum(SKIN_TONE_VALUES, {
  error: 'El tono de piel seleccionado no pertenece al catálogo permitido.',
});

const hairStyleEnum = z.enum(HAIR_STYLE_VALUES, {
  error: 'El estilo de cabello seleccionado no pertenece al catálogo permitido.',
});

const hairColorEnum = z.enum(HAIR_COLOR_VALUES, {
  error: 'El color de cabello seleccionado no pertenece al catálogo permitido.',
});

const faceShapeEnum = z.enum(FACE_SHAPE_VALUES, {
  error: 'La forma de rostro seleccionada no pertenece al catálogo permitido.',
});

const bodyProportionsEnum = z.enum(BODY_PROPORTIONS_VALUES, {
  error: 'Las proporciones corporales seleccionadas no pertenecen al catálogo permitido.',
});

const approximateHeightEnum = z.enum(APPROXIMATE_HEIGHT_VALUES, {
  error: 'La altura aproximada seleccionada no pertenece al catálogo permitido.',
});

const avatarAccessoryEnum = z.enum(AVATAR_ACCESSORY_VALUES, {
  error: 'El accesorio seleccionado no pertenece al catálogo permitido.',
});

const avatarAccessoriesSchema = z
  .array(avatarAccessoryEnum, { error: 'Los accesorios deben enviarse como una lista válida.' })
  .max(MAX_AVATAR_ACCESSORIES, {
    error: `No puedes seleccionar más de ${MAX_AVATAR_ACCESSORIES} accesorios.`,
  })
  .refine((items) => new Set(items).size === items.length, {
    message: 'No se permiten accesorios duplicados.',
  });

const avatarConfigurationSchema = z
  .object({
    skinTone: skinToneEnum.optional(),
    hairStyle: hairStyleEnum.optional(),
    hairColor: hairColorEnum.optional(),
    faceShape: faceShapeEnum.optional(),
    bodyProportions: bodyProportionsEnum.optional(),
    approximateHeight: approximateHeightEnum.optional(),
    accessories: avatarAccessoriesSchema.optional(),
  })
  .strict();

function hasAtLeastOneAvatarAttribute(configuration) {
  if (!configuration || typeof configuration !== 'object') {
    return false;
  }

  for (const [key, value] of Object.entries(configuration)) {
    if (value === undefined) {
      continue;
    }
    if (key === 'accessories') {
      if (Array.isArray(value) && value.length > 0) {
        return true;
      }
      continue;
    }
    return true;
  }

  return false;
}

/**
 * Contrato de validación para PUT /api/v1/avatar.
 * - `type = 'custom'` requiere al menos un atributo configurado en `configuration`.
 * - `type = 'generic'` acepta configuración opcional válida y la normaliza a `{}` en el servicio.
 * - `.strict()` rechaza claves desconocidas (incluyendo intentos de inyectar `userId` o `id`).
 */
const updateAvatarSchema = z
  .object({
    type: avatarTypeEnum,
    configuration: avatarConfigurationSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.type === 'custom' && !hasAtLeastOneAvatarAttribute(data.configuration)) {
      ctx.addIssue({
        code: 'custom',
        path: ['configuration'],
        message: 'Un avatar personalizado debe incluir al menos un atributo configurado.',
      });
    }
  });

function createNullableMeasurementSchema({ min, max, unit, label }) {
  const rangeMessage = `El valor de ${label} debe estar entre ${min} y ${max} ${unit}.`;

  const numericSchema = z
    .number({ error: `El valor de ${label} debe ser un número válido.` })
    .refine((value) => Number.isFinite(value), {
      message: `El valor de ${label} debe ser un número finito válido.`,
    })
    .min(min, { error: rangeMessage })
    .max(max, { error: rangeMessage });

  return z.union([numericSchema, z.null()]).optional();
}

const otherMeasurementsUpdateSchema = z
  .object({
    bust: createNullableMeasurementSchema(OTHER_MEASUREMENT_RANGES.bust),
    waist: createNullableMeasurementSchema(OTHER_MEASUREMENT_RANGES.waist),
    hips: createNullableMeasurementSchema(OTHER_MEASUREMENT_RANGES.hips),
    shoulders: createNullableMeasurementSchema(OTHER_MEASUREMENT_RANGES.shoulders),
    inseam: createNullableMeasurementSchema(OTHER_MEASUREMENT_RANGES.inseam),
    shoeSize: createNullableMeasurementSchema(OTHER_MEASUREMENT_RANGES.shoeSize),
  })
  .strict();

/**
 * Contrato de validación para PUT /api/v1/profile/measurements.
 * - Soporta actualización parcial sin borrar campos omitidos.
 * - Permite enviar `null` en un campo específico para eliminar solo ese dato.
 * - Permite `otherMeasurements: {}` sin borrar medidas existentes.
 * - `.strict()` rechaza cualquier campo desconocido o reservado (`userId`, etc.).
 */
const updateMeasurementsSchema = z
  .object({
    height: createNullableMeasurementSchema(HEIGHT_RANGE),
    otherMeasurements: otherMeasurementsUpdateSchema.optional(),
  })
  .strict()
  .refine((data) => data.height !== undefined || data.otherMeasurements !== undefined, {
    message: 'Debes proporcionar al menos un campo válido para actualizar tus medidas corporales.',
    path: ['body'],
  });

module.exports = {
  avatarConfigurationSchema,
  updateAvatarSchema,
  otherMeasurementsUpdateSchema,
  updateMeasurementsSchema,
  hasAtLeastOneAvatarAttribute,
};
