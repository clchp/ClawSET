'use strict';

/**
 * Cálculo puro de afinidades inferidas mediante suavizado bayesiano hacia neutro (0.5).
 *
 * Fórmula aprobada (Etapa 9):
 *   A(x) = clamp((0.5 * k + sum(w_i * s_i)) / (k + sum(w_i)), 0.10, 0.90)
 * con k = 6.
 */

const { INFERRED_PREFS_CONFIG } = require('./inferredPreferences.config');

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function computeBayesianAffinity(signals = [], config = INFERRED_PREFS_CONFIG) {
  const k = Number(config.priorNeutralK);
  const baseline = Number(config.neutralBaseline);
  const minVal = Number(config.minAffinity);
  const maxVal = Number(config.maxAffinity);
  const decimals = Number(config.roundingDecimals);

  let weightSum = 0;
  let weightedSum = 0;

  for (const sig of signals) {
    if (!sig || !Number.isFinite(sig.weight) || !Number.isFinite(sig.target) || sig.weight <= 0) {
      continue;
    }
    weightSum += sig.weight;
    weightedSum += sig.weight * sig.target;
  }

  if (weightSum <= 0) {
    return null;
  }

  const raw = (baseline * k + weightedSum) / (k + weightSum);
  return roundTo(clamp(raw, minVal, maxVal), decimals);
}

/**
 * Convierte un Map<clave, señales[]> en un objeto plano con claves ordenadas alfabéticamente
 * para garantizar serialización JSON 100 % determinista.
 */
function calculateAffinitiesMap(signalsMap, config = INFERRED_PREFS_CONFIG) {
  const result = {};
  const sortedKeys = Array.from(signalsMap.keys()).sort();

  for (const key of sortedKeys) {
    const score = computeBayesianAffinity(signalsMap.get(key), config);
    if (score !== null) {
      result[key] = score;
    }
  }

  return result;
}

module.exports = {
  computeBayesianAffinity,
  calculateAffinitiesMap,
};
