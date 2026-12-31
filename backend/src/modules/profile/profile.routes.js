'use strict';

const express = require('express');
const { verifyCsrf } = require('../../middlewares/csrf');
const { validateBody } = require('../../middlewares/validate');
const {
  updateProfileSchema,
  skipOnboardingSchema,
  submitQuestionnaireSchema,
} = require('./profile.schemas');

function createProfileRoutes({ profileController, requireAuth }) {
  const router = express.Router();

  // Perfil y preferencias declaradas
  router.get('/profile', requireAuth, profileController.getProfile);

  router.put(
    '/profile',
    requireAuth,
    verifyCsrf,
    validateBody(updateProfileSchema),
    profileController.updateProfile
  );

  // Omisión del cuestionario durante el onboarding
  router.post(
    '/profile/onboarding/skip',
    requireAuth,
    verifyCsrf,
    validateBody(skipOnboardingSchema),
    profileController.skipOnboarding
  );

  // Cuestionario de estilo e historial de envíos
  router.get('/questionnaire', requireAuth, profileController.getQuestionnaire);

  router.get(
    '/questionnaire/responses',
    requireAuth,
    profileController.getQuestionnaireResponses
  );

  router.put(
    '/questionnaire/responses',
    requireAuth,
    verifyCsrf,
    validateBody(submitQuestionnaireSchema),
    profileController.submitQuestionnaire
  );

  return router;
}

module.exports = {
  createProfileRoutes,
};
