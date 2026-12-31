'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  validateFiniteNumber,
  clamp,
  trimf,
  trapmf,
  evaluateMf,
} = require('../src/modules/intelligence/fuzzy/membershipFunctions');
const {
  blendWeightedAndWorstStructural,
  extractAllDimensions,
} = require('../src/modules/intelligence/fuzzy/featureExtractors');
const {
  SUPPORTED_AGGREGATORS,
  loadFuzzyConfig,
  normalizeWeights,
  evaluateFromCrispInputs,
  evaluateOutfit,
} = require('../src/modules/intelligence/fuzzy/fuzzyEngine');
const {
  generateOutfitExplanation,
} = require('../src/modules/intelligence/explanations/explanationGenerator');
const {
  GENERATION_LIMITS,
} = require('../src/modules/intelligence/recommendations/fuzzyOutfitRecommender');
const { createIntelligenceService } = require('../src/modules/intelligence/intelligence.service');
const { validateOutfitElementsStructure } = require('../src/modules/intelligence/rules/outfitStructure');

const PARITY_FIXTURE_PATH = path.join(__dirname, 'fixtures', 'fuzzy_parity_v1_1.json');
const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

const config = loadFuzzyConfig();
const parityFixtures = JSON.parse(fs.readFileSync(PARITY_FIXTURE_PATH, 'utf8'));
const intelligence = createIntelligenceService({ fuzzyConfig: config });

function makeGarment(overrides = {}) {
  const id = String(overrides.id ?? '1');
  return {
    ...overrides,
    id,
    userId: String(overrides.userId ?? '10'),
    name: overrides.name ?? `Prenda ${id}`,
    categoryCode: overrides.categoryCode ?? 'tops_blouses',
    outfitRole: overrides.outfitRole ?? 'upper_body',
    mainColor: overrides.mainColor ?? 'black',
    secondaryColors: overrides.secondaryColors ?? [],
    pattern: overrides.pattern ?? null,
    material: overrides.material ?? null,
    seasons: overrides.seasons ?? ['all_season'],
    associatedStyles: overrides.associatedStyles ?? ['minimalist'],
    status: overrides.status ?? 'available',
    isDeleted: overrides.isDeleted ?? false,
  };
}

