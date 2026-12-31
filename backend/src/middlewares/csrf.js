'use strict';

const crypto = require('node:crypto');
const AppError = require('../shared/errors/AppError');
const { saveSession } = require('../config/session');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function generateCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

function safeTokenEquals(providedToken, expectedToken) {
  if (typeof providedToken !== 'string' || typeof expectedToken !== 'string') {
    return false;
  }

  if (providedToken.length === 0 || expectedToken.length === 0) {
    return false;
  }

  const providedBuf = Buffer.from(providedToken, 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

async function issueCsrfToken(req, res, next) {
  try {
    if (!req.session) {
      return next(AppError.internal('La infraestructura de sesiones no está disponible.'));
    }

    if (typeof req.session.csrfToken !== 'string' || req.session.csrfToken.length === 0) {
      req.session.csrfToken = generateCsrfToken();
      await saveSession(req);
    }

    return res.status(200).json({
      data: {
        csrfToken: req.session.csrfToken,
      },
    });
  } catch (err) {
    return next(err);
  }
}

function verifyCsrf(req, res, next) {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
    return next();
  }

  const providedToken = req.get('X-CSRF-Token');
  const expectedToken = req.session?.csrfToken;

  if (!safeTokenEquals(providedToken, expectedToken)) {
    return next(AppError.csrfTokenInvalid());
  }

  return next();
}

module.exports = {
  issueCsrfToken,
  verifyCsrf,
  generateCsrfToken,
  safeTokenEquals,
};
