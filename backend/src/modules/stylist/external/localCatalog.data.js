'use strict';

/**
 * Catálogo local curado de demostración para ClawSET (Etapa 10.2).
 *
 * Reglas de honestidad y trazabilidad:
 * - Todos los elementos son productos de demostración (`isDemo: true`).
 * - No se inventan marcas reales, tiendas comerciales, precios no verificables ni enlaces de compra.
 * - `priceAtRecommendation` es `null` y `currency` es `null`.
 * - `availability` es `unknown` al no existir fuente de inventario en vivo.
 * - `originalUrl` e `imageUrl` son `null` y `imagePermission` es `false` (sin hotlinking ni scraping).
 * - Los valores de rol, color, estilo, temporada y ocasión siguen estrictamente los catálogos oficiales.
 */

const DEMO_BRAND = 'Catálogo de demostración ClawSET';
const DEMO_STORE = 'Catálogo local de demostración (sin tienda comercial)';
const DEMO_PROVIDER = 'local_catalog';

function buildDemoItem({
  code,
  name,
  outfitRole,
  mainColor,
  associatedStyles,
  seasons,
  material,
  pattern,
  occasions,
}) {
  return Object.freeze({
    id: `${DEMO_PROVIDER}:${code}`,
    providerProductId: code,
    provider: DEMO_PROVIDER,
    name,
    brand: DEMO_BRAND,
    store: DEMO_STORE,
    outfitRole,
    mainColor,
    associatedStyles: Object.freeze([...associatedStyles]),
    seasons: Object.freeze([...seasons]),
    material,
    pattern,
    priceAtRecommendation: null,
    currency: null,
    originalUrl: null,
    imageUrl: null,
    imagePermission: false,
    availability: 'unknown',
    isDemo: true,
    // Metadato interno de curaduría para filtrado por ocasión (no se expone fuera del DTO normalizado)
    recommendedOccasions: Object.freeze([...occasions]),
  });
}

