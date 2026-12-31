'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let viewMod;
let configMod;

before(async () => {
  const viewPath = path.resolve(
    __dirname,
    '../../frontend/assets/js/components/outfitElementView.js'
  );
  const configPath = path.resolve(__dirname, '../../frontend/assets/js/config.js');
  viewMod = await import(pathToFileURL(viewPath).href);
  configMod = await import(pathToFileURL(configPath).href);
});

test('clasifica correctamente una prenda propia (wardrobe_garment)', () => {
  const elem = {
    id: '101',
    type: 'wardrobe_garment',
    role: 'upper_body',
    position: 1,
    garment: {
      id: '25',
      name: 'Camisa blanca de lino',
      categoryName: 'Polos y blusas',
      mainColor: 'white',
      status: 'available',
      isDeleted: false,
      imageUrl: '/api/v1/garments/25/image',
    },
  };

  const model = viewMod.getElementDisplayModel(elem);
  assert.equal(model.isExternal, false);
  assert.equal(model.isDemo, false);
  assert.equal(model.type, 'wardrobe_garment');
  assert.equal(model.name, 'Camisa blanca de lino');
  assert.equal(model.roleLabel, 'Parte superior');
  assert.equal(model.originLabel, 'Armario propio');
  assert.equal(model.categoryName, 'Polos y blusas');
  assert.equal(model.mainColor, 'white');
  assert.equal(model.imageUrl, '/api/v1/garments/25/image');
  assert.equal(model.externalUrl, null);
  assert.equal(model.garmentId, '25');
  assert.equal(model.isDeleted, false);
  assert.equal(model.isUnavailable, false);
});

test('clasifica sugerencia externa (external_suggestion) sin garment, con imageUrl null, isDemo y sin precio', () => {
  const elem = {
    id: '305',
    type: 'external_suggestion',
    role: 'accessory',
    position: 4,
    availability: 'unknown',
    productSnapshot: {
      provider: 'local_catalog',
      providerProductId: 'demo-acc-01',
      name: 'Bolso bandolera beige minimalista',
      brand: 'ClawSET Demo',
      store: null,
      outfitRole: 'accessory',
      mainColor: 'beige',
      priceAtRecommendation: null,
      currency: null,
      originalUrl: null,
      isDemo: true,
      imageUrl: null,
    },
  };

  const model = viewMod.getElementDisplayModel(elem);
  assert.equal(model.isExternal, true);
  assert.equal(model.isDemo, true);
  assert.equal(model.type, 'external_suggestion');
  assert.equal(model.name, 'Bolso bandolera beige minimalista');
  assert.equal(model.roleLabel, 'Accesorio');
  assert.equal(model.originLabel, 'Sugerencia externa');
  assert.equal(model.categoryName, null);
  assert.equal(model.brand, 'ClawSET Demo');
  assert.equal(model.store, null);
  assert.equal(model.formattedPrice, null);
  assert.equal(model.availability, 'unknown');
  assert.equal(model.availabilityLabel, 'Disponibilidad sin confirmar');
  assert.equal(model.imageUrl, null);
  assert.equal(model.externalUrl, null);
  assert.equal(model.garmentId, null);
});

test('clasifica sugerencia externa con precio, moneda, snapshot privado y URL HTTPS válida', () => {
  const elem = {
    id: '412',
    type: 'external_suggestion',
    role: 'outerwear',
    position: 3,
    availability: 'available',
    productSnapshot: {
      provider: 'partner_catalog',
      providerProductId: 'sku-900',
      name: 'Blazer camel estructurado',
      brand: 'Atelier Norte',
      store: 'Tienda Oficial Norte',
      outfitRole: 'outerwear',
      mainColor: 'beige',
      priceAtRecommendation: 189.9,
      currency: 'USD',
      originalUrl: 'https://shop.example.com/products/blazer-camel?ref=clawset',
      isDemo: false,
      imageUrl: '/api/v1/outfit-elements/412/image',
    },
  };

  const model = viewMod.getElementDisplayModel(elem);
  assert.equal(model.isExternal, true);
  assert.equal(model.isDemo, false);
  assert.equal(model.brand, 'Atelier Norte');
  assert.equal(model.store, 'Tienda Oficial Norte');
  assert.equal(model.availabilityLabel, 'Disponible');
  assert.ok(typeof model.formattedPrice === 'string' && model.formattedPrice.includes('189'));
  assert.equal(model.imageUrl, '/api/v1/outfit-elements/412/image');
  assert.equal(
    model.externalUrl,
    'https://shop.example.com/products/blazer-camel?ref=clawset'
  );
});

