/**
 * Configuración central y catálogos oficiales de ClawSET (Etapa 6).
 * Valores internos en inglés; etiquetas visibles en español.
 */

export const API_BASE_URL = '';

export const ROUTES = Object.freeze({
  WELCOME: '/index.html',
  REGISTER: '/pages/register.html',
  LOGIN: '/pages/login.html',
  ONBOARDING: '/pages/onboarding.html',
  DASHBOARD: '/pages/dashboard.html',
  PROFILE: '/pages/profile.html',
  WARDROBE: '/pages/wardrobe.html',
  GARMENT_FORM: '/pages/garment-form.html',
  GARMENT_DETAIL: '/pages/garment-detail.html',
  STYLIST: '/pages/stylist.html',
  OUTFITS: '/pages/outfits.html',
  OUTFIT_DETAIL: '/pages/outfit-detail.html',
  OUTFIT_EDIT: '/pages/outfit-edit.html',
  AVATAR: '/pages/avatar.html',
});

export const PASSWORD_RULES = Object.freeze({
  MIN_LENGTH: 12,
  MAX_LENGTH: 128,
});

export const UPLOAD_RULES = Object.freeze({
  MAX_BYTES: 5 * 1024 * 1024, // 5 MB
  ALLOWED_MIME_TYPES: Object.freeze(['image/jpeg', 'image/png', 'image/webp']),
  ALLOWED_EXTENSIONS: Object.freeze(['.jpg', '.jpeg', '.png', '.webp']),
});

export const PROFILE_LIMITS = Object.freeze({
  MAX_SECONDARY_STYLES: 4,
  MAX_PREFERRED_FITS: 5,
  MAX_FREE_TEXT_LENGTH: 300,
});

export const STYLE_CATALOG = Object.freeze([
  { value: 'casual', label: 'Casual' },
  { value: 'minimalist', label: 'Minimalista' },
  { value: 'classic', label: 'Clásico' },
  { value: 'elegant', label: 'Elegante' },
  { value: 'romantic', label: 'Romántico' },
  { value: 'streetwear', label: 'Urbano' },
  { value: 'sporty', label: 'Deportivo' },
  { value: 'bohemian', label: 'Bohemio' },
  { value: 'edgy', label: 'Alternativo' },
  { value: 'preppy', label: 'Preppy' },
]);

export const COLOR_CATALOG = Object.freeze([
  { value: 'black', label: 'Negro', hex: '#1D1B20' },
  { value: 'white', label: 'Blanco', hex: '#FFFFFF' },
  { value: 'gray', label: 'Gris', hex: '#8B8691' },
  { value: 'beige', label: 'Beige', hex: '#D9CBB8' },
  { value: 'brown', label: 'Marrón', hex: '#7A5230' },
  { value: 'blue', label: 'Azul', hex: '#3B6EA5' },
  { value: 'green', label: 'Verde', hex: '#3C7A57' },
  { value: 'red', label: 'Rojo', hex: '#B83232' },
  { value: 'pink', label: 'Rosado', hex: '#D97A9E' },
  { value: 'purple', label: 'Morado', hex: '#6F4E9C' },
  { value: 'yellow', label: 'Amarillo', hex: '#DFC047' },
  { value: 'orange', label: 'Naranja', hex: '#D97236' },
]);

export const SEASON_CATALOG = Object.freeze([
  { value: 'spring', label: 'Primavera' },
  { value: 'summer', label: 'Verano' },
  { value: 'autumn', label: 'Otoño' },
  { value: 'winter', label: 'Invierno' },
  { value: 'all_season', label: 'Todo el año' },
]);

export const GARMENT_STATUS_CATALOG = Object.freeze([
  { value: 'available', label: 'Disponible' },
  { value: 'unavailable', label: 'No disponible' },
]);

export const DESIRED_FEELINGS_CATALOG = Object.freeze([
  { value: 'elegant_sophisticated', label: 'Elegante y sofisticada' },
  { value: 'comfortable_relaxed', label: 'Cómoda y relajada' },
  { value: 'confident_authentic', label: 'Segura y auténtica' },
  { value: 'creative_original', label: 'Creativa y original' },
  { value: 'modern_trendy', label: 'Moderna y a la moda' },
  { value: 'classic_timeless', label: 'Clásica y atemporal' },
  { value: 'feminine_delicate', label: 'Femenina y delicada' },
  { value: 'bold_striking', label: 'Atrevida y llamativa' },
]);

