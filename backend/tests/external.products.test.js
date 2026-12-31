'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const sharp = require('sharp');

process.env.NODE_ENV = 'test';

const {
  EXTERNAL_PRODUCT_ERROR_CODES,
  ExternalProductProviderError,
  validateSearchContext,
  normalizeExternalProduct,
  assertValidExternalProductProvider,
  createDisabledExternalProductsProvider,
  createLocalCatalogExternalProductsProvider,
  createExternalProductsProvider,
  SNAPSHOT_RESULT_REASONS,
  createExternalImageSnapshotService,
} = require('../src/modules/stylist/external');
const { LOCAL_DEMO_CATALOG_ITEMS } = require('../src/modules/stylist/external/localCatalog.data');
const { createStorageService } = require('../src/shared/storage/storage.service');
const { SSRF_ERROR_CODES, SsrfGuardError } = require('../src/shared/security/ssrfGuard');
const { OUTFIT_ROLE_VALUES } = require('../src/shared/catalogs/fashion.catalogs');

async function createSampleJpegWithExif() {
  return sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: 120, g: 80, b: 200 },
    },
  })
    .withExif({
      IFD0: {
        Make: 'ClawSET-TestCamera',
        Software: 'SecretDeviceGPS',
      },
    })
    .jpeg({ quality: 90 })
    .toBuffer();
}

