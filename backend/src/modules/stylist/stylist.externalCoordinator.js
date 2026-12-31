'use strict';

/**
 * Coordinador de consultas externas para M4 (Etapa 10.4).
 *
 * Responsabilidades:
 * - Determinar si el armario propio ya cubre una plantilla válida o qué roles faltan.
 * - Determinar roles complementarios permitidos (`outerwear` o `accessory`) sin desplazar
 *   jamás prendas propias elegibles.
 * - Construir contextos genéricos libres de datos personales, perfiles, notas o fotografías.
 * - Ejecutar consultas acotadas (máx. 4 llamadas globales por solicitud, máx. 5 productos
 *   solicitados por rol, máx. 3 candidatos externos por rol hacia M5).
 * - Aplicar reintento relajado retirando únicamente filtros suaves (nunca `outfitRole` ni `avoidColors`).
 * - Revalidar/normalizar cada producto con `normalizeExternalProduct` y clasificar los estados
 *   del proveedor (`provider_disabled`, `provider_unavailable`, `no_matches`, `applied`).
 */

const {
  EXTERNAL_PRODUCT_ERROR_CODES,
  normalizeExternalProduct,
} = require('./external/externalProductProvider.contract');

const EXTERNAL_COORDINATION_LIMITS = Object.freeze({
  MAX_PROVIDER_CALLS_PER_REQUEST: 4,
  MAX_PRODUCTS_REQUESTED_PER_ROLE: 5,
  MAX_EXTERNAL_CANDIDATES_PER_ROLE: 3,
});

const EXTERNAL_SUGGESTIONS_STATUS = Object.freeze({
  NOT_REQUESTED: 'not_requested',
  PROVIDER_DISABLED: 'provider_disabled',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
  NO_MATCHES: 'no_matches',
  APPLIED: 'applied',
});

function isHotWeather(weather) {
  if (!weather || typeof weather !== 'object') return false;
  if (weather.condition === 'hot') return true;
  if (typeof weather.temperature === 'number' && Number.isFinite(weather.temperature)) {
    return weather.temperature >= 26;
  }
  return false;
}

function isCoolOrColdWeather(weather) {
  if (!weather || typeof weather !== 'object') return false;
  if (weather.condition === 'cold' || weather.condition === 'rainy' || weather.condition === 'windy') {
    return true;
  }
  if (typeof weather.temperature === 'number' && Number.isFinite(weather.temperature)) {
    return weather.temperature <= 20;
  }
  return false;
}

function deriveSeasonsFromWeather(weather) {
  if (!weather || typeof weather !== 'object') return [];
  const temp = typeof weather.temperature === 'number' && Number.isFinite(weather.temperature)
    ? weather.temperature
    : null;
  const cond = typeof weather.condition === 'string' ? weather.condition.trim().toLowerCase() : null;

  if (cond === 'cold' || (temp !== null && temp <= 14)) {
    return ['winter', 'autumn'];
  }
  if (cond === 'hot' || (temp !== null && temp >= 26)) {
    return ['summer', 'spring'];
  }
  if (cond === 'rainy' || cond === 'windy' || (temp !== null && temp <= 20)) {
    return ['autumn', 'spring'];
  }
  return [];
}

/**
 * Analiza si el armario propio ya cubre al menos una plantilla válida y, de no ser así,
 * determina el conjunto mínimo de roles estructurales faltantes sin desplazar roles propios existentes.
 */
