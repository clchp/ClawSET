'use strict';

const { z } = require('zod');
const { OCCASION_VALUES } = require('../../shared/catalogs/fashion.catalogs');

const numericIdSchema = z
  .string({ error: 'El identificador debe ser una cadena numérica válida.' })
  .regex(/^\d+$/, { error: 'El identificador debe ser una cadena numérica válida.' });

const booleanQuerySchema = z
  .enum(['true', 'false'], { error: 'El parámetro debe ser "true" o "false".' })
  .transform((val) => val === 'true');

const listOutfitsQuerySchema = z
  .object({
    page: z
      .string()
      .regex(/^\d+$/, { error: 'El parámetro page debe ser un entero positivo.' })
      .transform(Number)
      .refine((n) => Number.isInteger(n) && n >= 1, {
        error: 'El parámetro page debe ser mayor o igual a 1.',
      })
      .optional(),
    limit: z
      .string()
      .regex(/^\d+$/, { error: 'El parámetro limit debe ser un entero entre 1 y 50.' })
      .transform(Number)
      .refine((n) => Number.isInteger(n) && n >= 1 && n <= 50, {
        error: 'El parámetro limit debe estar entre 1 y 50.',
      })
      .optional(),
    favorite: booleanQuerySchema.optional(),
    occasion: z
      .enum(OCCASION_VALUES, {
        error: 'La ocasión indicada no pertenece al catálogo permitido.',
      })
      .optional(),
    currentVersionOnly: booleanQuerySchema.optional(),
    rootOutfitId: numericIdSchema.optional(),
  })
  .strict();

const toggleFavoriteSchema = z
  .object({
    isFavorite: z.boolean({
      error: 'El campo isFavorite es obligatorio y debe ser booleano.',
    }),
  })
  .strict();

const replaceOperationSchema = z
  .object({
    action: z.literal('replace'),
    elementId: numericIdSchema,
    newGarmentId: numericIdSchema,
  })
  .strict();

const addOperationSchema = z
  .object({
    action: z.literal('add'),
    garmentId: numericIdSchema,
    position: z
      .number({ error: 'La posición debe ser un número entero positivo.' })
      .int({ error: 'La posición debe ser un número entero.' })
      .min(1, { error: 'La posición mínima permitida es 1.' })
      .optional(),
  })
  .strict();

const removeOperationSchema = z
  .object({
    action: z.literal('remove'),
    elementId: numericIdSchema,
  })
  .strict();

const reorderItemSchema = z
  .object({
    ref: z
      .string({ error: 'La referencia de elemento es obligatoria.' })
      .trim()
      .min(1, { error: 'La referencia de elemento no puede estar vacía.' })
      .max(60, { error: 'La referencia de elemento es demasiado larga.' }),
    position: z
      .number({ error: 'La posición debe ser un número entero positivo.' })
      .int({ error: 'La posición debe ser un número entero.' })
      .min(1, { error: 'La posición mínima permitida es 1.' }),
  })
  .strict();

const reorderOperationSchema = z
  .object({
    action: z.literal('reorder'),
    elementOrder: z
      .array(reorderItemSchema, { error: 'elementOrder debe ser una lista válida.' })
      .min(1, { error: 'elementOrder debe contener al menos un elemento.' })
      .max(20, { error: 'elementOrder excede el máximo de elementos permitidos.' }),
  })
  .strict();

const editOperationSchema = z.discriminatedUnion('action', [
  replaceOperationSchema,
  addOperationSchema,
  removeOperationSchema,
  reorderOperationSchema,
]);

const editOutfitElementsSchema = z
  .object({
    name: z
      .string({ error: 'El nombre del outfit debe ser un texto válido.' })
      .transform((v) => v.trim())
      .refine((v) => v.length >= 1 && v.length <= 150, {
        message: 'El nombre del outfit debe tener entre 1 y 150 caracteres.',
      })
      .optional(),
    // Se permite lista vacía aquí para que el servicio responda 422 VALIDATION_ERROR según contrato
    operations: z
      .array(editOperationSchema, {
        error: 'El campo operations es obligatorio y debe ser una lista de operaciones válidas.',
      })
      .max(30, { error: 'No se permiten más de 30 operaciones en una sola edición.' }),
  })
  .strict();

const ratingReasonInputSchema = z
  .object({
    reasonId: numericIdSchema,
    outfitElementId: z.union([numericIdSchema, z.null()]).optional(),
  })
  .strict();

const upsertRatingSchema = z
  .object({
    score: z
      .number({ error: 'La puntuación es obligatoria y debe ser un número entero entre 1 y 5.' })
      .int({ error: 'La puntuación debe ser un número entero entre 1 y 5.' })
      .min(1, { error: 'La puntuación mínima permitida es 1.' })
      .max(5, { error: 'La puntuación máxima permitida es 5.' }),
    liked: z.boolean({
      error: 'El campo liked es obligatorio y debe ser booleano.',
    }),
    comment: z
      .union([
        z
          .string({ error: 'El comentario debe ser un texto válido.' })
          .transform((v) => v.trim())
          .refine((v) => v.length <= 500, {
            message: 'El comentario no puede superar los 500 caracteres.',
          })
          .transform((v) => (v.length === 0 ? null : v)),
        z.null(),
      ])
      .optional(),
    reasons: z
      .array(ratingReasonInputSchema, { error: 'reasons debe ser una lista válida.' })
      .max(20, { error: 'No puedes enviar más de 20 motivos por valoración.' })
      .optional(),
  })
  .strict();

function formatZodIssues(issues = []) {
  return issues.map((issue) => ({
    field: issue.path && issue.path.length > 0 ? issue.path.join('.') : 'body',
    message: issue.message,
  }));
}

module.exports = {
  numericIdSchema,
  listOutfitsQuerySchema,
  toggleFavoriteSchema,
  editOutfitElementsSchema,
  upsertRatingSchema,
  formatZodIssues,
};
