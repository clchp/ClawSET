'use strict';

/**
 * Extractores deterministas de características para las 5 dimensiones de ClawSET (v1.1).
 * - Consumen exclusivamente `fuzzyConfig.v1.json` sin duplicar matrices ni parámetros.
 * - Utilizan solo atributos confirmados de las prendas (nunca `atributos_ia` sin confirmar).
 * - Aplican estrictamente la política de datos ausentes: ninguna dimensión sin datos
 *   recibe 0.5 por defecto y ninguna prenda sin atributos opcionales es penalizada.
 * - Excluyen los accesorios del término mínimo estructural (`structuralRoles`).
 */

const { clamp } = require('./membershipFunctions');

function roundDecimals(value, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function roleWeight(garment, roleWeights) {
  const role = garment && typeof garment.outfitRole === 'string' ? garment.outfitRole : '';
  return Object.prototype.hasOwnProperty.call(roleWeights, role) ? Number(roleWeights[role]) : 1.0;
}

/**
 * Combina promedio ponderado global con la peor puntuación entre piezas estructurales.
 * Los accesorios (`isStructural = false`) participan en el promedio con su peso bajo
 * pero NO dominan ni activan el término mínimo estructural.
 */
function blendWeightedAndWorstStructural(items, worstBlend) {
  if (!Array.isArray(items) || items.length === 0) {
    return 0.0;
  }

  let weightedSum = 0.0;
  let totalWeight = 0.0;
  const structuralVals = [];

  for (const item of items) {
    weightedSum += item.value * item.weight;
    totalWeight += item.weight;
    if (item.isStructural) {
      structuralVals.push(item.value);
    }
  }

  const weightedAvg = weightedSum / totalWeight;
  const beta = clamp(worstBlend, 0.0, 1.0);
  if (beta === 0.0 || structuralVals.length === 0) {
    return weightedAvg;
  }

  let worst = structuralVals[0];
  for (let i = 1; i < structuralVals.length; i += 1) {
    if (structuralVals[i] < worst) {
      worst = structuralVals[i];
    }
  }

  return (1.0 - beta) * weightedAvg + beta * worst;
}

function extractColorDimension(garments = [], config) {
  const fe = config.featureExtraction;
  const roleWeights = fe.roleVisualWeights;
  const structuralRoles = new Set(fe.structuralRoles);
  const worstBlend = Number(fe.worstStructuralBlend);
  const cfg = fe.color;

  const validGarments = (garments || []).filter(
    (g) => g && typeof g.mainColor === 'string' && g.mainColor.trim().length > 0
  );

  if (validGarments.length < 2) {
    return {
      evaluable: false,
      value: null,
      evidence: {
        reason: 'Se requieren al menos dos prendas con color principal para evaluar armonía cromática.',
      },
    };
  }

  const neutrals = new Set(cfg.neutralColors);
  const strongAnchorRatio = Number(cfg.strongNeutralAnchorRatio);
  const wheel = cfg.chromaticWheelOrder;
  const wheelIndex = new Map(wheel.map((c, idx) => [c, idx]));
  const wheelLen = wheel.length;

  const lightnessMap = new Map();
  for (const c of cfg.lightnessGroups.dark) lightnessMap.set(c, 0);
  for (const c of cfg.lightnessGroups.mid) lightnessMap.set(c, 1);
  for (const c of cfg.lightnessGroups.light) lightnessMap.set(c, 2);

  const mainColors = validGarments.map((g) => g.mainColor.trim().toLowerCase());
  const allSecondary = [];
  for (const g of validGarments) {
    if (Array.isArray(g.secondaryColors)) {
      for (const c of g.secondaryColors) {
        if (typeof c === 'string' && c.trim().length > 0) {
          allSecondary.push(c.trim().toLowerCase());
        }
      }
    }
  }

  const distinctMain = new Set(mainColors);
  const chromaticMain = Array.from(distinctMain).filter((c) => !neutrals.has(c));

  let totalVisualW = 0.0;
  let neutralVisualW = 0.0;
  for (const g of validGarments) {
    const w = roleWeight(g, roleWeights);
    totalVisualW += w;
    if (neutrals.has(g.mainColor.trim().toLowerCase())) {
      neutralVisualW += w;
    }
  }

  const neutralRatio = totalVisualW > 0 ? neutralVisualW / totalVisualW : 0.0;
  const hasStrongAnchor = neutralRatio >= strongAnchorRatio;
  const hasAnyAnchor = neutralRatio > 0.0;

  // 1. Estructura y carga de paleta
  const nChrom = chromaticMain.length;
  let paletteScore;
  if (nChrom === 0) {
    paletteScore = 0.94;
  } else if (nChrom === 1) {
    paletteScore = hasAnyAnchor ? 0.92 : 0.86;
  } else if (nChrom === 2) {
    paletteScore = hasStrongAnchor ? 0.82 : hasAnyAnchor ? 0.64 : 0.56;
  } else if (nChrom === 3) {
    paletteScore = hasStrongAnchor ? 0.44 : hasAnyAnchor ? 0.30 : 0.22;
  } else {
    paletteScore = hasAnyAnchor ? 0.24 : 0.12;
  }

  // 2. Relación cromática entre pares ponderados por peso visual + peor par estructural
  const pairCfg = cfg.pairScores;
  const pairItems = [];
  for (let i = 0; i < validGarments.length; i += 1) {
    for (let j = i + 1; j < validGarments.length; j += 1) {
      const g1 = validGarments[i];
      const g2 = validGarments[j];
      const c1 = g1.mainColor.trim().toLowerCase();
      const c2 = g2.mainColor.trim().toLowerCase();
      const w = (roleWeight(g1, roleWeights) + roleWeight(g2, roleWeights)) / 2.0;
      const isStructural = structuralRoles.has(g1.outfitRole) && structuralRoles.has(g2.outfitRole);

      let rel;
      if (c1 === c2) {
        rel = pairCfg.sameColor;
      } else if (neutrals.has(c1) && neutrals.has(c2)) {
        rel = pairCfg.neutralToNeutral;
      } else if (neutrals.has(c1) || neutrals.has(c2)) {
        rel = pairCfg.neutralToChromatic;
      } else if (wheelIndex.has(c1) && wheelIndex.has(c2)) {
        const rawDist = Math.abs(wheelIndex.get(c1) - wheelIndex.get(c2));
        const dist = Math.min(rawDist, wheelLen - rawDist);
        if (dist === 1) {
          rel = pairCfg.analogousStep1;
        } else if (dist === 2) {
          rel = hasStrongAnchor ? pairCfg.step2WithNeutralAnchor : pairCfg.step2WithoutAnchor;
        } else {
          rel = hasStrongAnchor
            ? pairCfg.complementaryStep3WithNeutralAnchor
            : pairCfg.complementaryStep3WithoutAnchor;
        }
      } else {
        rel = 0.60;
      }

      pairItems.push({ value: rel, weight: w, isStructural });
    }
  }

  const pairScore = pairItems.length > 0 ? blendWeightedAndWorstStructural(pairItems, worstBlend) : 0.70;

  // 3. Contraste de luminosidad aproximado
  const levels = mainColors.map((c) => (lightnessMap.has(c) ? lightnessMap.get(c) : 1));
  const spread = Math.max(...levels) - Math.min(...levels);
  let contrastScore;
  if (distinctMain.size === 1) {
    contrastScore = 0.85;
  } else if (spread === 2) {
    contrastScore = hasAnyAnchor ? 0.90 : 0.68;
  } else if (spread === 1) {
    contrastScore = 0.82;
  } else {
    contrastScore = nChrom <= 1 ? 0.65 : 0.45;
  }

  // 4. Cohesión de distribución y acentos
  const colorCounts = new Map();
  for (const c of mainColors) {
    colorCounts.set(c, (colorCounts.get(c) || 0) + 1);
  }
  const repeatedColors = Array.from(colorCounts.entries())
    .filter(([, cnt]) => cnt >= 2)
    .map(([c]) => c)
    .sort();

  const secondaryLinks = allSecondary.filter((c) => distinctMain.has(c)).length;
  const unlinkedChromaticSec = new Set(
    allSecondary.filter((c) => !distinctMain.has(c) && !neutrals.has(c))
  ).size;

  let accentScore = 0.72;
  if (repeatedColors.length > 0) accentScore += 0.16;
  if (secondaryLinks > 0) accentScore += 0.10;
  accentScore -= 0.16 * unlinkedChromaticSec;
  accentScore = clamp(accentScore, 0.10, 1.0);

  const sw = cfg.subWeights;
  const rawValue =
    sw.paletteStructure * paletteScore +
    sw.pairRelations * pairScore +
    sw.lightnessContrast * contrastScore +
    sw.accentCohesion * accentScore;

  return {
    evaluable: true,
    value: roundDecimals(clamp(rawValue, 0.0, 1.0), 4),
    evidence: {
      mainColors,
      distinctMainColors: Array.from(distinctMain),
      chromaticCount: nChrom,
      neutralRatio: roundDecimals(neutralRatio, 4),
      hasStrongNeutralAnchor: hasStrongAnchor,
      repeatedColors,
      subScores: {
        paletteStructure: roundDecimals(paletteScore, 4),
        pairRelations: roundDecimals(pairScore, 4),
        lightnessContrast: roundDecimals(contrastScore, 4),
        accentCohesion: roundDecimals(accentScore, 4),
      },
    },
  };
}

function extractStyleDimension(garments = [], request = {}, config) {
  const fe = config.featureExtraction;
  const roleWeights = fe.roleVisualWeights;
  const structuralRoles = new Set(fe.structuralRoles);
  const worstBlend = Number(fe.worstStructuralBlend);
  const cfg = fe.style;
  const affinity = cfg.affinityMatrix;

  const rawDesired = request && typeof request.desiredStyle === 'string' ? request.desiredStyle.trim().toLowerCase() : '';
  const desiredStyle = rawDesired.length > 0 ? rawDesired : null;

  const tagged = (garments || []).filter(
    (g) => g && Array.isArray(g.associatedStyles) && g.associatedStyles.length > 0
  );

  const canEvalInternal = tagged.length >= 2;
  const canEvalDesired =
    desiredStyle !== null &&
    Object.prototype.hasOwnProperty.call(affinity, desiredStyle) &&
    tagged.length >= 1;

  if (!canEvalInternal && !canEvalDesired) {
    return {
      evaluable: false,
      value: null,
      evidence: {
        reason: 'Sin suficientes prendas con estilos asociados ni estilo deseado comparable.',
      },
    };
  }

  // 1. Coherencia interna entre pares de prendas etiquetadas
  let internalScore = null;
  if (canEvalInternal) {
    const pairItems = [];
    for (let i = 0; i < tagged.length; i += 1) {
      for (let j = i + 1; j < tagged.length; j += 1) {
        const g1 = tagged[i];
        const g2 = tagged[j];
        const s1 = g1.associatedStyles.filter((s) => Object.prototype.hasOwnProperty.call(affinity, s));
        const s2 = g2.associatedStyles.filter((s) => Object.prototype.hasOwnProperty.call(affinity, s));
        if (s1.length === 0 || s2.length === 0) continue;

        let bestPair = -Infinity;
        for (const a of s1) {
          for (const b of s2) {
            const score = affinity[a][b];
            if (score > bestPair) bestPair = score;
          }
        }
        const w = (roleWeight(g1, roleWeights) + roleWeight(g2, roleWeights)) / 2.0;
        const isStructural = structuralRoles.has(g1.outfitRole) && structuralRoles.has(g2.outfitRole);
        pairItems.push({ value: bestPair, weight: w, isStructural });
      }
    }
    if (pairItems.length > 0) {
      internalScore = blendWeightedAndWorstStructural(pairItems, worstBlend);
    }
  }

  // 2. Alineación con request.desiredStyle
  let desiredScore = null;
  if (canEvalDesired) {
    const desiredItems = [];
    for (const g of tagged) {
      const validStyles = g.associatedStyles.filter((s) => Object.prototype.hasOwnProperty.call(affinity, s));
      if (validStyles.length === 0) continue;
      let best = -Infinity;
      for (const s of validStyles) {
        if (affinity[s][desiredStyle] > best) best = affinity[s][desiredStyle];
      }
      desiredItems.push({
        value: best,
        weight: roleWeight(g, roleWeights),
        isStructural: structuralRoles.has(g.outfitRole),
      });
    }
    if (desiredItems.length > 0) {
      desiredScore = blendWeightedAndWorstStructural(desiredItems, worstBlend);
    }
  }

  // 3. Coherencia blanda de estampados y materiales (solo si >= 2 prendas aportan datos)
  const solidKw = new Set(cfg.solidPatternKeywords);
  const sportyMats = cfg.sportyMaterials;
  const formalMats = cfg.formalMaterials;

  const patternsPresent = (garments || [])
    .filter((g) => g && typeof g.pattern === 'string' && g.pattern.trim().length > 0)
    .map((g) => normalizeText(g.pattern));
  const materialsPresent = (garments || [])
    .filter((g) => g && typeof g.material === 'string' && g.material.trim().length > 0)
    .map((g) => normalizeText(g.material));

  let textureScore = null;
  if (patternsPresent.length >= 2 || materialsPresent.length >= 2) {
    let tScore = 0.88;
    const distinctBoldPatterns = new Set(patternsPresent.filter((p) => !solidKw.has(p)));
    if (distinctBoldPatterns.size === 2) {
      tScore -= 0.30;
    } else if (distinctBoldPatterns.size >= 3) {
      tScore -= 0.65;
    }

    const hasSportyMat = materialsPresent.some((m) => sportyMats.some((k) => m.includes(k)));
    const hasFormalMat = materialsPresent.some((m) => formalMats.some((k) => m.includes(k)));
    if (hasSportyMat && hasFormalMat) {
      tScore -= 0.50;
    }

    textureScore = clamp(tScore, 0.10, 1.0);
  }

  const swCfg =
    desiredScore !== null ? cfg.subWeights.withDesiredStyle : cfg.subWeights.withoutDesiredStyle;
  const activeParts = [];
  if (internalScore !== null) activeParts.push({ w: swCfg.internal, v: internalScore });
  if (desiredScore !== null) activeParts.push({ w: swCfg.desired, v: desiredScore });
  if (textureScore !== null) activeParts.push({ w: swCfg.texturePattern, v: textureScore });

  if (activeParts.length === 0) {
    return {
      evaluable: false,
      value: null,
      evidence: { reason: 'No se pudieron calcular subcomponentes de estilo válidos.' },
    };
  }

  const totalW = activeParts.reduce((acc, p) => acc + p.w, 0.0);
  const rawValue = activeParts.reduce((acc, p) => acc + p.w * p.v, 0.0) / totalW;

  const presentStyles = Array.from(
    new Set(
      tagged.flatMap((g) =>
        g.associatedStyles.filter((s) => Object.prototype.hasOwnProperty.call(affinity, s))
      )
    )
  );

  return {
    evaluable: true,
    value: roundDecimals(clamp(rawValue, 0.0, 1.0), 4),
    evidence: {
      desiredStyle,
      presentStyles,
      taggedGarmentsCount: tagged.length,
      subScores: {
        internalCoherence: internalScore !== null ? roundDecimals(internalScore, 4) : null,
        desiredStyleAlignment: desiredScore !== null ? roundDecimals(desiredScore, 4) : null,
        texturePattern: textureScore !== null ? roundDecimals(textureScore, 4) : null,
      },
    },
  };
}

function extractOccasionDimension(garments = [], request = {}, config) {
  const fe = config.featureExtraction;
  const roleWeights = fe.roleVisualWeights;
  const structuralRoles = new Set(fe.structuralRoles);
  const worstBlend = Number(fe.worstStructuralBlend);
  const cfg = fe.occasion;
  const matrix = cfg.styleOccasionMatrix;
  const broadOccasions = new Set(cfg.broadOccasions);

  const rawOcc = request && typeof request.occasion === 'string' ? request.occasion.trim().toLowerCase() : '';
  if (rawOcc.length === 0) {
    return {
      evaluable: false,
      value: null,
      evidence: { reason: 'La solicitud no incluye una ocasión válida.' },
    };
  }

  const coreRoles = new Set(['upper_body', 'lower_body', 'full_body', 'footwear']);
  const taggedCore = (garments || []).filter(
    (g) =>
      g &&
      coreRoles.has(g.outfitRole) &&
      Array.isArray(g.associatedStyles) &&
      g.associatedStyles.some((s) => Object.prototype.hasOwnProperty.call(matrix, s))
  );
  const allTagged = (garments || []).filter(
    (g) =>
      g &&
      Array.isArray(g.associatedStyles) &&
      g.associatedStyles.some((s) => Object.prototype.hasOwnProperty.call(matrix, s))
  );

  if (taggedCore.length === 0 && broadOccasions.has(rawOcc)) {
    return {
      evaluable: false,
      value: null,
      evidence: {
        reason: 'Sin estilos declarados en prendas para discriminar una ocasión amplia.',
      },
    };
  }

  // 1. Adecuación de estilos de las prendas a la ocasión
  let styleOccScore = null;
  if (allTagged.length > 0) {
    const occItems = [];
    for (const g of allTagged) {
      const scores = g.associatedStyles
        .filter(
          (s) =>
            Object.prototype.hasOwnProperty.call(matrix, s) &&
            Object.prototype.hasOwnProperty.call(matrix[s], rawOcc)
        )
        .map((s) => matrix[s][rawOcc]);

      if (scores.length === 0) continue;
      const maxS = Math.max(...scores);
      const avgS = scores.reduce((a, b) => a + b, 0.0) / scores.length;
      const gScore = 0.7 * maxS + 0.3 * avgS;
      occItems.push({
        value: gScore,
        weight: roleWeight(g, roleWeights),
        isStructural: structuralRoles.has(g.outfitRole),
      });
    }
    if (occItems.length > 0) {
      styleOccScore = blendWeightedAndWorstStructural(occItems, worstBlend);
    }
  }

  // 2. Señales suaves de categoría / estructura (nunca eliminatorias)
  const rolesPresent = new Set((garments || []).map((g) => g && g.outfitRole));
  const catsPresent = new Set((garments || []).filter((g) => g && g.categoryCode).map((g) => g.categoryCode));
  const weather = request && request.weather && typeof request.weather === 'object' ? request.weather : {};
  const temp = typeof weather.temperature === 'number' ? weather.temperature : null;
  const isHot = weather.condition === 'hot' || (temp !== null && temp >= 26);

  let catSignal = null;
  if (rawOcc === 'sports') {
    if (rolesPresent.has('full_body')) {
      catSignal = 0.25;
    } else if (rolesPresent.has('outerwear') && !isHot) {
      catSignal = 0.65;
    }
  } else if (rawOcc === 'formal_events') {
    if (rolesPresent.has('outerwear') && !isHot) {
      catSignal = 0.90;
    } else if (catsPresent.has('skirts_shorts')) {
      const formalSet = new Set(['elegant', 'classic', 'romantic']);
      const hasFormalStyle = allTagged.some((g) => g.associatedStyles.some((s) => formalSet.has(s)));
      catSignal = hasFormalStyle ? 0.75 : 0.40;
    }
  } else if (rawOcc === 'work_study') {
    if (rolesPresent.has('outerwear') && !isHot) {
      catSignal = 0.88;
    }
  }

  if (styleOccScore === null && catSignal === null) {
    return {
      evaluable: false,
      value: null,
      evidence: {
        reason: 'Sin atributos suficientes de estilo o categoría diferenciadora para la ocasión.',
      },
    };
  }

  const adjW = Number(cfg.categoryAdjustmentWeight);
  let rawValue;
  if (styleOccScore !== null && catSignal !== null) {
    rawValue = (1.0 - adjW) * styleOccScore + adjW * catSignal;
  } else if (styleOccScore !== null) {
    rawValue = styleOccScore;
  } else {
    rawValue = catSignal;
  }

  return {
    evaluable: true,
    value: roundDecimals(clamp(rawValue, 0.0, 1.0), 4),
    evidence: {
      occasion: rawOcc,
      taggedGarmentsCount: allTagged.length,
      subScores: {
        styleOccasion: styleOccScore !== null ? roundDecimals(styleOccScore, 4) : null,
        categorySignal: catSignal !== null ? roundDecimals(catSignal, 4) : null,
      },
    },
  };
}

function resolveWeatherBand(weather, cfg) {
  if (!weather || typeof weather !== 'object') return null;
  const temp = weather.temperature;
  const hasTemp = typeof temp === 'number' && !Number.isNaN(temp) && Number.isFinite(temp);
  const cond = weather.condition;
  const hasCond = typeof cond === 'string' && cond.trim().length > 0;
  if (!hasTemp && !hasCond) return null;

  const condNorm = hasCond ? cond.trim().toLowerCase() : null;
  const bands = cfg.temperatureBands;

  if ((hasTemp && temp <= bands.coldMax) || condNorm === 'cold') return 'cold';
  if ((hasTemp && temp >= bands.hotMin) || condNorm === 'hot') return 'hot';
  if ((hasTemp && temp <= bands.coolMax) || condNorm === 'rainy' || condNorm === 'windy') {
    return 'cool_rain_wind';
  }
  return 'mild';
}

function extractWeatherDimension(garments = [], request = {}, config) {
  const fe = config.featureExtraction;
  const roleWeights = fe.roleVisualWeights;
  const structuralRoles = new Set(fe.structuralRoles);
  const worstBlend = Number(fe.worstStructuralBlend);
  const cfg = fe.weather;

  const weather = request ? request.weather : null;
  if (!weather || typeof weather !== 'object') {
    return {
      evaluable: false,
      value: null,
      evidence: { reason: 'No se proporcionó información meteorológica en la solicitud.' },
    };
  }

  const band = resolveWeatherBand(weather, cfg);
  if (band === null) {
    return {
      evaluable: false,
      value: null,
      evidence: { reason: 'Sin temperatura ni condición climática declarada.' },
    };
  }

  const seasonAff = cfg.seasonAffinitiesByBand[band];
  const garmentsWithSeasons = (garments || []).filter(
    (g) =>
      g &&
      Array.isArray(g.seasons) &&
      g.seasons.some((s) => Object.prototype.hasOwnProperty.call(seasonAff, s))
  );

  // 1. Compatibilidad de temporadas (sin penalizar prendas con seasons vacío)
  let seasonsScore = null;
  if (garmentsWithSeasons.length > 0) {
    const seasonItems = [];
    for (const g of garmentsWithSeasons) {
      const affs = g.seasons
        .filter((s) => Object.prototype.hasOwnProperty.call(seasonAff, s))
        .map((s) => seasonAff[s]);
      seasonItems.push({
        value: Math.max(...affs),
        weight: roleWeight(g, roleWeights),
        isStructural: structuralRoles.has(g.outfitRole),
      });
    }
    if (seasonItems.length > 0) {
      seasonsScore = blendWeightedAndWorstStructural(seasonItems, worstBlend);
    }
  }

  // 2. Adecuación de capas (outerwear / skirts_shorts)
  const hasOuterwear = (garments || []).some((g) => g && g.outfitRole === 'outerwear');
  const hasShortsSkirt = (garments || []).some((g) => g && g.categoryCode === 'skirts_shorts');
  const cond = typeof weather.condition === 'string' ? weather.condition.trim().toLowerCase() : '';

  let layersScore;
  if (band === 'cold') {
    layersScore = hasOuterwear ? 0.95 : 0.30;
    if (hasShortsSkirt) {
      layersScore = Math.max(0.10, layersScore - 0.25);
    }
  } else if (band === 'hot') {
    layersScore = hasOuterwear ? 0.20 : 0.95;
  } else if (band === 'cool_rain_wind') {
    if (cond === 'rainy' || cond === 'windy') {
      layersScore = hasOuterwear ? 0.95 : 0.40;
    } else {
      layersScore = hasOuterwear ? 0.90 : 0.68;
    }
  } else {
    layersScore = hasOuterwear ? 0.78 : 0.85;
  }

  // 3. Aislamiento léxico estimado por material (opcional; nunca penaliza prendas sin material)
  const kwCfg = cfg.materialInsulationKeywords;
  const matItems = [];
  for (const g of garments || []) {
    const mat = normalizeText(g && g.material);
    if (!mat) continue;
    const isWarm = kwCfg.warm.some((k) => mat.includes(k));
    const isLight = kwCfg.light.some((k) => mat.includes(k));
    const isMed = kwCfg.medium.some((k) => mat.includes(k));
    if (!isWarm && !isLight && !isMed) continue;

    let mv;
    if (band === 'cold') {
      mv = isWarm ? 0.95 : isMed ? 0.65 : 0.20;
    } else if (band === 'hot') {
      mv = isLight ? 0.95 : isMed ? 0.68 : 0.15;
    } else if (band === 'cool_rain_wind') {
      mv = isWarm || isMed ? 0.92 : 0.45;
    } else {
      mv = isMed || isLight ? 0.90 : 0.35;
    }

    matItems.push({
      value: mv,
      weight: roleWeight(g, roleWeights),
      isStructural: structuralRoles.has(g.outfitRole),
    });
  }

  const materialScore = matItems.length > 0 ? blendWeightedAndWorstStructural(matItems, worstBlend) : null;

  if (band === 'mild' && seasonsScore === null && materialScore === null) {
    return {
      evaluable: false,
      value: null,
      evidence: {
        reason: 'Clima templado sin etiquetas de temporada ni material para discriminar.',
      },
    };
  }

  const sw = cfg.subWeights;
  const activeParts = [{ w: sw.layers, v: layersScore }];
  if (seasonsScore !== null) activeParts.push({ w: sw.seasons, v: seasonsScore });
  if (materialScore !== null) activeParts.push({ w: sw.materialInsulation, v: materialScore });

  const totalW = activeParts.reduce((acc, p) => acc + p.w, 0.0);
  const rawValue = activeParts.reduce((acc, p) => acc + p.w * p.v, 0.0) / totalW;

  return {
    evaluable: true,
    value: roundDecimals(clamp(rawValue, 0.0, 1.0), 4),
    evidence: {
      weatherBand: band,
      temperature: typeof weather.temperature === 'number' ? weather.temperature : null,
      condition: cond || null,
      hasOuterwear,
      garmentsWithSeasons: garmentsWithSeasons.length,
      subScores: {
        seasons: seasonsScore !== null ? roundDecimals(seasonsScore, 4) : null,
        layers: roundDecimals(layersScore, 4),
        materialInsulation: materialScore !== null ? roundDecimals(materialScore, 4) : null,
      },
    },
  };
}

function extractPreferencesDimension(garments = [], request = {}, profile = null, config) {
  const fe = config.featureExtraction;
  const roleWeights = fe.roleVisualWeights;
  const styleAffinity = fe.style.affinityMatrix;
  const cfg = fe.preferences;

  const prof = profile && typeof profile === 'object' ? profile : {};
  const declared =
    prof.declaredPreferences && typeof prof.declaredPreferences === 'object'
      ? prof.declaredPreferences
      : {};
  const reqPrefs =
    request && request.additionalPreferences && typeof request.additionalPreferences === 'object'
      ? request.additionalPreferences
      : {};

  const mainStyle =
    typeof prof.mainStyle === 'string' && Object.prototype.hasOwnProperty.call(styleAffinity, prof.mainStyle)
      ? prof.mainStyle
      : null;

  const secondaryStyles = Array.isArray(prof.secondaryStyles)
    ? prof.secondaryStyles.filter((s) => Object.prototype.hasOwnProperty.call(styleAffinity, s))
    : [];

  const preferredColors = new Set(
    [
      ...(Array.isArray(declared.preferredColors) ? declared.preferredColors : []),
      ...(Array.isArray(reqPrefs.preferredColors) ? reqPrefs.preferredColors : []),
    ]
      .filter((c) => typeof c === 'string' && c.trim().length > 0)
      .map((c) => c.trim().toLowerCase())
  );

  const avoidedColors = new Set(
    (Array.isArray(declared.avoidedColors) ? declared.avoidedColors : [])
      .filter((c) => typeof c === 'string' && c.trim().length > 0)
      .map((c) => c.trim().toLowerCase())
  );

  const avoidedStyles = new Set(
    (Array.isArray(declared.avoidedStyles) ? declared.avoidedStyles : []).filter((s) =>
      Object.prototype.hasOwnProperty.call(styleAffinity, s)
    )
  );

  const desiredFeelings = (Array.isArray(declared.desiredFeelings) ? declared.desiredFeelings : []).filter(
    (f) => Object.prototype.hasOwnProperty.call(cfg.desiredFeelingsToStyles, f)
  );

  const comfortLevel =
    declared.comfortLevel === 'high' || declared.comfortLevel === 'medium' || declared.comfortLevel === 'low'
      ? declared.comfortLevel
      : null;

  const taggedGarments = [];
  for (const g of garments || []) {
    if (!g || !Array.isArray(g.associatedStyles)) continue;
    const valid = g.associatedStyles.filter((s) => Object.prototype.hasOwnProperty.call(styleAffinity, s));
    if (valid.length > 0) {
      taggedGarments.push({ garment: g, styles: valid });
    }
  }

  const garmentMainColors = (garments || [])
    .filter((g) => g && typeof g.mainColor === 'string' && g.mainColor.trim().length > 0)
    .map((g) => g.mainColor.trim().toLowerCase());

  const garmentAllColors = new Set(garmentMainColors);
  for (const g of garments || []) {
    if (g && Array.isArray(g.secondaryColors)) {
      for (const c of g.secondaryColors) {
        if (typeof c === 'string' && c.trim().length > 0) {
          garmentAllColors.add(c.trim().toLowerCase());
        }
      }
    }
  }

  const components = [];

  if ((mainStyle !== null || secondaryStyles.length > 0 || avoidedStyles.size > 0) && taggedGarments.length > 0) {
    const profileTargets = [...(mainStyle ? [mainStyle] : []), ...secondaryStyles];
    let wSum = 0.0;
    let wTot = 0.0;

    for (const { garment, styles } of taggedGarments) {
      const w = roleWeight(garment, roleWeights);
      let best;
      if (profileTargets.length > 0) {
        best = -Infinity;
        for (const s of styles) {
          for (const t of profileTargets) {
            if (styleAffinity[s][t] > best) best = styleAffinity[s][t];
          }
        }
      } else {
        best = 0.75;
      }

      if (styles.some((s) => avoidedStyles.has(s))) {
        best = Math.max(0.05, best - 0.50);
      }

      wSum += w * best;
      wTot += w;
    }

    if (wTot > 0) {
      components.push({ name: 'profileStyles', weight: 0.40, value: clamp(wSum / wTot, 0.0, 1.0) });
    }
  }

  if ((preferredColors.size > 0 || avoidedColors.size > 0) && garmentMainColors.length > 0) {
    const favMatches = garmentMainColors.filter((c) => preferredColors.has(c)).length;
    const favRatio = favMatches / garmentMainColors.length;
    const avoidMatches = garmentMainColors.filter((c) => avoidedColors.has(c)).length;
    const avoidRatio = avoidMatches / garmentMainColors.length;

    let colorPrefScore;
    if (preferredColors.size > 0 && avoidedColors.size > 0) {
      colorPrefScore = 0.55 + 0.45 * favRatio - 0.65 * avoidRatio;
    } else if (preferredColors.size > 0) {
      const hasSecMatch = Array.from(garmentAllColors).some((c) => preferredColors.has(c));
      const secBonus = hasSecMatch && favMatches === 0 ? 0.10 : 0.0;
      colorPrefScore = 0.48 + 0.52 * favRatio + secBonus;
    } else {
      colorPrefScore = 0.90 - 0.80 * avoidRatio;
    }

    components.push({ name: 'profileColors', weight: 0.35, value: clamp(colorPrefScore, 0.05, 1.0) });
  }

  if (desiredFeelings.length > 0 && taggedGarments.length > 0) {
    const feelingTargets = Array.from(
      new Set(
        desiredFeelings.flatMap((f) =>
          cfg.desiredFeelingsToStyles[f].filter((st) =>
            Object.prototype.hasOwnProperty.call(styleAffinity, st)
          )
        )
      )
    );
    if (feelingTargets.length > 0) {
      const vals = taggedGarments.map(({ styles }) => {
        let best = -Infinity;
        for (const s of styles) {
          for (const t of feelingTargets) {
            if (styleAffinity[s][t] > best) best = styleAffinity[s][t];
          }
        }
        return best;
      });
      const avg = vals.reduce((a, b) => a + b, 0.0) / vals.length;
      components.push({ name: 'desiredFeelings', weight: 0.15, value: avg });
    }
  }

  if (comfortLevel !== null && taggedGarments.length > 0) {
    const highComfortSet = new Set(cfg.comfortHighStyles);
    const rigidSet = new Set(cfg.comfortRigidStyles);

    if (comfortLevel === 'high') {
      const comfortVals = taggedGarments.map(({ styles }) => {
        if (styles.some((s) => highComfortSet.has(s))) return 0.92;
        if (styles.every((s) => rigidSet.has(s))) return 0.40;
        return 0.68;
      });
      const avg = comfortVals.reduce((a, b) => a + b, 0.0) / comfortVals.length;
      components.push({ name: 'comfortLevel', weight: 0.10, value: avg });
    } else if (comfortLevel === 'medium') {
      components.push({ name: 'comfortLevel', weight: 0.10, value: 0.78 });
    } else {
      components.push({ name: 'comfortLevel', weight: 0.10, value: 0.80 });
    }
  }

  if (components.length === 0) {
    return {
      evaluable: false,
      value: null,
      evidence: {
        reason: 'Sin preferencias personales estructuradas comparables con el outfit.',
      },
    };
  }

  const totalW = components.reduce((acc, c) => acc + c.weight, 0.0);
  const rawValue = components.reduce((acc, c) => acc + c.weight * c.value, 0.0) / totalW;

  const activeComponents = {};
  for (const c of components) {
    activeComponents[c.name] = roundDecimals(c.value, 4);
  }

  return {
    evaluable: true,
    value: roundDecimals(clamp(rawValue, 0.0, 1.0), 4),
    evidence: {
      activeComponents,
      usedMainStyle: mainStyle,
      usedPreferredColors: Array.from(preferredColors).sort(),
      usedAvoidedColors: Array.from(avoidedColors).sort(),
      usedAvoidedStyles: Array.from(avoidedStyles).sort(),
      matchedPreferredColors: Array.from(new Set(garmentMainColors.filter((c) => preferredColors.has(c)))).sort(),
      matchedAvoidedColors: Array.from(new Set(garmentMainColors.filter((c) => avoidedColors.has(c)))).sort(),
    },
  };
}

function extractAllDimensions(garments, request, profile, config) {
  return {
    color: extractColorDimension(garments, config),
    style: extractStyleDimension(garments, request, config),
    occasion: extractOccasionDimension(garments, request, config),
    weather: extractWeatherDimension(garments, request, config),
    preferences: extractPreferencesDimension(garments, request, profile, config),
  };
}

module.exports = {
  blendWeightedAndWorstStructural,
  extractColorDimension,
  extractStyleDimension,
  extractOccasionDimension,
  extractWeatherDimension,
  extractPreferencesDimension,
  extractAllDimensions,
};
