'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { createIntelligenceService } = require('../src/modules/intelligence/intelligence.service');
const { validateOutfitElementsStructure } = require('../src/modules/intelligence/rules/outfitStructure');

const intelligence = createIntelligenceService();

function makeGarment(overrides = {}) {
  const id = String(overrides.id ?? '1');
  return {
    id,
    userId: String(overrides.userId ?? '10'),
    name: overrides.name ?? `Prenda ${id}`,
    outfitRole: overrides.outfitRole ?? 'upper_body',
    mainColor: overrides.mainColor ?? 'black',
    secondaryColors: overrides.secondaryColors ?? [],
    seasons: overrides.seasons ?? ['all_season'],
    associatedStyles: overrides.associatedStyles ?? ['minimalist'],
    status: overrides.status ?? 'available',
    isDeleted: overrides.isDeleted ?? false,
  };
}

describe('Etapa 7 — M5 Motor de reglas y generación determinista (pruebas unitarias puras)', () => {
  it('genera combinaciones válidas con Plantilla A (upper_body + lower_body + footwear) y Plantilla B (full_body + footwear)', () => {
    const garments = [
      makeGarment({ id: '1', outfitRole: 'upper_body', name: 'Blusa blanca', mainColor: 'white' }),
      makeGarment({ id: '2', outfitRole: 'lower_body', name: 'Jean recto', mainColor: 'blue' }),
      makeGarment({ id: '3', outfitRole: 'full_body', name: 'Vestido negro', mainColor: 'black' }),
      makeGarment({ id: '4', outfitRole: 'footwear', name: 'Zapatillas blancas', mainColor: 'white' }),
    ];

    const res = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: { occasion: 'daily', desiredStyle: 'minimalist', weather: { temperature: 22, condition: 'sunny' } },
      profile: { mainStyle: 'minimalist', secondaryStyles: [], declaredPreferences: {} },
      availableGarments: garments,
    });

    assert.equal(res.ok, true);
    assert.equal(res.outfits.length, 2);

    const templates = new Set();
    for (const outfit of res.outfits) {
      assert.equal(outfit.compatibilityScore, null);
      assert.equal(outfit.explanation, null);
      assert.ok(outfit.name.length > 0 && outfit.name.length <= 150);

      const check = validateOutfitElementsStructure(outfit.elements);
      assert.equal(check.valid, true, check.reason);
      templates.add(check.template);
    }

    assert.equal(templates.has('two_piece'), true);
    assert.equal(templates.has('full_piece'), true);
  });

  it('incorpora capas opcionales (outerwear <= 1 en clima frío y accessory <= 2) sin impedir combinaciones válidas', () => {
    const garments = [
      makeGarment({ id: '1', outfitRole: 'upper_body', seasons: ['winter'] }),
      makeGarment({ id: '2', outfitRole: 'lower_body', seasons: ['winter'] }),
      makeGarment({ id: '3', outfitRole: 'footwear', seasons: ['winter'] }),
      makeGarment({ id: '4', outfitRole: 'outerwear', seasons: ['winter'] }),
      makeGarment({ id: '5', outfitRole: 'accessory', seasons: ['all_season'] }),
      makeGarment({ id: '6', outfitRole: 'accessory', seasons: ['all_season'] }),
    ];

    const coldRes = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: { occasion: 'work_study', weather: { temperature: 12, condition: 'cold' } },
      availableGarments: garments,
    });

    assert.equal(coldRes.ok, true);
    assert.equal(coldRes.outfits.length, 1);
    const rolesCold = coldRes.outfits[0].elements.map((e) => e.role);
    assert.ok(rolesCold.includes('outerwear'), 'Debe incluir outerwear en clima frío');
    assert.ok(rolesCold.filter((r) => r === 'outerwear').length <= 1);
    assert.ok(rolesCold.filter((r) => r === 'accessory').length <= 2);

    // En clima caluroso, no fuerza outerwear opcional
    const hotRes = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: { occasion: 'daily', weather: { temperature: 31, condition: 'hot' } },
      availableGarments: garments,
    });
    assert.equal(hotRes.ok, true);
    const rolesHot = hotRes.outfits[0].elements.map((e) => e.role);
    assert.equal(rolesHot.includes('outerwear'), false);
  });

  it('aplica defensa en profundidad: descarta prendas ajenas, unavailable, eliminadas, duplicadas, excluidas y avoidColors', () => {
    const garments = [
      makeGarment({ id: '1', userId: '999', outfitRole: 'upper_body' }), // ajena
      makeGarment({ id: '2', outfitRole: 'upper_body', status: 'unavailable' }), // no disponible
      makeGarment({ id: '3', outfitRole: 'upper_body', isDeleted: true }), // eliminada
      makeGarment({ id: '4', outfitRole: 'upper_body', mainColor: 'red' }), // color evitado
      makeGarment({ id: '5', outfitRole: 'upper_body', mainColor: 'black' }), // excluida por ID
      makeGarment({ id: '6', outfitRole: 'upper_body', mainColor: 'white' }), // única válida
      makeGarment({ id: '6', outfitRole: 'upper_body', mainColor: 'white' }), // duplicada en entrada
      makeGarment({ id: '7', outfitRole: 'lower_body', mainColor: 'beige' }),
      makeGarment({ id: '8', outfitRole: 'footwear', mainColor: 'brown' }),
    ];

    const res = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: {
        occasion: 'daily',
        additionalPreferences: {
          avoidColors: ['red'],
          excludedGarmentIds: ['5'],
        },
      },
      availableGarments: garments,
    });

    assert.equal(res.ok, true);
    assert.equal(res.outfits.length, 1);
    const ids = res.outfits[0].elements.map((e) => e.garmentId);
    assert.deepEqual(ids.sort(), ['6', '7', '8']);
  });

  it('trata profile.declaredPreferences.avoidedColors como desempate blando y nunca provoca 422 por sí solo', () => {
    const garments = [
      makeGarment({ id: '1', outfitRole: 'upper_body', mainColor: 'orange' }),
      makeGarment({ id: '2', outfitRole: 'lower_body', mainColor: 'orange' }),
      makeGarment({ id: '3', outfitRole: 'footwear', mainColor: 'orange' }),
    ];

    const res = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: { occasion: 'daily' },
      profile: {
        mainStyle: 'casual',
        secondaryStyles: [],
        declaredPreferences: { avoidedColors: ['orange'] },
      },
      availableGarments: garments,
    });

    assert.equal(res.ok, true);
    assert.equal(res.outfits.length, 1);
  });

  it('respeta prendas obligatorias (includedGarmentIds) y rechaza combinaciones incompatibles por rol', () => {
    const top1 = makeGarment({ id: '1', outfitRole: 'upper_body', mainColor: 'white' });
    const top2 = makeGarment({ id: '2', outfitRole: 'upper_body', mainColor: 'black' });
    const bottom1 = makeGarment({ id: '3', outfitRole: 'lower_body', mainColor: 'blue' });
    const bottom2 = makeGarment({ id: '4', outfitRole: 'lower_body', mainColor: 'beige' });
    const dress = makeGarment({ id: '5', outfitRole: 'full_body', mainColor: 'red' });
    const shoe1 = makeGarment({ id: '6', outfitRole: 'footwear', mainColor: 'white' });
    const shoe2 = makeGarment({ id: '7', outfitRole: 'footwear', mainColor: 'black' });
    const acc1 = makeGarment({ id: '8', outfitRole: 'accessory' });
    const acc2 = makeGarment({ id: '9', outfitRole: 'accessory' });
    const acc3 = makeGarment({ id: '10', outfitRole: 'accessory' });

    // Obligatoria top2 -> debe aparecer en TODOS los outfits generados y excluir Plantilla B (vestido)
    const okRes = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: {
        occasion: 'work_study',
        additionalPreferences: { includedGarmentIds: ['2'] },
      },
      availableGarments: [top1, top2, bottom1, bottom2, dress, shoe1, shoe2],
      includedGarments: [top2],
    });

    assert.equal(okRes.ok, true);
    assert.ok(okRes.outfits.length >= 2);
    for (const outfit of okRes.outfits) {
      const ids = outfit.elements.map((e) => e.garmentId);
      assert.ok(ids.includes('2'));
      assert.equal(ids.includes('5'), false);
    }

    // Mezclar full_body + upper_body -> INVALID_OUTFIT_STRUCTURE
    const mixErr = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: {
        occasion: 'parties',
        additionalPreferences: { includedGarmentIds: ['1', '5'] },
      },
      availableGarments: [top1, bottom1, dress, shoe1],
      includedGarments: [top1, dress],
    });
    assert.equal(mixErr.ok, false);
    assert.equal(mixErr.errorCode, 'INVALID_OUTFIT_STRUCTURE');

    // Dos calzados obligatorios -> INVALID_OUTFIT_STRUCTURE
    const twoShoesErr = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: {
        occasion: 'daily',
        additionalPreferences: { includedGarmentIds: ['6', '7'] },
      },
      availableGarments: [top1, bottom1, shoe1, shoe2],
      includedGarments: [shoe1, shoe2],
    });
    assert.equal(twoShoesErr.ok, false);
    assert.equal(twoShoesErr.errorCode, 'INVALID_OUTFIT_STRUCTURE');

    // Más de 2 accesorios obligatorios -> INVALID_OUTFIT_STRUCTURE
    const threeAccErr = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: {
        occasion: 'daily',
        additionalPreferences: { includedGarmentIds: ['8', '9', '10'] },
      },
      availableGarments: [top1, bottom1, shoe1, acc1, acc2, acc3],
      includedGarments: [acc1, acc2, acc3],
    });
    assert.equal(threeAccErr.ok, false);
    assert.equal(threeAccErr.errorCode, 'INVALID_OUTFIT_STRUCTURE');

    // Prenda obligatoria con color en avoidColors -> INVALID_OUTFIT_STRUCTURE
    const colorConflict = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: {
        occasion: 'daily',
        additionalPreferences: { includedGarmentIds: ['5'], avoidColors: ['red'] },
      },
      availableGarments: [dress, shoe1],
      includedGarments: [dress],
    });
    assert.equal(colorConflict.ok, false);
    assert.equal(colorConflict.errorCode, 'INVALID_OUTFIT_STRUCTURE');
  });

  it('diagnostica con exactitud los roles faltantes en INSUFFICIENT_WARDROBE', () => {
    // Caso 1: falta calzado (tiene vestido)
    const noShoes = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: { occasion: 'dates' },
      availableGarments: [makeGarment({ id: '1', outfitRole: 'full_body' })],
    });
    assert.equal(noShoes.ok, false);
    assert.equal(noShoes.errorCode, 'INSUFFICIENT_WARDROBE');
    assert.ok(noShoes.details.some((d) => d.role === 'footwear'));

    // Caso 2: solo calzado + parte superior -> falta lower_body
    const noLower = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: { occasion: 'daily' },
      availableGarments: [
        makeGarment({ id: '1', outfitRole: 'upper_body' }),
        makeGarment({ id: '2', outfitRole: 'footwear' }),
      ],
    });
    assert.equal(noLower.ok, false);
    assert.equal(noLower.errorCode, 'INSUFFICIENT_WARDROBE');
    assert.ok(noLower.details.some((d) => d.role === 'lower_body'));

    // Caso 3: exclusiones de la solicitud dejan sin calzado disponible
    const excludedShoes = intelligence.generateRuleBasedOutfits({
      userId: '10',
      request: {
        occasion: 'daily',
        additionalPreferences: { avoidColors: ['black'] },
      },
      availableGarments: [
        makeGarment({ id: '1', outfitRole: 'full_body', mainColor: 'blue' }),
        makeGarment({ id: '2', outfitRole: 'footwear', mainColor: 'black' }),
      ],
    });
    assert.equal(excludedShoes.ok, false);
    assert.equal(excludedShoes.errorCode, 'INSUFFICIENT_WARDROBE');
    assert.ok(excludedShoes.details.some((d) => d.role === 'footwear' && d.message.includes('excluidas')));
  });

  it('acota combinatoria en armarios grandes, diversifica hasta 3 opciones y es 100% determinista', () => {
    const garments = [];
    let nextId = 1;
    for (let i = 0; i < 30; i += 1) {
      garments.push(makeGarment({ id: nextId++, outfitRole: 'upper_body', mainColor: i % 2 === 0 ? 'white' : 'beige' }));
      garments.push(makeGarment({ id: nextId++, outfitRole: 'lower_body', mainColor: i % 2 === 0 ? 'black' : 'blue' }));
      garments.push(makeGarment({ id: nextId++, outfitRole: 'footwear', mainColor: i % 2 === 0 ? 'white' : 'brown' }));
    }

    const input = {
      userId: '10',
      request: { occasion: 'work_study', desiredStyle: 'minimalist' },
      profile: { mainStyle: 'minimalist', secondaryStyles: ['classic'], declaredPreferences: {} },
      availableGarments: garments,
    };

    const run1 = intelligence.generateRuleBasedOutfits(input);
    const run2 = intelligence.generateRuleBasedOutfits(input);

    assert.equal(run1.ok, true);
    assert.equal(run1.outfits.length, 3);
    assert.deepEqual(run1, run2);

    // Diversificación: las 3 combinaciones deben usar prendas base distintas entre sí
    const allCoreIds = run1.outfits.flatMap((o) => o.elements.map((e) => e.garmentId));
    assert.equal(new Set(allCoreIds).size, allCoreIds.length);
  });
});
