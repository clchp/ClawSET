'use strict';

const express = require('express');
const { pool: defaultPool } = require('../config/database');
const env = require('../config/env');
const { createRequireAuth } = require('../middlewares/requireAuth');
const {
  createAuthRateLimiters,
  createUploadRateLimiters,
  createStylistRateLimiters,
  createVisionRateLimiters,
} = require('../middlewares/rateLimit');
const { createStorageService } = require('../shared/storage/storage.service');
const { createSingleImageUploadMiddleware } = require('../shared/storage/upload.middleware');
const { createUsersRepository } = require('../modules/users/users.repository');
const { createUsersService } = require('../modules/users/users.service');
const { createUsersController } = require('../modules/users/users.controller');
const { createUsersRoutes } = require('../modules/users/users.routes');
const { createProfileRepository } = require('../modules/profile/profile.repository');
const { createProfileService } = require('../modules/profile/profile.service');
const { createProfileController } = require('../modules/profile/profile.controller');
const { createProfileRoutes } = require('../modules/profile/profile.routes');
const { createWardrobeRepository } = require('../modules/wardrobe/wardrobe.repository');
const { createWardrobeService } = require('../modules/wardrobe/wardrobe.service');
const { createWardrobeController } = require('../modules/wardrobe/wardrobe.controller');
const { createWardrobeRoutes } = require('../modules/wardrobe/wardrobe.routes');
const { createIntelligenceService } = require('../modules/intelligence/intelligence.service');
const {
  createVisionProviderFromConfig,
  createGarmentVisionService,
} = require('../modules/intelligence/vision/garmentVision.service');
const { createOutfitsRepository } = require('../modules/outfits/outfits.repository');
const { createOutfitsService } = require('../modules/outfits/outfits.service');
const { createOutfitsController } = require('../modules/outfits/outfits.controller');
const { createOutfitsRoutes } = require('../modules/outfits/outfits.routes');
const {
  createExternalImageSnapshotService,
} = require('../modules/stylist/external/externalImageSnapshot.service');
const {
  createExternalProductsProvider,
} = require('../modules/stylist/external/externalProducts.factory');
const { createStylistRepository } = require('../modules/stylist/stylist.repository');
const { createStylistService } = require('../modules/stylist/stylist.service');
const { createStylistController } = require('../modules/stylist/stylist.controller');
const { createStylistRoutes } = require('../modules/stylist/stylist.routes');
const { createAvatarRepository } = require('../modules/avatar/avatar.repository');
const { createAvatarService } = require('../modules/avatar/avatar.service');
const { createAvatarController } = require('../modules/avatar/avatar.controller');
const { createAvatarRoutes } = require('../modules/avatar/avatar.routes');