describe('Etapa 8B.3 — Funciones de pertenencia y partición Ruspini P2 (v1.1)', () => {
  it('evalúa trimf y trapmf en vértices, aplica clamping y rechaza NaN, Infinity y booleanos', () => {
    assert.equal(trimf(0.15, 0.15, 0.5, 0.9), 0.0);
    assert.equal(trimf(0.5, 0.15, 0.5, 0.9), 1.0);
    assert.equal(trimf(0.9, 0.15, 0.5, 0.9), 0.0);
    assert.ok(Math.abs(trimf(0.7, 0.15, 0.5, 0.9) - 0.5) < 1e-9);
    assert.equal(trimf(-5, 0.15, 0.5, 0.9, { domain: [0, 1] }), 0.0);

    assert.equal(trapmf(0.0, 0.0, 0.0, 0.15, 0.5), 1.0);
    assert.equal(trapmf(0.15, 0.0, 0.0, 0.15, 0.5), 1.0);
    assert.ok(Math.abs(trapmf(0.325, 0.0, 0.0, 0.15, 0.5) - 0.5) < 1e-9);
    assert.equal(trapmf(0.5, 0.0, 0.0, 0.15, 0.5), 0.0);
    assert.equal(trapmf(1.5, 0.5, 0.9, 1.0, 1.0, { domain: [0, 1] }), 1.0);

    assert.throws(() => validateFiniteNumber(Number.NaN), TypeError);
    assert.throws(() => validateFiniteNumber(Number.POSITIVE_INFINITY), TypeError);
    assert.throws(() => validateFiniteNumber(Number.NEGATIVE_INFINITY), TypeError);
    assert.throws(() => validateFiniteNumber(true), TypeError);
    assert.throws(() => validateFiniteNumber(false), TypeError);
    assert.throws(() => clamp(true, 0, 1), TypeError);
    assert.throws(() => trimf(0.5, 0.8, 0.5, 0.2), RangeError);
    assert.throws(() => trapmf(0.5, 0.0, 0.6, 0.4, 1.0), RangeError);
    assert.throws(() => evaluateFromCrispInputs({ color: Number.NaN }, config), TypeError);
    assert.throws(() => evaluateFromCrispInputs({ color: Number.POSITIVE_INFINITY }, config), TypeError);
    assert.throws(() => evaluateFromCrispInputs({ color: true }, config), TypeError);
  });

  it('cumple partición Ruspini exacta (suma = 1, max >= 0.5) y diferencia 0.78 vs 0.95', () => {
    assert.equal(config.schemaVersion, '1.1.0');
    assert.equal(config.configId, 'clawset-fuzzy-v1.1');

    for (const dim of config.dimensions) {
      const varSpec = config.linguisticVariables.inputs[dim];
      for (let i = 0; i <= 1000; i += 1) {
        const x = i / 1000;
        const grades = Object.values(varSpec.sets).map((mf) => evaluateMf(x, mf, { domain: [0, 1] }));
        const sum = grades.reduce((a, b) => a + b, 0);
        const maxG = Math.max(...grades);
        assert.ok(Math.abs(sum - 1.0) < 1e-9, `Suma distinta de 1 en ${dim} x=${x}: ${sum}`);
        assert.ok(maxG >= 0.5 - 1e-9, `Cruce menor a 0.5 en ${dim} x=${x}: ${maxG}`);
      }
    }

    const colorHigh = config.linguisticVariables.inputs.color.sets.high;
    const h78 = evaluateMf(0.78, colorHigh, { domain: [0, 1] });
    const h95 = evaluateMf(0.95, colorHigh, { domain: [0, 1] });
    assert.ok(Math.abs(h78 - 0.7) < 1e-6);
    assert.equal(h95, 1.0);
    assert.ok(h78 < h95);
  });
});

