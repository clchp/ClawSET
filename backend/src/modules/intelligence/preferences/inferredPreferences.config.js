'use strict';

/**
 * Configuración del motor puro de preferencias inferidas (M5/preferences — Etapa 9).
 *
 * IMPORTANTE — Naturaleza experimental:
 * Todos los pesos `w_i` y objetivos `s_i` definidos aquí son HIPÓTESIS EXPERIMENTALES
 * iniciales para personalización gradual y determinista (no representan parámetros
 * validados profesionalmente ni constituyen entrenamiento de modelos de IA).
 *
 * Restricciones aprobadas:
 * - Prior neutro inicial: k = 6.
 * - Afinidades estrictamente acotadas en [0.10, 0.90].
 * - Ventana acotada a las últimas 100 valoraciones relevantes de la usuaria.
 * - Peso máximo efectivo por valoración y atributo: 1.0 (evita doble conteo).
 * - Nunca modifica preferencias declaradas ni el motor difuso v1.1 (`fuzzyConfig.v1.json`).
 */

const INFERRED_PREFS_CONFIG = Object.freeze({
  schemaVersion: '1.0.0',
  status: 'experimental_hypothesis_pending_specialist_validation',
  priorNeutralK: 6,
  neutralBaseline: 0.5,
  minAffinity: 0.1,
  maxAffinity: 0.9,
  maxRatingsWindow: 100,
  maxWeightPerRatingPerAttribute: 1.0,
  roundingDecimals: 4,
  signalRules: Object.freeze({
    // Motivo focalizado exclusivamente en el elemento indicado (`outfitElementId`)
    dislike_item: Object.freeze({
      color: Object.freeze({ weight: 0.9, target: 0.1 }),
      style: Object.freeze({ weight: 0.9, target: 0.1 }),
    }),
    // Motivo negativo explícito sobre colores del conjunto
    dislike_colors: Object.freeze({
      color: Object.freeze({ weight: 0.85, target: 0.12 }),
    }),
    // Motivo negativo explícito sobre estilos del conjunto
    not_my_style: Object.freeze({
      style: Object.freeze({ weight: 0.85, target: 0.12 }),
    }),
    // Motivos positivos explícitos
    like_combination: Object.freeze({
      color: Object.freeze({ weight: 0.65, target: 0.88 }),
      style: Object.freeze({ weight: 0.65, target: 0.88 }),
    }),
    comfortable: Object.freeze({
      style: Object.freeze({ weight: 0.45, target: 0.85 }),
    }),
    // Señal positiva general moderada cuando liked === true y score >= 4
    positive_score_4: Object.freeze({
      color: Object.freeze({ weight: 0.45, target: 0.8 }),
      style: Object.freeze({ weight: 0.45, target: 0.8 }),
    }),
    positive_score_5: Object.freeze({
      color: Object.freeze({ weight: 0.6, target: 0.9 }),
      style: Object.freeze({ weight: 0.6, target: 0.9 }),
    }),
    // Señales puramente contextuales: NO contaminan afinidades personales de color ni estilo
    contextualOnlyReasons: Object.freeze(['unsuitable_weather', 'unsuitable_occasion']),
  }),
});

module.exports = {
  INFERRED_PREFS_CONFIG,
};
