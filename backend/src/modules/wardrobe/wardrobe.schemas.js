'use strict';

const { z } = require('zod');
const {
  STYLE_VALUES,
  COLOR_VALUES,
  SEASON_VALUES,
  GARMENT_STATUS_VALUES,
} = require('../../shared/catalogs/fashion.catalogs');

const numericIdSchema = z
  .string({ error: 'El identificador debe ser una cadena numérica válida.' })
  .regex(/^\d+$/, { error: 'El identificador debe ser una cadena numérica válida.' });

const subcategoryNameSchema = z
  .string({ error: 'El nombre de la subcategoría es obligatorio.' })
  .trim()
  .min(1, { error: 'El nombre de la subcategoría es obligatorio.' })
  .max(100, { error: 'El nombre de la subcategoría no puede superar los 100 caracteres.' });

const createSubcategorySchema = z
  .object({
    categoryId: numericIdSchema,
    name: subcategoryNameSchema,
  })
  .strict();

const updateSubcategorySchema = z
  .object({
    name: subcategoryNameSchema,
  })
  .strict();

const colorEnum = z.enum(COLOR_VALUES, {
  error: 'El color indicado no pertenece al catálogo permitido.',
});

const styleEnum = z.enum(STYLE_VALUES, {
  error: 'El estilo asociado no pertenece al catálogo permitido.',
});

const seasonEnum = z.enum(SEASON_VALUES, {
  error: 'La temporada indicada no pertenece al catálogo permitido.',
});

const garmentStatusEnum = z.enum(GARMENT_STATUS_VALUES, {
  error: 'El estado de disponibilidad debe ser "available" o "unavailable".',
});

function uniqueEnumArray(enumSchema, duplicateMessage) {
  return z
    .array(enumSchema, { error: 'Debe ser una lista válida.' })
    .refine((arr) => new Set(arr).size === arr.length, { message: duplicateMessage });
}

function optionalNormalizedText(maxLength, fieldLabel) {
  return z
    .union([
      z
        .string({ error: `${fieldLabel} debe ser un texto válido.` })
        .transform((val) => val.trim())
        .refine((val) => val.length > 0, {
          message: `${fieldLabel} no puede ser una cadena vacía; omite el campo o envía null.`,
        })
        .refine((val) => val.length <= maxLength, {
          message: `${fieldLabel} no puede superar los ${maxLength} caracteres.`,
        }),
      z.null(),
    ])
    .optional();
}

const garmentAttributesShape = {
  name: z
    .string({ error: 'El nombre de la prenda es obligatorio.' })
    .trim()
    .min(1, { error: 'El nombre de la prenda es obligatorio.' })
    .max(150, { error: 'El nombre de la prenda no puede superar los 150 caracteres.' }),
  categoryId: numericIdSchema,
  subcategoryId: z.union([numericIdSchema, z.null()]).optional(),
  description: optionalNormalizedText(1000, 'La descripción'),
  mainColor: colorEnum,
  secondaryColors: uniqueEnumArray(colorEnum, 'No se permiten colores secundarios duplicados.').optional(),
  pattern: optionalNormalizedText(100, 'El estampado'),
  material: optionalNormalizedText(100, 'El material'),
  seasons: uniqueEnumArray(seasonEnum, 'No se permiten temporadas duplicadas.').optional(),
  associatedStyles: uniqueEnumArray(styleEnum, 'No se permiten estilos asociados duplicados.').optional(),
};

function refineGarmentColors(data, ctx) {
  if (Array.isArray(data.secondaryColors) && data.secondaryColors.includes(data.mainColor)) {
    ctx.addIssue({
      code: 'custom',
      path: ['secondaryColors'],
      message: 'El color principal no puede repetirse dentro de secondaryColors.',
    });
  }
}

const createGarmentSchema = z
  .object({
    uploadId: numericIdSchema,
    ...garmentAttributesShape,
  })
  .strict()
  .superRefine(refineGarmentColors);

const updateGarmentSchema = z
  .object({
    ...garmentAttributesShape,
  })
  .strict()
  .superRefine(refineGarmentColors);

const updateGarmentStatusSchema = z
  .object({
    status: garmentStatusEnum,
  })
  .strict();

const analyzeGarmentImageSchema = z
  .object({
    uploadId: numericIdSchema,
  })
  .strict();

const listGarmentsQuerySchema = z
  .object({
    page: z
      .string()
      .regex(/^\d+$/, { error: 'page debe ser un número entero positivo.' })
      .transform((v) => Number(v))
      .refine((v) => v >= 1, { message: 'page debe ser mayor o igual a 1.' })
      .optional(),
    limit: z
      .string()
      .regex(/^\d+$/, { error: 'limit debe ser un número entero entre 1 y 100.' })
      .transform((v) => Number(v))
      .refine((v) => v >= 1 && v <= 100, { message: 'limit debe estar entre 1 y 100.' })
      .optional(),
    categoryId: numericIdSchema.optional(),
    subcategoryId: numericIdSchema.optional(),
    status: garmentStatusEnum.optional(),
    color: colorEnum.optional(),
    search: z
      .string()
      .transform((v) => v.trim())
      .refine((v) => v.length <= 100, { message: 'search no puede superar los 100 caracteres.' })
      .optional(),
  })
  .strict();

module.exports = {
  numericIdSchema,
  createSubcategorySchema,
  updateSubcategorySchema,
  createGarmentSchema,
  updateGarmentSchema,
  updateGarmentStatusSchema,
  analyzeGarmentImageSchema,
  listGarmentsQuerySchema,
};
