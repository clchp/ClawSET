'use strict';

/**
 * Catálogos y reglas oficiales del Cuestionario v1 y preferencias declaradas de M2.
 * Valores internos en inglés (snake_case); textos visibles en español en PostgreSQL.
 */

const { STYLE_VALUES, COLOR_VALUES } = require('../../shared/catalogs/fashion.catalogs');

const DESIRED_FEELING_VALUES = Object.freeze([
  'elegant_sophisticated',
  'comfortable_relaxed',
  'confident_authentic',
  'creative_original',
  'modern_trendy',
  'classic_timeless',
  'feminine_delicate',
  'bold_striking',
]);

const COMFORT_LEVEL_VALUES = Object.freeze(['high', 'medium', 'low']);

const PREFERRED_FIT_VALUES = Object.freeze([
  'relaxed',
  'fitted',
  'oversized',
  'straight_cut',
  'tailored',
  'high_rise',
  'mid_rise',
  'cropped',
  'full_length',
  'more_coverage',
]);

const FREQUENT_OCCASION_VALUES = Object.freeze([
  'daily',
  'work_study',
  'formal_events',
  'parties',
  'dates',
  'sports',
  'travel',
]);

const MAX_SECONDARY_STYLES = 4;
const MAX_PREFERRED_FITS = 5;
const MAX_FREE_TEXT_LENGTH = 300;

const MANAGED_DECLARED_PREFERENCE_KEYS = Object.freeze([
  'desiredFeelings',
  'preferredColors',
  'avoidedColors',
  'avoidedStyles',
  'comfortLevel',
  'preferredFits',
  'avoidedDetails',
  'frequentOccasions',
  'styleGoal',
]);

const QUESTION_RULES_BY_CODE = Object.freeze({
  main_style: { required: true, maxSelections: 1 },
  secondary_styles: { required: false, maxSelections: MAX_SECONDARY_STYLES },
  desired_feelings: { required: false, maxSelections: null },
  preferred_colors: { required: false, maxSelections: null },
  avoided_colors: { required: false, maxSelections: null },
  avoided_styles: { required: false, maxSelections: null },
  comfort_level: { required: false, maxSelections: 1 },
  preferred_fits: { required: false, maxSelections: MAX_PREFERRED_FITS },
  avoided_details: { required: false, maxLength: MAX_FREE_TEXT_LENGTH },
  frequent_occasions: { required: false, maxSelections: null },
  style_goal: { required: false, maxLength: MAX_FREE_TEXT_LENGTH },
});

function createEmptyManagedDeclaredPreferences() {
  return {
    desiredFeelings: [],
    preferredColors: [],
    avoidedColors: [],
    avoidedStyles: [],
    comfortLevel: null,
    preferredFits: [],
    avoidedDetails: null,
    frequentOccasions: [],
    styleGoal: null,
  };
}

module.exports = {
  STYLE_VALUES,
  DESIRED_FEELING_VALUES,
  COLOR_VALUES,
  COMFORT_LEVEL_VALUES,
  PREFERRED_FIT_VALUES,
  FREQUENT_OCCASION_VALUES,
  MAX_SECONDARY_STYLES,
  MAX_PREFERRED_FITS,
  MAX_FREE_TEXT_LENGTH,
  MANAGED_DECLARED_PREFERENCE_KEYS,
  QUESTION_RULES_BY_CODE,
  createEmptyManagedDeclaredPreferences,
};
