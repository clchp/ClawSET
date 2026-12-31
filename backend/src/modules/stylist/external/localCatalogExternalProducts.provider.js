'use strict';

/**
 * Adaptador `local_catalog` para productos externos de demostración (Etapa 10.2).
 *
 * - Sin llamadas a Internet ni scraping.
 * - Filtrado y ordenamiento estrictamente deterministas.
 * - Deduplicación por `id` y `providerProductId`.
 * - Límite de resultados validado mediante el contrato común.
 */

const {
  validateSearchContext,
  normalizeExternalProduct,
  buildProviderSearchResult,
} = require('./externalProductProvider.contract');
const { LOCAL_DEMO_CATALOG_ITEMS } = require('./localCatalog.data');

const PROVIDER_ID = 'local_catalog';

function itemMatchesContext(item, ctx) {
  if (ctx.outfitRole && item.outfitRole !== ctx.outfitRole) {
    return false;
  }

  if (ctx.avoidColors.length > 0 && item.mainColor && ctx.avoidColors.includes(item.mainColor)) {
    return false;
  }

  if (ctx.compatibleColors.length > 0) {
    if (!item.mainColor || !ctx.compatibleColors.includes(item.mainColor)) {
      return false;
    }
  }

  if (ctx.associatedStyles.length > 0) {
    const itemStyles = Array.isArray(item.associatedStyles) ? item.associatedStyles : [];
    const hasStyleMatch = ctx.associatedStyles.some((style) => itemStyles.includes(style));
    if (!hasStyleMatch) {
      return false;
    }
  }

  if (ctx.occasion) {
    const itemOccasions = Array.isArray(item.recommendedOccasions)
      ? item.recommendedOccasions
      : [];
    if (!itemOccasions.includes(ctx.occasion)) {
      return false;
    }
  }

  if (ctx.seasons.length > 0) {
    const itemSeasons = Array.isArray(item.seasons) ? item.seasons : [];
    const hasSeasonMatch =
      itemSeasons.includes('all_season') ||
      ctx.seasons.some((season) => itemSeasons.includes(season));
    if (!hasSeasonMatch) {
      return false;
    }
  }

  if (ctx.material && item.material !== ctx.material) {
    return false;
  }

  if (ctx.pattern && item.pattern !== ctx.pattern) {
    return false;
  }

  return true;
}

function computeDeterministicScore(item, ctx) {
  let score = 0;

  // Prioridad de color según orden recibido en compatibleColors
  if (ctx.compatibleColors.length > 0 && item.mainColor) {
    const colorIdx = ctx.compatibleColors.indexOf(item.mainColor);
    if (colorIdx !== -1) {
      score += Math.max(10, 30 - colorIdx * 4);
    }
  }

  // Cantidad de estilos coincidentes
  if (ctx.associatedStyles.length > 0 && Array.isArray(item.associatedStyles)) {
    const styleHits = ctx.associatedStyles.filter((style) =>
      item.associatedStyles.includes(style)
    ).length;
    score += styleHits * 15;
  }

  // Coincidencia exacta de temporada sobre all_season
  if (ctx.seasons.length > 0 && Array.isArray(item.seasons)) {
    const exactSeasonHit = ctx.seasons.some(
      (season) => season !== 'all_season' && item.seasons.includes(season)
    );
    if (exactSeasonHit) {
      score += 12;
    } else if (item.seasons.includes('all_season')) {
      score += 6;
    }
  }

  // Ocasión, material y patrón
  if (ctx.occasion && Array.isArray(item.recommendedOccasions)) {
    const occIdx = item.recommendedOccasions.indexOf(ctx.occasion);
    if (occIdx !== -1) {
      score += Math.max(8, 20 - occIdx * 3);
    }
  }

  if (ctx.material && item.material === ctx.material) {
    score += 10;
  }

  if (ctx.pattern && item.pattern === ctx.pattern) {
    score += 10;
  }

  return score;
}

function createLocalCatalogExternalProductsProvider(options = {}) {
  const catalogSource = Array.isArray(options.catalogItems)
    ? options.catalogItems
    : LOCAL_DEMO_CATALOG_ITEMS;

  return Object.freeze({
    id: PROVIDER_ID,

    isEnabled() {
      return true;
    },

    getMetadata() {
      return Object.freeze({
        id: PROVIDER_ID,
        enabled: true,
        mode: 'local_demo_catalog',
        isDemoCatalog: true,
        supportsLiveAvailability: false,
      });
    },

    async searchProducts(rawContext = {}) {
      const ctx = validateSearchContext(rawContext);

      // Deduplicación estricta por `id` y `providerProductId` antes de evaluar
      const seenIds = new Set();
      const seenProviderIds = new Set();
      const matched = [];

      for (const rawItem of catalogSource) {
        if (!itemMatchesContext(rawItem, ctx)) {
          continue;
        }

        const normalized = normalizeExternalProduct(rawItem);
        if (seenIds.has(normalized.id) || seenProviderIds.has(normalized.providerProductId)) {
          continue;
        }
        seenIds.add(normalized.id);
        seenProviderIds.add(normalized.providerProductId);

        matched.push({
          product: normalized,
          score: computeDeterministicScore(rawItem, ctx),
        });
      }

      // Orden determinista: mayor relevancia primero y desempate lexicográfico por `id`
      matched.sort((a, b) => {
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        return a.product.id.localeCompare(b.product.id, 'en');
      });

      const limitedProducts = matched.slice(0, ctx.limit).map((entry) => entry.product);

      return buildProviderSearchResult({
        ok: true,
        provider: PROVIDER_ID,
        enabled: true,
        products: limitedProducts,
        metadata: {
          isDemoCatalog: true,
          supportsLiveAvailability: false,
          totalMatched: matched.length,
        },
      });
    },
  });
}

module.exports = {
  createLocalCatalogExternalProductsProvider,
};
