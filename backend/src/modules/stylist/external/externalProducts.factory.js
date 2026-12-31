'use strict';

/**
 * Inicialización centralizada del proveedor de productos externos (Etapa 10.2).
 *
 * Selecciona exclusivamente el adaptador indicado por `EXTERNAL_PRODUCTS_PROVIDER`
 * (`disabled` por defecto o `local_catalog`). Falla de forma controlada en el arranque
 * ante cualquier proveedor no soportado y jamás activa `local_catalog` automáticamente.
 */

const env = require('../../../config/env');
const {
  EXTERNAL_PRODUCT_ERROR_CODES,
  ExternalProductProviderError,
  assertValidExternalProductProvider,
} = require('./externalProductProvider.contract');
const { createDisabledExternalProductsProvider } = require('./disabledExternalProducts.provider');
const {
  createLocalCatalogExternalProductsProvider,
} = require('./localCatalogExternalProducts.provider');

function createExternalProductsProvider(externalProductsConfig = env.externalProducts, options = {}) {
  if (!externalProductsConfig || typeof externalProductsConfig !== 'object') {
    throw new ExternalProductProviderError(
      EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER,
      'La configuración de productos externos es obligatoria.'
    );
  }

  const providerName =
    typeof externalProductsConfig.provider === 'string'
      ? externalProductsConfig.provider.trim().toLowerCase()
      : '';

  let provider;

  switch (providerName) {
    case 'disabled':
      provider = createDisabledExternalProductsProvider();
      break;
    case 'local_catalog':
      provider = createLocalCatalogExternalProductsProvider(options);
      break;
    default:
      throw new ExternalProductProviderError(
        EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER,
        `Proveedor de productos externos no soportado: "${providerName || '(vacío)'}". Valores permitidos: disabled, local_catalog.`
      );
  }

  return assertValidExternalProductProvider(provider);
}

module.exports = {
  createExternalProductsProvider,
};
