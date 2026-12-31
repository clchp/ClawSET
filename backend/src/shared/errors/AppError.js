'use strict';

class AppError extends Error {
  constructor(statusCode, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }

  static validationError(details = [], message = 'Los datos enviados no son válidos.') {
    return new AppError(400, 'VALIDATION_ERROR', message, details.length > 0 ? details : undefined);
  }

  static domainValidationError(
    details = [],
    message = 'La operación solicitada no cumple las reglas de negocio.'
  ) {
    return new AppError(422, 'VALIDATION_ERROR', message, details.length > 0 ? details : undefined);
  }

  static unauthenticated(message = 'Debes iniciar sesión para acceder a este recurso.') {
    return new AppError(401, 'UNAUTHENTICATED', message);
  }

  static invalidCredentials(message = 'Correo electrónico o contraseña incorrectos.') {
    return new AppError(401, 'INVALID_CREDENTIALS', message);
  }

  static forbidden(message = 'No tienes permisos para realizar esta operación.') {
    return new AppError(403, 'FORBIDDEN', message);
  }

  static csrfTokenInvalid(message = 'El token de seguridad CSRF es inválido o ha expirado.') {
    return new AppError(403, 'CSRF_TOKEN_INVALID', message);
  }

  static notFound(message = 'El recurso solicitado no existe.') {
    return new AppError(404, 'RESOURCE_NOT_FOUND', message);
  }

  static categoryNotFound(message = 'La categoría principal indicada no existe.') {
    return new AppError(404, 'CATEGORY_NOT_FOUND', message);
  }

  static emailAlreadyExists(message = 'Ya existe una cuenta registrada con este correo electrónico.') {
    return new AppError(409, 'EMAIL_ALREADY_EXISTS', message);
  }

  static subcategoryAlreadyExists(
    message = 'Ya existe una subcategoría activa con ese nombre en esta categoría.'
  ) {
    return new AppError(409, 'SUBCATEGORY_ALREADY_EXISTS', message);
  }

  static uploadNotAvailable(
    message = 'El archivo temporal ya fue utilizado, expiró o no se encuentra disponible.'
  ) {
    return new AppError(409, 'UPLOAD_NOT_AVAILABLE', message);
  }

  static fileTooLarge(message = 'La fotografía supera el tamaño máximo permitido de 5 MB.') {
    return new AppError(413, 'FILE_TOO_LARGE', message);
  }

  static unsupportedMediaType(
    message = 'Formato de imagen no permitido. Solo se aceptan archivos JPEG, PNG y WebP.'
  ) {
    return new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', message);
  }

  static invalidSubcategory(
    message = 'La subcategoría indicada no es válida para esta categoría.'
  ) {
    return new AppError(422, 'INVALID_SUBCATEGORY', message);
  }

  static garmentUnavailable(
    message = 'Una o más prendas seleccionadas no están disponibles o fueron eliminadas.',
    details = []
  ) {
    return new AppError(422, 'GARMENT_UNAVAILABLE', message, details.length > 0 ? details : undefined);
  }

  static insufficientWardrobe(
    details = [],
    message = 'Tu armario disponible no cuenta con las prendas mínimas necesarias para generar un outfit válido.'
  ) {
    return new AppError(422, 'INSUFFICIENT_WARDROBE', message, details.length > 0 ? details : undefined);
  }

  static invalidOutfitStructure(
    details = [],
    message = 'La combinación solicitada no cumple la estructura mínima de un outfit válido.'
  ) {
    return new AppError(422, 'INVALID_OUTFIT_STRUCTURE', message, details.length > 0 ? details : undefined);
  }

  static rateLimitExceeded(
    message = 'Has superado el límite de solicitudes permitidas. Inténtalo nuevamente más tarde.'
  ) {
    return new AppError(429, 'RATE_LIMIT_EXCEEDED', message);
  }

  static imageUploadFailed(message = 'No se pudo procesar o almacenar la fotografía en este momento.') {
    return new AppError(500, 'IMAGE_UPLOAD_FAILED', message);
  }

  static stylistGenerationFailed(
    message = 'No se pudieron generar recomendaciones en este momento. Inténtalo nuevamente más tarde.'
  ) {
    return new AppError(500, 'STYLIST_GENERATION_FAILED', message);
  }

  static imageAnalysisFailed(
    message = 'No se pudo analizar la fotografía en este momento. Puedes completar los atributos de la prenda manualmente.'
  ) {
    return new AppError(503, 'IMAGE_ANALYSIS_FAILED', message);
  }

  static externalProviderUnavailable(
    message = 'El servicio externo no se encuentra disponible temporalmente.'
  ) {
    return new AppError(503, 'EXTERNAL_PROVIDER_UNAVAILABLE', message);
  }

  static internal(message = 'Ocurrió un error interno inesperado.') {
    return new AppError(500, 'INTERNAL_ERROR', message);
  }
}

module.exports = AppError;
