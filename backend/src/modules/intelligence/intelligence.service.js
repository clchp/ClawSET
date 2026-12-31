'use strict';

/**
 * Fachada pura del módulo M5 (Motor de inteligencia — Etapas 7 y 8B.3).
 * Sin dependencias hacia Express, PostgreSQL ni otros módulos de negocio (M1–M4, M6).
 */

const { applyMandatoryRules } = require('./rules/mandatoryRules');
const { validateOutfitElementsStructure } = require('./rules/outfitStructure');
const { generateControlledOutfits } = require('./recommendations/ruleBasedGenerator');
const { generateFuzzyRecommendedOutfits } = require('./recommendations/fuzzyOutfitRecommender');
const { loadFuzzyConfig } = require('./fuzzy/fuzzyEngine');
const { recalculateInferredPreferences } = require('./preferences/inferredPreferences.service');

function createIntelligenceService({ fuzzyConfig = null } = {}) {
  const resolvedFuzzyConfig = fuzzyConfig || loadFuzzyConfig();

  return {
    /**
     * Valida la estructura mínima de una lista final de elementos de outfit (M5/rules).
     */
    validateOutfitStructure(elements) {
      return validateOutfitElementsStructure(elements);
    },

    /**
     * Evalúa únicamente las reglas obligatorias deterministas sobre prendas propias (M5/rules).
     * Permite a M4 decidir antes de consultar proveedores externos si existen conflictos o roles faltantes.
     */
    evaluateMandatoryRules({
      userId,
      availableGarments = [],
      includedGarments = [],
      request = {},
    }) {
      return applyMandatoryRules({
        userId,
        availableGarments,
        includedGarments,
        request,
      });
    },

    /**
     * Recalcula de forma pura, determinista e idempotente las preferencias inferidas
     * a partir de las últimas 100 valoraciones almacenadas (M5/preferences — Etapa 9).
     */
    recalculateInferredPreferences(ratingRecords, options = {}) {
      return recalculateInferredPreferences(ratingRecords, options);
    },
    /**
     * Genera outfits mediante reglas obligatorias, validez estructural por `rol_outfit`,
     * evaluación de outfits completos con motor difuso Mamdani v1.1 y explicaciones en español (Etapas 8B.3 y 10.4).
     */
    generateOutfits({
      userId,
      request = {},
      profile = null,
      availableGarments = [],
      includedGarments = [],
      precomputedRules = null,
      externalByRole = null,
      externalMode = 'none',
    }) {
      // Paso 1: Reglas obligatorias (propiedad, disponibilidad, exclusiones, prendas obligatorias)
      const rulesResult =
        precomputedRules ||
        applyMandatoryRules({
          userId,
          availableGarments,
          includedGarments,
          request,
        });

      if (!rulesResult.ok) {
        return rulesResult;
      }

      // Paso 2..6: Combinaciones estructuralmente válidas -> motor difuso v1.1 -> diversificación -> explicaciones
      return generateFuzzyRecommendedOutfits({
        byRole: rulesResult.byRole,
        includedByRole: rulesResult.includedByRole,
        allowedTemplates: rulesResult.allowedTemplates,
        excludedByFiltersCount: rulesResult.excludedByFiltersCount,
        request,
        profile,
        fuzzyConfig: resolvedFuzzyConfig,
        externalByRole,
        externalMode,
      });
    },

    /**
     * Generación determinista de Etapa 7 (conservada para compatibilidad de pruebas unitarias de reglas base).
     */
    generateRuleBasedOutfits({
      userId,
      request = {},
      profile = null,
      availableGarments = [],
      includedGarments = [],
    }) {
      const rulesResult = applyMandatoryRules({
        userId,
        availableGarments,
        includedGarments,
        request,
      });

      if (!rulesResult.ok) {
        return rulesResult;
      }

      return generateControlledOutfits({
        byRole: rulesResult.byRole,
        includedByRole: rulesResult.includedByRole,
        allowedTemplates: rulesResult.allowedTemplates,
        excludedByFiltersCount: rulesResult.excludedByFiltersCount,
        request,
        profile,
      });
    },
  };
}

module.exports = {
  createIntelligenceService,
};