export const COMFORT_LEVEL_CATALOG = Object.freeze([
  { value: 'high', label: 'Muy importante: priorizo sentirme cómoda' },
  { value: 'medium', label: 'Equilibrada: busco balance entre comodidad y estética' },
  { value: 'low', label: 'Secundaria: priorizo la estética aunque sea menos cómoda' },
]);

export const PREFERRED_FITS_CATALOG = Object.freeze([
  { value: 'relaxed', label: 'Holgadas o relajadas' },
  { value: 'fitted', label: 'Ajustadas o entalladas' },
  { value: 'oversized', label: 'Oversize' },
  { value: 'straight_cut', label: 'Corte recto' },
  { value: 'tailored', label: 'Estructuradas o sastreras' },
  { value: 'high_rise', label: 'Tiro alto' },
  { value: 'mid_rise', label: 'Tiro medio' },
  { value: 'cropped', label: 'Prendas cortas (cropped)' },
  { value: 'full_length', label: 'Largo completo' },
  { value: 'more_coverage', label: 'Mayor cobertura' },
]);

export const FREQUENT_OCCASIONS_CATALOG = Object.freeze([
  { value: 'daily', label: 'Uso diario / casual' },
  { value: 'work_study', label: 'Trabajo o estudios' },
  { value: 'formal_events', label: 'Eventos formales' },
  { value: 'parties', label: 'Fiestas o salidas nocturnas' },
  { value: 'dates', label: 'Citas o salidas especiales' },
  { value: 'sports', label: 'Deporte o actividad física' },
  { value: 'travel', label: 'Viajes' },
]);

export const QUESTIONNAIRE_STATUS_LABELS = Object.freeze({
  pending: 'Pendiente',
  skipped: 'Omitido por ahora',
  completed: 'Completado',
});

export const WEATHER_CONDITION_CATALOG = Object.freeze([
  { value: 'sunny', label: 'Soleado' },
  { value: 'cloudy', label: 'Nublado' },
  { value: 'rainy', label: 'Lluvioso' },
  { value: 'windy', label: 'Ventoso' },
  { value: 'cold', label: 'Frío' },
  { value: 'hot', label: 'Caluroso' },
  { value: 'mild', label: 'Templado' },
]);

export const OUTFIT_ROLE_LABELS = Object.freeze({
  upper_body: 'Parte superior',
  lower_body: 'Parte inferior',
  full_body: 'Prenda completa',
  outerwear: 'Abrigo / Chaqueta',
  footwear: 'Calzado',
  accessory: 'Accesorio',
});

export const STYLIST_REQUEST_STATUS_LABELS = Object.freeze({
  pending: 'Pendiente',
  processing: 'Procesando',
  completed: 'Completada',
  failed: 'Sin resultados',
});

export const EXTERNAL_AVAILABILITY_CATALOG = Object.freeze([
  { value: 'available', label: 'Disponible' },
  { value: 'out_of_stock', label: 'Agotado' },
  { value: 'unknown', label: 'Disponibilidad sin confirmar' },
  { value: 'unavailable', label: 'No disponible' },
]);

function buildLabelMap(items) {
  return Object.freeze(
    items.reduce((acc, item) => {
      acc[item.value] = item.label;
      return acc;
    }, {})
  );
}