describe('Etapa 8B.3 — Paridad exacta Python / Node.js sobre fixtures v1.1', () => {
  it('reproduce todos los casos de outfit (ambos esquemas de pesos) con delta <= 0.01', () => {
    assert.equal(parityFixtures.generatedFromConfigId, config.configId);
    assert.ok(parityFixtures.outfitCases.length >= 30);

    let maxDelta = 0;
    for (const testCase of parityFixtures.outfitCases) {
      for (const [expKey, weightScheme] of [
        ['expectedDefault', 'recommended_v1'],
        ['expectedPreliminaryWeights', 'preliminary_8b1'],
      ]) {
        const expected = testCase[expKey];
        const actual = evaluateOutfit(testCase.garments, testCase.request, testCase.profile, config, {
          weightScheme,
        });

        assert.deepEqual(
          actual.evaluatedDimensions,
          expected.evaluatedDimensions,
          `evaluatedDimensions difieren en ${testCase.id} (${weightScheme})`
        );
        assert.deepEqual(
          actual.omittedDimensions,
          expected.omittedDimensions,
          `omittedDimensions difieren en ${testCase.id} (${weightScheme})`
        );
        assert.deepEqual(
          actual.activatedRules.map((r) => r.id),
          expected.activatedRuleIds,
          `activatedRules difieren en ${testCase.id} (${weightScheme})`
        );
        assert.equal(actual.aggregatedOutput.exceedsUnitInterval, false);
        assert.ok(actual.aggregatedOutput.maxMembership <= 1.0 + 1e-9);

        if (expected.compatibilityScore === null) {
          assert.equal(actual.compatibilityScore, null, `${testCase.id} debe devolver null`);
          assert.equal(actual.centroid, null);
        } else {
          const delta = Math.abs(actual.compatibilityScore - expected.compatibilityScore);
          if (delta > maxDelta) maxDelta = delta;
          assert.ok(
            delta <= parityFixtures.maxAllowedScoreDelta,
            `Paridad excedida en ${testCase.id} (${weightScheme}): Node=${actual.compatibilityScore}, Py=${expected.compatibilityScore}`
          );
        }
      }
    }

    assert.ok(maxDelta <= 0.01, `Delta máximo inesperado: ${maxDelta}`);
  });

  it('reproduce todos los casos crisp en los 3 agregadores (max, bounded_sum, algebraic_sum) con delta <= 0.01', () => {
    assert.ok(parityFixtures.crispCases.length >= 12);

    for (const testCase of parityFixtures.crispCases) {
      for (const method of SUPPORTED_AGGREGATORS) {
        const expected = testCase.expectedByAggregator[method];
        const actual = evaluateFromCrispInputs(testCase.crispInputs, config, {
          aggregationMethod: method,
        });

        assert.deepEqual(actual.evaluatedDimensions, expected.evaluatedDimensions);
        assert.deepEqual(actual.omittedDimensions, expected.omittedDimensions);
        assert.equal(actual.aggregatedOutput.exceedsUnitInterval, false);

        if (expected.compatibilityScore === null) {
          assert.equal(actual.compatibilityScore, null);
        } else {
          const delta = Math.abs(actual.compatibilityScore - expected.compatibilityScore);
          assert.ok(
            delta <= parityFixtures.maxAllowedScoreDelta,
            `Paridad crisp excedida en ${testCase.id} (${method}): Node=${actual.compatibilityScore}, Py=${expected.compatibilityScore}`
          );
        }
      }
    }
  });

  it('cumple 13/13 relaciones de orden cualitativas con algebraic_sum y 100 % determinismo', () => {
    const scoreById = new Map();
    for (const testCase of parityFixtures.outfitCases) {
      const r1 = evaluateOutfit(testCase.garments, testCase.request, testCase.profile, config);
      const r2 = evaluateOutfit(testCase.garments, testCase.request, testCase.profile, config);
      assert.deepEqual(r1, r2, `Resultado no determinista en ${testCase.id}`);
      scoreById.set(testCase.id, r1.compatibilityScore);
    }

    for (const pair of parityFixtures.pairwiseExpectations) {
      const hi = scoreById.get(pair.higher);
      const lo = scoreById.get(pair.lower);
      assert.ok(
        hi > lo,
        `Falló par ${pair.higher} (${hi}) > ${pair.lower} (${lo}): ${pair.reason}`
      );
    }
  });
});

