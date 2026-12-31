'use strict';

const sharp = require('sharp');
const AppError = require('../errors/AppError');

const MAX_DIMENSION_PX = 1600;
const MAX_INPUT_PIXELS = 40_000_000; // ~40 MP: protege contra bombas de descompresión / pixel flood
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const FORMAT_CONFIG = Object.freeze({
  'image/jpeg': { sharpFormat: 'jpeg', extension: 'jpg' },
  'image/png': { sharpFormat: 'png', extension: 'png' },
  'image/webp': { sharpFormat: 'webp', extension: 'webp' },
});

function detectImageMimeFromMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

function looksLikeSvg(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return false;
  }
  const head = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf8').trimStart().toLowerCase();
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
}

/**
 * Valida, redimensiona (máx. 1600 px), re-codifica conservando formato original
 * y elimina todos los metadatos EXIF/GPS sensibles.
 *
 * Comportamiento ante errores:
 * - Formatos no permitidos (incluyendo SVG real o renombrado) y archivos corruptos
 *   que no pueden decodificarse como JPEG/PNG/WebP responden `415 UNSUPPORTED_MEDIA_TYPE`.
 * - Tamaño superior al límite configurado responde `413 FILE_TOO_LARGE`.
 */
async function processImage(rawBuffer, { maxBytes = 5242880 } = {}) {
  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
    throw AppError.validationError([
      { field: 'image', message: 'Debes adjuntar una fotografía válida.' },
    ]);
  }

  if (rawBuffer.length > maxBytes) {
    throw AppError.fileTooLarge();
  }

  if (looksLikeSvg(rawBuffer)) {
    throw AppError.unsupportedMediaType(
      'El formato SVG está estrictamente prohibido. Solo se permiten imágenes JPEG, PNG y WebP.'
    );
  }

  const detectedMime = detectImageMimeFromMagicBytes(rawBuffer);
  if (!detectedMime) {
    throw AppError.unsupportedMediaType();
  }

  const formatCfg = FORMAT_CONFIG[detectedMime];

  let metadata;
  try {
    metadata = await sharp(rawBuffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
    }).metadata();
  } catch {
    throw AppError.unsupportedMediaType(
      'El archivo de imagen está corrupto o no es una fotografía JPEG, PNG o WebP válida.'
    );
  }

  if (!metadata || metadata.format !== formatCfg.sharpFormat || !metadata.width || !metadata.height) {
    throw AppError.unsupportedMediaType(
      'El contenido de la imagen no corresponde a un archivo JPEG, PNG o WebP válido.'
    );
  }

  let pipeline = sharp(rawBuffer, {
    limitInputPixels: MAX_INPUT_PIXELS,
    failOn: 'error',
  })
    // Aplica rotación EXIF antes de descartar todos los metadatos EXIF/GPS/dispositivo
    .rotate()
    .resize({
      width: MAX_DIMENSION_PX,
      height: MAX_DIMENSION_PX,
      fit: 'inside',
      withoutEnlargement: true,
    });

  if (detectedMime === 'image/jpeg') {
    pipeline = pipeline.jpeg({ quality: 85, mozjpeg: true });
  } else if (detectedMime === 'image/png') {
    pipeline = pipeline.png({ compressionLevel: 9 });
  } else if (detectedMime === 'image/webp') {
    pipeline = pipeline.webp({ quality: 85 });
  }

  let processedBuffer;
  try {
    processedBuffer = await pipeline.toBuffer();
  } catch {
    throw AppError.unsupportedMediaType(
      'No se pudo procesar la fotografía porque el archivo está corrupto o mal formado.'
    );
  }

  if (!Buffer.isBuffer(processedBuffer) || processedBuffer.length === 0) {
    throw AppError.imageUploadFailed();
  }

  if (processedBuffer.length > maxBytes) {
    throw AppError.fileTooLarge();
  }

  return {
    buffer: processedBuffer,
    mimeType: detectedMime,
    extension: formatCfg.extension,
    sizeBytes: processedBuffer.length,
  };
}

module.exports = {
  MAX_DIMENSION_PX,
  MAX_INPUT_PIXELS,
  detectImageMimeFromMagicBytes,
  looksLikeSvg,
  processImage,
};
