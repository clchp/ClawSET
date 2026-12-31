'use strict';

const contract = require('./externalProductProvider.contract');
const { createDisabledExternalProductsProvider } = require('./disabledExternalProducts.provider');
const {
  createLocalCatalogExternalProductsProvider,
} = require('./localCatalogExternalProducts.provider');
const { createExternalProductsProvider } = require('./externalProducts.factory');
const {
  SNAPSHOT_RESULT_REASONS,
  createExternalImageSnapshotService,
} = require('./externalImageSnapshot.service');

module.exports = {
  ...contract,
  createDisabledExternalProductsProvider,
  createLocalCatalogExternalProductsProvider,
  createExternalProductsProvider,
  SNAPSHOT_RESULT_REASONS,
  createExternalImageSnapshotService,
};
