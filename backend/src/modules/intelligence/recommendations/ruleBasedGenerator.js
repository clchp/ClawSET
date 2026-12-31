'use strict';

/**
 * Generador determinista de outfits basado en reglas controladas (M5/recommendations — Etapa 7).
 * - Sin lógica difusa ni puntuaciones artificiales (`compatibilityScore = null`, `explanation = null`).
 * - Sin aleatoriedad: resultados 100% reproducibles.
 * - Acotación combinatoria por rol para escalar con armarios grandes.
 */

const {
  ROLE_DISPLAY_ORDER,
  ROLE_MAX_COUNT,
  validateOutfitElementsStructure,
  diagnoseInsufficientWardrobe,
} = require('../rules/outfitStructure');

const MAX_OUTFITS_RETURNED = 3;
const MAX_CORE_CANDIDATES_PER_ROLE = 8;
const MAX_OPTIONAL_CANDIDATES_PER_ROLE = 4;

const STYLE_LABELS_ES = Object.freeze({
  casual: 'Casual',
  minimalist: 'Minimalista',
  classic: 'Clásico',
  elegant: 'Elegante',
  romantic: 'Romántico',
  streetwear: 'Urbano',
  sporty: 'Deportivo',
  bohemian: 'Bohemio',
  edgy: 'Alternativo',
  preppy: 'Preppy',
});

const OCCASION_LABELS_ES = Object.freeze({
  daily: 'uso diario',
  work_study: 'trabajo o estudios',
  formal_events: 'evento formal',
  parties: 'fiesta o salida nocturna',
  dates: 'cita especial',
  sports: 'actividad deportiva',
  travel: 'viaje',
});

function getTargetSeasonsForWeather(weather = {}) {
  const condition = weather?.condition || null;
  const temp = typeof weather?.temperature === 'number' ? weather.temperature : null;

  if (condition === 'cold' || condition === 'rainy' || (temp !== null && temp <= 16)) {
    return new Set(['winter', 'autumn', 'all_season']);
  }
  if (condition === 'hot' || (temp !== null && temp >= 26)) {
    return new Set(['summer', 'spring', 'all_season']);
  }
  if (condition === 'windy') {
    return new Set(['autumn', 'spring', 'winter', 'all_season']);
  }
  if (condition === 'sunny' || condition === 'cloudy' || condition === 'mild' || temp !== null) {
    return new Set(['spring', 'autumn', 'summer', 'all_season']);
  }
  return new Set(['all_season']);
}

function shouldPreferOuterwear(request = {}) {
  const condition = request.weather?.condition || null;
  const temp = typeof request.weather?.temperature === 'number' ? request.weather.temperature : null;

  if (condition === 'cold' || condition === 'rainy' || condition === 'windy') {
    return true;
  }
  if (temp !== null && temp <= 18) {
    return true;
  }
  if (request.occasion === 'formal_events' && (temp === null || temp < 26)) {
    return true;
  }
  return false;
}

function shouldAvoidOptionalOuterwear(request = {}) {
  const condition = request.weather?.condition || null;
  const temp = typeof request.weather?.temperature === 'number' ? request.weather.temperature : null;
  return condition === 'hot' || (temp !== null && temp >= 27);
}

/**
 * Calcula una prioridad interna determinista para ordenar candidatas por rol.
 * NO es una puntuación de compatibilidad difusa ni se expone al usuario.
 */