describe('Etapa 8B.3 — Extractores, reglas, guardas, datos ausentes y explicaciones', () => {
  it('excluye accesorios del mínimo estructural y no usa aiAttributes sin confirmar', () => {
    const mixed = blendWeightedAndWorstStructural(
      [
        { value: 0.9, weight: 1.4, isStructural: true },
        { value: 0.9, weight: 1.4, isStructural: true },
        { value: 0.1, weight: 0.6, isStructural: false },
      ],
      0.25
    );
    const structuralClash = blendWeightedAndWorstStructural(
      [
        { value: 0.9, weight: 1.4, isStructural: true },
        { value: 0.9, weight: 1.4, isStructural: true },
        { value: 0.1, weight: 0.6, isStructural: true },
      ],
      0.25
    );
    assert.ok(mixed > structuralClash);

    // Confirmar que atributos_ia no altera los extractores
    const gA = makeGarment({ id: '1', outfitRole: 'upper_body', mainColor: 'white', associatedStyles: ['minimalist'] });
    const gB = makeGarment({
      id: '2',
      outfitRole: 'lower_body',
      mainColor: 'black',
      associatedStyles: ['minimalist'],
      aiAttributes: { mainColor: 'orange', associatedStyles: ['sporty'], seasons: ['summer'] },
    });
    const gC = makeGarment({ id: '3', outfitRole: 'footwear', mainColor: 'white', associatedStyles: ['minimalist'] });
    const withAi = extractAllDimensions([gA, gB, gC], { occasion: 'work_study' }, null, config);
    const { aiAttributes, ...gBClean } = gB;
    assert.ok(aiAttributes);
    const withoutAi = extractAllDimensions([gA, gBClean, gC], { occasion: 'work_study' }, null, config);
    assert.deepEqual(withAi, withoutAi);
  });

  it('normaliza pesos, maneja datos ausentes sin 0.5 y aplica guarda no_severe_conflict', () => {
    const norm = normalizeWeights(config.weightSchemes.schemes.recommended_v1.weights, [
      'color',
      'style',
      'occasion',
    ]);
    const total = Object.values(norm).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - 1.0) < 1e-9);
    assert.ok(Math.abs(norm.color - 0.2 / 0.65) < 1e-6);

    // Ninguna dimensión evaluable -> null honesto sin NaN
    const emptyRes = evaluateFromCrispInputs(
      { color: null, style: null, occasion: null, weather: null, preferences: null },
      config
    );
    assert.equal(emptyRes.compatibilityScore, null);
    assert.equal(emptyRes.centroid, null);
    assert.equal(emptyRes.evaluatedDimensions.length, 0);

    // Guarda bloquea sinergias en conflicto climático/ocasión/estilo pero ignora omitidas
    const badWeather = evaluateFromCrispInputs(
      { color: 0.92, style: 0.92, occasion: 0.92, weather: 0.12, preferences: 0.92 },
      config
    );
    const badWeatherIds = new Set(badWeather.activatedRules.map((r) => r.id));
    assert.ok(badWeatherIds.has('R2'));
    assert.equal(badWeatherIds.has('R1'), false);
    assert.equal(badWeatherIds.has('R3'), false);
    assert.equal(badWeatherIds.has('R6'), false);
    assert.equal(badWeatherIds.has('R11'), false);

    // Separación conceptual intrínseca vs personal
    assert.deepEqual(badWeather.dimensionSeparation.intrinsicEvaluated, [
      'color',
      'style',
      'occasion',
      'weather',
    ]);
    assert.deepEqual(badWeather.dimensionSeparation.personalEvaluated, ['preferences']);
  });

  it('genera explicaciones fieles en español sin mencionar dimensiones omitidas ni confort termofisiológico real', () => {
    // Sin clima ni preferencias -> no debe mencionar clima ni preferencias
    const noWeatherNoPrefs = evaluateOutfit(
      [
        makeGarment({ id: '1', outfitRole: 'upper_body', mainColor: 'white', associatedStyles: ['classic'] }),
        makeGarment({ id: '2', outfitRole: 'lower_body', mainColor: 'black', associatedStyles: ['minimalist'] }),
        makeGarment({ id: '3', outfitRole: 'footwear', mainColor: 'black', associatedStyles: ['classic'] }),
      ],
      { occasion: 'work_study', weather: {} },
      null,
      config
    );
    const expPartial = generateOutfitExplanation(noWeatherNoPrefs);
    assert.ok(expPartial.length > 20);
    assert.equal(/clima|°c|temperatura|frío|calor/i.test(expPartial), false);
    assert.equal(/preferencias personales|preferencias declaradas/i.test(expPartial), false);

    // Solo color evaluable -> aclara que solo se evaluó color
    const onlyColor = evaluateOutfit(
      [
        makeGarment({ id: '1', outfitRole: 'upper_body', mainColor: 'white', associatedStyles: [], seasons: [] }),
        makeGarment({ id: '2', outfitRole: 'lower_body', mainColor: 'blue', associatedStyles: [], seasons: [] }),
        makeGarment({ id: '3', outfitRole: 'footwear', mainColor: 'white', associatedStyles: [], seasons: [] }),
      ],
      { occasion: 'daily', weather: {} },
      null,
      config
    );
    const expColorOnly = generateOutfitExplanation(onlyColor);
    assert.match(expColorOnly, /solo color/i);

    // Conflicto climático -> advierte desajuste orientativo (nunca confort fisiológico)
    const coldClash = evaluateOutfit(
      [
        makeGarment({ id: '1', outfitRole: 'upper_body', mainColor: 'white', seasons: ['summer'], associatedStyles: ['casual'] }),
        makeGarment({ id: '2', outfitRole: 'lower_body', categoryCode: 'skirts_shorts', mainColor: 'beige', seasons: ['summer'], associatedStyles: ['casual'] }),
        makeGarment({ id: '3', outfitRole: 'footwear', mainColor: 'beige', seasons: ['summer'], associatedStyles: ['casual'] }),
      ],
      { occasion: 'daily', desiredStyle: 'casual', weather: { temperature: 7, condition: 'cold' } },
      { mainStyle: 'casual', secondaryStyles: [], declaredPreferences: { preferredColors: ['white'] } },
      config
    );
    const expCold = generateOutfitExplanation(coldClash);
    assert.match(expCold, /7 °C|clima frío/i);
    assert.match(expCold, /desajuste orientativo/i);
    assert.match(expCold, /preferencias declaradas/i);
    assert.equal(/confort térmico|transpirable/i.test(expCold), false);

    // Respaldo honesto cuando no hay dimensiones evaluables
    const nullExp = generateOutfitExplanation(
      evaluateFromCrispInputs(
        { color: null, style: null, occasion: null, weather: null, preferences: null },
        config
      )
    );
    assert.match(nullExp, /faltan atributos|no hubo datos suficientes/i);
  });
});

