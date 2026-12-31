'use strict';

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const env = require('./config/env');
const { pool: defaultPool } = require('./config/database');
const { createCorsMiddleware } = require('./config/cors');
const { createSessionMiddleware } = require('./config/session');
const { createGlobalApiRateLimiter } = require('./middlewares/rateLimit');
const { createRoutes } = require('./routes');
const notFound = require('./middlewares/notFound');
const errorHandler = require('./middlewares/errorHandler');

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

function createApp(options = {}) {
  const envConfig = options.envConfig || env;
  const pgPool = options.pool || defaultPool;
  const rateLimitConfig = options.rateLimitConfig || {};
  const storageService = options.storageService;
  const wardrobeRepository = options.wardrobeRepository;
  const outfitsRepository = options.outfitsRepository;
  const intelligenceService = options.intelligenceService;
  const stylistRepository = options.stylistRepository;
  const visionProvider = options.visionProvider;
  const garmentVisionService = options.garmentVisionService;
  const externalProductsProvider = options.externalProductsProvider;
  const externalImageSnapshotService = options.externalImageSnapshotService;

  const app = express();

  // 1. Proxy confiable según entorno (nunca indiscriminado)
  if (envConfig.trustProxy !== false) {
    app.set('trust proxy', envConfig.trustProxy);
  }

  // 2. Helmet y desactivación de X-Powered-By (mismo origen conserva CORP safe por defecto)
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: false,
    })
  );

  // 3. Política CORS estricta por lista blanca (permitiendo same-origin del frontend)
  app.use(createCorsMiddleware(envConfig.corsOrigins));

  // 4. Parseo JSON con límite de tamaño razonable
  app.use(express.json({ limit: '100kb' }));

  // 5. Sesiones persistidas en PostgreSQL mediante connect-pg-simple
  const { middleware: sessionMiddleware, store: sessionStore } = createSessionMiddleware({
    pool: pgPool,
    envConfig,
  });
  app.use(sessionMiddleware);

  // 6. Rate limiter global moderado sobre /api/v1 (omite /health; independiente de limitadores específicos)
  const apiGlobalMax =
    rateLimitConfig.apiGlobalMax !== undefined
      ? rateLimitConfig.apiGlobalMax
      : envConfig.apiRateLimitMax;
  app.use(
    '/api/v1',
    createGlobalApiRateLimiter({
      ...rateLimitConfig,
      apiGlobalMax,
    })
  );

  // 6b. Rutas oficiales de la API REST (/api/v1)
  app.use(
    '/api/v1',
    createRoutes({
      pool: pgPool,
      envConfig,
      rateLimitConfig,
      storageService,
      wardrobeRepository,
      outfitsRepository,
      intelligenceService,
      stylistRepository,
      visionProvider,
      garmentVisionService,
      externalProductsProvider,
      externalImageSnapshotService,
    })
  );

  // 6b. Cualquier ruta desconocida bajo /api/v1 devuelve 404 JSON (nunca HTML estático)
  app.use('/api/v1', notFound);

  // 7. Servicio estático EXCLUSIVO de frontend/ (nunca backend/, .env ni private_storage/)
  app.use(
    express.static(FRONTEND_DIR, {
      dotfiles: 'ignore',
      index: 'index.html',
      redirect: true,
    })
  );

  // 8. Fallback 404 uniforme para cualquier otra ruta inexistente
  app.use(notFound);

  // 9. Manejador global de errores
  app.use(errorHandler);

  // Referencia interna para facilitar cierre limpio del store si se requiere
  app.locals.sessionStore = sessionStore;

  return app;
}

const app = createApp();

module.exports = app;
module.exports.createApp = createApp;
module.exports.FRONTEND_DIR = FRONTEND_DIR;
