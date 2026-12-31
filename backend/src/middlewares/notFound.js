'use strict';

const AppError = require('../shared/errors/AppError');

function notFound(req, res, next) {
  return next(AppError.notFound('El recurso solicitado no existe.'));
}

module.exports = notFound;