function analyzeWardrobeSufficiency(rulesResult) {
  const byRole = rulesResult.byRole || {};
  const allowedTemplates = Array.isArray(rulesResult.allowedTemplates)
    ? rulesResult.allowedTemplates
    : [];
  const eligibleCount = Array.isArray(rulesResult.eligibleGarments)
    ? rulesResult.eligibleGarments.length
    : 0;

  const hasUpper = (byRole.upper_body || []).length > 0;
  const hasLower = (byRole.lower_body || []).length > 0;
  const hasFull = (byRole.full_body || []).length > 0;
  const hasFootwear = (byRole.footwear || []).length > 0;

  const canOwnTwoPiece =
    allowedTemplates.includes('two_piece') && hasUpper && hasLower && hasFootwear;
  const canOwnFullPiece =
    allowedTemplates.includes('full_piece') && hasFull && hasFootwear;
  const hasOwnSufficient = canOwnTwoPiece || canOwnFullPiece;

  if (hasOwnSufficient || eligibleCount === 0) {
    return {
      hasAnyEligibleOwnGarment: eligibleCount > 0,
      hasOwnSufficient,
      missingCoreRoles: [],
    };
  }

  const templatePlans = [];
  if (allowedTemplates.includes('two_piece')) {
    const coreRoles = ['upper_body', 'lower_body', 'footwear'];
    const presentCount = coreRoles.filter((r) => (byRole[r] || []).length > 0).length;
    const missing = coreRoles.filter((r) => (byRole[r] || []).length === 0);
    templatePlans.push({ template: 'two_piece', presentCount, missing });
  }
  if (allowedTemplates.includes('full_piece')) {
    const coreRoles = ['full_body', 'footwear'];
    const presentCount = coreRoles.filter((r) => (byRole[r] || []).length > 0).length;
    const missing = coreRoles.filter((r) => (byRole[r] || []).length === 0);
    templatePlans.push({ template: 'full_piece', presentCount, missing });
  }

  // Preferir plantillas donde la usuaria ya posee prendas core propias para no consultar roles innecesarios
  const plansWithOwnCore = templatePlans.filter((p) => p.presentCount > 0);
  let chosenPlans;
  if (plansWithOwnCore.length > 0) {
    chosenPlans = plansWithOwnCore;
  } else {
    // La usuaria solo tiene prendas propias de capas/accesorios: elegir la plantilla con menos roles faltantes
    templatePlans.sort((a, b) => a.missing.length - b.missing.length);
    chosenPlans = templatePlans.slice(0, 1);
  }

  const missingSet = new Set();
  for (const plan of chosenPlans) {
    for (const role of plan.missing) {
      missingSet.add(role);
    }
  }

  return {
    hasAnyEligibleOwnGarment: true,
    hasOwnSufficient: false,
    missingCoreRoles: Array.from(missingSet),
  };
}

/**
 * Determina roles complementarios permitidos cuando el armario propio ya es suficiente.
 * Protección de prendas propias: nunca habilita un rol complementario si ya existe
 * alguna prenda propia elegible en ese rol (`byRole[role].length > 0`).
 */
function determineComplementaryRoles({ byRole = {}, includedByRole = {}, weather = {} }) {
  const canSuggestOuterwear =
    (byRole.outerwear || []).length === 0 &&
    (includedByRole.outerwear || []).length === 0 &&
    !isHotWeather(weather);

  const canSuggestAccessory =
    (byRole.accessory || []).length === 0 &&
    (includedByRole.accessory || []).length === 0;

  const roles = [];
  if (isCoolOrColdWeather(weather)) {
    if (canSuggestOuterwear) roles.push('outerwear');
    if (canSuggestAccessory) roles.push('accessory');
  } else {
    if (canSuggestAccessory) roles.push('accessory');
    if (canSuggestOuterwear) roles.push('outerwear');
  }
  return roles;
}

/**
 * Construye el contexto genérico seguro enviado al proveedor externo.
 * Nunca incluye userId, email, perfil, notas privadas ni fotografías.
 */
function buildGenericSearchContext({ outfitRole, request = {}, relaxed = false }) {
  const avoidColors = Array.isArray(request.additionalPreferences?.avoidColors)
    ? request.additionalPreferences.avoidColors
    : [];

  const context = {
    outfitRole,
    avoidColors,
    limit: EXTERNAL_COORDINATION_LIMITS.MAX_PRODUCTS_REQUESTED_PER_ROLE,
  };

  if (!relaxed) {
    if (typeof request.occasion === 'string' && request.occasion.length > 0) {
      context.occasion = request.occasion;
    }
    if (typeof request.desiredStyle === 'string' && request.desiredStyle.length > 0) {
      context.associatedStyles = [request.desiredStyle];
    }
    const seasons = deriveSeasonsFromWeather(request.weather);
    if (seasons.length > 0) {
      context.seasons = seasons;
    }
  }

  return context;
}

function hasSoftFilters(context) {
  return Boolean(
    context.occasion ||
      (Array.isArray(context.associatedStyles) && context.associatedStyles.length > 0) ||
      (Array.isArray(context.seasons) && context.seasons.length > 0)
  );
}