test('traduce todos los estados de disponibilidad externa al español', () => {
  assert.equal(configMod.getExternalAvailabilityLabel('available'), 'Disponible');
  assert.equal(configMod.getExternalAvailabilityLabel('out_of_stock'), 'Agotado');
  assert.equal(configMod.getExternalAvailabilityLabel('unknown'), 'Disponibilidad sin confirmar');
  assert.equal(configMod.getExternalAvailabilityLabel('unavailable'), 'No disponible');
  assert.equal(configMod.getExternalAvailabilityLabel('unexpected'), 'Disponibilidad sin confirmar');
  assert.equal(configMod.getExternalAvailabilityLabel(null), 'Disponibilidad sin confirmar');
});

test('getSafeSnapshotImageUrl rechaza URLs externas, protocolos y rutas arbitrarias', () => {
  const rejectedExternalUrls = [
    'https://cdn.example.com/photo.jpg',
    'http://example.com/photo.jpg',
    '//cdn.example.com/photo.jpg',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    '/api/v1/outfit-elements/0/image',
    '/api/v1/outfit-elements/abc/image',
    '/api/v1/outfit-elements/42/image?download=1',
    '/api/v1/outfit-elements/42/image#hash',
    '/api/v1/garments/42/image', // ruta de garment en elemento externo
    '/api/v1/other/42/image',
    '/private_storage/snap.webp',
    '',
    null,
  ];

  for (const badUrl of rejectedExternalUrls) {
    const res = viewMod.getSafeSnapshotImageUrl({
      type: 'external_suggestion',
      productSnapshot: { imageUrl: badUrl },
    });
    assert.equal(res, null, `Debe rechazar URL de imagen externa: ${String(badUrl)}`);
  }

  assert.equal(
    viewMod.getSafeSnapshotImageUrl({
      type: 'external_suggestion',
      productSnapshot: { imageUrl: '/api/v1/outfit-elements/88/image' },
    }),
    '/api/v1/outfit-elements/88/image'
  );

  // Prenda propia rechaza rutas externas o de outfit-elements
  assert.equal(
    viewMod.getSafeSnapshotImageUrl({
      type: 'wardrobe_garment',
      garment: { imageUrl: '/api/v1/outfit-elements/88/image' },
    }),
    null
  );
  assert.equal(
    viewMod.getSafeSnapshotImageUrl({
      type: 'wardrobe_garment',
      garment: { imageUrl: '/api/v1/garments/15/image' },
    }),
    '/api/v1/garments/15/image'
  );
});

test('getSafeExternalProductUrl acepta solo HTTPS válido sin credenciales y rechaza http/javascript/data', () => {
  const rejected = [
    'http://shop.example.com/item',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://files.example.com/item',
    'https://user:secret@shop.example.com/item',
    'https://onlyuser@shop.example.com/item',
    'not-a-valid-url',
    '/relative/path',
    '',
    null,
    undefined,
  ];

  for (const url of rejected) {
    assert.equal(
      viewMod.getSafeExternalProductUrl(url),
      null,
      `Debe rechazar enlace inseguro: ${String(url)}`
    );
  }

  assert.equal(
    viewMod.getSafeExternalProductUrl('  https://example.org/catalogo/producto-1  '),
    'https://example.org/catalogo/producto-1'
  );
});