describe('Etapa 8B.3 — Integración M5/recommendations (generación acotada, selección y frontend)', () => {
  it('genera hasta 3 outfits completos ordenados por compatibilityScore DESC, acotados y deterministas', () => {
    const garments = [];
    let nextId = 1;
    for (let i = 0; i < 12; i += 1) {
      garments.push(
        makeGarment({
          id: nextId++,
          outfitRole: 'upper_body',
          mainColor: i % 2 === 0 ? 'white' : 'red',
          associatedStyles: i % 2 === 0 ? ['minimalist'] : ['sporty'],
        })
      );
      garments.push(
        makeGarment({
          id: nextId++,
          outfitRole: 'lower_body',
          categoryCode: 'pants_jeans',
          mainColor: i % 2 === 0 ? 'black' : 'orange',
          associatedStyles: i % 2 === 0 ? ['minimalist'] : ['edgy'],
        })
      );
      garments.push(
        makeGarment({
          id: nextId++,
          outfitRole: 'footwear',
          categoryCode: 'footwear',
          mainColor: i % 2 === 0 ? 'white' : 'green',
          associatedStyles: i % 2 === 0 ? ['minimalist'] : ['sporty'],
        })
      );
    }
    garments.push(
      makeGarment({
        id: nextId++,
        outfitRole: 'outerwear',
        categoryCode: 'jackets_coats',
        mainColor: 'black',
        seasons: ['autumn', 'winter'],
        associatedStyles: ['minimalist'],
      })
    );

    const input = {
      userId: '10',
      request: {
        occasion: 'work_study',
        desiredStyle: 'minimalist',
        weather: { temperature: 12, condition: 'cold' },
      },
      profile: { mainStyle: 'minimalist', secondaryStyles: ['classic'], declaredPreferences: {} },
      availableGarments: garments,
    };

    const run1 = intelligence.generateOutfits(input);
    const run2 = intelligence.generateOutfits(input);

    assert.equal(run1.ok, true);
    assert.deepEqual(run1, run2);
    assert.equal(run1.outfits.length, GENERATION_LIMITS.MAX_OUTFITS_RETURNED);

    // Orden descendente por puntuación real, sin duplicados y estructura válida
    const seenComps = new Set();
    for (let i = 0; i < run1.outfits.length; i += 1) {
      const o = run1.outfits[i];
      assert.equal(typeof o.compatibilityScore, 'number');
      assert.ok(o.compatibilityScore >= 0 && o.compatibilityScore <= 100);
      assert.equal(typeof o.explanation, 'string');
      assert.ok(o.explanation.length > 20);
      assert.equal(validateOutfitElementsStructure(o.elements).valid, true);

      const compKey = o.elements.map((e) => e.garmentId).sort().join('-');
      assert.equal(seenComps.has(compKey), false, 'No se permiten outfits duplicados');
      seenComps.add(compKey);

      if (i > 0) {
        assert.ok(run1.outfits[i - 1].compatibilityScore >= o.compatibilityScore);
      }
    }

    // En 12 °C frío, la opción #1 debe incluir el abrigo evaluado dentro de la combinación completa
    assert.ok(run1.outfits[0].elements.some((e) => e.role === 'outerwear'));
  });

  it('no descarta combinaciones válidas aunque tengan puntuación baja y mantiene restricciones obligatorias previas', () => {
    const weakWardrobe = [
      makeGarment({
        id: '1',
        outfitRole: 'upper_body',
        mainColor: 'red',
        seasons: ['summer'],
        associatedStyles: ['sporty'],
      }),
      makeGarment({
        id: '2',
        outfitRole: 'lower_body',
        categoryCode: 'pants_jeans',
        mainColor: 'gray',
        seasons: ['winter'],
        associatedStyles: ['elegant'],
      }),
      makeGarment({
        id: '3',
        outfitRole: 'footwear',
        categoryCode: 'footwear',
        mainColor: 'yellow',
        seasons: ['summer'],
        associatedStyles: ['casual'],
      }),
      makeGarment({
        id: '4',
        outfitRole: 'upper_body',
        mainColor: 'white',
        status: 'unavailable', // debe excluirse SIEMPRE antes del motor difuso
        associatedStyles: ['elegant'],
      }),
    ];

    const res = intelligence.generateOutfits({
      userId: '10',
      request: {
        occasion: 'formal_events',
        weather: { temperature: 10, condition: 'cold' },
      },
      profile: { mainStyle: 'minimalist', secondaryStyles: [], declaredPreferences: {} },
      availableGarments: weakWardrobe,
    });

    assert.equal(res.ok, true);
    assert.equal(res.outfits.length, 1);
    assert.ok(res.outfits[0].compatibilityScore < 50);
    assert.equal(
      res.outfits[0].elements.some((e) => e.garmentId === '4'),
      false,
      'Una prenda unavailable jamás puede colarse por puntuación alta'
    );
  });

  it('verifica que el frontend muestra compatibilidad y explicación sin mostrar 0 para null ni trazas internas', () => {
    const stylistJs = fs.readFileSync(
      path.join(FRONTEND_DIR, 'assets', 'js', 'pages', 'stylist.page.js'),
      'utf8'
    );
    const outfitDetailJs = fs.readFileSync(
      path.join(FRONTEND_DIR, 'assets', 'js', 'pages', 'outfitDetail.page.js'),
      'utf8'
    );
    const outfitDetailHtml = fs.readFileSync(
      path.join(FRONTEND_DIR, 'pages', 'outfit-detail.html'),
      'utf8'
    );

    assert.match(stylistJs, /Compatibilidad no disponible/);
    assert.match(stylistJs, /outfit\.compatibilityScore/);
    assert.match(stylistJs, /outfit\.explanation/);
    assert.equal(/activatedRules|normalizedWeights|centroid/.test(stylistJs), false);

    assert.match(outfitDetailHtml, /outfit-compatibility-badge/);
    assert.match(outfitDetailHtml, /outfit-explanation-box/);
    assert.match(outfitDetailJs, /Compatibilidad no disponible/);
    assert.match(outfitDetailJs, /outfit\.compatibilityScore/);
    assert.match(outfitDetailJs, /outfit\.explanation/);
    assert.equal(/activatedRules|normalizedWeights|centroid/.test(outfitDetailJs), false);
  });
});
