'use strict';

/**
 * Validación de estructura mínima de outfits mediante `rol_outfit` (M5/rules — Etapa 7).
 * Componente 100% puro: sin dependencias de Express, PostgreSQL ni otros módulos.
 */

const VALID_ROLES = Object.freeze([
  'upper_body',
  'lower_body',
  'full_body',
  'outerwear',
  'footwear',
  'accessory',
]);

const ROLE_LABELS_ES = Object.freeze({
  upper_body: 'Polos y blusas (parte superior)',
  lower_body: 'Pantalones, jeans, faldas o shorts (parte inferior)',
  full_body: 'Vestidos y enterizos (prenda completa)',
  outerwear: 'Chaquetas y abrigos',
  footwear: 'Calzado',
  accessory: 'Accesorios',
});

const ROLE_MAX_COUNT = Object.freeze({
  upper_body: 1,
  lower_body: 1,
  full_body: 1,
  footwear: 1,
  outerwear: 1,
  accessory: 2,
});

const ROLE_DISPLAY_ORDER = Object.freeze({
  full_body: 1,
  upper_body: 1,
  lower_body: 2,
  outerwear: 3,
  footwear: 4,
  accessory: 5,
});

function isValidOutfitRole(role) {
  return VALID_ROLES.includes(role);
}

/**
 * Valida que las prendas obligatorias seleccionadas (`includedGarmentIds`)
 * sean compatibles con al menos una plantilla estructural (A o B) y los límites por rol.
 */
function validateIncludedGarmentsStructure(includedGarments = []) {
  const details = [];
  const counts = {
    upper_body: 0,
    lower_body: 0,
    full_body: 0,
    outerwear: 0,
    footwear: 0,
    accessory: 0,
  };
  const seenIds = new Set();

  for (const garment of includedGarments) {
    const id = String(garment.id);
    if (seenIds.has(id)) {
      details.push({
        field: 'additionalPreferences.includedGarmentIds',
        message: 'No se permiten prendas obligatorias duplicadas.',
      });
      continue;
    }
    seenIds.add(id);

    if (!isValidOutfitRole(garment.outfitRole)) {
      details.push({
        field: 'additionalPreferences.includedGarmentIds',
        message: `La prenda "${garment.name || id}" no tiene un rol de outfit válido.`,
      });
      continue;
    }

    counts[garment.outfitRole] += 1;
  }

  // No mezclar full_body con upper_body ni lower_body
  if (counts.full_body > 0 && (counts.upper_body > 0 || counts.lower_body > 0)) {
    details.push({
      field: 'additionalPreferences.includedGarmentIds',
      role: 'full_body',
      message:
        'No puedes combinar una prenda completa (Vestidos y enterizos) con prendas de parte superior o inferior en el mismo outfit.',
    });
  }

  for (const [role, maxCount] of Object.entries(ROLE_MAX_COUNT)) {
    if (counts[role] > maxCount) {
      details.push({
        field: 'additionalPreferences.includedGarmentIds',
        role,
        message:
          maxCount === 1
            ? `Solo puedes incluir una prenda obligatoria para el rol ${ROLE_LABELS_ES[role]}.`
            : `Puedes incluir como máximo ${maxCount} prendas obligatorias para el rol ${ROLE_LABELS_ES[role]}.`,
      });
    }
  }

  if (details.length > 0) {
    return {
      valid: false,
      allowedTemplates: [],
      details,
    };
  }

  const allowedTemplates = [];
  if (counts.full_body === 0) {
    allowedTemplates.push('two_piece');
  }
  if (counts.upper_body === 0 && counts.lower_body === 0) {
    allowedTemplates.push('full_piece');
  }

  return {
    valid: true,
    allowedTemplates,
    details: [],
  };
}

/**
 * Verifica que una lista final de elementos de outfit cumpla exactamente:
 * - Plantilla A (1 upper_body + 1 lower_body + 1 footwear) O Plantilla B (1 full_body + 1 footwear)
 * - Sin mezclar full_body con upper_body/lower_body
 * - Sin prendas duplicadas
 * - outerwear <= 1 y accessory <= 2
 * - Posiciones consecutivas desde 1
 */
