'use strict';

const {
  regenerateSession,
  saveSession,
  destroySession,
  clearSessionCookie,
} = require('../../config/session');
const env = require('../../config/env');

function createUsersController(usersService, envConfig = env) {
  return {
    async register(req, res) {
      const user = await usersService.register(req.body);

      await regenerateSession(req);
      req.session.userId = String(user.id);
      await saveSession(req);

      return res.status(201).json({
        data: {
          user,
        },
      });
    },

    async login(req, res) {
      const user = await usersService.login(req.body);

      await regenerateSession(req);
      req.session.userId = String(user.id);
      await saveSession(req);

      return res.status(200).json({
        data: {
          user,
        },
      });
    },

    async logout(req, res) {
      await destroySession(req);
      clearSessionCookie(res, envConfig);

      return res.status(204).end();
    },

    async getMe(req, res) {
      const user = await usersService.getMe(req.auth.userId);

      return res.status(200).json({
        data: user,
      });
    },

    async updateMe(req, res) {
      const user = await usersService.updateMe(req.auth.userId, req.body);

      return res.status(200).json({
        data: user,
      });
    },

    async deactivateMe(req, res) {
      await usersService.deactivateMe(req.auth.userId, req.body);

      // Tras el COMMIT que borra todas las sesiones del usuario en PostgreSQL,
      // destruir también la sesión en memoria de express-session para impedir re-guardado al responder.
      await destroySession(req);
      clearSessionCookie(res, envConfig);

      return res.status(204).end();
    },
  };
}

module.exports = {
  createUsersController,
};