function sanitizeProviderProductsForRole(rawProducts, { expectedRole, avoidColors }) {
  if (!Array.isArray(rawProducts) || rawProducts.length === 0) {
    return [];
  }

  const avoidSet = new Set(avoidColors || []);
  const seen = new Set();
  const accepted = [];

  for (const raw of rawProducts) {
    let normalized;
    try {
      normalized = normalizeExternalProduct(raw);
    } catch {
      // Descartar silenciosamente registros mal formados del proveedor sin romper la solicitud
      continue;
    }

    if (normalized.outfitRole !== expectedRole) {
      continue;
    }
    if (normalized.mainColor && avoidSet.has(normalized.mainColor)) {
      continue;
    }

    const dedupKey = `${normalized.provider}:${normalized.providerProductId}`;
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);
    accepted.push(normalized);

    if (accepted.length >= EXTERNAL_COORDINATION_LIMITS.MAX_EXTERNAL_CANDIDATES_PER_ROLE) {
      break;
    }
  }

  return accepted;
}

/**
 * Consulta de forma acotada el proveedor externo inyectado cuando `includeExternalSuggestions === true`.
 */
async function coordinateExternalCandidates({
  externalProductsProvider,
  rulesResult,
  request,
  sufficiency,
}) {
  const providerMeta =
    externalProductsProvider && typeof externalProductsProvider.getMetadata === 'function'
      ? externalProductsProvider.getMetadata()
      : null;
  const providerId =
    externalProductsProvider && typeof externalProductsProvider.id === 'string'
      ? externalProductsProvider.id
      : 'disabled';
  const isDemoCatalog = Boolean(providerMeta && providerMeta.isDemoCatalog);

  // 1. Proveedor deshabilitado: cero llamadas y sin simular consulta al catálogo
  if (
    !externalProductsProvider ||
    typeof externalProductsProvider.isEnabled !== 'function' ||
    !externalProductsProvider.isEnabled()
  ) {
    return {
      providerState: EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_DISABLED,
      consulted: false,
      providerId,
      isDemoCatalog: false,
      externalMode: 'none',
      externalByRole: null,
      totalCandidates: 0,
      callsMade: 0,
    };
  }

  // 2. Determinar roles exactos a consultar
  const rolesToQuery = sufficiency.hasOwnSufficient
    ? determineComplementaryRoles({
        byRole: rulesResult.byRole,
        includedByRole: rulesResult.includedByRole,
        weather: request.weather,
      })
    : sufficiency.missingCoreRoles;

  if (rolesToQuery.length === 0) {
    return {
      providerState: EXTERNAL_SUGGESTIONS_STATUS.NO_MATCHES,
      consulted: false,
      providerId,
      isDemoCatalog,
      externalMode: 'none',
      externalByRole: null,
      totalCandidates: 0,
      callsMade: 0,
      ownWardrobeCoversComplementary: true,
    };
  }

  const avoidColors = Array.isArray(request.additionalPreferences?.avoidColors)
    ? request.additionalPreferences.avoidColors
    : [];

  const externalByRole = {
    upper_body: [],
    lower_body: [],
    full_body: [],
    outerwear: [],
    footwear: [],
    accessory: [],
  };

  let callsMade = 0;
  let consulted = false;
  let hadProviderDisabled = false;
  let hadProviderUnavailable = false;
  let totalCandidates = 0;

  async function runSingleQuery(role, context) {
    if (callsMade >= EXTERNAL_COORDINATION_LIMITS.MAX_PROVIDER_CALLS_PER_REQUEST) {
      return { ok: false, skippedByLimit: true, products: [] };
    }
    callsMade += 1;
    consulted = true;

    try {
      const res = await externalProductsProvider.searchProducts(context);
      if (!res || typeof res !== 'object') {
        hadProviderUnavailable = true;
        return { ok: false, products: [] };
      }
      if (!res.ok) {
        if (res.errorCode === EXTERNAL_PRODUCT_ERROR_CODES.PROVIDER_DISABLED) {
          hadProviderDisabled = true;
        } else {
          hadProviderUnavailable = true;
        }
        return { ok: false, products: [] };
      }

      const valid = sanitizeProviderProductsForRole(res.products, {
        expectedRole: role,
        avoidColors,
      });
      return { ok: true, products: valid };
    } catch (err) {
      if (err && err.code === EXTERNAL_PRODUCT_ERROR_CODES.PROVIDER_DISABLED) {
        hadProviderDisabled = true;
      } else {
        hadProviderUnavailable = true;
      }
      return { ok: false, products: [] };
    }
  }

  for (let i = 0; i < rolesToQuery.length; i += 1) {
    const role = rolesToQuery[i];
    if (callsMade >= EXTERNAL_COORDINATION_LIMITS.MAX_PROVIDER_CALLS_PER_REQUEST) {
      break;
    }

    const primaryContext = buildGenericSearchContext({
      outfitRole: role,
      request,
      relaxed: false,
    });
    const primaryRes = await runSingleQuery(role, primaryContext);

    if (primaryRes.ok && primaryRes.products.length > 0) {
      externalByRole[role] = primaryRes.products;
      totalCandidates += primaryRes.products.length;
      continue;
    }

    // Reintento relajado acotado: retirar únicamente filtros suaves (nunca `outfitRole` ni `avoidColors`),
    // reservando presupuesto suficiente para consultar los roles restantes pendientes
    const remainingRoles = rolesToQuery.length - 1 - i;
    const budgetRemainingAfterNext =
      EXTERNAL_COORDINATION_LIMITS.MAX_PROVIDER_CALLS_PER_REQUEST - callsMade - 1;

    if (
      primaryRes.ok &&
      primaryRes.products.length === 0 &&
      hasSoftFilters(primaryContext) &&
      budgetRemainingAfterNext >= remainingRoles
    ) {
      const relaxedContext = buildGenericSearchContext({
        outfitRole: role,
        request,
        relaxed: true,
      });
      const relaxedRes = await runSingleQuery(role, relaxedContext);
      if (relaxedRes.ok && relaxedRes.products.length > 0) {
        externalByRole[role] = relaxedRes.products;
        totalCandidates += relaxedRes.products.length;
      }
    }
  }

  if (hadProviderDisabled && totalCandidates === 0) {
    return {
      providerState: EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_DISABLED,
      consulted: false,
      providerId,
      isDemoCatalog: false,
      externalMode: 'none',
      externalByRole: null,
      totalCandidates: 0,
      callsMade,
    };
  }

  if (totalCandidates === 0) {
    return {
      providerState: hadProviderUnavailable
        ? EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_UNAVAILABLE
        : EXTERNAL_SUGGESTIONS_STATUS.NO_MATCHES,
      consulted,
      providerId,
      isDemoCatalog,
      externalMode: 'none',
      externalByRole: null,
      totalCandidates: 0,
      callsMade,
    };
  }

  return {
    providerState: EXTERNAL_SUGGESTIONS_STATUS.APPLIED,
    consulted,
    providerId,
    isDemoCatalog,
    externalMode: sufficiency.hasOwnSufficient ? 'complementary' : 'fill_missing',
    externalByRole,
    totalCandidates,
    callsMade,
    hadProviderUnavailable,
  };
}

