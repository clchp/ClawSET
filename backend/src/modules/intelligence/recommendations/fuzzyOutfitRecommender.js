'use strict';

/**
 * Recomendador de outfits completos con motor difuso Mamdani v1.1 (M5/recommendations — Etapa 8B.3).
 *
 * Orden obligatorio garantizado:
 * 1. Las restricciones obligatorias (M5/rules) ya se aplicaron antes de invocar este módulo.
 * 2. Pre-selección determinista acotada por rol (límites centralizados).
 * 3. Generación de combinaciones estructuralmente válidas completas (incluyendo variantes
 *    acotadas de `outerwear` y `accessory`, validando `validateOutfitElementsStructure`).
 * 4. Evaluación completa mediante `fuzzyEngine.evaluateOutfit` (v1.1, `algebraic_sum`).
 * 5. Ordenamiento determinista por `compatibilityScore` DESC + selección diversificada
 *    (hasta 3 opciones sin duplicados, sin descartar opciones válidas por puntaje bajo).
 * 6. Generación de explicaciones en español basadas exclusivamente en criterios evaluados.
 */

const {
  ROLE_DISPLAY_ORDER,
  ROLE_MAX_COUNT,
  validateOutfitElementsStructure,
  diagnoseInsufficientWardrobe,
} = require('../rules/outfitStructure');
const { loadFuzzyConfig, evaluateOutfit } = require('../fuzzy/fuzzyEngine');
const { generateOutfitExplanation } = require('../explanations/explanationGenerator');

// Límites centralizados y documentados de generación acotada (08_motor_inteligencia.md Sec. 4.8)
const GENERATION_LIMITS = Object.freeze({
  MAX_OUTFITS_RETURNED: 3,
  MAX_CORE_CANDIDATES_PER_ROLE: 6,
  MAX_OUTERWEAR_CANDIDATES: 3,
  MAX_ACCESSORY_CANDIDATES: 3,
  MAX_EXTERNAL_CANDIDATES_PER_ROLE: 3,
  MAX_BASES_FOR_LAYER_EXPANSION: 40,
  MAX_FUZZY_EVALUATIONS: 300,
  MAX_COMPLEMENTARY_EVALUATIONS: 40,
  DIVERSITY_REUSE_PENALTY: 12,
});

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

function computePreselectPriority(garment, { request, profile, includedIdSet }) {
  let rank = 0;
  if (includedIdSet.has(String(garment.id))) {
    rank += 1000;
  }

  const garmentStyles = Array.isArray(garment.associatedStyles) ? garment.associatedStyles : [];
  const desiredStyle = request.desiredStyle || null;

  if (desiredStyle && garmentStyles.includes(desiredStyle)) {
    rank += 25;
  } else if (profile?.mainStyle && garmentStyles.includes(profile.mainStyle)) {
    rank += 15;
  } else if (
    Array.isArray(profile?.secondaryStyles) &&
    profile.secondaryStyles.some((s) => garmentStyles.includes(s))
  ) {
    rank += 8;
  }

  const reqPreferredColors = request.additionalPreferences?.preferredColors || [];
  if (reqPreferredColors.includes(garment.mainColor)) {
    rank += 15;
  }

  const profilePreferredColors = profile?.declaredPreferences?.preferredColors || [];
  if (profilePreferredColors.includes(garment.mainColor)) {
    rank += 8;
  }

  const profileAvoidedColors = profile?.declaredPreferences?.avoidedColors || [];
  if (profileAvoidedColors.includes(garment.mainColor)) {
    rank -= 10;
  }

  const profileAvoidedStyles = profile?.declaredPreferences?.avoidedStyles || [];
  if (profileAvoidedStyles.some((s) => garmentStyles.includes(s))) {
    rank -= 6;
  }

  return rank;
}

function isExternalItem(item) {
  return Boolean(item && item.elementType === 'external_suggestion');
}

function getCanonicalItemKey(item) {
  if (isExternalItem(item)) {
    const prod = item.product || item;
    return `ext:${String(prod.provider)}:${String(prod.providerProductId)}`;
  }
  return String(item.id);
}

