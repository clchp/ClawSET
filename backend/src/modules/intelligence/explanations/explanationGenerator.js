'use strict';

/**
 * Generador determinista de explicaciones en español (M5/explanations — Etapa 8B.3).
 *
 * Principios obligatorios:
 * - Se construye exclusivamente a partir de las dimensiones realmente evaluadas (`evaluatedDimensions`)
 *   y los atributos reales de las prendas/solicitud.
 * - NUNCA menciona clima, preferencias ni otra dimensión que fue omitida.
 * - NUNCA presenta heurísticas climáticas como mediciones de confort térmico real ni inventa
 *   propiedades textiles inexistentes (transpirabilidad, comodidad real, etc.).
 * - Diferencia criterios generales del conjunto frente a preferencias personales declaradas.
 * - Lenguaje claro y comprensible para la usuaria (sin fórmulas, pesos ni códigos internos).
 */

const COLOR_LABELS_ES = Object.freeze({
  black: 'negro',
  white: 'blanco',
  gray: 'gris',
  beige: 'beige',
  brown: 'marrón',
  blue: 'azul',
  green: 'verde',
  red: 'rojo',
  pink: 'rosa',
  purple: 'morado',
  yellow: 'amarillo',
  orange: 'naranja',
});

const STYLE_LABELS_ES = Object.freeze({
  casual: 'casual',
  minimalist: 'minimalista',
  classic: 'clásico',
  elegant: 'elegante',
  romantic: 'romántico',
  streetwear: 'urbano',
  sporty: 'deportivo',
  bohemian: 'bohemio',
  edgy: 'alternativo',
  preppy: 'preppy',
});

const OCCASION_LABELS_ES = Object.freeze({
  daily: 'uso diario',
  work_study: 'trabajo o estudios',
  formal_events: 'un evento formal',
  parties: 'una fiesta o salida nocturna',
  dates: 'una cita',
  sports: 'actividad deportiva',
  travel: 'viaje',
});

const WEATHER_BAND_LABELS_ES = Object.freeze({
  cold: 'clima frío',
  cool_rain_wind: 'clima fresco o lluvioso',
  mild: 'clima templado',
  hot: 'clima caluroso',
});

const ROLE_LABELS_ES = Object.freeze({
  upper_body: 'parte superior',
  lower_body: 'parte inferior',
  full_body: 'prenda completa',
  outerwear: 'abrigo',
  footwear: 'calzado',
  accessory: 'accesorio',
});

function buildExternalSuggestionsSentence(context) {
  if (!context || !Array.isArray(context.externalItems) || context.externalItems.length === 0) {
    return null;
  }

  const items = context.externalItems;
  const count = items.length;
  const allDemo = items.every((item) => item && item.isDemo === true);
  const rolesEs = Array.from(
    new Set(
      items
        .map((item) => (item && item.outfitRole ? ROLE_LABELS_ES[item.outfitRole] || item.outfitRole : null))
        .filter(Boolean)
    )
  );
  const rolesPart = rolesEs.length > 0 ? ` (${formatListEs(rolesEs)})` : '';
  const verb = context.externalMode === 'fill_missing' ? 'completar' : 'complementar';

  if (count === 1) {
    return allDemo
      ? `Incluye 1 sugerencia externa de demostración${rolesPart} para ${verb} tus prendas propias.`
      : `Incluye 1 sugerencia externa${rolesPart} para ${verb} tus prendas propias.`;
  }

  return allDemo
    ? `Incluye ${count} sugerencias externas de demostración${rolesPart} para ${verb} tus prendas propias.`
    : `Incluye ${count} sugerencias externas${rolesPart} para ${verb} tus prendas propias.`;
}

function formatListEs(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} y ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}

function getDominantInputLevel(membershipsForDim) {
  if (!membershipsForDim) return null;
  const { low = 0, medium = 0, high = 0 } = membershipsForDim;
  if (low >= high && low >= medium && low > 0.35) return 'low';
  if (high >= medium && high >= low && high >= 0.5) return 'high';
  return 'medium';
}

function describeColorPhrase(evaluation, level) {
  const ev = evaluation.evidence?.color || {};
  const colorsEs = (ev.distinctMainColors || [])
    .slice(0, 3)
    .map((c) => COLOR_LABELS_ES[c] || c);
  const colorsText = colorsEs.length > 0 ? ` (${formatListEs(colorsEs)})` : '';

  if (level === 'high') {
    if (ev.chromaticCount === 0) {
      return `una paleta neutra equilibrada${colorsText}`;
    }
    if (ev.chromaticCount === 1 && ev.hasStrongNeutralAnchor) {
      return `una combinación armónica con base neutra${colorsText}`;
    }
    return `una relación de colores equilibrada${colorsText}`;
  }
  if (level === 'medium') {
    return `un contraste de colores moderado${colorsText}`;
  }
  return `una paleta con varios colores en tensión${colorsText}`;
}

