'use strict';

const { VISION_ERROR_CODES, VisionProviderError } = require('./visionProvider.contract');

/**
 * Proveedor de visión desactivado de forma segura.
 * Se utiliza cuando AI_VISION_PROVIDER=disabled o cuando falta clave en development/test.
 */
function createDisabledVisionProvider() {
  return {
    name: 'disabled',
    isEnabled: false,

    async analyzeGarmentImage() {
      throw new VisionProviderError(
        VISION_ERROR_CODES.PROVIDER_DISABLED,
        'El análisis visual con IA no está activado en este entorno.',
        { provider: 'disabled' }
      );
    },
  };
}

module.exports = {
  createDisabledVisionProvider,
};
