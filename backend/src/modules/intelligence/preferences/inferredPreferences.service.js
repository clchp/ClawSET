'use strict';

/**
 * Orquestador puro del recálculo determinista e idempotente de `preferencias_inferidas` (M5/preferences).
 *
 * - Sin acceso a Express ni a PostgreSQL.
 * - Reconstruye completamente `preferencias_inferidas` a partir de las últimas 100 valoraciones
 *   almacenadas (jamás acumula deltas incrementales sobre ejecuciones previas).
 * - Nunca altera `preferencias_declaradas`, `estilo_principal` ni `estilos_secundarios`.
 * - No modifica ni interactúa con el motor difuso v1.1 (`fuzzyConfig.v1.json`).
 */

const { INFERRED_PREFS_CONFIG } = require('./inferredPreferences.config');
const { extractSignalsFromRatings } = require('./signalExtractor');
const { calculateAffinitiesMap } = require('./affinityCalculator');

function serializeInferredPreferences({
  colorAffinities,
  styleAffinities,
  updatedFromRatingsCount,
  lastUpdatedAt,
}) {
  return {
    colorAffinities,
    styleAffinities,
    updatedFromRatingsCount,
    lastUpdatedAt,
  };
}

function recalculateInferredPreferences(ratingRecords = [], options = {}) {
  const config = options.config || INFERRED_PREFS_CONFIG;
  const { colorSignals, styleSignals, relevantRatingsCount, latestTimestampIso } =
    extractSignalsFromRatings(ratingRecords, config);

  const colorAffinities = calculateAffinitiesMap(colorSignals, config);
  const styleAffinities = calculateAffinitiesMap(styleSignals, config);

  return serializeInferredPreferences({
    colorAffinities,
    styleAffinities,
    updatedFromRatingsCount: relevantRatingsCount,
    lastUpdatedAt: latestTimestampIso,
  });
}

module.exports = {
  INFERRED_PREFS_CONFIG,
  serializeInferredPreferences,
  recalculateInferredPreferences,
};
