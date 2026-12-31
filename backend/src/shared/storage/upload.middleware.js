'use strict';

const multer = require('multer');
const env = require('../../config/env');
const AppError = require('../errors/AppError');

function createSingleImageUploadMiddleware({ maxBytes = env.maxImageSizeBytes } = {}) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxBytes,
      files: 1,
      fields: 0,
    },
  });

  const singleHandler = upload.single('image');

  return function uploadSingleImage(req, res, next) {
    singleHandler(req, res, (err) => {
      if (err) {
        return next(err);
      }

      if (!req.file || !Buffer.isBuffer(req.file.buffer) || req.file.buffer.length === 0) {
        return next(
          AppError.validationError([
            {
              field: 'image',
              message: 'Debes adjuntar una fotografía en el campo "image".',
            },
          ])
        );
      }

      return next();
    });
  };
}

module.exports = {
  createSingleImageUploadMiddleware,
};