function computeGarmentPriorityRank(garment, { request, profile, targetSeasons, includedIdSet }) {
  let rank = 0;

  // Prenda obligatoria siempre primero
  if (includedIdSet.has(String(garment.id))) {
    rank += 1000;
  }

  const garmentStyles = Array.isArray(garment.associatedStyles) ? garment.associatedStyles : [];
  const garmentSeasons = Array.isArray(garment.seasons) ? garment.seasons : [];
  const garmentColors = [
    garment.mainColor,
    ...(Array.isArray(garment.secondaryColors) ? garment.secondaryColors : []),
  ];

  // Estilo deseado de la solicitud o del perfil
  const desiredStyle = request.desiredStyle || null;
  if (desiredStyle && garmentStyles.includes(desiredStyle)) {
    rank += 30;
  } else if (profile?.mainStyle && garmentStyles.includes(profile.mainStyle)) {
    rank += 18;
  } else if (
    Array.isArray(profile?.secondaryStyles) &&
    profile.secondaryStyles.some((s) => garmentStyles.includes(s))
  ) {
    rank += 10;
  }

  // Preferencias de color de la solicitud y del perfil
  const reqPreferredColors = request.additionalPreferences?.preferredColors || [];
  if (reqPreferredColors.includes(garment.mainColor)) {
    rank += 20;
  } else if (reqPreferredColors.some((c) => garmentColors.includes(c))) {
    rank += 8;
  }

  const profilePreferredColors = profile?.declaredPreferences?.preferredColors || [];
  if (profilePreferredColors.includes(garment.mainColor)) {
    rank += 10;
  }

  // Colores evitados del perfil: preferencia blanda de desempate (nunca excluye ni provoca 422)
  const profileAvoidedColors = profile?.declaredPreferences?.avoidedColors || [];
  if (profileAvoidedColors.includes(garment.mainColor)) {
    rank -= 12;
  }

  // Estilos evitados del perfil: preferencia blanda de desempate
  const profileAvoidedStyles = profile?.declaredPreferences?.avoidedStyles || [];
  if (profileAvoidedStyles.some((s) => garmentStyles.includes(s))) {
    rank -= 8;
  }

  // Temporada y clima
  if (garmentSeasons.some((s) => targetSeasons.has(s))) {
    rank += 12;
  }

  return rank;
}

function compareGarmentsDeterministically(a, b, rankMap) {
  const diff = (rankMap.get(String(b.id)) || 0) - (rankMap.get(String(a.id)) || 0);
  if (diff !== 0) return diff;
  return Number(a.id) - Number(b.id);
}

function selectRolePool(role, byRole, includedByRole, rankMap, maxCount) {
  const mandatory = includedByRole[role] || [];
  if (role !== 'accessory' && mandatory.length > 0) {
    // Para roles de cardinalidad 1, la prenda obligatoria fija exactamente el pool
    return [mandatory[0]];
  }

  const sorted = [...(byRole[role] || [])].sort((a, b) =>
    compareGarmentsDeterministically(a, b, rankMap)
  );
  return sorted.slice(0, maxCount);
}

function buildOrderedElements(garments) {
  const sorted = [...garments].sort((a, b) => {
    const orderDiff = (ROLE_DISPLAY_ORDER[a.outfitRole] || 99) - (ROLE_DISPLAY_ORDER[b.outfitRole] || 99);
    if (orderDiff !== 0) return orderDiff;
    return Number(a.id) - Number(b.id);
  });

  return sorted.map((g, idx) => ({
    garmentId: String(g.id),
    role: g.outfitRole,
    position: idx + 1,
    garment: g,
  }));
}

function buildEditorialName({ request, profile, index, template }) {
  const styleCode = request.desiredStyle || profile?.mainStyle || null;
  const styleLabel = styleCode && STYLE_LABELS_ES[styleCode] ? STYLE_LABELS_ES[styleCode] : null;
  const occasionLabel = OCCASION_LABELS_ES[request.occasion] || 'tu ocasión';
  const basePrefix = template === 'full_piece' ? 'Look completo' : 'Combinación';

  const rawName = styleLabel
    ? `${basePrefix} ${styleLabel} para ${occasionLabel} — Opción ${index + 1}`
    : `${basePrefix} para ${occasionLabel} — Opción ${index + 1}`;

  return rawName.slice(0, 150);
}

/**
 * Genera hasta 3 outfits estructuralmente válidos y diversificados mediante reglas deterministas.
 */