test('describeExternalSuggestionsStatus mapea correctamente los 5 estados sin inventar consultas comerciales', () => {
  // 1. not_requested o null -> sin banner
  assert.equal(viewMod.describeExternalSuggestionsStatus(null), null);
  assert.equal(
    viewMod.describeExternalSuggestionsStatus({
      requested: false,
      consulted: false,
      status: 'not_requested',
      provider: null,
      includedCount: 0,
      notice: null,
    }),
    null
  );

  // 2. provider_disabled (con notice null usa fallback que no afirma consulta)
  const disabled = viewMod.describeExternalSuggestionsStatus({
    requested: true,
    consulted: false,
    status: 'provider_disabled',
    provider: 'disabled',
    includedCount: 0,
    notice: null,
  });
  assert.equal(disabled.tone, 'info');
  assert.equal(disabled.status, 'provider_disabled');
  assert.match(disabled.message, /desactivadas/i);
  assert.match(disabled.message, /no se consultó/i);

  // 3. provider_unavailable (respeta notice del backend)
  const unavailable = viewMod.describeExternalSuggestionsStatus({
    requested: true,
    consulted: true,
    status: 'provider_unavailable',
    provider: 'partner',
    includedCount: 0,
    notice: 'Catálogo externo caído temporalmente.',
  });
  assert.equal(unavailable.tone, 'warning');
  assert.equal(unavailable.message, 'Catálogo externo caído temporalmente.');

  // 4. no_matches
  const noMatches = viewMod.describeExternalSuggestionsStatus({
    requested: true,
    consulted: true,
    status: 'no_matches',
    provider: 'local_catalog',
    includedCount: 0,
    notice: null,
  });
  assert.equal(noMatches.tone, 'info');
  assert.equal(noMatches.status, 'no_matches');
  assert.match(noMatches.message, /No se encontraron/i);

  // 5a. applied con catálogo de demostración (detectado por isDemo en elementos o local_catalog)
  const appliedDemo = viewMod.describeExternalSuggestionsStatus(
    {
      requested: true,
      consulted: true,
      status: 'applied',
      provider: 'local_catalog',
      includedCount: 1,
      notice: null,
    },
    [
      {
        elements: [
          {
            type: 'external_suggestion',
            productSnapshot: { isDemo: true, name: 'Bolso demo' },
          },
        ],
      },
    ]
  );
  assert.equal(appliedDemo.tone, 'info');
  assert.equal(appliedDemo.isDemo, true);
  assert.equal(appliedDemo.badgeText, 'Catálogo de demostración');
  assert.match(appliedDemo.message, /demostración/i);

  // 5b. applied con proveedor no-demo
  const appliedCommercial = viewMod.describeExternalSuggestionsStatus(
    {
      requested: true,
      consulted: true,
      status: 'applied',
      provider: 'official_partner',
      includedCount: 2,
      notice: null,
    },
    [
      {
        elements: [
          {
            type: 'external_suggestion',
            productSnapshot: { isDemo: false, name: 'Chaqueta' },
          },
        ],
      },
    ]
  );
  assert.equal(appliedCommercial.tone, 'success');
  assert.equal(appliedCommercial.isDemo, false);
  assert.equal(appliedCommercial.badgeText, 'Sugerencias externas');
});

test('getElementDisplayName y summarizeOutfitElements resuelven nombres y conteo mixto correctamente', () => {
  const elements = [
    { id: '1', type: 'wardrobe_garment', role: 'upper_body', position: 1, garment: { name: 'Blusa crema' } },
    { id: '2', type: 'wardrobe_garment', role: 'lower_body', position: 2, garment: { name: 'Jean recto' } },
    { id: '3', type: 'wardrobe_garment', role: 'footwear', position: 3, garment: { name: 'Mocasines negros' } },
    {
      id: '4',
      type: 'external_suggestion',
      role: 'accessory',
      position: 4,
      productSnapshot: { name: 'Cinturón cuero café', isDemo: true },
    },
  ];

  assert.equal(viewMod.getElementDisplayName(elements[0], { includeExternalTag: true }), 'Blusa crema');
  assert.equal(
    viewMod.getElementDisplayName(elements[3], { includeExternalTag: true }),
    'Cinturón cuero café (Sugerencia externa)'
  );

  const summary = viewMod.summarizeOutfitElements(elements);
  assert.equal(summary.total, 4);
  assert.equal(summary.ownCount, 3);
  assert.equal(summary.externalCount, 1);
  assert.equal(summary.hasExternal, true);
  assert.equal(summary.hasDemo, true);
  assert.equal(summary.countLabel, '4 elementos (1 sugerencia externa)');

  const ownOnlySummary = viewMod.summarizeOutfitElements(elements.slice(0, 3));
  assert.equal(ownOnlySummary.hasExternal, false);
  assert.equal(ownOnlySummary.countLabel, '3 prendas');
});

