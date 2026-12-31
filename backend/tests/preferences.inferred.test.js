'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  INFERRED_PREFS_CONFIG,
  recalculateInferredPreferences,
} = require('../src/modules/intelligence/preferences/inferredPreferences.service');
const {
  computeBayesianAffinity,
} = require('../src/modules/intelligence/preferences/affinityCalculator');
const {
  validateOutfitElementsStructure,
} = require('../src/modules/intelligence/rules/outfitStructure');

describe('Etapa 9 — Motor puro de preferencias inferidas (M5/preferences)', () => {
  it('aplica fórmula bayesiana con prior k=6, amortigua cambios unitarios y acota en [0.10, 0.90]', () => {
    assert.equal(INFERRED_PREFS_CONFIG.priorNeutralK, 6);
    assert.equal(INFERRED_PREFS_CONFIG.minAffinity, 0.1);
    assert.equal(INFERRED_PREFS_CONFIG.maxAffinity, 0.9);

    // Una sola señal positiva fuerte (w=0.6, s=0.9) sobre k=6 debe mover levemente desde 0.50:
    // (0.5*6 + 0.6*0.9) / (6 + 0.6) = 3.54 / 6.6 = 0.5364
    const singlePos = computeBayesianAffinity([{ weight: 0.6, target: 0.9 }]);
    assert.ok(Math.abs(singlePos - 0.5364) < 1e-4);
    assert.ok(singlePos - 0.5 < 0.08, 'Una sola valoración no debe producir saltos bruscos');

    // Incluso con 200 señales extremas de 0.0 o 1.0, el resultado se acota en [0.10, 0.90]
    const extremeLow = computeBayesianAffinity(
      Array.from({ length: 200 }, () => ({ weight: 1.0, target: 0.0 }))
    );
    const extremeHigh = computeBayesianAffinity(
      Array.from({ length: 200 }, () => ({ weight: 1.0, target: 1.0 }))
    );
    assert.equal(extremeLow, 0.1);
    assert.equal(extremeHigh, 0.9);
  });

  it('focaliza dislike_item únicamente en el elemento indicado sin penalizar las demás prendas', () => {
    const rating = {
      ratingId: '1',
      outfitId: '10',
      score: 2,
      liked: false,
      ratedAt: '2026-12-20T01:00:00.000Z',
      updatedAt: '2026-12-20T01:00:00.000Z',
      reasons: [{ code: 'dislike_item', outfitElementId: '102' }],
      elements: [
        { id: '101', type: 'wardrobe_garment', role: 'upper_body', mainColor: 'white', associatedStyles: ['minimalist'] },
        { id: '102', type: 'wardrobe_garment', role: 'lower_body', mainColor: 'orange', associatedStyles: ['edgy'] },
        { id: '103', type: 'wardrobe_garment', role: 'footwear', mainColor: 'black', associatedStyles: ['classic'] },
      ],
    };

    const result = recalculateInferredPreferences([rating]);
    assert.equal(result.updatedFromRatingsCount, 1);
    assert.deepEqual(Object.keys(result.colorAffinities), ['orange']);
    assert.deepEqual(Object.keys(result.styleAffinities), ['edgy']);
    assert.ok(result.colorAffinities.orange < 0.5);
    assert.ok(result.styleAffinities.edgy < 0.5);
    assert.equal(result.colorAffinities.white, undefined);
    assert.equal(result.colorAffinities.black, undefined);
    assert.equal(result.styleAffinities.minimalist, undefined);
    assert.equal(result.styleAffinities.classic, undefined);
  });

  it('evita que señales contextuales (clima y ocasión) o rechazo genérico sin motivos contaminen color/estilo', () => {
    const ratings = [
      {
        ratingId: '1',
        outfitId: '10',
        score: 2,
        liked: false,
        ratedAt: '2026-12-20T01:00:00.000Z',
        updatedAt: '2026-12-20T01:00:00.000Z',
        reasons: [
          { code: 'unsuitable_weather', outfitElementId: null },
          { code: 'unsuitable_occasion', outfitElementId: null },
        ],
        elements: [
          { id: '101', type: 'wardrobe_garment', role: 'upper_body', mainColor: 'blue', associatedStyles: ['casual'] },
          { id: '102', type: 'wardrobe_garment', role: 'lower_body', mainColor: 'black', associatedStyles: ['minimalist'] },
        ],
      },
      {
        ratingId: '2',
        outfitId: '11',
        score: 1,
        liked: false,
        ratedAt: '2026-12-20T01:05:00.000Z',
        updatedAt: '2026-12-20T01:05:00.000Z',
        reasons: [],
        elements: [
          { id: '201', type: 'wardrobe_garment', role: 'upper_body', mainColor: 'red', associatedStyles: ['romantic'] },
        ],
      },
    ];

    const result = recalculateInferredPreferences(ratings);
    assert.equal(result.updatedFromRatingsCount, 2);
    assert.deepEqual(result.colorAffinities, {});
    assert.deepEqual(result.styleAffinities, {});
  });

  it('es 100 % reproducible, evita doble conteo por valoración, resuelve contradicciones y limita a 100 valoraciones', () => {
    const baseRecord = {
      ratingId: '50',
      outfitId: '99',
      score: 5,
      liked: true,
      ratedAt: '2026-12-20T01:10:00.000Z',
      updatedAt: '2026-12-20T01:10:00.000Z',
      reasons: [
        { code: 'like_combination', outfitElementId: null },
        { code: 'comfortable', outfitElementId: null },
        // Contradicción explícita sobre colores: debe prevalecer dislike_colors en color
        { code: 'dislike_colors', outfitElementId: null },
      ],
      elements: [
        {
          id: '501',
          type: 'wardrobe_garment',
          role: 'upper_body',
          mainColor: 'yellow',
          associatedStyles: ['casual', 'invalid_style_ignored'],
          // aiAttributes no confirmados jamás deben leerse
          aiAttributes: { mainColor: 'purple', associatedStyles: ['sporty'] },
        },
        {
          id: '502',
          type: 'wardrobe_garment',
          role: 'lower_body',
          mainColor: 'yellow',
          associatedStyles: ['casual'],
        },
      ],
    };

    const r1 = recalculateInferredPreferences([baseRecord]);
    const r2 = recalculateInferredPreferences([baseRecord]);
    assert.deepEqual(r1, r2);
    assert.ok(r1.colorAffinities.yellow < 0.5, 'dislike_colors debe prevalecer sobre señal positiva general');
    assert.ok(r1.styleAffinities.casual > 0.5, 'El estilo sigue recibiendo señal positiva');
    assert.equal(r1.colorAffinities.purple, undefined);
    assert.equal(r1.styleAffinities.sporty, undefined);
    assert.equal(r1.styleAffinities.invalid_style_ignored, undefined);

    // Ventana acotada exactamente a las últimas 100 valoraciones
    const manyRatings = Array.from({ length: 120 }, (_, idx) => ({
      ratingId: String(idx + 1),
      outfitId: String(idx + 1000),
      score: 5,
      liked: true,
      ratedAt: new Date(Date.UTC(2026, 0, 1, 0, idx)).toISOString(),
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, idx)).toISOString(),
      reasons: [{ code: 'like_combination', outfitElementId: null }],
      elements: [
        {
          id: String(idx + 5000),
          type: 'wardrobe_garment',
          role: 'upper_body',
          // Las 20 más antiguas tienen 'orange'; las 100 más recientes tienen 'beige'
          mainColor: idx < 20 ? 'orange' : 'beige',
          associatedStyles: ['minimalist'],
        },
      ],
    }));

    const windowed = recalculateInferredPreferences(manyRatings);
    assert.equal(windowed.updatedFromRatingsCount, 100);
    assert.equal(windowed.colorAffinities.orange, undefined, 'Las 20 valoraciones fuera de la ventana de 100 no deben entrar');
    assert.ok(windowed.colorAffinities.beige > 0.5);
  });

  it('outfitStructure.js deduplica solo wardrobe_garment y permite preservar external_suggestion futuros', () => {
    const validWithExternal = validateOutfitElementsStructure([
      { type: 'wardrobe_garment', garmentId: '10', role: 'upper_body', position: 1 },
      { type: 'wardrobe_garment', garmentId: '20', role: 'lower_body', position: 2 },
      { type: 'external_suggestion', role: 'footwear', position: 3 },
    ]);
    assert.equal(validWithExternal.valid, true);
    assert.equal(validWithExternal.template, 'two_piece');

    const dupGarment = validateOutfitElementsStructure([
      { type: 'wardrobe_garment', garmentId: '10', role: 'upper_body', position: 1 },
      { type: 'wardrobe_garment', garmentId: '10', role: 'lower_body', position: 2 },
      { type: 'external_suggestion', role: 'footwear', position: 3 },
    ]);
    assert.equal(dupGarment.valid, false);
  });
});
