'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const FRONTEND_ROOT = path.resolve(__dirname, '../../frontend');

let configMod;
let avatarServiceMod;
let avatarFigureMod;
let avatarPageMod;
let apiClientMod;
let outfitViewMod;

function createStubSvgDocument() {
  class StubSvgNode {
    constructor(ns, tagName) {
      this.namespaceURI = ns;
      this.tagName = tagName;
      this.attrs = {};
      this.children = [];
    }

    setAttribute(key, value) {
      this.attrs[key] = String(value);
    }

    getAttribute(key) {
      return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
    }

    appendChild(child) {
      this.children.push(child);
      return child;
    }

    findAll(predicate, acc = []) {
      if (predicate(this)) acc.push(this);
      for (const child of this.children) {
        child.findAll(predicate, acc);
      }
      return acc;
    }
  }

  return {
    createElementNS(ns, tagName) {
      return new StubSvgNode(ns, tagName);
    },
  };
}

before(async () => {
  configMod = await import(pathToFileURL(path.join(FRONTEND_ROOT, 'assets/js/config.js')).href);
  apiClientMod = await import(pathToFileURL(path.join(FRONTEND_ROOT, 'assets/js/core/apiClient.js')).href);
  avatarServiceMod = await import(
    pathToFileURL(path.join(FRONTEND_ROOT, 'assets/js/services/avatar.service.js')).href
  );
  avatarFigureMod = await import(
    pathToFileURL(path.join(FRONTEND_ROOT, 'assets/js/components/avatarFigure.js')).href
  );
  avatarPageMod = await import(
    pathToFileURL(path.join(FRONTEND_ROOT, 'assets/js/pages/avatar.page.js')).href
  );
  outfitViewMod = await import(
    pathToFileURL(path.join(FRONTEND_ROOT, 'assets/js/components/outfitElementView.js')).href
  );
});

test('3. ROUTES.AVATAR y catálogos cerrados de M7 están registrados correctamente en config.js', () => {
  assert.equal(configMod.ROUTES.AVATAR, '/pages/avatar.html');
  assert.equal(configMod.AVATAR_MAX_ACCESSORIES, 3);
  assert.equal(configMod.AVATAR_SKIN_TONES.length, 7);
  assert.equal(configMod.AVATAR_HAIR_STYLES.length, 10);
  assert.equal(configMod.AVATAR_HAIR_COLORS.length, 8);
  assert.equal(configMod.AVATAR_FACE_SHAPES.length, 5);
  assert.equal(configMod.AVATAR_BODY_PROPORTIONS.length, 5);
  assert.equal(configMod.AVATAR_APPROXIMATE_HEIGHTS.length, 3);
  assert.equal(configMod.AVATAR_ACCESSORIES.length, 5);
  assert.equal(configMod.MEASUREMENT_FIELDS.length, 7);
});