function createRoutes(options = {}) {
  const pgPool = options.pool || defaultPool;
  const envConfig = options.envConfig || env;
  const rateLimitConfig = options.rateLimitConfig || {};
  const storageService = options.storageService || createStorageService({ envConfig });

  const router = express.Router();

  router.get('/health', async (req, res) => {
    try {
      await pgPool.query('SELECT 1');

      return res.status(200).json({
        data: {
          status: 'ok',
          database: 'connected',
          timestamp: new Date().toISOString(),
        },
      });
    } catch (err) {
      console.error('[Health] Error al comprobar conexión con PostgreSQL:', err.code || err.message);

      return res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'La base de datos no se encuentra disponible en este momento.',
        },
      });
    }
  });

  // M1: Usuarios, autenticación y sesiones
  const usersRepository = createUsersRepository(pgPool);
  const usersService = createUsersService(usersRepository);
  const usersController = createUsersController(usersService, envConfig);
  const requireAuth = createRequireAuth(usersRepository, envConfig);
  const authRateLimiters = createAuthRateLimiters(rateLimitConfig);

  const usersRoutes = createUsersRoutes({
    usersController,
    requireAuth,
    authRateLimiters,
  });

  // M2: Perfil y cuestionario de estilo
  const profileRepository = createProfileRepository(pgPool);
  const profileService = createProfileService(profileRepository);
  const profileController = createProfileController(profileService);
  const profileRoutes = createProfileRoutes({
    profileController,
    requireAuth,
  });

  // M5/vision: Servicio de visión artificial de prendas (Etapa 8A)
  const visionProvider =
    options.visionProvider || createVisionProviderFromConfig(envConfig.vision);
  const garmentVisionService =
    options.garmentVisionService || createGarmentVisionService({ visionProvider });

  // M3: Armario digital e imágenes privadas (consume M5/vision por inyección de dependencias)
  const wardrobeRepository = options.wardrobeRepository || createWardrobeRepository(pgPool);
  const wardrobeService = createWardrobeService({
    wardrobeRepository,
    storageService,
    garmentVisionService,
    envConfig,
  });
  const wardrobeController = createWardrobeController(wardrobeService);
  const uploadRateLimiters = createUploadRateLimiters(rateLimitConfig);
  const visionRateLimiters = createVisionRateLimiters(rateLimitConfig);
  const uploadSingleImage = createSingleImageUploadMiddleware({
    maxBytes: envConfig.maxImageSizeBytes,
  });
  const wardrobeRoutes = createWardrobeRoutes({
    wardrobeController,
    requireAuth,
    uploadRateLimiters,
    visionRateLimiters,
    uploadSingleImage,
  });

  // M5: Motor de inteligencia (reglas obligatorias, estructura y generación determinista)
  const intelligenceService = options.intelligenceService || createIntelligenceService();

  // M6: Gestión de outfits, historial versionado, favoritos, valoraciones y snapshots externos (Etapas 7, 9 y 10.3)
  // Respeta el grafo acíclico: M6 -> M5, M2, shared/storage y servicio pasivo de snapshots, sin depender de M4
  const externalImageSnapshotService =
    options.externalImageSnapshotService ||
    createExternalImageSnapshotService({
      externalProductsConfig: envConfig.externalProducts,
      storageService,
    });
  const outfitsRepository = options.outfitsRepository || createOutfitsRepository(pgPool);
  const outfitsService = createOutfitsService({
    outfitsRepository,
    intelligenceService,
    profileService,
    storageService,
    externalImageSnapshotService,
  });
  const outfitsController = createOutfitsController(outfitsService);
  const outfitsRoutes = createOutfitsRoutes({
    outfitsController,
    requireAuth,
  });

  // M4: Estilista inteligente (orquestador -> M2, M3, M5, M6 y proveedor externo inyectado desde config)
  const externalProductsProvider =
    options.externalProductsProvider ||
    createExternalProductsProvider(envConfig.externalProducts);
  const stylistRepository = options.stylistRepository || createStylistRepository(pgPool);
  const stylistService = createStylistService({
    stylistRepository,
    profileService,
    wardrobeService,
    intelligenceService,
    outfitsService,
    externalProductsProvider,
  });
  const stylistController = createStylistController(stylistService);
  const stylistRateLimiters = createStylistRateLimiters(rateLimitConfig);
  const stylistRoutes = createStylistRoutes({
    stylistController,
    requireAuth,
    stylistRateLimiters,
  });

  // M7: Avatar opcional y medidas corporales privadas (Etapa 11.1 — desacoplado de M2-M6)
  const avatarRepository = options.avatarRepository || createAvatarRepository(pgPool);
  const avatarService = createAvatarService(avatarRepository);
  const avatarController = createAvatarController(avatarService);
  const avatarRoutes = createAvatarRoutes({
    avatarController,
    requireAuth,
  });

  router.use(usersRoutes);
  router.use(profileRoutes);
  router.use(wardrobeRoutes);
  router.use(outfitsRoutes);
  router.use(stylistRoutes);
  router.use(avatarRoutes);

  return router;
}

module.exports = createRoutes;
module.exports.createRoutes = createRoutes;
