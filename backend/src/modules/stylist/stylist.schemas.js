'use strict';

const { z } = require('zod');
const {
  STYLE_VALUES,
  COLOR_VALUES,
  OCCASION_VALUES,
  WEATHER_CONDITION_VALUES,
  WEATHER_TEMP_MIN,
  WEATHER_TEMP_MAX,
} = require('../../shared/catalogs/fashion.catalogs');

const numericIdSchema = z
  .string({ error: 'El identificador debe ser una cadena numérica válida.' })
  .regex(/^\d+$/, { error: 'El identificador debe ser una cadena numérica válida.' });

const occasionEnum = z.enum(OCCASION_VALUES, {
  error: 'La ocasión indicada no pertenece al catálogo permitido.',
});

const styleEnum = z.enum(STYLE_VALUES, {
  error: 'El estilo deseado no pertenece al catálogo permitido.',
});

const colorEnum = z.enum(COLOR_VALUES, {
  error: 'El color indicado no pertenece al catálogo permitido.',
});

const weatherConditionEnum = z.enum(WEATHER_CONDITION_VALUES, {
  error: 'La condición climática no pertenece al catálogo permitido.',
});

function uniqueArray(itemSchema, { max = null, duplicateMessage = 'No se permiten valores duplicados.' } = {}) {
  let schema = z.array(itemSchema, { error: 'Debe ser una lista válida.' });
  if (max !== null) {
    schema = schema.max(max, { error: `No puedes incluir más de ${max} elementos.` });
  }
  return schema.refine((arr) => new Set(arr).size === arr.length, {
    message: duplicateMessage,
  });
}

const weatherSchema = z
  .object({
    temperature: z
      .union([
        z
          .number({ error: 'La temperatura debe ser un valor numérico.' })
          .finite({ error: 'La temperatura debe ser un número válido.' })
          .min(WEATHER_TEMP_MIN, {
            error: `La temperatura no puede ser menor a ${WEATHER_TEMP_MIN} °C.`,
          })
          .max(WEATHER_TEMP_MAX, {
            error: `La temperatura no puede superar los ${WEATHER_TEMP_MAX} °C.`,
          }),
        z.null(),
      ])
      .optional(),
    condition: z.union([weatherConditionEnum, z.null()]).optional(),
  })
  .strict();

const notesSchema = z
  .union([
    z
      .string({ error: 'Las notas deben ser un texto válido.' })
      .transform((v) => v.trim())
      .refine((v) => v.length <= 300, {
        message: 'Las notas no pueden superar los 300 caracteres.',
      })
      .transform((v) => (v.length === 0 ? null : v)),
    z.null(),
  ])
  .optional();

const additionalPreferencesSchema = z
  .object({
    preferredColors: uniqueArray(colorEnum, {
      duplicateMessage: 'No se permiten colores preferidos duplicados.',
    }).optional(),
    avoidColors: uniqueArray(colorEnum, {
      duplicateMessage: 'No se permiten colores evitados duplicados.',
    }).optional(),
    includedGarmentIds: uniqueArray(numericIdSchema, {
      max: 10,
      duplicateMessage: 'No se permiten prendas obligatorias duplicadas.',
    }).optional(),
    excludedGarmentIds: uniqueArray(numericIdSchema, {
      max: 50,
      duplicateMessage: 'No se permiten prendas excluidas duplicadas.',
    }).optional(),
    notes: notesSchema,
  })
  .strict()
  .superRefine((prefs, ctx) => {
    const preferred = prefs.preferredColors || [];
    const avoided = prefs.avoidColors || [];
    if (preferred.some((c) => avoided.includes(c))) {
      ctx.addIssue({
        code: 'custom',
        path: ['avoidColors'],
        message: 'Un color no puede figurar simultáneamente en preferredColors y avoidColors.',
      });
    }

    const included = prefs.includedGarmentIds || [];
    const excluded = prefs.excludedGarmentIds || [];
    if (included.some((id) => excluded.includes(id))) {
      ctx.addIssue({
        code: 'custom',
        path: ['excludedGarmentIds'],
        message: 'Una misma prenda no puede figurar simultáneamente en incluidas y excluidas.',
      });
    }
  });

const createStylistRequestSchema = z
  .object({
    occasion: occasionEnum,
    desiredStyle: z.union([styleEnum, z.null()]).optional(),
    weather: weatherSchema.optional(),
    includeExternalSuggestions: z
      .boolean({ error: 'includeExternalSuggestions debe ser un valor booleano.' })
      .optional(),
    additionalPreferences: additionalPreferencesSchema.optional(),
  })
  .strict();

const listStylistRequestsQuerySchema = z
  .object({
    page: z
      .string()
      .regex(/^\d+$/, { error: 'page debe ser un número entero positivo.' })
      .transform((v) => Number(v))
      .refine((v) => v >= 1, { message: 'page debe ser mayor o igual a 1.' })
      .optional(),
    limit: z
      .string()
      .regex(/^\d+$/, { error: 'limit debe ser un número entero entre 1 y 50.' })
      .transform((v) => Number(v))
      .refine((v) => v >= 1 && v <= 50, { message: 'limit debe estar entre 1 y 50.' })
      .optional(),
  })
  .strict();

module.exports = {
  createStylistRequestSchema,
  listStylistRequestsQuerySchema,
};