function describeStylePhrase(evaluation, level) {
  const ev = evaluation.evidence?.style || {};
  const styleCode = ev.desiredStyle || (Array.isArray(ev.presentStyles) ? ev.presentStyles[0] : null);
  const styleLabel = styleCode && STYLE_LABELS_ES[styleCode] ? STYLE_LABELS_ES[styleCode] : null;

  if (level === 'high') {
    return styleLabel
      ? `buena coherencia con el estilo ${styleLabel}`
      : 'buena coherencia de estilo entre las prendas';
  }
  if (level === 'medium') {
    return styleLabel
      ? `una mezcla intermedia alrededor del estilo ${styleLabel}`
      : 'una mezcla de estilos moderadamente coherente';
  }
  return styleLabel
    ? `contraste marcado respecto al estilo ${styleLabel} y entre las piezas`
    : 'poca coherencia de estilo entre las prendas';
}

function describeOccasionPhrase(evaluation, level) {
  const ev = evaluation.evidence?.occasion || {};
  const occLabel = OCCASION_LABELS_ES[ev.occasion] || 'la ocasión indicada';

  if (level === 'high') {
    return `adecuación favorable para ${occLabel}`;
  }
  if (level === 'medium') {
    return `adecuación moderada para ${occLabel}`;
  }
  return `poca adecuación estimada para ${occLabel}`;
}

function describeWeatherPhrase(evaluation, level) {
  const ev = evaluation.evidence?.weather || {};
  const tempPart = typeof ev.temperature === 'number' ? `${ev.temperature} °C` : null;
  const bandLabel = WEATHER_BAND_LABELS_ES[ev.weatherBand] || 'el clima indicado';
  const contextText = tempPart ? `${bandLabel} (${tempPart})` : bandLabel;

  if (level === 'high') {
    return ev.hasOuterwear
      ? `una orientación favorable para ${contextText} según las temporadas y la capa de abrigo registrada`
      : `una orientación favorable para ${contextText} según las temporadas y prendas seleccionadas`;
  }
  if (level === 'medium') {
    return `una adecuación parcial para ${contextText} según las temporadas registradas`;
  }
  if (ev.weatherBand === 'cold' && !ev.hasOuterwear) {
    return `posible desajuste orientativo para ${contextText} al faltar una capa de abrigo o prendas de temporada fría`;
  }
  if (ev.weatherBand === 'hot' && ev.hasOuterwear) {
    return `posible desajuste orientativo para ${contextText} por incluir una prenda de abrigo o de temporada fría`;
  }
  return `posible desajuste orientativo para ${contextText} según las temporadas registradas`;
}

function describePreferencesSentence(evaluation, level) {
  const ev = evaluation.evidence?.preferences || {};
  const matchedFavs = (ev.matchedPreferredColors || []).map((c) => COLOR_LABELS_ES[c] || c);
  const matchedAvoids = (ev.matchedAvoidedColors || []).map((c) => COLOR_LABELS_ES[c] || c);
  const mainStyleLabel =
    ev.usedMainStyle && STYLE_LABELS_ES[ev.usedMainStyle] ? STYLE_LABELS_ES[ev.usedMainStyle] : null;

  if (level === 'high') {
    if (matchedFavs.length > 0) {
      return `Según tus preferencias declaradas, incorpora tonos que te gustan (${formatListEs(matchedFavs)}).`;
    }
    if (mainStyleLabel) {
      return `Según tus preferencias declaradas, encaja bien con tu perfil ${mainStyleLabel}.`;
    }
    return 'Se alinea bien con tus preferencias personales declaradas.';
  }

  if (level === 'medium') {
    return 'Coincide parcialmente con tus preferencias personales declaradas.';
  }

  if (matchedAvoids.length > 0) {
    return `Ten en cuenta que incluye colores que indicaste preferir evitar (${formatListEs(matchedAvoids)}), aunque la combinación sigue siendo utilizable.`;
  }
  return 'Se aleja parcialmente de algunas de tus preferencias personales declaradas.';
}

/**
 * Construye una explicación clara en español estrictamente basada en `evaluation`.
 *
 * @param {object} evaluation Resultado devuelto por `evaluateOutfit` / `evaluateFromCrispInputs`.
 * @returns {string}
 */
