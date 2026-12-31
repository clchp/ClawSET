'use strict';

const express = require('express');
const { verifyCsrf } = require('../../middlewares/csrf');

function createOutfitsRoutes({ outfitsController, requireAuth }) {
  const router = express.Router();

  // Historial, favoritos, detalle, edición versionada y valoraciones (Etapa 9)
  router.get('/outfits', requireAuth, outfitsController.listOutfits);
  router.get('/outfits/:id', requireAuth, outfitsController.getOutfitById);
  router.get(
    '/outfit-elements/:id/image',
    requireAuth,
    outfitsController.getOutfitElementImage
  );
  router.patch('/outfits/:id/favorite', requireAuth, verifyCsrf, outfitsController.toggleFavorite);
  router.patch(
    '/outfits/:id/elements',
    requireAuth,
    verifyCsrf,
    outfitsController.editOutfitElements
  );

  // Catálogo de motivos y valoraciones por versión de outfit
  router.get('/rating-reasons', requireAuth, outfitsController.listRatingReasons);
  router.get('/outfits/:id/ratings', requireAuth, outfitsController.getOutfitRating);
  router.put('/outfits/:id/ratings', requireAuth, verifyCsrf, outfitsController.upsertOutfitRating);

  return router;
}

module.exports = {
  createOutfitsRoutes,
};
