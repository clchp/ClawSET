'use strict';

const cors = require('cors');
const env = require('./env');
const AppError = require('../shared/errors/AppError');

function isSameOrigin(origin, req) {
  const host = req.get('host');
  if (!host) {
    return false;
  }
  return origin === `${req.protocol}://${host}`;
}

function createCorsMiddleware(allowedOrigins = env.corsOrigins) {
  const allowlist = new Set(allowedOrigins);

  return cors((req, callback) => {
    const origin = req.get('origin');

    // Solicitudes sin cabecera Origin (clientes no navegador / navegación GET directa)
    if (!origin) {
      return callback(null, { origin: false });
    }

    // Permitir solicitudes mismo origen (frontend servido por Express) sin debilitar la lista blanca CORS
    if (isSameOrigin(origin, req)) {
      return callback(null, { origin: false });
    }

    if (allowlist.has(origin)) {
      return callback(null, {
        origin: true,
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
        optionsSuccessStatus: 204,
      });
    }

    return callback(AppError.forbidden('Origen no autorizado por la política CORS.'));
  });
}

const corsMiddleware = createCorsMiddleware();

module.exports = {
  createCorsMiddleware,
  corsMiddleware,
};