function generateControlledOutfits({
  byRole,
  includedByRole,
  allowedTemplates,
  excludedByFiltersCount,
  request = {},
  profile = null,
}) {
  const targetSeasons = getTargetSeasonsForWeather(request.weather);
  const includedIdSet = new Set(
    Object.values(includedByRole)
      .flat()
      .map((g) => String(g.id))
  );

  // Calcular prioridad interna de cada prenda elegible
  const rankMap = new Map();
  for (const garments of Object.values(byRole)) {
    for (const g of garments) {
      rankMap.set(
        String(g.id),
        computeGarmentPriorityRank(g, { request, profile, targetSeasons, includedIdSet })
      );
    }
  }

  const upperPool = selectRolePool('upper_body', byRole, includedByRole, rankMap, MAX_CORE_CANDIDATES_PER_ROLE);
  const lowerPool = selectRolePool('lower_body', byRole, includedByRole, rankMap, MAX_CORE_CANDIDATES_PER_ROLE);
  const fullPool = selectRolePool('full_body', byRole, includedByRole, rankMap, MAX_CORE_CANDIDATES_PER_ROLE);
  const footwearPool = selectRolePool('footwear', byRole, includedByRole, rankMap, MAX_CORE_CANDIDATES_PER_ROLE);
  const outerwearPool = selectRolePool('outerwear', byRole, includedByRole, rankMap, MAX_OPTIONAL_CANDIDATES_PER_ROLE);
  const accessoryPool = selectRolePool('accessory', byRole, includedByRole, rankMap, MAX_OPTIONAL_CANDIDATES_PER_ROLE);

  const candidates = [];

  // Plantilla A: 1 upper_body + 1 lower_body + 1 footwear
  if (
    allowedTemplates.includes('two_piece') &&
    upperPool.length > 0 &&
    lowerPool.length > 0 &&
    footwearPool.length > 0
  ) {
    for (const top of upperPool) {
      for (const bottom of lowerPool) {
        for (const shoe of footwearPool) {
          const core = [top, bottom, shoe];
          const baseRank =
            (rankMap.get(String(top.id)) || 0) +
            (rankMap.get(String(bottom.id)) || 0) +
            (rankMap.get(String(shoe.id)) || 0);
          candidates.push({
            template: 'two_piece',
            core,
            coreKey: `${top.id}-${bottom.id}-${shoe.id}`,
            baseRank,
          });
        }
      }
    }
  }

  // Plantilla B: 1 full_body + 1 footwear
  if (
    allowedTemplates.includes('full_piece') &&
    fullPool.length > 0 &&
    footwearPool.length > 0
  ) {
    for (const full of fullPool) {
      for (const shoe of footwearPool) {
        const core = [full, shoe];
        // Normalizar prioridad equivalente a 3 piezas para no desfavorecer vestidos frente a 2 piezas
        const baseRank = Math.round(
          ((rankMap.get(String(full.id)) || 0) * 2 + (rankMap.get(String(shoe.id)) || 0))
        );
        candidates.push({
          template: 'full_piece',
          core,
          coreKey: `${full.id}-${shoe.id}`,
          baseRank,
        });
      }
    }
  }

  if (candidates.length === 0) {
    const missingDetails = diagnoseInsufficientWardrobe({
      byRole,
      allowedTemplates,
      excludedByFiltersCount,
    });
    return {
      ok: false,
      errorCode: 'INSUFFICIENT_WARDROBE',
      message:
        'Tu armario disponible no cuenta con las prendas mínimas necesarias para generar un outfit válido con los filtros actuales.',
      details: missingDetails,
    };
  }

  // Orden determinista por prioridad interna y clave estable
  candidates.sort((a, b) => {
    if (b.baseRank !== a.baseRank) return b.baseRank - a.baseRank;
    return a.coreKey.localeCompare(b.coreKey);
  });

  // Selección diversificada (hasta 3 outfits distintos)
  const selectedBases = [];
  const usedKeys = new Set();
  const usedCoreGarmentCounts = new Map();

  // Estrategia codiciosa determinista: penalizar levemente prendas base ya usadas en opciones previas
  const remaining = [...candidates];
  while (selectedBases.length < MAX_OUTFITS_RETURNED && remaining.length > 0) {
    let bestIdx = 0;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      if (usedKeys.has(cand.coreKey)) continue;

      let overlapPenalty = 0;
      for (const g of cand.core) {
        // No penalizar una prenda obligatoria (siempre debe estar en todos)
        if (!includedIdSet.has(String(g.id))) {
          overlapPenalty += (usedCoreGarmentCounts.get(String(g.id)) || 0) * 25;
        }
      }

      const adjusted = cand.baseRank - overlapPenalty;
      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    const chosen = remaining.splice(bestIdx, 1)[0];
    if (!chosen || usedKeys.has(chosen.coreKey)) break;

    usedKeys.add(chosen.coreKey);
    selectedBases.push(chosen);
    for (const g of chosen.core) {
      const id = String(g.id);
      usedCoreGarmentCounts.set(id, (usedCoreGarmentCounts.get(id) || 0) + 1);
    }
  }

  // Incorporar capas opcionales (outerwear <= 1, accessory <= 2) de forma determinista
  const mandatoryOuterwear = includedByRole.outerwear || [];
  const mandatoryAccessories = (includedByRole.accessory || []).slice(0, ROLE_MAX_COUNT.accessory);
  const preferOuterwear = shouldPreferOuterwear(request);
  const avoidOptionalOuterwear = shouldAvoidOptionalOuterwear(request);

  const finalOutfits = [];

  for (let i = 0; i < selectedBases.length; i += 1) {
    const base = selectedBases[i];
    const picked = [...base.core];
    const pickedIds = new Set(picked.map((g) => String(g.id)));

    // Outerwear: obligatorio si fue incluido, u opcional si clima/ocasión lo sugieren
    if (mandatoryOuterwear.length > 0) {
      const ow = mandatoryOuterwear[0];
      if (!pickedIds.has(String(ow.id))) {
        picked.push(ow);
        pickedIds.add(String(ow.id));
      }
    } else if (preferOuterwear && !avoidOptionalOuterwear && outerwearPool.length > 0) {
      const ow = outerwearPool[i % outerwearPool.length];
      if (!pickedIds.has(String(ow.id))) {
        picked.push(ow);
        pickedIds.add(String(ow.id));
      }
    }

    // Accessories: obligatorios primero (máx. 2), luego hasta 1 accesorio opcional complementario
    let accessoryCount = 0;
    for (const acc of mandatoryAccessories) {
      if (!pickedIds.has(String(acc.id)) && accessoryCount < ROLE_MAX_COUNT.accessory) {
        picked.push(acc);
        pickedIds.add(String(acc.id));
        accessoryCount += 1;
      }
    }

    if (accessoryCount === 0 && accessoryPool.length > 0) {
      const optAcc = accessoryPool[i % accessoryPool.length];
      if (!pickedIds.has(String(optAcc.id))) {
        picked.push(optAcc);
        pickedIds.add(String(optAcc.id));
        accessoryCount += 1;
      }
    }

    const elements = buildOrderedElements(picked);
    const validation = validateOutfitElementsStructure(elements);
    if (!validation.valid) {
      continue;
    }

    finalOutfits.push({
      name: buildEditorialName({
        request,
        profile,
        index: finalOutfits.length,
        template: base.template,
      }),
      compatibilityScore: null,
      explanation: null,
      elements: elements.map((el) => ({
        garmentId: el.garmentId,
        role: el.role,
        position: el.position,
      })),
    });
  }

  if (finalOutfits.length === 0) {
    return {
      ok: false,
      errorCode: 'INSUFFICIENT_WARDROBE',
      message: 'No fue posible construir una combinación estructuralmente válida.',
      details: diagnoseInsufficientWardrobe({
        byRole,
        allowedTemplates,
        excludedByFiltersCount,
      }),
    };
  }

  return {
    ok: true,
    outfits: finalOutfits,
  };
}

module.exports = {
  MAX_OUTFITS_RETURNED,
  MAX_CORE_CANDIDATES_PER_ROLE,
  MAX_OPTIONAL_CANDIDATES_PER_ROLE,
  generateControlledOutfits,
};
