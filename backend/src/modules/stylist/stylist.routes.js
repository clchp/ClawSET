'use strict';

const express = require('express');
const { verifyCsrf } = require('../../middlewares/csrf');
const { validateBody } = require('../../middlewares/validate');
const { createStylistRequestSchema } = require('./stylist.schemas');

function createStylistRoutes({ stylistController, requireAuth, stylistRateLimiters }) {
  const router = express.Router();

  router.post(
    '/stylist/requests',
    requireAuth,
    verifyCsrf,
    ...stylistRateLimiters,
    validateBody(createStylistRequestSchema),
    stylistController.createRequest
  );

  router.get('/stylist/requests', requireAuth, stylistController.listRequests);
  router.get('/stylist/requests/:id', requireAuth, stylistController.getRequestById);

  return router;
}

module.exports = {
  createStylistRoutes,
};