describe('Etapa 10.2 — Contrato común, selección de proveedor y proveedor disabled', () => {
  it('inicializa proveedor disabled por defecto, no hace llamadas externas y no devuelve productos falsos', async () => {
    const provider = createExternalProductsProvider({ provider: 'disabled' });
    assertValidExternalProductProvider(provider);
    assert.equal(provider.id, 'disabled');
    assert.equal(provider.isEnabled(), false);

    const meta = provider.getMetadata();
    assert.equal(meta.enabled, false);
    assert.equal(meta.isDemoCatalog, false);

    const result = await provider.searchProducts({ outfitRole: 'footwear' });
    assert.equal(result.ok, false);
    assert.equal(result.provider, 'disabled');
    assert.equal(result.enabled, false);
    assert.equal(result.errorCode, EXTERNAL_PRODUCT_ERROR_CODES.PROVIDER_DISABLED);
    assert.deepEqual(result.products, []);
    assert.equal(result.metadata.totalMatched, 0);
    assert.equal(result.metadata.returnedCount, 0);

    await assert.rejects(
      () => provider.searchProducts({ outfitRole: 'footwear' }, { throwOnDisabled: true }),
      (err) =>
        err instanceof ExternalProductProviderError &&
        err.code === EXTERNAL_PRODUCT_ERROR_CODES.PROVIDER_DISABLED
    );
  });

  it('selecciona local_catalog solo cuando se configura explícitamente y falla ante configuración inválida', () => {
    const localProvider = createExternalProductsProvider({ provider: 'local_catalog' });
    assertValidExternalProductProvider(localProvider);
    assert.equal(localProvider.id, 'local_catalog');
    assert.equal(localProvider.isEnabled(), true);
    assert.equal(localProvider.getMetadata().isDemoCatalog, true);

    assert.throws(
      () => createExternalProductsProvider({ provider: 'web_scraper' }),
      (err) =>
        err instanceof ExternalProductProviderError &&
        err.code === EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER
    );
    assert.throws(
      () => createExternalProductsProvider({ provider: '' }),
      (err) =>
        err instanceof ExternalProductProviderError &&
        err.code === EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER
    );
    assert.throws(
      () => createExternalProductsProvider(null),
      (err) =>
        err instanceof ExternalProductProviderError &&
        err.code === EXTERNAL_PRODUCT_ERROR_CODES.UNSUPPORTED_PROVIDER
    );
  });

  it('valida el contexto genérico de estilismo y rechaza datos personales o campos no permitidos', () => {
    const valid = validateSearchContext({
      outfitRole: 'footwear',
      compatibleColors: ['black', 'white', 'black'],
      avoidColors: ['red'],
      associatedStyles: ['minimalist', 'classic'],
      occasion: 'work_study',
      seasons: ['autumn', 'winter'],
      material: 'leather',
      pattern: 'solid',
      limit: 3,
    });

    assert.equal(valid.outfitRole, 'footwear');
    assert.deepEqual(valid.compatibleColors, ['black', 'white']);
    assert.deepEqual(valid.avoidColors, ['red']);
    assert.deepEqual(valid.associatedStyles, ['minimalist', 'classic']);
    assert.equal(valid.occasion, 'work_study');
    assert.deepEqual(valid.seasons, ['autumn', 'winter']);
    assert.equal(valid.material, 'leather');
    assert.equal(valid.pattern, 'solid');
    assert.equal(valid.limit, 3);

    // Rechazar datos personales de usuarias
    for (const forbiddenPayload of [
      { userId: 42 },
      { email: 'ana@example.com' },
      { userName: 'Ana' },
      { profile: { favoriteColors: ['black'] } },
      { imageBuffer: Buffer.from('private') },
      { unknownExtraField: 'value' },
      { outfitRole: 'invalid_role' },
      { compatibleColors: ['neon_unicorn'] },
      { limit: 0 },
      { limit: 21 },
      { limit: 2.5 },
    ]) {
      assert.throws(
        () => validateSearchContext(forbiddenPayload),
        (err) =>
          err instanceof ExternalProductProviderError &&
          err.code === EXTERNAL_PRODUCT_ERROR_CODES.INVALID_QUERY,
        `Se esperaba rechazo para: ${JSON.stringify(forbiddenPayload)}`
      );
    }
  });

  it('normaliza resultados de productos y rechaza URLs inseguras o precios/monedas inconsistentes', () => {
    const normalized = normalizeExternalProduct({
      id: 'partner:sku-100',
      providerProductId: 'sku-100',
      provider: 'partner_api',
      name: '  Blazer estructurado  ',
      brand: 'Marca Oficial',
      store: 'Tienda Oficial',
      outfitRole: 'outerwear',
      mainColor: 'black',
      associatedStyles: ['classic', 'classic', 'unknown_style'],
      seasons: ['autumn', 'winter'],
      material: 'Wool_Blend',
      pattern: 'Solid',
      priceAtRecommendation: 89.995,
      currency: 'usd',
      originalUrl: 'https://shop.example.com/p/sku-100',
      imageUrl: 'https://cdn.example.com/p/sku-100.jpg',
      imagePermission: true,
      availability: 'available',
      isDemo: false,
    });

    assert.equal(normalized.id, 'partner:sku-100');
    assert.equal(normalized.name, 'Blazer estructurado');
    assert.deepEqual(normalized.associatedStyles, ['classic']);
    assert.equal(normalized.material, 'wool_blend');
    assert.equal(normalized.pattern, 'solid');
    assert.equal(normalized.priceAtRecommendation, 90);
    assert.equal(normalized.currency, 'USD');
    assert.equal(normalized.imagePermission, true);
    assert.equal(normalized.availability, 'available');
    assert.equal(normalized.isDemo, false);

    // URL con HTTP o credenciales debe rechazarse
    assert.throws(
      () =>
        normalizeExternalProduct({
          id: 'p:1',
          providerProductId: '1',
          provider: 'partner',
          name: 'Zapato',
          outfitRole: 'footwear',
          originalUrl: 'http://shop.example.com/1',
        }),
      (err) => err instanceof ExternalProductProviderError && err.code === EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE
    );

    assert.throws(
      () =>
        normalizeExternalProduct({
          id: 'p:2',
          providerProductId: '2',
          provider: 'partner',
          name: 'Zapato',
          outfitRole: 'footwear',
          imageUrl: 'https://user:pass@cdn.example.com/img.jpg',
        }),
      (err) => err instanceof ExternalProductProviderError && err.code === EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE
    );

    // Precio sin moneda ISO válida
    assert.throws(
      () =>
        normalizeExternalProduct({
          id: 'p:3',
          providerProductId: '3',
          provider: 'partner',
          name: 'Zapato',
          outfitRole: 'footwear',
          priceAtRecommendation: 50,
          currency: null,
        }),
      (err) => err instanceof ExternalProductProviderError && err.code === EXTERNAL_PRODUCT_ERROR_CODES.INVALID_RESPONSE
    );
  });
});

