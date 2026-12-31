'use strict';

/**
 * Extracción pura y determinista de señales desde el historial de valoraciones (M5/preferences).
 *
 * Garantías:
 * 1. Solo utiliza atributos confirmados de prendas propias (`mainColor`, `associatedStyles`)
 *    pertenecientes a los catálogos oficiales de ClawSET. Nunca lee `aiAttributes` sin confirmar.
 * 2. `dislike_item` actúa exclusivamente sobre el elemento indicado (`outfitElementId`),
 *    sin penalizar jamás al resto de las prendas del outfit.
 * 3. `unsuitable_weather` y `unsuitable_occasion` son contextuales y no alteran afinidades
 *    personales de color ni estilo.
 * 4. Una valoración negativa genérica sin motivo específico NO penaliza automáticamente
 *    todas las prendas del outfit.
 * 5. Cada valoración contribuye como máximo UNA señal consolidada por atributo (con peso
 *    tope `maxWeightPerRatingPerAttribute = 1.0`), evitando doble conteo y resolviendo
 *    contradicciones en favor de motivos negativos explícitos sobre ese mismo atributo.
 */

const { COLOR_VALUES, STYLE_VALUES } = require('../../../shared/catalogs/fashion.catalogs');
const { INFERRED_PREFS_CONFIG } = require('./inferredPreferences.config');

const VALID_COLORS = new Set(COLOR_VALUES);
const VALID_STYLES = new Set(STYLE_VALUES);

function normalizeConfirmedColor(raw) {
  if (typeof raw !== 'string') return null;
  const val = raw.trim().toLowerCase();
  return VALID_COLORS.has(val) ? val : null;
}

