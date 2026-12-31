'use strict';

const AppError = require('../shared/errors/AppError');
const { destroySession, clearSessionCookie } = require('../config/session');

function createRequireAuth(usersRepository, envConfig) {
  return async function requireAuth(req, res, next) {
    try {
      const sessionUserId = req.session?.userId;
      if (typeof sessionUserId !== 'string' || !/^\d+$/.test(sessionUserId)) {
        return next(AppError.unauthenticated());
      }

      const authState = await usersRepository.findAuthStateById(sessionUserId);

      if (!authState || authState.estado !== 'active') {
        try {
          await destroySession(req);
        } catch {
          // Ignorar error secundario si la sesión ya fue eliminada de PostgreSQL
        }
        clearSessionCookie(res, envConfig);
        return next(AppError.unauthenticated());
      }

      req.auth = {
        userId: String(authState.id),
      };

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  createRequireAuth,
};
