'use strict';

const { z } = require('zod');

const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;

const nameSchema = z
  .string({ error: 'El nombre es obligatorio.' })
  .trim()
  .min(1, { error: 'El nombre es obligatorio.' })
  .max(100, { error: 'El nombre no puede superar los 100 caracteres.' });

const lastNameSchema = z
  .string({ error: 'El apellido es obligatorio.' })
  .trim()
  .min(1, { error: 'El apellido es obligatorio.' })
  .max(100, { error: 'El apellido no puede superar los 100 caracteres.' });

const emailSchema = z
  .string({ error: 'El correo electrónico es obligatorio.' })
  .trim()
  .min(1, { error: 'El correo electrónico es obligatorio.' })
  .max(255, { error: 'El correo electrónico no puede superar los 255 caracteres.' })
  .pipe(z.email({ error: 'El correo electrónico no tiene un formato válido.' }));

// Política oficial de contraseñas: 12..128 caracteres, sin trim(), permite espacios y Unicode.
const registerPasswordSchema = z
  .string({ error: 'La contraseña es obligatoria.' })
  .min(PASSWORD_MIN_LENGTH, {
    error: `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`,
  })
  .max(PASSWORD_MAX_LENGTH, {
    error: `La contraseña no puede superar los ${PASSWORD_MAX_LENGTH} caracteres.`,
  });

// Para verificación en login y desactivación: nunca aplicar trim() ni truncar silenciosamente.
const existingPasswordSchema = z
  .string({ error: 'La contraseña es obligatoria.' })
  .min(1, { error: 'La contraseña es obligatoria.' })
  .max(PASSWORD_MAX_LENGTH, {
    error: `La contraseña no puede superar los ${PASSWORD_MAX_LENGTH} caracteres.`,
  });

const registerSchema = z
  .object({
    name: nameSchema,
    lastName: lastNameSchema,
    email: emailSchema,
    password: registerPasswordSchema,
  })
  .strict();

const loginSchema = z
  .object({
    email: emailSchema,
    password: existingPasswordSchema,
  })
  .strict();

const updateMeSchema = z
  .object({
    name: nameSchema.optional(),
    lastName: lastNameSchema.optional(),
  })
  .strict()
  .refine((data) => data.name !== undefined || data.lastName !== undefined, {
    message: 'Debes proporcionar al menos un campo válido para actualizar.',
    path: ['body'],
  });

const deactivateMeSchema = z
  .object({
    currentPassword: existingPasswordSchema,
  })
  .strict();

module.exports = {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  registerSchema,
  loginSchema,
  updateMeSchema,
  deactivateMeSchema,
};