function buildExternalSuggestionsMetadata({
  requested,
  consulted,
  status,
  providerId,
  includedCount,
  isDemoCatalog,
  ownWardrobeCoversComplementary = false,
}) {
  if (!requested) {
    return {
      requested: false,
      consulted: false,
      status: EXTERNAL_SUGGESTIONS_STATUS.NOT_REQUESTED,
      provider: null,
      includedCount: 0,
      notice: null,
    };
  }

  let notice = null;
  if (status === EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_DISABLED) {
    notice =
      'Las sugerencias externas están desactivadas en este entorno; no se consultó ningún catálogo externo y se generaron combinaciones con tu armario.';
  } else if (status === EXTERNAL_SUGGESTIONS_STATUS.PROVIDER_UNAVAILABLE) {
    notice =
      'El catálogo externo no estuvo disponible temporalmente; se generaron combinaciones utilizando únicamente tus prendas propias.';
  } else if (status === EXTERNAL_SUGGESTIONS_STATUS.NO_MATCHES) {
    notice = ownWardrobeCoversComplementary
      ? 'Tu armario propio ya cuenta con prendas elegibles para todos los roles aplicables; se priorizaron tus prendas propias.'
      : 'No se encontraron sugerencias externas compatibles con los criterios actuales; se generaron combinaciones con tus prendas propias.';
  } else if (status === EXTERNAL_SUGGESTIONS_STATUS.APPLIED && isDemoCatalog) {
    notice =
      'Se incluyeron sugerencias externas del catálogo local de demostración (sin tienda comercial ni disponibilidad en vivo).';
  }

  return {
    requested: true,
    consulted: Boolean(consulted),
    status,
    provider: providerId || null,
    includedCount,
    notice,
  };
}

module.exports = {
  EXTERNAL_COORDINATION_LIMITS,
  EXTERNAL_SUGGESTIONS_STATUS,
  analyzeWardrobeSufficiency,
  determineComplementaryRoles,
  buildGenericSearchContext,
  coordinateExternalCandidates,
  buildExternalSuggestionsMetadata,
};