test('buildOutfitEditOperations preserva externos intactos, permite reemplazar, quitar y reordenar sin mutaciones espurias', () => {
  const baseElements = [
    { id: '10', type: 'wardrobe_garment', role: 'upper_body', garment: { id: '100' } },
    { id: '11', type: 'wardrobe_garment', role: 'lower_body', garment: { id: '101' } },
    { id: '12', type: 'wardrobe_garment', role: 'footwear', garment: { id: '102' } },
    { id: '13', type: 'external_suggestion', role: 'accessory', productSnapshot: { name: 'Bolso demo' } },
  ];

  // Caso 1: Sin cambios -> lista de operaciones vacía (garmentId === null en externo NO dispara replace)
  const untouched = [
    { originKind: 'base', baseElementId: '10', garmentId: '100', replacedByGarmentId: null },
    { originKind: 'base', baseElementId: '11', garmentId: '101', replacedByGarmentId: null },
    { originKind: 'base', baseElementId: '12', garmentId: '102', replacedByGarmentId: null },
    { originKind: 'base', baseElementId: '13', garmentId: null, replacedByGarmentId: null },
  ];
  assert.deepEqual(
    viewMod.buildOutfitEditOperations(baseElements, untouched, {
      originalName: 'Look 1',
      nextName: 'Look 1',
    }),
    []
  );

  // Caso 2: Reemplazar la sugerencia externa #13 por prenda propia #205
  const replacedExt = untouched.map((i) =>
    i.baseElementId === '13' ? { ...i, garmentId: '205', replacedByGarmentId: '205' } : i
  );
  assert.deepEqual(
    viewMod.buildOutfitEditOperations(baseElements, replacedExt, {
      originalName: 'Look 1',
      nextName: 'Look 1',
    }),
    [{ action: 'replace', elementId: '13', newGarmentId: '205' }]
  );

  // Caso 3: Quitar la sugerencia externa #13
  const removedExt = untouched.filter((i) => i.baseElementId !== '13');
  assert.deepEqual(
    viewMod.buildOutfitEditOperations(baseElements, removedExt, {
      originalName: 'Look 1',
      nextName: 'Look 1',
    }),
    [{ action: 'remove', elementId: '13' }]
  );

  // Caso 4: Reordenar manteniendo el elemento externo #13 intacto (moviéndolo a posición 1)
  const reordered = [untouched[3], untouched[0], untouched[1], untouched[2]];
  assert.deepEqual(
    viewMod.buildOutfitEditOperations(baseElements, reordered, {
      originalName: 'Look 1',
      nextName: 'Look 1',
    }),
    [
      {
        action: 'reorder',
        elementOrder: [
          { ref: '13', position: 1 },
          { ref: '10', position: 2 },
          { ref: '11', position: 3 },
          { ref: '12', position: 4 },
        ],
      },
    ]
  );
});

test('createElementMediaNode renderiza placeholder sin imagen y reemplaza img rota ante error sin bucle infinito', () => {
  class FakeNode {
    constructor(tagName) {
      this.tagName = tagName;
      this.className = '';
      this.textContent = '';
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    replaceChild(newChild, oldChild) {
      const idx = this.children.indexOf(oldChild);
      if (idx === -1) throw new Error('Child not found');
      oldChild.parentNode = null;
      newChild.parentNode = this;
      this.children[idx] = newChild;
      return oldChild;
    }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, once: Boolean(opts?.once) });
    }
    dispatchEvent(type) {
      const list = this.listeners.get(type) || [];
      const copy = [...list];
      for (const entry of copy) {
        if (entry.once) {
          this.listeners.set(
            type,
            (this.listeners.get(type) || []).filter((e) => e !== entry)
          );
        }
        entry.fn({ target: this });
      }
    }
  }

  const prevDocument = globalThis.document;
  const prevNode = globalThis.Node;
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (txt) => {
      const n = new FakeNode('#text');
      n.textContent = String(txt);
      return n;
    },
  };

  try {
    // 1. Sin imageUrl -> placeholder inmediato, sin <img>
    const noImgModel = viewMod.getElementDisplayModel({
      id: '50',
      type: 'external_suggestion',
      role: 'accessory',
      productSnapshot: { name: 'Collar dorado', isDemo: true, imageUrl: null },
    });
    const noImgContainer = viewMod.createElementMediaNode(noImgModel, { variant: 'card' });
    assert.equal(noImgContainer.children.length, 1);
    assert.equal(noImgContainer.children[0].tagName, 'div');
    assert.equal(noImgContainer.children[0].getAttribute('role'), 'img');
    assert.match(noImgContainer.children[0].className, /element-media-placeholder/);

    // 2. Con snapshot privado válido -> crea <img> y ante error lo sustituye por placeholder una sola vez
    const withImgModel = viewMod.getElementDisplayModel({
      id: '51',
      type: 'external_suggestion',
      role: 'outerwear',
      productSnapshot: {
        name: 'Trench beige',
        isDemo: false,
        imageUrl: '/api/v1/outfit-elements/51/image',
      },
    });
    const container = viewMod.createElementMediaNode(withImgModel, { variant: 'card' });
    assert.equal(container.children.length, 1);
    const imgEl = container.children[0];
    assert.equal(imgEl.tagName, 'img');
    assert.equal(imgEl.getAttribute('src'), '/api/v1/outfit-elements/51/image');

    // Simular fallo 404/403 (y verificar que un segundo disparo no produce error ni bucle)
    imgEl.dispatchEvent('error');
    imgEl.dispatchEvent('error');

    assert.equal(container.children.length, 1);
    assert.equal(container.children[0].tagName, 'div');
    assert.equal(container.children[0].getAttribute('role'), 'img');
    assert.match(container.children[0].getAttribute('aria-label'), /Imagen no disponible/);
  } finally {
    globalThis.document = prevDocument;
    globalThis.Node = prevNode;
  }
});