function normalizeConfirmedStyles(rawStyles) {
  if (!Array.isArray(rawStyles)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawStyles) {
    if (typeof item !== 'string') continue;
    const val = item.trim().toLowerCase();
    if (VALID_STYLES.has(val) && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

function toTimestampMs(raw) {
  if (!raw) return 0;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function pushLocalSignal(bucketMap, key, weight, target) {
  if (!key || !(weight > 0)) return;
  if (!bucketMap.has(key)) {
    bucketMap.set(key, []);
  }
  bucketMap.get(key).push({ weight, target });
}

/**
 * Consolida todas las señales emitidas por UNA misma valoración para un mismo atributo
 * en una única señal con peso <= maxWeightPerRatingPerAttribute (evita doble conteo).
 */
function consolidatePerRatingBucket(bucketMap, globalMap, maxWeight) {
  for (const [key, entries] of bucketMap.entries()) {
    if (!entries || entries.length === 0) continue;

    let rawWeightSum = 0;
    let weightedTargetSum = 0;
    for (const entry of entries) {
      rawWeightSum += entry.weight;
      weightedTargetSum += entry.weight * entry.target;
    }

    if (rawWeightSum <= 0) continue;

    const consolidatedTarget = weightedTargetSum / rawWeightSum;
    const consolidatedWeight = Math.min(rawWeightSum, maxWeight);

    if (!globalMap.has(key)) {
      globalMap.set(key, []);
    }
    globalMap.get(key).push({
      weight: consolidatedWeight,
      target: consolidatedTarget,
    });
  }
}

/**
 * Selecciona determinísticamente la ventana más reciente de hasta `maxRatingsWindow` valoraciones.
 */
function selectRecentRatingsWindow(ratings = [], maxWindow = INFERRED_PREFS_CONFIG.maxRatingsWindow) {
  const valid = (Array.isArray(ratings) ? ratings : []).filter((r) => r && typeof r === 'object');
  const sorted = [...valid].sort((a, b) => {
    const timeDiff = toTimestampMs(b.updatedAt || b.ratedAt) - toTimestampMs(a.updatedAt || a.ratedAt);
    if (timeDiff !== 0) return timeDiff;
    const idA = Number(a.ratingId ?? a.id ?? 0);
    const idB = Number(b.ratingId ?? b.id ?? 0);
    return idB - idA;
  });
  return sorted.slice(0, maxWindow);
}

/**
 * Extrae las señales normalizadas por color y estilo a partir de valoraciones con sus elementos.
 */
function extractSignalsFromRatings(ratingRecords = [], config = INFERRED_PREFS_CONFIG) {
  const windowed = selectRecentRatingsWindow(ratingRecords, config.maxRatingsWindow);
  const rules = config.signalRules;
  const maxW = config.maxWeightPerRatingPerAttribute;

  const colorSignals = new Map();
  const styleSignals = new Map();
  let latestTimestampMs = 0;
  let latestTimestampIso = null;

  for (const record of windowed) {
    const tsRaw = record.updatedAt || record.ratedAt || null;
    const tsMs = toTimestampMs(tsRaw);
    if (tsMs > latestTimestampMs) {
      latestTimestampMs = tsMs;
      latestTimestampIso = new Date(tsMs).toISOString();
    }

    const elements = Array.isArray(record.elements) ? record.elements : [];
    const reasons = Array.isArray(record.reasons) ? record.reasons : [];
    const score = Number(record.score);
    const liked = Boolean(record.liked);

    const elementById = new Map();
    for (const el of elements) {
      if (el && el.id !== undefined && el.id !== null) {
        elementById.set(String(el.id), el);
      }
    }

    const reasonCodes = new Set(reasons.map((r) => String(r.code || '').trim().toLowerCase()));
    const dislikedElementIds = new Set(
      reasons
        .filter((r) => String(r.code || '').trim().toLowerCase() === 'dislike_item' && r.outfitElementId)
        .map((r) => String(r.outfitElementId))
    );

    // Atributos confirmados del outfit completo (excluyendo elementos explícitamente rechazados para señales positivas)
    const allOutfitColors = new Set();
    const allOutfitStyles = new Set();
    const nonDislikedColors = new Set();
    const nonDislikedStyles = new Set();

    for (const el of elements) {
      if (!el || el.type === 'external_suggestion') continue;
      const color = normalizeConfirmedColor(el.mainColor);
      const styles = normalizeConfirmedStyles(el.associatedStyles);
      const isDislikedEl = dislikedElementIds.has(String(el.id));

      if (color) {
        allOutfitColors.add(color);
        if (!isDislikedEl) nonDislikedColors.add(color);
      }
      for (const st of styles) {
        allOutfitStyles.add(st);
        if (!isDislikedEl) nonDislikedStyles.add(st);
      }
    }

    // Cubetas locales por valoración (para consolidar sin doble conteo)
    const ratingColorNeg = new Map();
    const ratingStyleNeg = new Map();
    const ratingColorPos = new Map();
    const ratingStylePos = new Map();

    // 1. Señal focalizada `dislike_item` (solo el elemento indicado, nunca el resto)
    for (const dislikedElId of dislikedElementIds) {
      const targetEl = elementById.get(dislikedElId);
      if (!targetEl || targetEl.type === 'external_suggestion') continue;

      const color = normalizeConfirmedColor(targetEl.mainColor);
      const styles = normalizeConfirmedStyles(targetEl.associatedStyles);

      if (color) {
        pushLocalSignal(
          ratingColorNeg,
          color,
          rules.dislike_item.color.weight,
          rules.dislike_item.color.target
        );
      }
      for (const st of styles) {
        pushLocalSignal(
          ratingStyleNeg,
          st,
          rules.dislike_item.style.weight,
          rules.dislike_item.style.target
        );
      }
    }

    // 2. Motivos negativos explícitos sobre colores o estilo del conjunto
    if (reasonCodes.has('dislike_colors')) {
      for (const color of allOutfitColors) {
        pushLocalSignal(
          ratingColorNeg,
          color,
          rules.dislike_colors.color.weight,
          rules.dislike_colors.color.target
        );
      }
    }

    if (reasonCodes.has('not_my_style')) {
      for (const st of allOutfitStyles) {
        pushLocalSignal(
          ratingStyleNeg,
          st,
          rules.not_my_style.style.weight,
          rules.not_my_style.style.target
        );
      }
    }

    // 3. Motivos positivos explícitos (`like_combination`, `comfortable`)
    //    No se aplican sobre colores/estilos ya rechazados explícitamente en la misma valoración
    if (reasonCodes.has('like_combination')) {
      for (const color of nonDislikedColors) {
        if (!ratingColorNeg.has(color)) {
          pushLocalSignal(
            ratingColorPos,
            color,
            rules.like_combination.color.weight,
            rules.like_combination.color.target
          );
        }
      }
      for (const st of nonDislikedStyles) {
        if (!ratingStyleNeg.has(st)) {
          pushLocalSignal(
            ratingStylePos,
            st,
            rules.like_combination.style.weight,
            rules.like_combination.style.target
          );
        }
      }
    }

    if (reasonCodes.has('comfortable')) {
      for (const st of nonDislikedStyles) {
        if (!ratingStyleNeg.has(st)) {
          pushLocalSignal(
            ratingStylePos,
            st,
            rules.comfortable.style.weight,
            rules.comfortable.style.target
          );
        }
      }
    }

    // 4. Valoración positiva general moderada (liked === true y score >= 4)
    if (liked && score >= 4) {
      const scoreRule = score >= 5 ? rules.positive_score_5 : rules.positive_score_4;
      for (const color of nonDislikedColors) {
        if (!ratingColorNeg.has(color)) {
          pushLocalSignal(ratingColorPos, color, scoreRule.color.weight, scoreRule.color.target);
        }
      }
      for (const st of nonDislikedStyles) {
        if (!ratingStyleNeg.has(st)) {
          pushLocalSignal(ratingStylePos, st, scoreRule.style.weight, scoreRule.style.target);
        }
      }
    }

    // 5. Fusionar cubetas locales de esta valoración (negativas explícitas tienen precedencia
    //    cuando aplican al mismo atributo; si no, se consolidan las positivas sin doble conteo)
    const ratingColorCombined = new Map(ratingColorPos);
    for (const [key, entries] of ratingColorNeg.entries()) {
      ratingColorCombined.set(key, entries);
    }

    const ratingStyleCombined = new Map(ratingStylePos);
    for (const [key, entries] of ratingStyleNeg.entries()) {
      ratingStyleCombined.set(key, entries);
    }

    consolidatePerRatingBucket(ratingColorCombined, colorSignals, maxW);
    consolidatePerRatingBucket(ratingStyleCombined, styleSignals, maxW);
  }

  return {
    colorSignals,
    styleSignals,
    relevantRatingsCount: windowed.length,
    latestTimestampIso,
  };
}

module.exports = {
  normalizeConfirmedColor,
  normalizeConfirmedStyles,
  selectRecentRatingsWindow,
  extractSignalsFromRatings,
};
