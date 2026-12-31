'use strict';

/**
 * Adaptador predeterminado `disabled` para productos externos (Etapa 10.2).
 *
 * Comportamiento estricto:
 * - No realiza llamadas de red ni lecturas externas.
 * - No devuelve productos falsos ni simula una búsqueda exitosa.
 * - Devuelve una respuesta explícita de proveedor desactivado (`ok: false`) o lanza
 *   `ExternalProductProviderError(PROVIDER_DISABLED)` si el consumidor solicita `throwOnDisabled: true`.
 */

const {
  EXTERNAL_PRODUCT_ERROR_CODES,
  ExternalProductProviderError,
  buildProviderSearchResult,
} = require('./externalProductProvider.contract');

const PROVIDER_ID = 'disabled';

function createDisabledExternalProductsProvider() {
  return Object.freeze({
    id: PROVIDER_ID,

    isEnabled() {
      return false;
    },

    getMetadata() {
      return Object.freeze({
        id: PROVIDER_ID,
        enabled: false,
        mode: 'disabled',
        isDemoCatalog: false,
        supportsLiveAvailability: false,
      });
    },

    async searchProducts(_context = {}, options = {}) {
      if (options && options.throwOnDisabled === true) {
        throw new ExternalProductProviderError(
          EXTERNAL_PRODUCT_ERROR_CODES.PROVIDER_DISABLED,
          'El proveedor de productos externos se encuentra desactivado.',
          { provider: PROVIDER_ID }
        );
      }

      return buildProviderSearchResult({
        ok: false,
        provider: PROVIDER_ID,
        enabled: false,
        products: [],
        errorCode: EXTERNAL_PRODUCT_ERROR_CODES.PROVIDER_DISABLED,
        errorMessage: 'El proveedor de productos externos se encuentra desactivado.',
        metadata: {
          isDemoCatalog: false,
          supportsLiveAvailability: false,
          totalMatched: 0,
        },
      });
    },
  });
}

module.exports = {
  createDisabledExternalProductsProvider,
};