export const STYLE_LABELS = buildLabelMap(STYLE_CATALOG);
export const COLOR_LABELS = buildLabelMap(COLOR_CATALOG);
export const COLOR_HEX = Object.freeze(
  COLOR_CATALOG.reduce((acc, item) => {
    acc[item.value] = item.hex;
    return acc;
  }, {})
);
export const SEASON_LABELS = buildLabelMap(SEASON_CATALOG);
export const GARMENT_STATUS_LABELS = buildLabelMap(GARMENT_STATUS_CATALOG);
export const DESIRED_FEELINGS_LABELS = buildLabelMap(DESIRED_FEELINGS_CATALOG);
export const COMFORT_LEVEL_LABELS = buildLabelMap(COMFORT_LEVEL_CATALOG);
export const PREFERRED_FITS_LABELS = buildLabelMap(PREFERRED_FITS_CATALOG);
export const FREQUENT_OCCASIONS_LABELS = buildLabelMap(FREQUENT_OCCASIONS_CATALOG);
export const WEATHER_CONDITION_LABELS = buildLabelMap(WEATHER_CONDITION_CATALOG);
export const EXTERNAL_AVAILABILITY_LABELS = buildLabelMap(EXTERNAL_AVAILABILITY_CATALOG);

export function getStyleLabel(value) {
  return STYLE_LABELS[value] || value || 'Sin definir';
}

export function getColorLabel(value) {
  return COLOR_LABELS[value] || value || 'Sin definir';
}

export function getSeasonLabel(value) {
  return SEASON_LABELS[value] || value || '';
}

export function getGarmentStatusLabel(value) {
  return GARMENT_STATUS_LABELS[value] || value || '';
}

export function getQuestionnaireStatusLabel(status) {
  return QUESTIONNAIRE_STATUS_LABELS[status] || 'Pendiente';
}

export function getOccasionLabel(value) {
  return FREQUENT_OCCASIONS_LABELS[value] || value || 'Sin definir';
}

export function getWeatherConditionLabel(value) {
  return WEATHER_CONDITION_LABELS[value] || value || '';
}

export function getOutfitRoleLabel(role) {
  return OUTFIT_ROLE_LABELS[role] || role || '';
}

export function getStylistRequestStatusLabel(status) {
  return STYLIST_REQUEST_STATUS_LABELS[status] || status || '';
}

export function getExternalAvailabilityLabel(status) {
  if (!status || typeof status !== 'string') {
    return EXTERNAL_AVAILABILITY_LABELS.unknown;
  }
  return EXTERNAL_AVAILABILITY_LABELS[status] || EXTERNAL_AVAILABILITY_LABELS.unknown;
}

/* ==========================================================================
   Catálogos cerrados de M7 — Avatar paramétrico 2D y medidas corporales
   ========================================================================== */

export const AVATAR_MAX_ACCESSORIES = 3;

export const AVATAR_SKIN_TONES = Object.freeze([
  { value: 'porcelain', label: 'Porcelana', hex: '#F9EAE1', shade: '#E8CFC1' },
  { value: 'fair', label: 'Muy claro', hex: '#F2D6C3', shade: '#DFB99F' },
  { value: 'light', label: 'Claro', hex: '#E6BC9E', shade: '#CFA07E' },
  { value: 'medium', label: 'Medio', hex: '#CE9A75', shade: '#B6805B' },
  { value: 'tan', label: 'Bronceado', hex: '#B47B52', shade: '#99623C' },
  { value: 'deep', label: 'Oscuro', hex: '#875538', shade: '#6E4229' },
  { value: 'rich', label: 'Muy oscuro', hex: '#593624', shade: '#432617' },
]);

export const AVATAR_HAIR_STYLES = Object.freeze([
  { value: 'short', label: 'Corto' },
  { value: 'bob', label: 'Bob' },
  { value: 'medium_straight', label: 'Medio lacio' },
  { value: 'long_straight', label: 'Largo lacio' },
  { value: 'wavy', label: 'Ondulado' },
  { value: 'curly', label: 'Rizado' },
  { value: 'braids', label: 'Trenzas' },
  { value: 'bun', label: 'Moño alto' },
  { value: 'ponytail', label: 'Coleta' },
  { value: 'bald', label: 'Sin cabello' },
]);

export const AVATAR_HAIR_COLORS = Object.freeze([
  { value: 'black', label: 'Negro', hex: '#1E1B24', highlight: '#383344' },
  { value: 'dark_brown', label: 'Castaño oscuro', hex: '#3D281E', highlight: '#5A3D2E' },
  { value: 'brown', label: 'Castaño', hex: '#6A462F', highlight: '#895E42' },
  { value: 'auburn', label: 'Cobrizo', hex: '#8E3E29', highlight: '#B2573E' },
  { value: 'blonde', label: 'Rubio', hex: '#D4B06A', highlight: '#E7CA8C' },
  { value: 'platinum', label: 'Platino', hex: '#E6E1D9', highlight: '#F6F3EE' },
  { value: 'gray', label: 'Gris / Plata', hex: '#908B98', highlight: '#B3AEBC' },
  { value: 'pastel_lavender', label: 'Lavanda pastel', hex: '#B39BD6', highlight: '#D1C0EB' },
]);