const LOCAL_DEMO_CATALOG_ITEMS = Object.freeze([
  // ── upper_body (3) ─────────────────────────────────────────────────────────
  buildDemoItem({
    code: 'demo-upper-001',
    name: 'Camisa blanca estructurada de algodón (Demostración)',
    outfitRole: 'upper_body',
    mainColor: 'white',
    associatedStyles: ['classic', 'minimalist', 'elegant'],
    seasons: ['all_season'],
    material: 'cotton',
    pattern: 'solid',
    occasions: ['work_study', 'formal_events', 'dates', 'daily'],
  }),
  buildDemoItem({
    code: 'demo-upper-002',
    name: 'Polo básico negro de algodón peinado (Demostración)',
    outfitRole: 'upper_body',
    mainColor: 'black',
    associatedStyles: ['casual', 'minimalist', 'streetwear'],
    seasons: ['all_season'],
    material: 'cotton',
    pattern: 'solid',
    occasions: ['daily', 'travel', 'work_study'],
  }),
  buildDemoItem({
    code: 'demo-upper-003',
    name: 'Blusa beige fluida de lino (Demostración)',
    outfitRole: 'upper_body',
    mainColor: 'beige',
    associatedStyles: ['romantic', 'bohemian', 'minimalist'],
    seasons: ['spring', 'summer'],
    material: 'linen',
    pattern: 'solid',
    occasions: ['daily', 'dates', 'travel'],
  }),

  // ── lower_body (3) ─────────────────────────────────────────────────────────
  buildDemoItem({
    code: 'demo-lower-001',
    name: 'Pantalón sastre negro de tiro alto (Demostración)',
    outfitRole: 'lower_body',
    mainColor: 'black',
    associatedStyles: ['elegant', 'classic', 'minimalist'],
    seasons: ['all_season'],
    material: 'wool_blend',
    pattern: 'solid',
    occasions: ['work_study', 'formal_events', 'dates'],
  }),
  buildDemoItem({
    code: 'demo-lower-002',
    name: 'Jean recto azul clásico de denim (Demostración)',
    outfitRole: 'lower_body',
    mainColor: 'blue',
    associatedStyles: ['casual', 'classic', 'streetwear'],
    seasons: ['all_season'],
    material: 'denim',
    pattern: 'solid',
    occasions: ['daily', 'travel', 'work_study'],
  }),
  buildDemoItem({
    code: 'demo-lower-003',
    name: 'Falda midi beige plisada (Demostración)',
    outfitRole: 'lower_body',
    mainColor: 'beige',
    associatedStyles: ['romantic', 'elegant', 'preppy'],
    seasons: ['spring', 'summer', 'autumn'],
    material: 'polyester',
    pattern: 'solid',
    occasions: ['dates', 'parties', 'work_study'],
  }),

  // ── full_body (3) ──────────────────────────────────────────────────────────
  buildDemoItem({
    code: 'demo-full-001',
    name: 'Vestido midi negro minimalista (Demostración)',
    outfitRole: 'full_body',
    mainColor: 'black',
    associatedStyles: ['elegant', 'minimalist', 'classic'],
    seasons: ['all_season'],
    material: 'viscose',
    pattern: 'solid',
    occasions: ['formal_events', 'parties', 'dates'],
  }),
  buildDemoItem({
    code: 'demo-full-002',
    name: 'Vestido floral rosa fluido (Demostración)',
    outfitRole: 'full_body',
    mainColor: 'pink',
    associatedStyles: ['romantic', 'bohemian'],
    seasons: ['spring', 'summer'],
    material: 'cotton',
    pattern: 'floral',
    occasions: ['dates', 'daily', 'parties'],
  }),
  buildDemoItem({
    code: 'demo-full-003',
    name: 'Enterizo verde oliva de corte relajado (Demostración)',
    outfitRole: 'full_body',
    mainColor: 'green',
    associatedStyles: ['casual', 'minimalist', 'bohemian'],
    seasons: ['spring', 'summer', 'autumn'],
    material: 'linen',
    pattern: 'solid',
    occasions: ['daily', 'travel', 'dates'],
  }),

  // ── outerwear (3) ──────────────────────────────────────────────────────────
  buildDemoItem({
    code: 'demo-outer-001',
    name: 'Blazer gris estructurado de corte recto (Demostración)',
    outfitRole: 'outerwear',
    mainColor: 'gray',
    associatedStyles: ['classic', 'minimalist', 'elegant'],
    seasons: ['autumn', 'winter', 'spring'],
    material: 'wool_blend',
    pattern: 'solid',
    occasions: ['work_study', 'formal_events', 'dates'],
  }),
  buildDemoItem({
    code: 'demo-outer-002',
    name: 'Chaqueta bomber negra urbana (Demostración)',
    outfitRole: 'outerwear',
    mainColor: 'black',
    associatedStyles: ['streetwear', 'casual', 'edgy'],
    seasons: ['autumn', 'winter', 'spring'],
    material: 'nylon',
    pattern: 'solid',
    occasions: ['daily', 'travel', 'parties'],
  }),
  buildDemoItem({
    code: 'demo-outer-003',
    name: 'Gabardina beige ligera impermeable (Demostración)',
    outfitRole: 'outerwear',
    mainColor: 'beige',
    associatedStyles: ['classic', 'minimalist', 'preppy'],
    seasons: ['autumn', 'spring', 'winter'],
    material: 'cotton_blend',
    pattern: 'solid',
    occasions: ['work_study', 'daily', 'travel'],
  }),

  // ── footwear (3) ───────────────────────────────────────────────────────────
  buildDemoItem({
    code: 'demo-foot-001',
    name: 'Zapatillas blancas minimalistas de perfil bajo (Demostración)',
    outfitRole: 'footwear',
    mainColor: 'white',
    associatedStyles: ['casual', 'minimalist', 'sporty', 'streetwear'],
    seasons: ['all_season'],
    material: 'synthetic_leather',
    pattern: 'solid',
    occasions: ['daily', 'travel', 'sports', 'work_study'],
  }),
  buildDemoItem({
    code: 'demo-foot-002',
    name: 'Mocasines negros clásicos de suela lisa (Demostración)',
    outfitRole: 'footwear',
    mainColor: 'black',
    associatedStyles: ['classic', 'elegant', 'preppy', 'minimalist'],
    seasons: ['all_season'],
    material: 'leather',
    pattern: 'solid',
    occasions: ['work_study', 'formal_events', 'dates'],
  }),
  buildDemoItem({
    code: 'demo-foot-003',
    name: 'Botines marrones de caña media (Demostración)',
    outfitRole: 'footwear',
    mainColor: 'brown',
    associatedStyles: ['bohemian', 'casual', 'classic', 'edgy'],
    seasons: ['autumn', 'winter'],
    material: 'suede',
    pattern: 'solid',
    occasions: ['daily', 'dates', 'travel'],
  }),

  // ── accessory (3) ──────────────────────────────────────────────────────────
  buildDemoItem({
    code: 'demo-acc-001',
    name: 'Bolso estructurado negro minimalista (Demostración)',
    outfitRole: 'accessory',
    mainColor: 'black',
    associatedStyles: ['minimalist', 'classic', 'elegant'],
    seasons: ['all_season'],
    material: 'synthetic_leather',
    pattern: 'solid',
    occasions: ['work_study', 'formal_events', 'dates', 'daily'],
  }),
  buildDemoItem({
    code: 'demo-acc-002',
    name: 'Cinturón marrón clásico con hebilla discreta (Demostración)',
    outfitRole: 'accessory',
    mainColor: 'brown',
    associatedStyles: ['classic', 'casual', 'preppy', 'bohemian'],
    seasons: ['all_season'],
    material: 'leather',
    pattern: 'solid',
    occasions: ['daily', 'work_study', 'dates'],
  }),
  buildDemoItem({
    code: 'demo-acc-003',
    name: 'Pañuelo estampado rojo y crema (Demostración)',
    outfitRole: 'accessory',
    mainColor: 'red',
    associatedStyles: ['romantic', 'classic', 'elegant', 'bohemian'],
    seasons: ['spring', 'autumn', 'all_season'],
    material: 'silk_blend',
    pattern: 'patterned',
    occasions: ['dates', 'parties', 'daily', 'travel'],
  }),
]);

module.exports = {
  DEMO_BRAND,
  DEMO_STORE,
  DEMO_PROVIDER,
  LOCAL_DEMO_CATALOG_ITEMS,
};