function compareItemsDeterministic(a, b) {
  const aExt = isExternalItem(a);
  const bExt = isExternalItem(b);
  if (!aExt && !bExt) {
    return Number(a.id) - Number(b.id);
  }
  if (aExt !== bExt) {
    return aExt ? 1 : -1;
  }
  return getCanonicalItemKey(a).localeCompare(getCanonicalItemKey(b), 'en');
}

function wrapExternalProductAsCandidate(product) {
  return {
    elementType: 'external_suggestion',
    id: `ext:${String(product.provider)}:${String(product.providerProductId)}`,
    outfitRole: product.outfitRole,
    mainColor: product.mainColor ?? null,
    associatedStyles: Array.isArray(product.associatedStyles) ? product.associatedStyles : [],
    seasons: Array.isArray(product.seasons) ? product.seasons : [],
    material: product.material ?? null,
    pattern: product.pattern ?? null,
    isDemo: product.isDemo === true,
    product,
  };
}

function selectRolePool(role, byRole, includedByRole, rankMap, maxCount) {
  const mandatory = includedByRole[role] || [];
  if (role !== 'accessory' && mandatory.length > 0) {
    return [mandatory[0]];
  }

  const sorted = [...(byRole[role] || [])].sort((a, b) => {
    const diff = (rankMap.get(getCanonicalItemKey(b)) || 0) - (rankMap.get(getCanonicalItemKey(a)) || 0);
    if (diff !== 0) return diff;
    return compareItemsDeterministic(a, b);
  });

  // Asegurar que los accesorios obligatorios queden siempre al inicio del pool
  if (role === 'accessory' && mandatory.length > 0) {
    const mandatoryIds = new Set(mandatory.map((g) => getCanonicalItemKey(g)));
    const rest = sorted.filter((g) => !mandatoryIds.has(getCanonicalItemKey(g)));
    return [...mandatory.slice(0, ROLE_MAX_COUNT.accessory), ...rest].slice(0, maxCount);
  }

  return sorted.slice(0, maxCount);
}

function selectExternalRolePool(role, externalByRole, { request, profile, includedIdSet }) {
  const rawList = (externalByRole && Array.isArray(externalByRole[role]) ? externalByRole[role] : [])
    .map(wrapExternalProductAsCandidate);

  const deduped = [];
  const seenKeys = new Set();
  for (const item of rawList) {
    const key = getCanonicalItemKey(item);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push(item);
  }

  const extRankMap = new Map();
  for (const item of deduped) {
    extRankMap.set(
      getCanonicalItemKey(item),
      computePreselectPriority(item, { request, profile, includedIdSet })
    );
  }

  deduped.sort((a, b) => {
    const diff =
      (extRankMap.get(getCanonicalItemKey(b)) || 0) -
      (extRankMap.get(getCanonicalItemKey(a)) || 0);
    if (diff !== 0) return diff;
    return compareItemsDeterministic(a, b);
  });

  return deduped.slice(0, GENERATION_LIMITS.MAX_EXTERNAL_CANDIDATES_PER_ROLE);
}

function buildOrderedElements(items) {
  const sorted = [...items].sort((a, b) => {
    const orderDiff = (ROLE_DISPLAY_ORDER[a.outfitRole] || 99) - (ROLE_DISPLAY_ORDER[b.outfitRole] || 99);
    if (orderDiff !== 0) return orderDiff;
    return compareItemsDeterministic(a, b);
  });

  return sorted.map((g, idx) => {
    if (isExternalItem(g)) {
      return {
        type: 'external_suggestion',
        role: g.outfitRole,
        position: idx + 1,
        product: g.product,
        externalItem: g,
      };
    }
    return {
      type: 'wardrobe_garment',
      garmentId: String(g.id),
      role: g.outfitRole,
      position: idx + 1,
      garment: g,
    };
  });
}

function buildCompositionKey(items) {
  return items
    .map((g) => getCanonicalItemKey(g))
    .sort((a, b) => {
      const aNum = /^\d+$/.test(a);
      const bNum = /^\d+$/.test(b);
      if (aNum && bNum) return Number(a) - Number(b);
      if (aNum !== bNum) return aNum ? -1 : 1;
      return a.localeCompare(b, 'en');
    })
    .join('-');
}

