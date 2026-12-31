'use strict';

/**
 * Reglas obligatorias deterministas previas a cualquier generación (M5/rules — Etapa 7).
 * Componente 100% puro: defensa en profundidad sobre propiedad, disponibilidad,
 * eliminación lógica, exclusiones explícitas, colores evitados y prendas obligatorias.
 */

const {
  VALID_ROLES,
  isValidOutfitRole,
  validateIncludedGarmentsStructure,
} = require('./outfitStructure');

function createEmptyByRole() {
  return {
    upper_body: [],
    lower_body: [],
    full_body: [],
    outerwear: [],
    footwear: [],
    accessory: [],
  };
}

/**
 * Filtra y valida prendas elegibles aplicando estrictamente las reglas obligatorias.
 *
 * @param {object} input
 * @param {string} input.userId
 * @param {Array<object>} input.availableGarments
 * @param {Array<object>} [input.includedGarments]
 * @param {object} [input.request]
 */
function applyMandatoryRules({
  userId,
  availableGarments = [],
  includedGarments = [],
  request = {},
}) {
  const ownerId = String(userId);
  const additional = request.additionalPreferences || {};
  const excludedIds = new Set((additional.excludedGarmentIds || []).map(String));
  const avoidColors = new Set(additional.avoidColors || []);
  const requestedIncludedIds = new Set((additional.includedGarmentIds || []).map(String));

  // 1. Defensa en profundidad: propiedad, disponibilidad, no eliminada, rol válido y sin duplicados
  const validOwnedAvailable = [];
  const seenIds = new Set();

  for (const garment of availableGarments) {
    if (!garment) continue;
    const gId = String(garment.id);
    if (seenIds.has(gId)) continue;
    if (String(garment.userId) !== ownerId) continue;
    if (garment.status !== 'available') continue;
    if (garment.isDeleted === true) continue;
    if (!isValidOutfitRole(garment.outfitRole)) continue;

    seenIds.add(gId);
    validOwnedAvailable.push(garment);
  }

  // 2. Validar prendas obligatorias (includedGarments)
  const resolvedIncluded = [];
  const seenIncluded = new Set();
  const includedConflictDetails = [];

  for (const garment of includedGarments) {
    if (!garment) continue;
    const gId = String(garment.id);
    if (seenIncluded.has(gId)) {
      includedConflictDetails.push({
        field: 'additionalPreferences.includedGarmentIds',
        message: 'No se permiten prendas obligatorias duplicadas.',
      });
      continue;
    }
    seenIncluded.add(gId);

    if (String(garment.userId) !== ownerId) {
      includedConflictDetails.push({
        field: 'additionalPreferences.includedGarmentIds',
        message: 'Una prenda obligatoria no pertenece a la usuaria autenticada.',
      });
      continue;
    }

    if (garment.status !== 'available' || garment.isDeleted === true) {
      includedConflictDetails.push({
        field: 'additionalPreferences.includedGarmentIds',
        message: `La prenda obligatoria "${garment.name || gId}" no está disponible.`,
      });
      continue;
    }

    if (excludedIds.has(gId)) {
      includedConflictDetails.push({
        field: 'additionalPreferences.includedGarmentIds',
        message: 'Una misma prenda no puede estar simultáneamente en incluidas y excluidas.',
      });
      continue;
    }

    if (avoidColors.has(garment.mainColor)) {
      includedConflictDetails.push({
        field: 'additionalPreferences.includedGarmentIds',
        role: garment.outfitRole,
        message: `La prenda obligatoria "${garment.name || gId}" tiene un color principal incluido en los colores evitados de esta solicitud.`,
      });
      continue;
    }

    resolvedIncluded.push(garment);
  }

  // Si se pidieron includedGarmentIds pero no se resolvieron todos en available/includedGarments
  if (requestedIncludedIds.size > 0 && resolvedIncluded.length < requestedIncludedIds.size && includedConflictDetails.length === 0) {
    includedConflictDetails.push({
      field: 'additionalPreferences.includedGarmentIds',
      message: 'Una o más prendas obligatorias no cumplen las reglas de disponibilidad.',
    });
  }

  if (includedConflictDetails.length > 0) {
    return {
      ok: false,
      errorCode: 'INVALID_OUTFIT_STRUCTURE',
      message: 'Las prendas obligatorias indicadas presentan un conflicto con las restricciones de la solicitud.',
      details: includedConflictDetails,
    };
  }

  // Validar compatibilidad estructural de las prendas obligatorias
  const structureCheck = validateIncludedGarmentsStructure(resolvedIncluded);
  if (!structureCheck.valid) {
    return {
      ok: false,
      errorCode: 'INVALID_OUTFIT_STRUCTURE',
      message: 'Las prendas obligatorias seleccionadas no pueden combinarse en un outfit estructuralmente válido.',
      details: structureCheck.details,
    };
  }

  // 3. Aplicar exclusiones explícitas de la solicitud (excludedGarmentIds + avoidColors)
  const eligibleGarments = [];
  let excludedByFiltersCount = 0;

  for (const garment of validOwnedAvailable) {
    const gId = String(garment.id);
    if (excludedIds.has(gId) || avoidColors.has(garment.mainColor)) {
      excludedByFiltersCount += 1;
      continue;
    }
    eligibleGarments.push(garment);
  }

  // Asegurar que las prendas obligatorias estén presentes en eligibleGarments
  const eligibleIds = new Set(eligibleGarments.map((g) => String(g.id)));
  for (const inc of resolvedIncluded) {
    if (!eligibleIds.has(String(inc.id))) {
      eligibleGarments.push(inc);
      eligibleIds.add(String(inc.id));
    }
  }

  // 4. Agrupar por `rol_outfit`
  const byRole = createEmptyByRole();
  const includedByRole = createEmptyByRole();

  for (const g of eligibleGarments) {
    if (VALID_ROLES.includes(g.outfitRole)) {
      byRole[g.outfitRole].push(g);
    }
  }

  for (const inc of resolvedIncluded) {
    if (VALID_ROLES.includes(inc.outfitRole)) {
      includedByRole[inc.outfitRole].push(inc);
    }
  }

  return {
    ok: true,
    eligibleGarments,
    byRole,
    includedByRole,
    includedGarments: resolvedIncluded,
    allowedTemplates: structureCheck.allowedTemplates,
    excludedByFiltersCount,
  };
}

module.exports = {
  applyMandatoryRules,
};