test('4 y 7 y 13. avatar.service.js utiliza los seis endpoints exactos de M7 vía apiClient.js', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  apiClientMod.clearCsrfToken();

  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method, credentials: opts.credentials, headers: opts.headers, body: opts.body });

    if (url.endsWith('/api/v1/auth/csrf-token')) {
      return new Response(JSON.stringify({ data: { csrfToken: 'csrf-m7-test' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (opts.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    if (url.endsWith('/api/v1/avatar')) {
      const parsed = opts.body ? JSON.parse(opts.body) : { type: 'generic', configuration: {} };
      return new Response(
        JSON.stringify({
          data: {
            type: parsed.type || 'generic',
            configuration: parsed.type === 'custom' ? parsed.configuration : {},
            isDefault: opts.method === 'GET',
            updatedAt: opts.method === 'GET' ? null : '2026-12-20T18:00:00.000Z',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/v1/profile/measurements')) {
      return new Response(
        JSON.stringify({
          data: {
            height: 165,
            otherMeasurements: { bust: 88 },
            updatedAt: '2026-12-20T18:00:00.000Z',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(null, { status: 404 });
  };

  try {
    const av1 = await avatarServiceMod.getAvatar();
    assert.equal(av1.type, 'generic');

    const avCustom = await avatarServiceMod.updateAvatar({
      type: 'custom',
      configuration: { skinTone: 'medium', hairStyle: 'wavy' },
    });
    assert.equal(avCustom.type, 'custom');
    assert.deepEqual(avCustom.configuration, { skinTone: 'medium', hairStyle: 'wavy' });

    const avGeneric = await avatarServiceMod.updateAvatar({ type: 'generic' });
    assert.equal(avGeneric.type, 'generic');
    assert.deepEqual(avGeneric.configuration, {});

    assert.equal(await avatarServiceMod.deleteAvatar(), null);

    const m1 = await avatarServiceMod.getMeasurements();
    assert.equal(m1.height, 165);

    const m2 = await avatarServiceMod.updateMeasurements({ otherMeasurements: { waist: 66 } });
    assert.equal(m2.height, 165);

    assert.equal(await avatarServiceMod.deleteMeasurements(), null);

    const apiCalls = calls.filter((c) => !c.url.endsWith('/api/v1/auth/csrf-token'));
    assert.deepEqual(
      apiCalls.map((c) => `${c.method} ${c.url}`),
      [
        'GET /api/v1/avatar',
        'PUT /api/v1/avatar',
        'PUT /api/v1/avatar',
        'DELETE /api/v1/avatar',
        'GET /api/v1/profile/measurements',
        'PUT /api/v1/profile/measurements',
        'DELETE /api/v1/profile/measurements',
      ]
    );

    for (const c of apiCalls) {
      assert.equal(c.credentials, 'include');
      if (c.method === 'PUT' || c.method === 'DELETE') {
        assert.equal(c.headers['X-CSRF-Token'], 'csrf-m7-test');
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    apiClientMod.clearCsrfToken();
  }
});

test('5 y 6. avatarFigure.js genera SVG 2D seguro para maniquí genérico y avatar personalizado sin colores arbitrarios', () => {
  const doc = createStubSvgDocument();

  // Maniquí genérico
  const genericSvg = avatarFigureMod.createAvatarFigureSvg({
    type: 'generic',
    configuration: { skinTone: 'deep', hairStyle: 'curly' },
    doc,
  });
  assert.equal(genericSvg.tagName, 'svg');
  assert.equal(genericSvg.namespaceURI, 'http://www.w3.org/2000/svg');
  const genericGroups = genericSvg.findAll((n) => n.getAttribute('data-figure-type') === 'generic');
  assert.equal(genericGroups.length, 1);
  assert.equal(genericSvg.findAll((n) => n.getAttribute('data-figure-type') === 'custom').length, 0);

  // Avatar personalizado con atributos completos
  const customSvg = avatarFigureMod.createAvatarFigureSvg({
    type: 'custom',
    configuration: {
      skinTone: 'tan',
      hairStyle: 'braids',
      hairColor: 'pastel_lavender',
      faceShape: 'heart',
      bodyProportions: 'curvy',
      approximateHeight: 'tall',
      accessories: ['glasses', 'earrings', 'necklace'],
    },
    doc,
  });
  const customGroup = customSvg.findAll((n) => n.getAttribute('data-figure-type') === 'custom')[0];
  assert.ok(customGroup);
  assert.equal(customGroup.getAttribute('data-skin-tone'), 'tan');
  assert.equal(customGroup.getAttribute('data-hair-style'), 'braids');
  assert.equal(customGroup.getAttribute('data-hair-color'), 'pastel_lavender');
  assert.equal(customGroup.getAttribute('data-face-shape'), 'heart');
  assert.equal(customGroup.getAttribute('data-body-proportions'), 'curvy');
  assert.equal(customGroup.getAttribute('data-approximate-height'), 'tall');
  assert.equal(customSvg.findAll((n) => n.getAttribute('data-accessory') === 'glasses').length, 1);
  assert.equal(customSvg.findAll((n) => n.getAttribute('data-accessory') === 'earrings').length, 1);
  assert.equal(customSvg.findAll((n) => n.getAttribute('data-accessory') === 'necklace').length, 1);

  // Rechaza hexadecimales arbitrarios o payloads XSS en colores de outfit
  assert.equal(avatarFigureMod.resolveSafeColorHex('#ff00ff'), null);
  assert.equal(avatarFigureMod.resolveSafeColorHex('javascript:alert(1)'), null);
  assert.equal(avatarFigureMod.resolveSafeColorHex('purple'), '#6F4E9C');
});

test('8 y 9. Personalizador impide > 3 accesorios, duplicados y evita inventar atributos vacíos', () => {
  let list = [];
  list = avatarPageMod.toggleAccessorySelection(list, 'glasses').next;
  list = avatarPageMod.toggleAccessorySelection(list, 'earrings').next;
  list = avatarPageMod.toggleAccessorySelection(list, 'necklace').next;
  assert.deepEqual(list, ['glasses', 'earrings', 'necklace']);

  // 4.º accesorio bloqueado
  const fourth = avatarPageMod.toggleAccessorySelection(list, 'headband');
  assert.equal(fourth.limitReached, true);
  assert.deepEqual(fourth.next, ['glasses', 'earrings', 'necklace']);

  // Deseleccionar uno permite elegir otro
  const removed = avatarPageMod.toggleAccessorySelection(list, 'earrings');
  assert.equal(removed.limitReached, false);
  assert.deepEqual(removed.next, ['glasses', 'necklace']);

  // Payload custom con selección vacía
  const emptyBuild = avatarPageMod.buildCustomAvatarPayload({
    skinTone: null,
    hairStyle: null,
    accessories: [],
  });
  assert.equal(emptyBuild.isEmpty, true);
  assert.deepEqual(emptyBuild.payload, { type: 'custom', configuration: {} });

  // Payload custom deduplica y envía únicamente los atributos elegidos
  const partialBuild = avatarPageMod.buildCustomAvatarPayload({
    skinTone: 'light',
    hairStyle: null,
    accessories: ['glasses', 'glasses', 'sunglasses', 'earrings', 'headband'],
  });
  assert.equal(partialBuild.isEmpty, false);
  assert.deepEqual(partialBuild.payload, {
    type: 'custom',
    configuration: {
      skinTone: 'light',
      accessories: ['glasses', 'sunglasses', 'earrings'],
    },
  });
});

test('10, 11 y 12. Medidas corporales: admite parciales, nunca envía 0 para vacíos y usa null para borrar campo individual', () => {
  // Creación parcial desde estado vacío: campos vacíos se omiten (nunca 0)
  const createRes = avatarPageMod.buildMeasurementsPatchPayload(
    { height: null, otherMeasurements: {} },
    { height: '165.5', bust: '', waist: '66', hips: '', shoulders: '', inseam: '', shoeSize: '' }
  );
  assert.deepEqual(createRes.errors, []);
  assert.equal(createRes.hasChanges, true);
  assert.deepEqual(createRes.payload, {
    height: 165.5,
    otherMeasurements: { waist: 66 },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(createRes.payload.otherMeasurements, 'bust'), false);

  // Eliminación individual con null al vaciar un campo previamente guardado, conservando los demás
  const clearOneRes = avatarPageMod.buildMeasurementsPatchPayload(
    { height: 165.5, otherMeasurements: { bust: 88, waist: 66 } },
    { height: '165.5', bust: '', waist: '66', hips: '', shoulders: '', inseam: '', shoeSize: '' }
  );
  assert.deepEqual(clearOneRes.errors, []);
  assert.equal(clearOneRes.hasChanges, true);
  assert.deepEqual(clearOneRes.payload, {
    otherMeasurements: { bust: null },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(clearOneRes.payload, 'height'), false);

  // Sin cambios reales -> hasChanges = false
  const noChange = avatarPageMod.buildMeasurementsPatchPayload(
    { height: 165.5, otherMeasurements: { waist: 66 } },
    { height: '165.5', bust: '', waist: '66', hips: '', shoulders: '', inseam: '', shoeSize: '' }
  );
  assert.equal(noChange.hasChanges, false);

  // Validación de rangos
  const outOfBounds = avatarPageMod.buildMeasurementsPatchPayload(
    { height: null, otherMeasurements: {} },
    { height: '30', bust: '200', waist: '', hips: '', shoulders: '', inseam: '', shoeSize: '60' }
  );
  assert.equal(outOfBounds.errors.length, 3);
});

test('14 y 15. Previsualización 2D extrae colores de outfits propios y mixtos y reutiliza rutas seguras de outfitElementView.js', () => {
  const mixedOutfit = {
    id: '42',
    name: 'Look mixto oficina',
    elements: [
      {
        id: '1',
        type: 'wardrobe_garment',
        role: 'upper_body',
        position: 1,
        garment: {
          id: '10',
          name: 'Blusa blanca',
          mainColor: 'white',
          imageUrl: '/api/v1/garments/10/image',
        },
      },
      {
        id: '2',
        type: 'wardrobe_garment',
        role: 'lower_body',
        position: 2,
        garment: {
          id: '11',
          name: 'Pantalón negro',
          mainColor: 'black',
          imageUrl: '/api/v1/garments/11/image',
        },
      },
      {
        id: '3',
        type: 'external_suggestion',
        role: 'footwear',
        position: 3,
        productSnapshot: {
          name: 'Mocasines beige demo',
          outfitRole: 'footwear',
          mainColor: 'beige',
          isDemo: true,
          imageUrl: '/api/v1/outfit-elements/3/image',
        },
      },
    ],
  };

  const { accents, palette } = avatarPageMod.extractOutfitAccentColors(mixedOutfit);
  assert.deepEqual(accents, {
    upper_body: 'white',
    lower_body: 'black',
    footwear: 'beige',
  });
  assert.deepEqual(palette, ['white', 'black', 'beige']);

  // Verificación de SVG con acentos de outfit mixto
  const doc = createStubSvgDocument();
  const svg = avatarFigureMod.createAvatarFigureSvg({
    type: 'custom',
    configuration: { skinTone: 'medium' },
    outfitAccents: accents,
    doc,
  });
  assert.equal(svg.findAll((n) => n.getAttribute('data-outfit-role') === 'upper_body').length, 1);
  assert.equal(svg.findAll((n) => n.getAttribute('data-outfit-role') === 'lower_body').length, 1);
  assert.equal(svg.findAll((n) => n.getAttribute('data-outfit-role') === 'footwear').length, 2);

  // Validación de imágenes privadas reutilizando outfitElementView.js
  assert.equal(
    outfitViewMod.getSafeSnapshotImageUrl(mixedOutfit.elements[0]),
    '/api/v1/garments/10/image'
  );
  assert.equal(
    outfitViewMod.getSafeSnapshotImageUrl(mixedOutfit.elements[2]),
    '/api/v1/outfit-elements/3/image'
  );
});

test('16, 17, 18, 19 y 20. Accesos en Dashboard/Perfil, dock móvil de 5 ítems, cero innerHTML y cero storage local en M7', () => {
  const dashboardHtml = fs.readFileSync(path.join(FRONTEND_ROOT, 'pages/dashboard.html'), 'utf8');
  const profileHtml = fs.readFileSync(path.join(FRONTEND_ROOT, 'pages/profile.html'), 'utf8');
  const avatarHtml = fs.readFileSync(path.join(FRONTEND_ROOT, 'pages/avatar.html'), 'utf8');
  const uiJs = fs.readFileSync(path.join(FRONTEND_ROOT, 'assets/js/core/ui.js'), 'utf8');
  const authGuardJs = fs.readFileSync(path.join(FRONTEND_ROOT, 'assets/js/core/authGuard.js'), 'utf8');

  // 16. Accesos desde Dashboard y Mi Perfil
  assert.match(dashboardHtml, /href="\/pages\/avatar\.html"/);
  assert.match(profileHtml, /href="\/pages\/avatar\.html"/);

  // Disclaimer obligatorio de previsualización 2D presente en avatar.html
  assert.match(
    avatarHtml,
    /Previsualización referencial 2D\. No representa una prueba virtual ni una\s+simulación real de cómo quedaría la ropa sobre el cuerpo\./
  );

  // 17. El dock móvil conserva exactamente 5 elementos (Inicio, Mi armario, Estilista, Mis outfits, Mi perfil)
  const navMatch = uiJs.match(/const navItems = \[([\s\S]*?)\];/);
  assert.ok(navMatch, 'No se encontró navItems en ui.js');
  const navEntries = navMatch[1].match(/\{\s*id:\s*'[^']+'/g) || [];
  assert.equal(navEntries.length, 5, 'El dock móvil debe conservar exactamente 5 elementos');
  assert.equal(navMatch[1].includes('avatar'), false, 'El dock móvil no debe incluir un 6.º elemento avatar');

  // 18 y 19. Cero innerHTML y cero localStorage / sessionStorage en código ejecutable de archivos M7
  const stripComments = (src) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  const m7Files = [
    'assets/js/services/avatar.service.js',
    'assets/js/components/avatarFigure.js',
    'assets/js/pages/avatar.page.js',
  ];
  for (const relPath of m7Files) {
    const codeOnly = stripComments(fs.readFileSync(path.join(FRONTEND_ROOT, relPath), 'utf8'));
    assert.equal(/\binnerHTML\b/.test(codeOnly), false, `${relPath} no debe usar innerHTML`);
    assert.equal(/\bouterHTML\b/.test(codeOnly), false, `${relPath} no debe usar outerHTML`);
    assert.equal(/\blocalStorage\b/.test(codeOnly), false, `${relPath} no debe usar localStorage`);
    assert.equal(/\bsessionStorage\b/.test(codeOnly), false, `${relPath} no debe usar sessionStorage`);
  }

  // 20. authGuard no exige avatar ni medidas para navegar por el resto de la aplicación
  assert.equal(/\bavatar\b/i.test(authGuardJs), false);
  assert.equal(/\bmeasurements\b/i.test(authGuardJs), false);
});
