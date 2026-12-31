'use strict';

const express = require('express');
const { issueCsrfToken, verifyCsrf } = require('../../middlewares/csrf');
const { validateBody } = require('../../middlewares/validate');
const {
  registerSchema,
  loginSchema,
  updateMeSchema,
  deactivateMeSchema,
} = require('./users.schemas');

function createUsersRoutes({ usersController, requireAuth, authRateLimiters }) {
  const router = express.Router();

  // Autenticación y CSRF
  router.get('/auth/csrf-token', issueCsrfToken);

  router.post(
    '/auth/register',
    ...authRateLimiters.registerRateLimiters,
    verifyCsrf,
    validateBody(registerSchema),
    usersController.register
  );

  router.post(
    '/auth/login',
    ...authRateLimiters.loginRateLimiters,
    verifyCsrf,
    validateBody(loginSchema),
    usersController.login
  );

  router.post('/auth/logout', requireAuth, verifyCsrf, usersController.logout);

  // Gestión básica de cuenta propia
  router.get('/users/me', requireAuth, usersController.getMe);

  router.patch(
    '/users/me',
    requireAuth,
    verifyCsrf,
    validateBody(updateMeSchema),
    usersController.updateMe
  );

  router.delete(
    '/users/me',
    requireAuth,
    verifyCsrf,
    validateBody(deactivateMeSchema),
    usersController.deactivateMe
  );

  return router;
}

module.exports = {
  createUsersRoutes,
};