function countOwnGarments(items) {
  let count = 0;
  for (const item of items) {
    if (!isExternalItem(item)) count += 1;
  }
  return count;
}

function formatFinalOutfitOutput(item, { request, profile, index, externalMode }) {
  const externalItems = item.elements
    .filter((el) => el.type === 'external_suggestion')
    .map((el) => el.product);

  const explanationContext =
    externalItems.length > 0 ? { externalItems, externalMode } : null;

  return {
    name: buildEditorialName({
      request,
      profile,
      index,
      template: item.template,
    }),
    compatibilityScore: item.compatibilityScore,
    explanation: generateOutfitExplanation(item.evaluation, explanationContext),
    elements: item.elements.map((el) => {
      if (el.type === 'external_suggestion') {
        return {
          type: 'external_suggestion',
          role: el.role,
          position: el.position,
          product: el.product,
        };
      }
      return {
        type: 'wardrobe_garment',
        garmentId: el.garmentId,
        role: el.role,
        position: el.position,
      };
    }),
  };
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
 * Genera hasta 3 outfits completos estructuralmente válidos evaluados mediante el motor difuso v1.1.
 *
 * Modos de sugerencias externas (`externalMode`):
 * - `'none'` (por defecto): exclusivamente prendas propias, comportamiento idéntico a Etapa 8B.3.
 * - `'fill_missing'`: completa únicamente roles estructurales faltantes con productos externos
 *   sin desplazar prendas propias y exigiendo siempre >= 1 prenda propia por outfit.
 * - `'complementary'`: conserva la generación propia y permite como máximo 1 outfit mixto con
 *   1 sugerencia externa (`outerwear` o `accessory`) únicamente para roles sin prenda propia elegible.
 */
function generateFuzzyRecommendedOutfits({
  byRole,
  includedByRole,
  allowedTemplates,
  excludedByFiltersCount,
  request = {},
  profile = null,
  fuzzyConfig = loadFuzzyConfig(),
  externalByRole = null,
  externalMode = 'none',
}) {
  const includedIdSet = new Set(
    Object.values(includedByRole)
      .flat()
      .map((g) => getCanonicalItemKey(g))
  );

  // 1. Pre-selección acotada por rol (prendas propias)
  const rankMap = new Map();
  for (const garments of Object.values(byRole)) {
    for (const g of garments) {
      rankMap.set(getCanonicalItemKey(g), computePreselectPriority(g, { request, profile, includedIdSet }));
    }
  }

  const ownUpperPool = selectRolePool(
    'upper_body',
    byRole,
    includedByRole,
    rankMap,
    GENERATION_LIMITS.MAX_CORE_CANDIDATES_PER_ROLE
  );
  const ownLowerPool = selectRolePool(
    'lower_body',
    byRole,
    includedByRole,
    rankMap,
    GENERATION_LIMITS.MAX_CORE_CANDIDATES_PER_ROLE
  );
  const ownFullPool = selectRolePool(
    'full_body',
    byRole,
    includedByRole,
    rankMap,
    GENERATION_LIMITS.MAX_CORE_CANDIDATES_PER_ROLE
  );
  const ownFootwearPool = selectRolePool(
    'footwear',
    byRole,
    includedByRole,
    rankMap,
    GENERATION_LIMITS.MAX_CORE_CANDIDATES_PER_ROLE
  );
  const outerwearPool = selectRolePool(
    'outerwear',
    byRole,
    includedByRole,
    rankMap,
    GENERATION_LIMITS.MAX_OUTERWEAR_CANDIDATES
  );
  const accessoryPool = selectRolePool(
    'accessory',
    byRole,
    includedByRole,
    rankMap,
    GENERATION_LIMITS.MAX_ACCESSORY_CANDIDATES
  );

  // En modo `fill_missing`, solo se sustituye un rol core cuando el armario propio NO tiene ninguna prenda elegible en ese rol
  const isFillMissing = externalMode === 'fill_missing' && externalByRole !== null;
  const upperPool =
    isFillMissing && ownUpperPool.length === 0
      ? selectExternalRolePool('upper_body', externalByRole, { request, profile, includedIdSet })
      : ownUpperPool;
  const lowerPool =
    isFillMissing && ownLowerPool.length === 0
      ? selectExternalRolePool('lower_body', externalByRole, { request, profile, includedIdSet })
      : ownLowerPool;
  const fullPool =
    isFillMissing && ownFullPool.length === 0
      ? selectExternalRolePool('full_body', externalByRole, { request, profile, includedIdSet })
      : ownFullPool;
  const footwearPool =
    isFillMissing && ownFootwearPool.length === 0
      ? selectExternalRolePool('footwear', externalByRole, { request, profile, includedIdSet })
      : ownFootwearPool;

  // Registrar prioridades de externos seleccionados para ordenamiento determinista de bases
  for (const pool of [upperPool, lowerPool, fullPool, footwearPool]) {
    for (const item of pool) {
      const key = getCanonicalItemKey(item);
      if (!rankMap.has(key)) {
        rankMap.set(key, computePreselectPriority(item, { request, profile, includedIdSet }));
      }
    }
  }

  // 2. Construir combinaciones base válidas (Plantilla A y Plantilla B)
  const bases = [];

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
            (rankMap.get(getCanonicalItemKey(top)) || 0) +
            (rankMap.get(getCanonicalItemKey(bottom)) || 0) +
            (rankMap.get(getCanonicalItemKey(shoe)) || 0);
          bases.push({
            template: 'two_piece',
            core,
            coreKey: `${getCanonicalItemKey(top)}-${getCanonicalItemKey(bottom)}-${getCanonicalItemKey(shoe)}`,
            baseRank,
          });
        }
      }
    }
  }

  if (allowedTemplates.includes('full_piece') && fullPool.length > 0 && footwearPool.length > 0) {
    for (const full of fullPool) {
      for (const shoe of footwearPool) {
        const core = [full, shoe];
        const baseRank =
          (rankMap.get(getCanonicalItemKey(full)) || 0) * 2 +
          (rankMap.get(getCanonicalItemKey(shoe)) || 0);
        bases.push({
          template: 'full_piece',
          core,
          coreKey: `${getCanonicalItemKey(full)}-${getCanonicalItemKey(shoe)}`,
          baseRank,
        });
      }
    }
  }

  if (bases.length === 0) {
    return {
      ok: false,
      errorCode: 'INSUFFICIENT_WARDROBE',
      message:
        'Tu armario disponible no cuenta con las prendas mínimas necesarias para generar un outfit válido con los filtros actuales.',
      details: diagnoseInsufficientWardrobe({
        byRole,
        allowedTemplates,
        excludedByFiltersCount,
      }),
    };
  }

  bases.sort((a, b) => {
    // En fill_missing, preferir bases con más prendas propias y luego mayor baseRank
    if (isFillMissing) {
      const ownDiff = countOwnGarments(b.core) - countOwnGarments(a.core);
      if (ownDiff !== 0) return ownDiff;
    }
    if (b.baseRank !== a.baseRank) return b.baseRank - a.baseRank;
    return a.coreKey.localeCompare(b.coreKey, 'en');
  });

  const topBases = bases.slice(0, GENERATION_LIMITS.MAX_BASES_FOR_LAYER_EXPANSION);

  // 3. Expandir variantes acotadas de capas opcionales (outerwear y accessory) y evaluar combinaciones completas
  const mandatoryOuterwear = includedByRole.outerwear || [];
  const mandatoryAccessories = (includedByRole.accessory || []).slice(0, ROLE_MAX_COUNT.accessory);
  const mandatoryAccessoryIds = new Set(mandatoryAccessories.map((g) => getCanonicalItemKey(g)));
  const optionalAccessories = accessoryPool.filter((g) => !mandatoryAccessoryIds.has(getCanonicalItemKey(g)));

  // Variantes de outerwear: si hay obligatorio, solo ese; si no, sin abrigo + cada abrigo propio del pool
  const outerwearVariants =
    mandatoryOuterwear.length > 0 ? [[mandatoryOuterwear[0]]] : [[], ...outerwearPool.map((ow) => [ow])];

  // Variantes de accesorios: obligatorios solos, o + 1 accesorio propio opcional si queda cupo (< 2)
  const accessoryVariants = [mandatoryAccessories];
  if (mandatoryAccessories.length < ROLE_MAX_COUNT.accessory) {
    for (const optAcc of optionalAccessories.slice(0, 2)) {
      accessoryVariants.push([...mandatoryAccessories, optAcc]);
    }
  }

  const evaluatedCandidates = [];
  const seenCompositions = new Set();
  let totalFuzzyEvaluations = 0;

  for (const base of topBases) {
    if (totalFuzzyEvaluations >= GENERATION_LIMITS.MAX_FUZZY_EVALUATIONS) break;

    for (const owList of outerwearVariants) {
      if (totalFuzzyEvaluations >= GENERATION_LIMITS.MAX_FUZZY_EVALUATIONS) break;

      for (const accList of accessoryVariants) {
        if (totalFuzzyEvaluations >= GENERATION_LIMITS.MAX_FUZZY_EVALUATIONS) break;

        const picked = [...base.core, ...owList, ...accList];

        // Regla obligatoria: jamás permitir un outfit compuesto exclusivamente por productos externos
        if (countOwnGarments(picked) < 1) continue;

        const uniqueKeys = new Set(picked.map((g) => getCanonicalItemKey(g)));
        if (uniqueKeys.size !== picked.length) continue;

        const compositionKey = buildCompositionKey(picked);
        if (seenCompositions.has(compositionKey)) continue;

        const orderedElements = buildOrderedElements(picked);
        const structureCheck = validateOutfitElementsStructure(orderedElements);
        if (!structureCheck.valid) continue;

        seenCompositions.add(compositionKey);

        const evaluation = evaluateOutfit(picked, request, profile, fuzzyConfig);
        totalFuzzyEvaluations += 1;
        evaluatedCandidates.push({
          template: base.template,
          core: base.core,
          coreKey: base.coreKey,
          compositionKey,
          picked,
          elements: orderedElements,
          evaluation,
          compatibilityScore: evaluation.compatibilityScore,
          hasExternal: picked.some(isExternalItem),
        });
      }
    }
  }

  if (evaluatedCandidates.length === 0) {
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

  // 4. Ordenamiento determinista por compatibilityScore DESC (null al final) + desempate por compositionKey
  const compareCandidates = (a, b) => {
    const scoreA = a.compatibilityScore === null ? -1 : a.compatibilityScore;
    const scoreB = b.compatibilityScore === null ? -1 : b.compatibilityScore;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return a.compositionKey.localeCompare(b.compositionKey, 'en');
  };

  evaluatedCandidates.sort(compareCandidates);

  // 5. Selección diversificada hasta 3 outfits distintos (sin alterar el compatibilityScore real)
  const selected = [];
  const usedCoreKeys = new Set();
  const usedCoreGarmentCounts = new Map();
  const remaining = [...evaluatedCandidates];

  while (selected.length < GENERATION_LIMITS.MAX_OUTFITS_RETURNED && remaining.length > 0) {
    let bestIdx = -1;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      // Evitar elegir variantes idénticas en core si aún hay alternativas con core distinto
      const sameCorePenalty = usedCoreKeys.has(cand.coreKey) ? 20 : 0;

      let reusePenalty = 0;
      for (const g of cand.core) {
        const gKey = getCanonicalItemKey(g);
        if (!includedIdSet.has(gKey)) {
          reusePenalty += (usedCoreGarmentCounts.get(gKey) || 0) * GENERATION_LIMITS.DIVERSITY_REUSE_PENALTY;
        }
      }

      const rawScore = cand.compatibilityScore === null ? 0 : cand.compatibilityScore;
      const adjusted = rawScore - sameCorePenalty - reusePenalty;

      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;
    const chosen = remaining.splice(bestIdx, 1)[0];
    selected.push(chosen);
    usedCoreKeys.add(chosen.coreKey);
    for (const g of chosen.core) {
      const gKey = getCanonicalItemKey(g);
      usedCoreGarmentCounts.set(gKey, (usedCoreGarmentCounts.get(gKey) || 0) + 1);
    }
  }

  // 6. Modo complementario (armario propio suficiente):
  //    Permitir como máximo 1 opción mixta con 1 sugerencia externa de `outerwear` o `accessory`
  //    ÚNICAMENTE para roles donde NO exista prenda propia elegible (nunca desplazar prendas propias).
  if (externalMode === 'complementary' && externalByRole !== null) {
    const extOuterwearPool =
      (byRole.outerwear || []).length === 0
        ? selectExternalRolePool('outerwear', externalByRole, { request, profile, includedIdSet })
        : [];
    const extAccessoryPool =
      (byRole.accessory || []).length === 0
        ? selectExternalRolePool('accessory', externalByRole, { request, profile, includedIdSet })
        : [];

    const complementaryExtras = [...extOuterwearPool, ...extAccessoryPool];

    if (complementaryExtras.length > 0) {
      const complementaryCandidates = [];
      let compEvals = 0;

      for (const ownOption of selected) {
        if (
          compEvals >= GENERATION_LIMITS.MAX_COMPLEMENTARY_EVALUATIONS ||
          totalFuzzyEvaluations >= GENERATION_LIMITS.MAX_FUZZY_EVALUATIONS
        ) {
          break;
        }

        for (const extItem of complementaryExtras) {
          if (
            compEvals >= GENERATION_LIMITS.MAX_COMPLEMENTARY_EVALUATIONS ||
            totalFuzzyEvaluations >= GENERATION_LIMITS.MAX_FUZZY_EVALUATIONS
          ) {
            break;
          }

          // Protección adicional: nunca añadir outerwear si la opción ya tiene outerwear, ni exceder cupo de accesorios
          if (
            extItem.outfitRole === 'outerwear' &&
            ownOption.picked.some((g) => g.outfitRole === 'outerwear')
          ) {
            continue;
          }
          if (
            extItem.outfitRole === 'accessory' &&
            ownOption.picked.filter((g) => g.outfitRole === 'accessory').length >= ROLE_MAX_COUNT.accessory
          ) {
            continue;
          }

          const mixedPicked = [...ownOption.picked, extItem];
          if (countOwnGarments(mixedPicked) < 1) continue;

          const compositionKey = buildCompositionKey(mixedPicked);
          if (seenCompositions.has(compositionKey)) continue;

          const orderedElements = buildOrderedElements(mixedPicked);
          const structureCheck = validateOutfitElementsStructure(orderedElements);
          if (!structureCheck.valid) continue;

          seenCompositions.add(compositionKey);
          const evaluation = evaluateOutfit(mixedPicked, request, profile, fuzzyConfig);
          totalFuzzyEvaluations += 1;
          compEvals += 1;

          complementaryCandidates.push({
            template: ownOption.template,
            core: ownOption.core,
            coreKey: ownOption.coreKey,
            compositionKey,
            picked: mixedPicked,
            elements: orderedElements,
            evaluation,
            compatibilityScore: evaluation.compatibilityScore,
            hasExternal: true,
          });
        }
      }

      if (complementaryCandidates.length > 0) {
        complementaryCandidates.sort(compareCandidates);
        const bestComplementary = complementaryCandidates[0];

        // Mantener como máximo 1 opción mixta entre hasta 3 outfits devueltos, preservando las mejores opciones propias
        selected.sort(compareCandidates);
        if (selected.length < GENERATION_LIMITS.MAX_OUTFITS_RETURNED) {
          selected.push(bestComplementary);
        } else {
          selected[selected.length - 1] = bestComplementary;
        }
      }
    }
  }

  // Mantener orden descendente por puntuación real en la respuesta final
  selected.sort(compareCandidates);

  const finalOutfits = selected.map((item, idx) =>
    formatFinalOutfitOutput(item, { request, profile, index: idx, externalMode })
  );

  return {
    ok: true,
    outfits: finalOutfits,
    metrics: {
      fuzzyEvaluations: totalFuzzyEvaluations,
    },
  };
}

module.exports = {
  GENERATION_LIMITS,
  generateFuzzyRecommendedOutfits,
};