describe('Etapa 10.2 — Catálogo local curado de demostración (local_catalog)', () => {
  it('cubre los 6 roles oficiales, identifica cada ítem como demo, sin precios inventados y con disponibilidad unknown', async () => {
    const provider = createLocalCatalogExternalProductsProvider();

    for (const role of OUTFIT_ROLE_VALUES) {
      const res = await provider.searchProducts({ outfitRole: role, limit: 10 });
      assert.equal(res.ok, true);
      assert.equal(res.provider, 'local_catalog');
      assert.equal(res.enabled, true);
      assert.equal(res.metadata.isDemoCatalog, true);
      assert.ok(res.products.length >= 1, `Debe existir al menos un producto demo para el rol ${role}`);

      for (const product of res.products) {
        assert.equal(product.outfitRole, role);
        assert.equal(product.isDemo, true);
        assert.equal(product.priceAtRecommendation, null);
        assert.equal(product.currency, null);
        assert.equal(product.availability, 'unknown');
        assert.equal(product.originalUrl, null);
        assert.equal(product.imageUrl, null);
        assert.equal(product.imagePermission, false);
        assert.equal(product.provider, 'local_catalog');
        assert.match(product.name, /Demostración/i);
      }
    }
  });

  it('filtra por atributos, respeta el límite, mantiene orden determinista y elimina duplicados', async () => {
    const provider = createLocalCatalogExternalProductsProvider();

    const query = {
      outfitRole: 'footwear',
      compatibleColors: ['black', 'white'],
      associatedStyles: ['classic', 'minimalist'],
      occasion: 'work_study',
      seasons: ['winter'],
      limit: 2,
    };

    const run1 = await provider.searchProducts(query);
    const run2 = await provider.searchProducts(query);
    assert.deepEqual(run1.products, run2.products, 'El orden debe ser 100 % determinista');
    assert.ok(run1.products.length >= 1 && run1.products.length <= 2);
    // El primer resultado debe ser el mocasín negro (color prioritario 'black' + 2 estilos)
    assert.equal(run1.products[0].mainColor, 'black');
    assert.equal(run1.products[0].providerProductId, 'demo-foot-002');

    // Filtrado por material, patrón y exclusión de color
    const linenRes = await provider.searchProducts({
      outfitRole: 'upper_body',
      material: 'linen',
      pattern: 'solid',
      avoidColors: ['black'],
    });
    assert.equal(linenRes.products.length, 1);
    assert.equal(linenRes.products[0].providerProductId, 'demo-upper-003');

    // Límite estricto
    const limited = await provider.searchProducts({ limit: 1 });
    assert.equal(limited.products.length, 1);
    assert.equal(limited.metadata.returnedCount, 1);
    assert.ok(limited.metadata.totalMatched >= 18);

    // Deduplicación con fixture duplicado
    const duplicateFixture = [LOCAL_DEMO_CATALOG_ITEMS[0], LOCAL_DEMO_CATALOG_ITEMS[0]];
    const dedupProvider = createLocalCatalogExternalProductsProvider({
      catalogItems: duplicateFixture,
    });
    const dedupRes = await dedupProvider.searchProducts({ limit: 5 });
    assert.equal(dedupRes.products.length, 1);
  });

  it('Etapa 10.6 — devuelve respuesta vacía y sin inventar productos cuando no existen coincidencias reales en local_catalog', async () => {
    const provider = createLocalCatalogExternalProductsProvider();

    const noMatchByAttrs = await provider.searchProducts({
      outfitRole: 'footwear',
      material: 'silk',
      pattern: 'floral',
      limit: 5,
    });
    assert.equal(noMatchByAttrs.ok, true);
    assert.equal(noMatchByAttrs.provider, 'local_catalog');
    assert.equal(noMatchByAttrs.enabled, true);
    assert.deepEqual(noMatchByAttrs.products, []);
    assert.equal(noMatchByAttrs.metadata.totalMatched, 0);
    assert.equal(noMatchByAttrs.metadata.returnedCount, 0);
    assert.equal(noMatchByAttrs.metadata.isDemoCatalog, true);

    const noMatchByAvoidColors = await provider.searchProducts({
      outfitRole: 'footwear',
      avoidColors: [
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
      ],
      limit: 5,
    });
    assert.equal(noMatchByAvoidColors.ok, true);
    assert.deepEqual(noMatchByAvoidColors.products, []);
    assert.equal(noMatchByAvoidColors.metadata.totalMatched, 0);
    assert.equal(noMatchByAvoidColors.metadata.returnedCount, 0);
  });

  it('no realiza ninguna llamada de red al consultar local_catalog ni disabled', async () => {
    const origHttpsRequest = https.request;
    const origHttpRequest = http.request;
    const origFetch = globalThis.fetch;

    let networkCalls = 0;
    https.request = () => {
      networkCalls += 1;
      throw new Error('No se esperaba llamada https.request');
    };
    http.request = () => {
      networkCalls += 1;
      throw new Error('No se esperaba llamada http.request');
    };
    globalThis.fetch = async () => {
      networkCalls += 1;
      throw new Error('No se esperaba llamada fetch');
    };

    try {
      const localProvider = createLocalCatalogExternalProductsProvider();
      const disabledProvider = createDisabledExternalProductsProvider();

      await localProvider.searchProducts({ outfitRole: 'outerwear', compatibleColors: ['beige'] });
      await disabledProvider.searchProducts({ outfitRole: 'outerwear' });

      assert.equal(networkCalls, 0);
    } finally {
      https.request = origHttpsRequest;
      http.request = origHttpRequest;
      globalThis.fetch = origFetch;
    }
  });
});