function validateOutfitElementsStructure(elements = []) {
  if (!Array.isArray(elements) || elements.length === 0) {
    return { valid: false, reason: 'El outfit no contiene elementos.' };
  }

  const counts = {
    upper_body: 0,
    lower_body: 0,
    full_body: 0,
    outerwear: 0,
    footwear: 0,
    accessory: 0,
  };
  const seenGarments = new Set();

  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    if (!el || !isValidOutfitRole(el.role)) {
      return { valid: false, reason: 'Elemento con rol inválido.' };
    }
    if (el.position !== i + 1) {
      return { valid: false, reason: 'Las posiciones de los elementos deben ser consecutivas desde 1.' };
    }
    const elementType = el.type || 'wardrobe_garment';
    if (elementType === 'wardrobe_garment') {
      if (el.garmentId === undefined || el.garmentId === null || String(el.garmentId).trim() === '') {
        return { valid: false, reason: 'Cada prenda propia del outfit debe tener un identificador válido.' };
      }
      const gId = String(el.garmentId);
      if (seenGarments.has(gId)) {
        return { valid: false, reason: 'No se permite repetir la misma prenda en un outfit.' };
      }
      seenGarments.add(gId);
    }
    counts[el.role] += 1;
  }

  if (counts.footwear !== 1) {
    return { valid: false, reason: 'El outfit debe incluir exactamente un calzado.' };
  }
  if (counts.outerwear > ROLE_MAX_COUNT.outerwear) {
    return { valid: false, reason: 'El outfit admite como máximo una prenda de abrigo.' };
  }
  if (counts.accessory > ROLE_MAX_COUNT.accessory) {
    return { valid: false, reason: 'El outfit admite como máximo dos accesorios.' };
  }

  const isTemplateA =
    counts.upper_body === 1 && counts.lower_body === 1 && counts.full_body === 0;
  const isTemplateB =
    counts.full_body === 1 && counts.upper_body === 0 && counts.lower_body === 0;

  if (!isTemplateA && !isTemplateB) {
    return {
      valid: false,
      reason: 'El outfit debe cumplir la plantilla de dos piezas o la plantilla de prenda completa.',
    };
  }

  return {
    valid: true,
    template: isTemplateA ? 'two_piece' : 'full_piece',
  };
}

/**
 * Construye un diagnóstico estructurado compatible con `errorHandler.js` (`details: [...]`)
 * indicando los `outfitRole` faltantes cuando no se puede armar ningún outfit válido.
 */
function diagnoseInsufficientWardrobe({
  byRole,
  allowedTemplates = ['two_piece', 'full_piece'],
  excludedByFiltersCount = 0,
}) {
  const hasUpper = (byRole.upper_body || []).length > 0;
  const hasLower = (byRole.lower_body || []).length > 0;
  const hasFull = (byRole.full_body || []).length > 0;
  const hasFootwear = (byRole.footwear || []).length > 0;

  const canBuildTwoPiece = allowedTemplates.includes('two_piece') && hasUpper && hasLower && hasFootwear;
  const canBuildFullPiece = allowedTemplates.includes('full_piece') && hasFull && hasFootwear;

  if (canBuildTwoPiece || canBuildFullPiece) {
    return [];
  }

  const filterHint =
    excludedByFiltersCount > 0
      ? ' (algunas prendas disponibles fueron excluidas por los filtros de esta solicitud)'
      : '';

  const details = [];
  const addedRoles = new Set();

  function addMissingRole(role, customMessage) {
    if (addedRoles.has(role)) return;
    addedRoles.add(role);
    details.push({
      field: 'outfitRole',
      role,
      message: customMessage || `Falta al menos una prenda disponible en ${ROLE_LABELS_ES[role]}${filterHint}.`,
    });
  }

  const allowsTwo = allowedTemplates.includes('two_piece');
  const allowsFull = allowedTemplates.includes('full_piece');

  if (!hasFootwear) {
    addMissingRole('footwear');
  }

  if (allowsTwo && !allowsFull) {
    // La usuaria fijó una prenda de parte superior o inferior -> solo aplica Plantilla A
    if (!hasUpper) addMissingRole('upper_body');
    if (!hasLower) addMissingRole('lower_body');
  } else if (allowsFull && !allowsTwo) {
    // La usuaria fijó un vestido/enterizo -> solo aplica Plantilla B
    if (!hasFull) addMissingRole('full_body');
  } else {
    // Ambas plantillas son posibles; si no hay ni (upper+lower) ni full_body
    const hasBaseClothes = (hasUpper && hasLower) || hasFull;
    if (!hasBaseClothes) {
      if (!hasUpper && !hasLower) {
        addMissingRole(
          'upper_body',
          `Falta al menos una prenda disponible en ${ROLE_LABELS_ES.upper_body} (o una prenda completa en ${ROLE_LABELS_ES.full_body})${filterHint}.`
        );
        addMissingRole(
          'lower_body',
          `Falta al menos una prenda disponible en ${ROLE_LABELS_ES.lower_body} (o una prenda completa en ${ROLE_LABELS_ES.full_body})${filterHint}.`
        );
        addMissingRole(
          'full_body',
          `Como alternativa a dos piezas, puedes registrar una prenda disponible en ${ROLE_LABELS_ES.full_body}${filterHint}.`
        );
      } else if (hasUpper && !hasLower) {
        addMissingRole(
          'lower_body',
          `Tienes parte superior disponible, pero falta al menos una prenda disponible en ${ROLE_LABELS_ES.lower_body} (o en ${ROLE_LABELS_ES.full_body})${filterHint}.`
        );
      } else if (!hasUpper && hasLower) {
        addMissingRole(
          'upper_body',
          `Tienes parte inferior disponible, pero falta al menos una prenda disponible en ${ROLE_LABELS_ES.upper_body} (o en ${ROLE_LABELS_ES.full_body})${filterHint}.`
        );
      }
    }
  }

  return details;
}

module.exports = {
  VALID_ROLES,
  ROLE_LABELS_ES,
  ROLE_MAX_COUNT,
  ROLE_DISPLAY_ORDER,
  isValidOutfitRole,
  validateIncludedGarmentsStructure,
  validateOutfitElementsStructure,
  diagnoseInsufficientWardrobe,
};
