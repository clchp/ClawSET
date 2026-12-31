'use strict';

const multer = require('multer');
const AppError = require('../shared/errors/AppError');

function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  // Error de sintaxis JSON enviado por express.json()
  if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400))) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'El cuerpo JSON de la solicitud está mal formado.',
      },
    });
  }

  // Cuerpo demasiado grande en express.json()
  if (err && err.type === 'entity.too.large') {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'El tamaño de la solicitud excede el límite permitido.',
      },
    });
  }

  // Errores conocidos de Multer traducidos sin filtrar detalles técnicos internos
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: {
          code: 'FILE_TOO_LARGE',
          message: 'La fotografía supera el tamaño máximo permitido de 5 MB.',
        },
      });
    }

    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'La carga de imagen no es válida. Debes enviar un único archivo en el campo "image".',
      },
    });
  }

  // Error controlado de aplicación (incluye errores CORS de AppError.forbidden)
  if (err instanceof AppError) {
    const payload = {
      error: {
        code: err.code,
        message: err.message,
      },
    };
    if (Array.isArray(err.details) && err.details.length > 0) {
      payload.error.details = err.details;
    }
    return res.status(err.statusCode).json(payload);
  }

  // Mapeo específico y controlado de restricciones únicas PostgreSQL conocidas
  if (err && err.code === '23505') {
    if (err.constraint === 'uq_usuarios_correo_lower') {
      return res.status(409).json({
        error: {
          code: 'EMAIL_ALREADY_EXISTS',
          message: 'Ya existe una cuenta registrada con este correo electrónico.',
        },
      });
    }
    if (err.constraint === 'uq_subcat_custom' || err.constraint === 'uq_subcat_default') {
      return res.status(409).json({
        error: {
          code: 'SUBCATEGORY_ALREADY_EXISTS',
          message: 'Ya existe una subcategoría activa con ese nombre en esta categoría.',
        },
      });
    }
    if (err.constraint === 'uq_prendas_archivo_id') {
      return res.status(409).json({
        error: {
          code: 'UPLOAD_NOT_AVAILABLE',
          message: 'El archivo temporal ya fue utilizado, expiró o no se encuentra disponible.',
        },
      });
    }
  }

  // Error inesperado: registrar únicamente resumen seguro sin SQL, contraseñas, secretos ni stack al cliente
  console.error('[ErrorHandler] Error interno no controlado:', {
    name: err?.name || 'Error',
    code: typeof err?.code === 'string' ? err.code : undefined,
    method: req.method,
    path: req.path,
  });

  return res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Ocurrió un error interno inesperado.',
    },
  });
}

module.exports = errorHandler;
