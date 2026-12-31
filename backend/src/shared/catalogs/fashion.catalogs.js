'use strict';

/**
 * Catálogos compartidos de atributos de moda (valores internos en inglés snake_case).
 * Reutilizados por M2 (perfil) y M3 (armario) sin crear dependencias entre módulos.
 */

const STYLE_VALUES = Object.freeze([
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

const COLOR_VALUES = Object.freeze([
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

const SEASON_VALUES = Object.freeze([
  'spring',
  'summer',
  'autumn',
  'winter',
  'all_season',
]);

const GARMENT_STATUS_VALUES = Object.freeze(['available', 'unavailable']);

const OUTFIT_ROLE_VALUES = Object.freeze([
  'upper_body',
  'lower_body',
  'full_body',
  'outerwear',
  'footwear',
  'accessory',
]);

// Catálogo oficial de ocasiones compartido con M2 (profile.catalogs.js)
const OCCASION_VALUES = Object.freeze([
  'daily',
  'work_study',
  'formal_events',
  'parties',
  'dates',
  'sports',
  'travel',
]);

const WEATHER_CONDITION_VALUES = Object.freeze([
  'sunny',
  'cloudy',
  'rainy',
  'windy',
  'cold',
  'hot',
  'mild',
]);

const WEATHER_TEMP_MIN = -20;
const WEATHER_TEMP_MAX = 55;

module.exports = {
  STYLE_VALUES,
  COLOR_VALUES,
  SEASON_VALUES,
  GARMENT_STATUS_VALUES,
  OUTFIT_ROLE_VALUES,
  OCCASION_VALUES,
  WEATHER_CONDITION_VALUES,
  WEATHER_TEMP_MIN,
  WEATHER_TEMP_MAX,
};
