'use strict';

/**
 * Catálogos cerrados y rangos oficiales para M7 (Avatar y medidas corporales opcionales).
 * Identificadores y claves de API en inglés; mensajes visibles al usuario en español.
 */

const AVATAR_TYPE_VALUES = Object.freeze(['generic', 'custom']);

const SKIN_TONE_VALUES = Object.freeze([
  'porcelain',
  'fair',
  'light',
  'medium',
  'tan',
  'deep',
  'rich',
]);

const HAIR_STYLE_VALUES = Object.freeze([
  'short',
  'bob',
  'medium_straight',
  'long_straight',
  'wavy',
  'curly',
  'braids',
  'bun',
  'ponytail',
  'bald',
]);

const HAIR_COLOR_VALUES = Object.freeze([
  'black',
  'dark_brown',
  'brown',
  'auburn',
  'blonde',
  'platinum',
  'gray',
  'pastel_lavender',
]);

const FACE_SHAPE_VALUES = Object.freeze([
  'oval',
  'round',
  'heart',
  'square',
  'oblong',
]);

const BODY_PROPORTIONS_VALUES = Object.freeze([
  'petite',
  'straight',
  'balanced',
  'curvy',
  'athletic',
]);

const APPROXIMATE_HEIGHT_VALUES = Object.freeze([
  'short',
  'average',
  'tall',
]);

const AVATAR_ACCESSORY_VALUES = Object.freeze([
  'glasses',
  'sunglasses',
  'earrings',
  'necklace',
  'headband',
]);

const MAX_AVATAR_ACCESSORIES = 3;

const AVATAR_CONFIGURATION_KEYS = Object.freeze([
  'skinTone',
  'hairStyle',
  'hairColor',
  'faceShape',
  'bodyProportions',
  'approximateHeight',
  'accessories',
]);

const HEIGHT_RANGE = Object.freeze({
  min: 50,
  max: 260,
  unit: 'cm',
  label: 'altura',
});

const OTHER_MEASUREMENT_RANGES = Object.freeze({
  bust: Object.freeze({ min: 50, max: 180, unit: 'cm', label: 'busto' }),
  waist: Object.freeze({ min: 40, max: 170, unit: 'cm', label: 'cintura' }),
  hips: Object.freeze({ min: 50, max: 190, unit: 'cm', label: 'cadera' }),
  shoulders: Object.freeze({ min: 25, max: 75, unit: 'cm', label: 'hombros' }),
  inseam: Object.freeze({ min: 40, max: 120, unit: 'cm', label: 'entrepierna' }),
  shoeSize: Object.freeze({ min: 30, max: 50, unit: 'EU', label: 'talla de calzado' }),
});

const OTHER_MEASUREMENT_KEYS = Object.freeze(Object.keys(OTHER_MEASUREMENT_RANGES));

module.exports = {
  AVATAR_TYPE_VALUES,
  SKIN_TONE_VALUES,
  HAIR_STYLE_VALUES,
  HAIR_COLOR_VALUES,
  FACE_SHAPE_VALUES,
  BODY_PROPORTIONS_VALUES,
  APPROXIMATE_HEIGHT_VALUES,
  AVATAR_ACCESSORY_VALUES,
  MAX_AVATAR_ACCESSORIES,
  AVATAR_CONFIGURATION_KEYS,
  HEIGHT_RANGE,
  OTHER_MEASUREMENT_RANGES,
  OTHER_MEASUREMENT_KEYS,
};