describe('Etapa 10.2 — Descargador seguro de imágenes snapshot', () => {
  function buildProduct(overrides = {}) {
    return Object.freeze({
      id: 'partner:item-1',
      providerProductId: 'item-1',
      provider: 'partner_catalog',
      name: 'Abrigo estructurado',
      brand: 'Partner',
      store: 'Partner Store',
      outfitRole: 'outerwear',
      mainColor: 'black',
      associatedStyles: ['classic'],
      seasons: ['winter'],
      material: 'wool',
      pattern: 'solid',
      priceAtRecommendation: null,
      currency: null,
      originalUrl: null,
      imageUrl: 'https://cdn.example.com/images/coat.jpg',
      imagePermission: true,
      availability: 'unknown',
      isDemo: false,
      ...overrides,
    });
  }

  it('no descarga nada cuando falta permiso explícito o cuando no hay URL', async () => {
    let fetchCalls = 0;
    let storageCalls = 0;

    const snapshotService = createExternalImageSnapshotService({
      safeFetchExternalResource: async () => {
        fetchCalls += 1;
        throw new Error('No debe llamarse');
      },
      storageService: {
        processAndSaveImage: async () => {
          storageCalls += 1;
          throw new Error('No debe llamarse');
        },
        delete: async () => {},
      },
      logger: () => {},
    });

    const noPerm = await snapshotService.fetchAndStoreProductSnapshot(
      buildProduct({ imagePermission: false })
    );
    assert.equal(noPerm.stored, false);
    assert.equal(noPerm.reason, SNAPSHOT_RESULT_REASONS.NO_IMAGE_PERMISSION);
    assert.equal(noPerm.snapshot, null);

    const noUrl = await snapshotService.fetchAndStoreProductSnapshot(
      buildProduct({ imagePermission: true, imageUrl: null })
    );
    assert.equal(noUrl.stored, false);
    assert.equal(noUrl.reason, SNAPSHOT_RESULT_REASONS.NO_IMAGE_URL);
    assert.equal(noUrl.snapshot, null);

    assert.equal(fetchCalls, 0);
    assert.equal(storageCalls, 0);
  });

  it('con permiso explícito y URL válida descarga, procesa (sin EXIF), guarda localmente y devuelve descriptor listo para M6', async () => {
    const tmpStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawset-ext-snap-'));
    try {
      const storageService = createStorageService({ baseDir: tmpStorageDir, maxBytes: 5242880 });
      const jpegWithExif = await createSampleJpegWithExif();

      const snapshotService = createExternalImageSnapshotService({
        storageService,
        safeFetchExternalResource: async (url) => {
          assert.equal(url, 'https://cdn.example.com/images/coat.jpg');
          return {
            statusCode: 200,
            headers: { 'content-type': 'image/jpeg' },
            body: jpegWithExif,
            bytesRead: jpegWithExif.length,
            finalUrl: url,
            redirectsFollowed: 0,
          };
        },
        logger: () => {},
      });

      const product = buildProduct();
      const result = await snapshotService.fetchAndStoreProductSnapshot(product);

      assert.equal(result.stored, true);
      assert.equal(result.reason, null);
      assert.equal(result.product.id, product.id);
      assert.ok(result.snapshot);
      assert.equal(result.snapshot.purpose, 'external_snapshot');
      assert.equal(result.snapshot.mimeType, 'image/jpeg');
      assert.match(result.snapshot.storageKey, /^[0-9a-f-]+\.jpg$/);
      assert.ok(result.snapshot.sizeBytes > 0 && result.snapshot.sizeBytes <= 5242880);

      // Comprobar que el archivo se escribió y que Sharp eliminó los metadatos EXIF
      const savedBuffer = await storageService.read(result.snapshot.storageKey);
      const savedMeta = await sharp(savedBuffer).metadata();
      assert.equal(savedMeta.format, 'jpeg');
      assert.equal(savedMeta.exif, undefined, 'Los metadatos EXIF deben haberse eliminado');

      // Limpieza de huérfano funciona correctamente
      const deleted = await snapshotService.deleteOrphanSnapshot(result.snapshot.storageKey);
      assert.equal(deleted, true);
      assert.equal(await storageService.exists(result.snapshot.storageKey), false);
    } finally {
      fs.rmSync(tmpStorageDir, { recursive: true, force: true });
    }
  });

  it('bloquea SSRF, maneja timeout y > 5 MB sin exponer URLs internas ni romper el producto', async () => {
    const safeLogs = [];
    let fetchCalls = 0;

    const ssrfService = createExternalImageSnapshotService({
      safeFetchExternalResource: async () => {
        fetchCalls += 1;
        throw new Error('No debe llamarse para URL SSRF bloqueada');
      },
      storageService: { processAndSaveImage: async () => ({}), delete: async () => {} },
      logger: (entry) => safeLogs.push(entry),
    });

    const ssrfRes = await ssrfService.fetchAndStoreProductSnapshot(
      buildProduct({ imageUrl: 'https://169.254.169.254/latest/meta-data/img.jpg' })
    );
    assert.equal(ssrfRes.stored, false);
    assert.equal(ssrfRes.reason, SNAPSHOT_RESULT_REASONS.SSRF_BLOCKED);
    assert.equal(ssrfRes.snapshot, null);
    assert.equal(fetchCalls, 0);
    assert.equal(JSON.stringify(safeLogs).includes('169.254'), false);

    // Timeout desde ssrfGuard
    const timeoutService = createExternalImageSnapshotService({
      safeFetchExternalResource: async () => {
        throw new SsrfGuardError(SSRF_ERROR_CODES.TIMEOUT, 'Timeout');
      },
      storageService: { processAndSaveImage: async () => ({}), delete: async () => {} },
      logger: (entry) => safeLogs.push(entry),
    });

    const timeoutRes = await timeoutService.fetchAndStoreProductSnapshot(buildProduct());
    assert.equal(timeoutRes.stored, false);
    assert.equal(timeoutRes.reason, SNAPSHOT_RESULT_REASONS.TIMEOUT);
    assert.equal(timeoutRes.snapshot, null);

    // Archivo > 5 MB
    const oversizeService = createExternalImageSnapshotService({
      safeFetchExternalResource: async () => {
        throw new SsrfGuardError(SSRF_ERROR_CODES.SIZE_EXCEEDED, 'Too big');
      },
      storageService: { processAndSaveImage: async () => ({}), delete: async () => {} },
      logger: (entry) => safeLogs.push(entry),
    });

    const oversizeRes = await oversizeService.fetchAndStoreProductSnapshot(buildProduct());
    assert.equal(oversizeRes.stored, false);
    assert.equal(oversizeRes.reason, SNAPSHOT_RESULT_REASONS.FILE_TOO_LARGE);
    assert.equal(oversizeRes.snapshot, null);
  });

  it('rechaza SVG y MIME falso aunque la extensión o Content-Type digan JPEG/PNG, y tolera errores de almacenamiento', async () => {
    let storageCalls = 0;

    // 1. SVG disfrazado de .jpg
    const svgService = createExternalImageSnapshotService({
      safeFetchExternalResource: async () => ({
        statusCode: 200,
        headers: { 'content-type': 'image/jpeg' },
        body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      }),
      storageService: {
        processAndSaveImage: async () => {
          storageCalls += 1;
          return {};
        },
        delete: async () => {},
      },
      logger: () => {},
    });

    const svgRes = await svgService.fetchAndStoreProductSnapshot(
      buildProduct({ imageUrl: 'https://cdn.example.com/disguised.jpg' })
    );
    assert.equal(svgRes.stored, false);
    assert.equal(svgRes.reason, SNAPSHOT_RESULT_REASONS.SVG_REJECTED);
    assert.equal(svgRes.snapshot, null);
    assert.equal(storageCalls, 0);

    // 2. MIME falso (texto/HTML renombrado a .png)
    const fakeMimeService = createExternalImageSnapshotService({
      safeFetchExternalResource: async () => ({
        statusCode: 200,
        headers: { 'content-type': 'image/png' },
        body: Buffer.from('<html><body>Not a PNG image</body></html>'),
      }),
      storageService: {
        processAndSaveImage: async () => {
          storageCalls += 1;
          return {};
        },
        delete: async () => {},
      },
      logger: () => {},
    });

    const fakeMimeRes = await fakeMimeService.fetchAndStoreProductSnapshot(
      buildProduct({ imageUrl: 'https://cdn.example.com/fake.png' })
    );
    assert.equal(fakeMimeRes.stored, false);
    assert.equal(fakeMimeRes.reason, SNAPSHOT_RESULT_REASONS.INVALID_IMAGE_MIME);
    assert.equal(fakeMimeRes.snapshot, null);
    assert.equal(storageCalls, 0);

    // 3. Error de almacenamiento no rompe el resultado del producto ni el lote
    const validJpeg = await createSampleJpegWithExif();
    const failingStorageService = createExternalImageSnapshotService({
      safeFetchExternalResource: async () => ({
        statusCode: 200,
        headers: { 'content-type': 'image/jpeg' },
        body: validJpeg,
      }),
      storageService: {
        processAndSaveImage: async () => {
          throw new Error('ENOSPC: disk full');
        },
        delete: async () => {},
      },
      logger: () => {},
    });

    const storageErrRes = await failingStorageService.fetchAndStoreProductSnapshot(buildProduct());
    assert.equal(storageErrRes.stored, false);
    assert.equal(storageErrRes.reason, SNAPSHOT_RESULT_REASONS.STORAGE_ERROR);
    assert.equal(storageErrRes.snapshot, null);
    assert.equal(storageErrRes.product.id, 'partner:item-1');

    // 4. Lote mixto: un fallo no interrumpe el procesamiento de otros productos
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawset-ext-batch-'));
    try {
      const realStorage = createStorageService({ baseDir: tmpDir });
      const batchService = createExternalImageSnapshotService({
        storageService: realStorage,
        safeFetchExternalResource: async (url) => {
          if (url.includes('ok.jpg')) {
            return { statusCode: 200, headers: {}, body: validJpeg };
          }
          throw new SsrfGuardError(SSRF_ERROR_CODES.TIMEOUT, 'Timeout');
        },
        logger: () => {},
      });

      const batchOutcomes = await batchService.fetchSnapshotsForProducts([
        buildProduct({ id: 'p:ok', imageUrl: 'https://cdn.example.com/ok.jpg', imagePermission: true }),
        buildProduct({ id: 'p:noperm', imageUrl: 'https://cdn.example.com/ok.jpg', imagePermission: false }),
        buildProduct({ id: 'p:slow', imageUrl: 'https://cdn.example.com/slow.jpg', imagePermission: true }),
      ]);

      assert.equal(batchOutcomes.length, 3);
      assert.equal(batchOutcomes[0].stored, true);
      assert.ok(batchOutcomes[0].snapshot.storageKey);
      assert.equal(batchOutcomes[1].stored, false);
      assert.equal(batchOutcomes[1].reason, SNAPSHOT_RESULT_REASONS.NO_IMAGE_PERMISSION);
      assert.equal(batchOutcomes[2].stored, false);
      assert.equal(batchOutcomes[2].reason, SNAPSHOT_RESULT_REASONS.TIMEOUT);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
