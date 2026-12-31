'use strict';

const express = require('express');
const { verifyCsrf } = require('../../middlewares/csrf');
const { validateBody } = require('../../middlewares/validate');
const {
  createSubcategorySchema,
  updateSubcategorySchema,
  createGarmentSchema,
  updateGarmentSchema,
  updateGarmentStatusSchema,
  analyzeGarmentImageSchema,
} = require('./wardrobe.schemas');

function createWardrobeRoutes({
  wardrobeController,
  requireAuth,
  uploadRateLimiters,
  visionRateLimiters = [],
  uploadSingleImage,
}) {
  const router = express.Router();

  // A. Categorías fijas (solo lectura) y subcategorías personalizadas
  router.get('/categories', requireAuth, wardrobeController.listCategories);

  router.get(
    '/categories/:categoryId/subcategories',
    requireAuth,
    wardrobeController.listSubcategories
  );

  router.post(
    '/subcategories',
    requireAuth,
    verifyCsrf,
    validateBody(createSubcategorySchema),
    wardrobeController.createSubcategory
  );

  router.put(
    '/subcategories/:id',
    requireAuth,
    verifyCsrf,
    validateBody(updateSubcategorySchema),
    wardrobeController.updateSubcategory
  );

  router.delete(
    '/subcategories/:id',
    requireAuth,
    verifyCsrf,
    wardrobeController.deleteSubcategory
  );

  // B. Archivos temporales privados
  router.post(
    '/uploads/garments',
    requireAuth,
    verifyCsrf,
    ...uploadRateLimiters,
    uploadSingleImage,
    wardrobeController.uploadGarmentImage
  );

  router.get(
    '/uploads/garments/:uploadId/image',
    requireAuth,
    wardrobeController.getTemporaryUploadImage
  );

  // B2. Análisis visual asistido de prenda temporal (Etapa 8A)
  router.post(
    '/garments/analyze-image',
    requireAuth,
    verifyCsrf,
    ...visionRateLimiters,
    validateBody(analyzeGarmentImageSchema),
    wardrobeController.analyzeGarmentImage
  );

  // C. Prendas del armario digital
  router.post(
    '/garments',
    requireAuth,
    verifyCsrf,
    validateBody(createGarmentSchema),
    wardrobeController.createGarment
  );

  router.get('/garments', requireAuth, wardrobeController.listGarments);

  router.get('/garments/:id', requireAuth, wardrobeController.getGarmentById);

  router.get('/garments/:id/image', requireAuth, wardrobeController.getGarmentImage);

  router.put(
    '/garments/:id',
    requireAuth,
    verifyCsrf,
    validateBody(updateGarmentSchema),
    wardrobeController.updateGarment
  );

  router.patch(
    '/garments/:id/status',
    requireAuth,
    verifyCsrf,
    validateBody(updateGarmentStatusSchema),
    wardrobeController.updateGarmentStatus
  );

  router.delete('/garments/:id', requireAuth, verifyCsrf, wardrobeController.deleteGarment);

  return router;
}

module.exports = {
  createWardrobeRoutes,
};
