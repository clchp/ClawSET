'use strict';

/**
 * Normalizador puro de respuestas de visión artificial de prendas (M5/vision — Etapa 8A).
 * Valida y restringe estrictamente cualquier salida de proveedor externo contra
 * las 7 categorías principales fijas y los catálogos oficiales de ClawSET.
 */

const ALLOWED_COLORS = new Set([
  'black',
  'white',
  'gray',
  'beige',
  'brown',
  'blue',
  'green',
  'red',
  'pink',
  'purple',
  'yellow',
  'orange',
]);

const ALLOWED_STYLES = new Set([
  'casual',
  'minimalist',
  'classic',
  'elegant',
  'romantic',
  'streetwear',
  'sporty',
  'bohemian',
  'edgy',
  'preppy',
]);

const ALLOWED_SEASONS = new Set([
  'spring',
  'summer',
  'autumn',
  'winter',
  'all_season',
]);

const MAX_SHORT_TEXT_LEN = 100;

function normalizeShortText(value, maxLen = MAX_SHORT_TEXT_LEN) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, maxLen);
}

function normalizeLookupKey(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function resolveFixedCategory(raw, categories = []) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(categories) || categories.length === 0) {
    return { suggestedCategoryId: null, category: null };
  }

  const rawId = raw.suggestedCategoryId !== undefined && raw.suggestedCategoryId !== null
    ? String(raw.suggestedCategoryId).trim()
    : '';
  const rawCode = normalizeLookupKey(raw.categoryCode);
  const rawName = normalizeLookupKey(raw.category);

  let matched = null;

  if (rawId) {
    matched = categories.find((c) => String(c.id) === rawId) || null;
  }
  if (!matched && rawCode) {
    matched = categories.find((c) => normalizeLookupKey(c.code) === rawCode) || null;
  }
  if (!matched && rawName) {
    matched =
      categories.find(
        (c) => normalizeLookupKey(c.name) === rawName || normalizeLookupKey(c.code) === rawName
      ) || null;
  }

  if (!matched) {
    return { suggestedCategoryId: null, category: null };
  }

  return {
    suggestedCategoryId: String(matched.id),
    category: matched.name,
  };
}

function normalizeColor(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return ALLOWED_COLORS.has(normalized) ? normalized : null;
}

function normalizeUniqueFromSet(list, allowedSet, excludeValue = null) {
  if (!Array.isArray(list)) return [];
  const result = [];
  const seen = new Set();

  for (const item of list) {
    if (typeof item !== 'string') continue;
    const normalized = item.trim().toLowerCase();
    if (!allowedSet.has(normalized)) continue;
    if (excludeValue && normalized === excludeValue) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }

  return result;
}

/**
 * Normaliza la confianza solo si el proveedor entrega probabilidades calibradas en [0, 1].
 * Si no son calibradas o no existen, devuelve `null` (nunca inventa porcentajes).
 */
function normalizeConfidence(rawConfidence, { calibrated = false } = {}) {
  if (!calibrated || !rawConfidence || typeof rawConfidence !== 'object' || Array.isArray(rawConfidence)) {
    return null;
  }

  const allowedKeys = [
    'category',
    'subcategory',
    'mainColor',
    'secondaryColors',
    'pattern',
    'estimatedMaterial',
    'associatedStyles',
    'seasons',
  ];

  const normalized = {};
  let hasAnyCalibratedValue = false;

  for (const key of allowedKeys) {
    const val = rawConfidence[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 1) {
      normalized[key] = Math.round(val * 1000) / 1000;
      hasAnyCalibratedValue = true;
    } else if (val !== undefined) {
      normalized[key] = null;
    }
  }

  return hasAnyCalibratedValue ? normalized : null;
}

/**
 * Convierte cualquier salida cruda o semi-estructurada de un proveedor de visión
 * en el DTO oficial normalizado de ClawSET para una prenda individual.
 */
function normalizeVisionAttributes(raw, { categories = [], calibratedConfidence = false } = {}) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  const { suggestedCategoryId, category } = resolveFixedCategory(input, categories);
  const mainColor = normalizeColor(input.mainColor);
  const secondaryColors = normalizeUniqueFromSet(input.secondaryColors, ALLOWED_COLORS, mainColor);
  const associatedStyles = normalizeUniqueFromSet(input.associatedStyles, ALLOWED_STYLES);
  const seasons = normalizeUniqueFromSet(input.seasons, ALLOWED_SEASONS);

  const subcategory = normalizeShortText(input.subcategory);
  const pattern = normalizeShortText(input.pattern);
  const estimatedMaterial = normalizeShortText(input.estimatedMaterial);
  const confidence = normalizeConfidence(input.confidence, { calibrated: calibratedConfidence });

  return {
    category,
    suggestedCategoryId,
    subcategory,
    mainColor,
    secondaryColors,
    pattern,
    estimatedMaterial,
    associatedStyles,
    seasons,
    confidence,
    requiresUserConfirmation: true,
  };
}

module.exports = {
  ALLOWED_COLORS,
  ALLOWED_STYLES,
  ALLOWED_SEASONS,
  normalizeVisionAttributes,
  normalizeConfidence,
};