export const AVATAR_FACE_SHAPES = Object.freeze([
  { value: 'oval', label: 'Ovalado' },
  { value: 'round', label: 'Redondo' },
  { value: 'heart', label: 'Corazón' },
  { value: 'square', label: 'Cuadrado' },
  { value: 'oblong', label: 'Alargado' },
]);

export const AVATAR_BODY_PROPORTIONS = Object.freeze([
  { value: 'petite', label: 'Menuda' },
  { value: 'straight', label: 'Recta' },
  { value: 'balanced', label: 'Equilibrada' },
  { value: 'curvy', label: 'Con curvas' },
  { value: 'athletic', label: 'Atlética' },
]);

export const AVATAR_APPROXIMATE_HEIGHTS = Object.freeze([
  { value: 'short', label: 'Baja' },
  { value: 'average', label: 'Media' },
  { value: 'tall', label: 'Alta' },
]);

export const AVATAR_ACCESSORIES = Object.freeze([
  { value: 'glasses', label: 'Lentes ópticos' },
  { value: 'sunglasses', label: 'Lentes de sol' },
  { value: 'earrings', label: 'Aretes' },
  { value: 'necklace', label: 'Collar' },
  { value: 'headband', label: 'Vincha / Diadema' },
]);

export const MEASUREMENT_FIELDS = Object.freeze([
  {
    key: 'height',
    isRoot: true,
    label: 'Altura corporal',
    unit: 'cm',
    min: 50,
    max: 260,
    step: '0.1',
    placeholder: 'Ej. 165',
  },
  {
    key: 'bust',
    isRoot: false,
    label: 'Busto',
    unit: 'cm',
    min: 50,
    max: 180,
    step: '0.1',
    placeholder: 'Ej. 88',
  },
  {
    key: 'waist',
    isRoot: false,
    label: 'Cintura',
    unit: 'cm',
    min: 40,
    max: 170,
    step: '0.1',
    placeholder: 'Ej. 66',
  },
  {
    key: 'hips',
    isRoot: false,
    label: 'Cadera',
    unit: 'cm',
    min: 50,
    max: 190,
    step: '0.1',
    placeholder: 'Ej. 94',
  },
  {
    key: 'shoulders',
    isRoot: false,
    label: 'Hombros',
    unit: 'cm',
    min: 25,
    max: 75,
    step: '0.1',
    placeholder: 'Ej. 39',
  },
  {
    key: 'inseam',
    isRoot: false,
    label: 'Entrepierna',
    unit: 'cm',
    min: 40,
    max: 120,
    step: '0.1',
    placeholder: 'Ej. 76',
  },
  {
    key: 'shoeSize',
    isRoot: false,
    label: 'Calzado',
    unit: 'EU',
    min: 30,
    max: 50,
    step: '0.5',
    placeholder: 'Ej. 38',
  },
]);

export const AVATAR_SKIN_TONE_LABELS = buildLabelMap(AVATAR_SKIN_TONES);
export const AVATAR_HAIR_STYLE_LABELS = buildLabelMap(AVATAR_HAIR_STYLES);
export const AVATAR_HAIR_COLOR_LABELS = buildLabelMap(AVATAR_HAIR_COLORS);
export const AVATAR_FACE_SHAPE_LABELS = buildLabelMap(AVATAR_FACE_SHAPES);
export const AVATAR_BODY_PROPORTIONS_LABELS = buildLabelMap(AVATAR_BODY_PROPORTIONS);
export const AVATAR_APPROXIMATE_HEIGHT_LABELS = buildLabelMap(AVATAR_APPROXIMATE_HEIGHTS);
export const AVATAR_ACCESSORY_LABELS = buildLabelMap(AVATAR_ACCESSORIES);
