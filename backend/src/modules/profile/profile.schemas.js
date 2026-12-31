'use strict';

const { z } = require('zod');
const {
  STYLE_VALUES,
  DESIRED_FEELING_VALUES,
  COLOR_VALUES,
  COMFORT_LEVEL_VALUES,
  PREFERRED_FIT_VALUES,
  FREQUENT_OCCASION_VALUES,
  MAX_SECONDARY_STYLES,
  MAX_PREFERRED_FITS,
  MAX_FREE_TEXT_LENGTH,
} = require('./profile.catalogs');

function uniqueArrayOf(itemSchema, { max = null, duplicateMessage = 'No se permiten valores duplicados.' } = {}) {
  let base = z.array(itemSchema, { error: 'Debe ser una lista válida.' });
  if (max !== null) {
    base = base.max(max, { error: `No puedes seleccionar más de ${max} opciones.` });
  }
  return base.refine((arr) => new Set(arr).size === arr.length, {
    message: duplicateMessage,
  });
}

const styleEnum = z.enum(STYLE_VALUES, {
  error: 'El estilo seleccionado no pertenece al catálogo permitido.',
});

const feelingEnum = z.enum(DESIRED_FEELING_VALUES, {
  error: 'La sensación seleccionada no pertenece al catálogo permitido.',
});

const colorEnum = z.enum(COLOR_VALUES, {
  error: 'El color seleccionado no pertenece al catálogo permitido.',
});

const comfortEnum = z.enum(COMFORT_LEVEL_VALUES, {
  error: 'El nivel de comodidad no pertenece al catálogo permitido.',
});

const fitEnum = z.enum(PREFERRED_FIT_VALUES, {
  error: 'La preferencia de ajuste o corte no pertenece al catálogo permitido.',
});

const occasionEnum = z.enum(FREQUENT_OCCASION_VALUES, {
  error: 'La ocasión seleccionada no pertenece al catálogo permitido.',
});

const freeTextNullableSchema = z
  .union([
    z
      .string({ error: 'Debe ser un texto válido.' })
      .transform((v) => v.trim())
      .refine((v) => v.length > 0, { message: 'El texto no puede estar vacío; usa null para limpiarlo.' })
      .refine((v) => v.length <= MAX_FREE_TEXT_LENGTH, {
        message: `El texto no puede superar los ${MAX_FREE_TEXT_LENGTH} caracteres.`,
      }),
    z.null(),
  ]);

const declaredPreferencesUpdateSchema = z
  .object({
    desiredFeelings: uniqueArrayOf(feelingEnum).optional(),
    preferredColors: uniqueArrayOf(colorEnum).optional(),
    avoidedColors: uniqueArrayOf(colorEnum).optional(),
    avoidedStyles: uniqueArrayOf(styleEnum).optional(),
    comfortLevel: z.union([comfortEnum, z.null()]).optional(),
    preferredFits: uniqueArrayOf(fitEnum, { max: MAX_PREFERRED_FITS }).optional(),
    avoidedDetails: freeTextNullableSchema.optional(),
    frequentOccasions: uniqueArrayOf(occasionEnum).optional(),
    styleGoal: freeTextNullableSchema.optional(),
  })
  .strict();

/**
 * Semántica única y consistente para PUT /api/v1/profile:
 * - Acepta actualización completa o parcial de `mainStyle`, `secondaryStyles` y `declaredPreferences`.
 * - Las claves de `declaredPreferences` no enviadas se conservan intactas (para limpiar una lista
 *   se envía `[]` y para limpiar un escalar se envía `null`).
 * - Rechaza estrictamente cualquier propiedad desconocida o reservada (`inferredPreferences`,
 *   `questionnaireStatus`, `onboardingCompleted`, `userId`, `version`, etc.).
 */
const updateProfileSchema = z
  .object({
    mainStyle: z.union([styleEnum, z.null()]).optional(),
    secondaryStyles: uniqueArrayOf(styleEnum, {
      max: MAX_SECONDARY_STYLES,
      duplicateMessage: 'No se permiten estilos secundarios duplicados.',
    }).optional(),
    declaredPreferences: declaredPreferencesUpdateSchema.optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.mainStyle !== undefined ||
      data.secondaryStyles !== undefined ||
      data.declaredPreferences !== undefined,
    {
      message: 'Debes proporcionar al menos un campo válido para actualizar el perfil.',
      path: ['body'],
    }
  );

const skipOnboardingSchema = z.object({}).strict();

const numericIdSchema = z
  .string({ error: 'El identificador debe ser una cadena numérica válida.' })
  .regex(/^\d+$/, { error: 'El identificador debe ser una cadena numérica válida.' });

const questionnaireResponseItemSchema = z
  .object({
    questionId: numericIdSchema,
    optionIds: z
      .array(numericIdSchema, { error: 'optionIds debe ser una lista de identificadores numéricos.' })
      .optional(),
    text: z.union([z.string({ error: 'text debe ser una cadena de texto.' }), z.null()]).optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (Array.isArray(item.optionIds) && new Set(item.optionIds).size !== item.optionIds.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['optionIds'],
        message: 'No se permiten opciones duplicadas para la misma pregunta.',
      });
    }
  });

const submitQuestionnaireSchema = z
  .object({
    version: z
      .number({ error: 'La versión del cuestionario debe ser un número entero positivo.' })
      .int({ error: 'La versión del cuestionario debe ser un número entero positivo.' })
      .min(1, { error: 'La versión del cuestionario debe ser mayor o igual a 1.' }),
    responses: z
      .array(questionnaireResponseItemSchema, { error: 'responses debe ser un arreglo de respuestas.' })
      .min(1, { error: 'Debes enviar al menos una respuesta del cuestionario.' }),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seenQuestions = new Set();
    data.responses.forEach((item, index) => {
      if (seenQuestions.has(item.questionId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['responses', index, 'questionId'],
          message: 'No se permiten respuestas duplicadas para la misma pregunta.',
        });
      }
      seenQuestions.add(item.questionId);
    });
  });

module.exports = {
  updateProfileSchema,
  skipOnboardingSchema,
  submitQuestionnaireSchema,
};