function generateOutfitExplanation(evaluation, context = null) {
  const externalSentence = buildExternalSuggestionsSentence(context);
  const appendExternal = (baseText) =>
    externalSentence ? `${baseText} ${externalSentence}` : baseText;

  if (!evaluation || typeof evaluation !== 'object') {
    return appendExternal(
      'Esta combinación cumple la estructura mínima de tu armario, pero no hubo datos suficientes para evaluar su compatibilidad.'
    );
  }

  const evaluatedDims = Array.isArray(evaluation.evaluatedDimensions)
    ? evaluation.evaluatedDimensions
    : [];
  const score = evaluation.compatibilityScore;

  if (evaluatedDims.length === 0 || score === null || score === undefined) {
    return appendExternal(
      'Esta combinación cumple la estructura válida con prendas disponibles de tu armario, pero faltan atributos o contexto suficientes para estimar su compatibilidad.'
    );
  }

  const evaluatedSet = new Set(evaluatedDims);
  const intrinsicDims = (evaluation.dimensionSeparation?.intrinsicEvaluated || []).filter((d) =>
    evaluatedSet.has(d)
  );
  const hasPreferences = evaluatedSet.has('preferences');

  // Caso especial: solo se pudo evaluar color (ej. prendas sin etiquetas ni clima ni perfil)
  if (evaluatedDims.length === 1 && evaluatedDims[0] === 'color') {
    const cLevel = getDominantInputLevel(evaluation.memberships.color);
    const cPhrase = describeColorPhrase(evaluation, cLevel);
    return appendExternal(
      `Con los datos registrados actualmente (solo color), estimamos ${cPhrase}. Puedes agregar estilos o temporadas a tus prendas para afinar futuras recomendaciones.`
    );
  }

  const levelsByDim = {};
  for (const dim of evaluatedDims) {
    levelsByDim[dim] = getDominantInputLevel(evaluation.memberships[dim]);
  }

  const phraseBuilders = {
    color: (lvl) => describeColorPhrase(evaluation, lvl),
    style: (lvl) => describeStylePhrase(evaluation, lvl),
    occasion: (lvl) => describeOccasionPhrase(evaluation, lvl),
    weather: (lvl) => describeWeatherPhrase(evaluation, lvl),
  };

  // Ordenar dimensiones intrínsecas por puntuación crisp para destacar fortalezas y advertencias reales
  const sortedIntrinsic = [...intrinsicDims].sort(
    (a, b) => (evaluation.inputs[b] ?? 0) - (evaluation.inputs[a] ?? 0)
  );

  const strengths = sortedIntrinsic.filter((d) => levelsByDim[d] === 'high');
  const warnings = sortedIntrinsic.filter((d) => levelsByDim[d] === 'low');
  const mediums = sortedIntrinsic.filter((d) => levelsByDim[d] === 'medium');

  const sentences = [];

  if (strengths.length > 0 && warnings.length === 0) {
    const topPhrases = strengths.slice(0, 3).map((d) => phraseBuilders[d](levelsByDim[d]));
    sentences.push(`Estimamos una combinación favorable por ${formatListEs(topPhrases)}.`);
    if (mediums.length > 0 && strengths.length < 3) {
      const midPhrase = phraseBuilders[mediums[0]]('medium');
      sentences.push(`Presenta además ${midPhrase}.`);
    }
  } else if (warnings.length > 0 && strengths.length > 0) {
    const posPhrases = strengths.slice(0, 2).map((d) => phraseBuilders[d]('high'));
    const warnPhrases = warnings.slice(0, 2).map((d) => phraseBuilders[d]('low'));
    sentences.push(
      `Aunque ofrece ${formatListEs(posPhrases)}, advertimos ${formatListEs(warnPhrases)}.`
    );
  } else if (warnings.length > 0) {
    const warnPhrases = warnings.slice(0, 3).map((d) => phraseBuilders[d]('low'));
    sentences.push(
      `Esta opción cumple la estructura disponible de tu armario, pero estimamos ${formatListEs(warnPhrases)}.`
    );
  } else if (mediums.length > 0) {
    const midPhrases = mediums.slice(0, 2).map((d) => phraseBuilders[d]('medium'));
    sentences.push(`Estimamos una compatibilidad equilibrada con ${formatListEs(midPhrases)}.`);
  }

  // Preferencias personales siempre redactadas como oración diferenciada
  if (hasPreferences) {
    sentences.push(describePreferencesSentence(evaluation, levelsByDim.preferences));
  }

  if (externalSentence) {
    sentences.push(externalSentence);
  }

  return sentences.join(' ');
}

module.exports = {
  generateOutfitExplanation,
  COLOR_LABELS_ES,
  STYLE_LABELS_ES,
  OCCASION_LABELS_ES,
};
