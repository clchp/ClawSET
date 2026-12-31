'use strict';

const crypto = require('node:crypto');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const AppError = require('../shared/errors/AppError');

/**
 * Limitadores de solicitudes para endpoints sensibles (autenticación y subida de imágenes).
 *
 * Valores predeterminados del MVP (ventana de 15 minutos):
 * - Login por IP: máximo 15 solicitudes / 15 min.
 * - Login por correo normalizado: máximo 10 solicitudes / 15 min.
 * - Registro por IP: máximo 10 solicitudes / 15 min.
 * - Registro por correo normalizado: máximo 5 solicitudes / 15 min.
 * - Subida de imágenes por usuaria autenticada: máximo 30 solicitudes / 15 min.
 * - Subida de imágenes por IP: máximo 45 solicitudes / 15 min.
 *
 * Limitación conocida de MemoryStore:
 * - El almacenamiento en memoria es adecuado para un monolito de una sola instancia.
 * - Si en producción se despliegan múltiples instancias del backend, se deberá sustituir
 *   el store en memoria por un store compartido (por ejemplo, Redis o PostgreSQL).
 */

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

const DEFAULT_RATE_LIMIT_CONFIG = Object.freeze({
  windowMs: FIFTEEN_MINUTES_MS,
  apiGlobalMax: 300,
  loginIpMax: 15,
  loginEmailMax: 10,
  registerIpMax: 10,
  registerEmailMax: 5,
  uploadUserMax: 30,
  uploadIpMax: 45,
  stylistUserMax: 25,
  stylistIpMax: 40,
  visionUserMax: 20,
  visionIpMax: 30,
});

function hashNormalizedEmail(rawEmail) {
  const normalized = rawEmail.trim().toLowerCase();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function createRateLimitHandler() {
  return (req, res, next) => next(AppError.rateLimitExceeded());
}

function createIpLimiter({ windowMs, max, prefix = 'ip' }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${prefix}:${ipKeyGenerator(req.ip || '')}`,
    handler: createRateLimitHandler(),
  });
}

function createEmailLimiter({ windowMs, max }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => typeof req.body?.email !== 'string' || req.body.email.trim().length === 0,
    keyGenerator: (req) => `email:${hashNormalizedEmail(req.body.email)}`,
    handler: createRateLimitHandler(),
  });
}

function createUserLimiter({ windowMs, max, prefix = 'user' }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => !req.auth || !req.auth.userId,
    keyGenerator: (req) => `${prefix}:${String(req.auth.userId)}`,
    handler: createRateLimitHandler(),
  });
}

function createAuthRateLimiters(overrides = {}) {
  const cfg = { ...DEFAULT_RATE_LIMIT_CONFIG, ...overrides };

  return {
    loginRateLimiters: [
      createIpLimiter({ windowMs: cfg.windowMs, max: cfg.loginIpMax, prefix: 'login-ip' }),
      createEmailLimiter({ windowMs: cfg.windowMs, max: cfg.loginEmailMax }),
    ],
    registerRateLimiters: [
      createIpLimiter({ windowMs: cfg.windowMs, max: cfg.registerIpMax, prefix: 'reg-ip' }),
      createEmailLimiter({ windowMs: cfg.windowMs, max: cfg.registerEmailMax }),
    ],
  };
}

function createUploadRateLimiters(overrides = {}) {
  const cfg = { ...DEFAULT_RATE_LIMIT_CONFIG, ...overrides };

  return [
    createUserLimiter({ windowMs: cfg.windowMs, max: cfg.uploadUserMax, prefix: 'upload-user' }),
    createIpLimiter({ windowMs: cfg.windowMs, max: cfg.uploadIpMax, prefix: 'upload-ip' }),
  ];
}

function createStylistRateLimiters(overrides = {}) {
  const cfg = { ...DEFAULT_RATE_LIMIT_CONFIG, ...overrides };

  return [
    createUserLimiter({ windowMs: cfg.windowMs, max: cfg.stylistUserMax, prefix: 'stylist-user' }),
    createIpLimiter({ windowMs: cfg.windowMs, max: cfg.stylistIpMax, prefix: 'stylist-ip' }),
  ];
}

function createVisionRateLimiters(overrides = {}) {
  const cfg = { ...DEFAULT_RATE_LIMIT_CONFIG, ...overrides };

  return [
    createUserLimiter({ windowMs: cfg.windowMs, max: cfg.visionUserMax, prefix: 'vision-user' }),
    createIpLimiter({ windowMs: cfg.windowMs, max: cfg.visionIpMax, prefix: 'vision-ip' }),
  ];
}

function createGlobalApiRateLimiter(overrides = {}) {
  const cfg = { ...DEFAULT_RATE_LIMIT_CONFIG, ...overrides };
  const max = cfg.apiGlobalMax;

  if (!Number.isFinite(max) || max <= 0) {
    return (req, res, next) => next();
  }

  return rateLimit({
    windowMs: cfg.windowMs,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => req.path === '/health',
    keyGenerator: (req) => `api-global:${ipKeyGenerator(req.ip || '')}`,
    handler: createRateLimitHandler(),
  });
}

module.exports = {
  DEFAULT_RATE_LIMIT_CONFIG,
  createGlobalApiRateLimiter,
  createAuthRateLimiters,
  createUploadRateLimiters,
  createStylistRateLimiters,
  createVisionRateLimiters,
};
