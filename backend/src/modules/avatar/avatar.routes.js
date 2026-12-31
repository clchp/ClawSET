'use strict';

const express = require('express');
const { verifyCsrf } = require('../../middlewares/csrf');
const { validateBody } = require('../../middlewares/validate');
const {
  updateAvatarSchema,
  updateMeasurementsSchema,
} = require('./avatar.schemas');

function createAvatarRoutes({ avatarController, requireAuth }) {
  const router = express.Router();

  // Configuración de avatar (generic / custom paramétrico)
  router.get('/avatar', requireAuth, avatarController.getAvatar);

  router.put(
    '/avatar',
    requireAuth,
    verifyCsrf,
    validateBody(updateAvatarSchema),
    avatarController.updateAvatar
  );

  router.delete('/avatar', requireAuth, verifyCsrf, avatarController.deleteAvatar);

  // Medidas corporales privadas opcionales (pertenecen a M7)
  router.get('/profile/measurements', requireAuth, avatarController.getMeasurements);

  router.put(
    '/profile/measurements',
    requireAuth,
    verifyCsrf,
    validateBody(updateMeasurementsSchema),
    avatarController.updateMeasurements
  );

  router.delete(
    '/profile/measurements',
    requireAuth,
    verifyCsrf,
    avatarController.deleteMeasurements
  );

  return router;
}

module.exports = {
  createAvatarRoutes,
};
