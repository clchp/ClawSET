'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fsp = require('node:fs/promises');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');
const sharp = require('sharp');
const { Client, Pool } = require('pg');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const MIGRATE_BIN = path.join(BACKEND_ROOT, 'node_modules', 'node-pg-migrate', 'bin', 'node-pg-migrate.js');
const TEST_DB_NAME = 'clawset_test_outfits_e10_3';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const { createStorageService } = require('../src/shared/storage/storage.service');
const { createOutfitsRepository } = require('../src/modules/outfits/outfits.repository');
const { createOutfitsService } = require('../src/modules/outfits/outfits.service');
const { createIntelligenceService } = require('../src/modules/intelligence/intelligence.service');
const { createProfileRepository } = require('../src/modules/profile/profile.repository');
const { createProfileService } = require('../src/modules/profile/profile.service');
const {
  createExternalImageSnapshotService,
} = require('../src/modules/stylist/external/externalImageSnapshot.service');
const { SSRF_ERROR_CODES, SsrfGuardError } = require('../src/shared/security/ssrfGuard');

function buildDatabaseUrl(baseUrl, targetDbName) {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${targetDbName}`;
  return parsed.toString();
}

function runMigrateUp(databaseUrl) {
  execFileSync(
    process.execPath,
    [MIGRATE_BIN, 'up', '-m', 'migrations', '-t', 'pgmigrations', '-d', 'DATABASE_URL'],
    {
      cwd: BACKEND_ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: 'utf8',
    }
  );
}

class HttpSessionClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  getCookieHeader() {
    if (this.cookies.size === 0) return undefined;
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  captureCookies(response) {
    const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) continue;
      const name = pair.slice(0, eqIdx);
      const value = pair.slice(eqIdx + 1);
      const expiresPast = attrs.some((a) => /^expires=.*1970/i.test(a) || /^max-age=0$/i.test(a));
      if (expiresPast || value === '') {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  async request(method, routePath, { body, formData, headers = {}, csrfToken, binary = false } = {}) {
    const reqHeaders = { ...headers };
    const cookieHeader = this.getCookieHeader();
    if (cookieHeader) reqHeaders.Cookie = cookieHeader;
    if (csrfToken) reqHeaders['X-CSRF-Token'] = csrfToken;

    let payload;
    if (formData !== undefined) {
      payload = formData;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      reqHeaders['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${this.baseUrl}${routePath}`, {
      method,
      headers: reqHeaders,
      body: payload,
    });
    this.captureCookies(res);

    if (binary) {
      const arrayBuf = await res.arrayBuffer();
      return { status: res.status, headers: res.headers, buffer: Buffer.from(arrayBuf) };
    }

    let json = null;
    if (res.status !== 204) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        json = await res.json();
      }
    }
    return { status: res.status, headers: res.headers, body: json };
  }

  async getCsrfToken() {
    const res = await this.request('GET', '/api/v1/auth/csrf-token');
    assert.equal(res.status, 200);
    return res.body.data.csrfToken;
  }
}

async function startServer(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function registerAndAuthenticate(baseUrl, { name, lastName, email, password }) {
  const client = new HttpSessionClient(baseUrl);
  const csrf0 = await client.getCsrfToken();
  const reg = await client.request('POST', '/api/v1/auth/register', {
    csrfToken: csrf0,
    body: { name, lastName, email, password },
  });
  assert.equal(reg.status, 201);
  const csrf = await client.getCsrfToken();
  return { client, csrf, user: reg.body.data.user };
}

async function createTestGarment(client, csrf, samplePng, attrs) {
  const fd = new FormData();
  fd.append('image', new Blob([samplePng], { type: 'image/png' }), 'garment.png');
  const upload = await client.request('POST', '/api/v1/uploads/garments', {
    csrfToken: csrf,
    formData: fd,
  });
  assert.equal(upload.status, 201);

  const created = await client.request('POST', '/api/v1/garments', {
    csrfToken: csrf,
    body: {
      uploadId: upload.body.data.uploadId,
      ...attrs,
    },
  });
  assert.equal(created.status, 201);
  return created.body.data;
}

async function createProcessingRequest(pgPool, userId, occasion = 'work_study') {
  const res = await pgPool.query(
    `INSERT INTO solicitudes_outfit (usuario_id, ocasion, clima, preferencias_adicionales, incluir_sugerencias_externas, estado)
     VALUES ($1, $2, '{}'::jsonb, '{}'::jsonb, TRUE, 'processing')
     RETURNING id`,
    [userId, occasion]
  );
  return String(res.rows[0].id);
}

async function createColorJpegWithExif(r, g, b) {
  return sharp({
    create: { width: 48, height: 48, channels: 3, background: { r, g, b } },
  })
    .withExif({ IFD0: { Make: 'TestCam', Software: 'GPS-Hidden' } })
    .jpeg({ quality: 88 })
    .toBuffer();
}

async function createColorPng(r, g, b) {
  return sharp({
    create: { width: 40, height: 40, channels: 3, background: { r, g, b } },
  })
    .png()
    .toBuffer();
}

async function listFilesInDir(dirPath) {
  try {
    const entries = await fsp.readdir(dirPath);
    return entries.sort();
  } catch {
    return [];
  }
}

describe('Etapa 10.3 — Persistencia de outfits mixtos, snapshots privados, rollback, versionado y endpoint de imagen (base y disco aislados)', () => {
  const baseDbUrl = process.env.DATABASE_URL;
  const adminDbUrl = buildDatabaseUrl(baseDbUrl, 'postgres');
  const testDbUrl = buildDatabaseUrl(baseDbUrl, TEST_DB_NAME);

  let testPool;
  let storageDir;
  let storageService;
  let server;
  let baseUrl;
  let outfitsService;
  let mockFetchHandler;

  let userA;
  let userB;
  let categoriesByCode;
  let garmentsA;
  let samplePng;
  let sampleJpegA;
  let sampleJpegB;
  let samplePngC;

  before(async () => {
    const adminClient = new Client({ connectionString: adminDbUrl });
    await adminClient.connect();
    try {
      await adminClient.query(
        `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [TEST_DB_NAME]
      );
      await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME}`);
      await adminClient.query(`CREATE DATABASE ${TEST_DB_NAME}`);
    } finally {
      await adminClient.end();
    }

    runMigrateUp(testDbUrl);
    testPool = new Pool({ connectionString: testDbUrl });
    storageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clawset-e10-3-storage-'));

    const envConfig = loadEnv({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      STORAGE_LOCAL_PATH: storageDir,
      CORS_ORIGIN: 'http://127.0.0.1:5500',
      AI_VISION_PROVIDER: 'disabled',
      AI_VISION_PROVIDER_API_KEY: '',
      EXTERNAL_PRODUCTS_PROVIDER: 'disabled',
    });

    storageService = createStorageService({ envConfig, baseDir: storageDir });
    mockFetchHandler = async () => {
      throw new Error('mockFetchHandler no configurado');
    };

    const externalImageSnapshotService = createExternalImageSnapshotService({
      externalProductsConfig: envConfig.externalProducts,
      storageService,
      safeFetchExternalResource: (...args) => mockFetchHandler(...args),
      logger: () => {},
    });

    const outfitsRepository = createOutfitsRepository(testPool);
    const intelligenceService = createIntelligenceService();
    const profileService = createProfileService(createProfileRepository(testPool));

    outfitsService = createOutfitsService({
      outfitsRepository,
      intelligenceService,
      profileService,
      storageService,
      externalImageSnapshotService,
    });

    const app = createApp({
      pool: testPool,
      envConfig,
      storageService,
      externalImageSnapshotService,
    });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    samplePng = await createColorPng(80, 120, 200);
    sampleJpegA = await createColorJpegWithExif(200, 60, 90);
    sampleJpegB = await createColorJpegWithExif(40, 170, 110);
    samplePngC = await createColorPng(220, 180, 40);

    userA = await registerAndAuthenticate(baseUrl, {
      name: 'Camila',
      lastName: 'Rojas',
      email: 'camila.e103@example.com',
      password: 'camila passphrase segura 103',
    });
    userB = await registerAndAuthenticate(baseUrl, {
      name: 'Lucia',
      lastName: 'Mendez',
      email: 'lucia.e103@example.com',
      password: 'lucia passphrase segura 103',
    });

    const catRes = await userA.client.request('GET', '/api/v1/categories');
    assert.equal(catRes.status, 200);
    categoriesByCode = new Map(catRes.body.data.map((c) => [c.code, c.id]));

    garmentsA = {
      top1: await createTestGarment(userA.client, userA.csrf, samplePng, {
        categoryId: categoriesByCode.get('tops_blouses'),
        name: 'Camisa blanca de lino',
        mainColor: 'white',
        associatedStyles: ['classic', 'minimalist'],
        seasons: ['all_season'],
      }),
      top2: await createTestGarment(userA.client, userA.csrf, samplePng, {
        categoryId: categoriesByCode.get('tops_blouses'),
        name: 'Blusa negra fluida',
        mainColor: 'black',
        associatedStyles: ['elegant', 'minimalist'],
        seasons: ['all_season'],
      }),
      bottom1: await createTestGarment(userA.client, userA.csrf, samplePng, {
        categoryId: categoriesByCode.get('pants_jeans'),
        name: 'Pantalón beige recto',
        mainColor: 'beige',
        associatedStyles: ['classic', 'minimalist'],
        seasons: ['all_season'],
      }),
      shoes1: await createTestGarment(userA.client, userA.csrf, samplePng, {
        categoryId: categoriesByCode.get('footwear'),
        name: 'Mocasines negros propios',
        mainColor: 'black',
        associatedStyles: ['classic', 'elegant'],
        seasons: ['all_season'],
      }),
      outer1: await createTestGarment(userA.client, userA.csrf, samplePng, {
        categoryId: categoriesByCode.get('jackets_coats'),
        name: 'Blazer gris propio',
        mainColor: 'gray',
        associatedStyles: ['classic'],
        seasons: ['autumn', 'winter'],
      }),
    };
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (testPool) {
      await testPool.end();
    }
    if (storageDir) {
      await fsp.rm(storageDir, { recursive: true, force: true });
    }
    const adminClient = new Client({ connectionString: adminDbUrl });
    await adminClient.connect();
    try {
      await adminClient.query(
        `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [TEST_DB_NAME]
      );
      await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME}`);
    } finally {
      await adminClient.end();
    }
    await closeDatabasePool();
  });

  function buildDemoExternalProduct(overrides = {}) {
    return {
      id: 'local_catalog:demo-foot-002',
      providerProductId: 'demo-foot-002',
      provider: 'local_catalog',
      name: 'Mocasines negros clásicos (Demostración)',
      brand: 'Catálogo de demostración ClawSET',
      store: 'Catálogo local de demostración (sin tienda comercial)',
      outfitRole: 'footwear',
      mainColor: 'black',
      associatedStyles: ['classic', 'minimalist'],
      seasons: ['all_season'],
      material: 'leather',
      pattern: 'solid',
      priceAtRecommendation: null,
      currency: null,
      originalUrl: null,
      imageUrl: null,
      imagePermission: false,
      availability: 'unknown',
      isDemo: true,
      ...overrides,
    };
  }

  function buildPartnerExternalProduct(overrides = {}) {
    return {
      id: 'partner_api:sku-boot-01',
      providerProductId: 'sku-boot-01',
      provider: 'partner_api',
      name: 'Botines marrones estructurados',
      brand: 'Atelier Partner',
      store: 'Partner Retail Oficial',
      outfitRole: 'footwear',
      mainColor: 'brown',
      associatedStyles: ['classic', 'elegant'],
      seasons: ['autumn', 'winter'],
      material: 'leather',
      pattern: 'solid',
      priceAtRecommendation: 219.5,
      currency: 'PEN',
      originalUrl: 'https://partner.example.com/products/sku-boot-01',
      imageUrl: 'https://cdn.partner.example.com/images/sku-boot-01.jpg',
      imagePermission: true,
      availability: 'available',
      isDemo: false,
      ...overrides,
    };
  }

  it('persiste outfits solo propios, mixtos sin imagen, mixtos con snapshot válido, rechaza estructuras inválidas y jamás crea prendas en el armario', async () => {
    const garmentsCountBefore = Number(
      (await testPool.query('SELECT COUNT(*)::int AS c FROM prendas')).rows[0].c
    );

    // 1. Outfit solo con prendas propias (compatibilidad total)
    const reqOwnOnly = await createProcessingRequest(testPool, userA.user.id, 'work_study');
    const ownResult = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqOwnOnly,
      generatedOutfits: [
        {
          name: 'Outfit Propio V1',
          explanation: 'Combinación 100 % propia.',
          compatibilityScore: 84.5,
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.shoes1.id },
          ],
        },
      ],
    });
    assert.equal(ownResult.outfits.length, 1);
    assert.equal(ownResult.outfits[0].elements.length, 3);
    assert.ok(ownResult.outfits[0].elements.every((e) => e.type === 'wardrobe_garment'));

    // 2. Outfit mixto con sugerencia externa SIN imagen (demo local_catalog)
    let fetchCallsDemo = 0;
    mockFetchHandler = async () => {
      fetchCallsDemo += 1;
      throw new Error('No debe descargar cuando imagePermission es false');
    };

    const reqMixedNoImg = await createProcessingRequest(testPool, userA.user.id, 'daily');
    const noImgResult = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqMixedNoImg,
      generatedOutfits: [
        {
          name: 'Outfit Mixto Demo Sin Imagen',
          explanation: 'Incluye sugerencia externa sin imagen.',
          compatibilityScore: 79.2,
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            { type: 'external_suggestion', product: buildDemoExternalProduct() },
          ],
        },
      ],
    });
    assert.equal(fetchCallsDemo, 0);
    const noImgExtElem = noImgResult.outfits[0].elements.find(
      (e) => e.type === 'external_suggestion'
    );
    assert.ok(noImgExtElem);
    assert.equal(noImgExtElem.role, 'footwear');
    assert.equal(noImgExtElem.availability, 'unknown');
    assert.equal(noImgExtElem.productSnapshot.imageUrl, null);
    assert.equal(noImgExtElem.productSnapshot.isDemo, true);
    assert.equal(noImgExtElem.productSnapshot.priceAtRecommendation, null);
    assert.equal(noImgExtElem.productSnapshot.availabilityCheckedAt, null);

    // Verificar en BD: prenda_id NULL, archivo_snapshot_id NULL, datos_snapshot completo
    const dbNoImg = (
      await testPool.query('SELECT * FROM outfit_elementos WHERE id = $1', [noImgExtElem.id])
    ).rows[0];
    assert.equal(dbNoImg.prenda_id, null);
    assert.equal(dbNoImg.archivo_snapshot_id, null);
    assert.equal(dbNoImg.datos_snapshot.provider, 'local_catalog');
    assert.equal(dbNoImg.datos_snapshot.providerProductId, 'demo-foot-002');
    assert.equal(dbNoImg.datos_snapshot.imageUrl, undefined);

    // 3. Outfit mixto con snapshot visual válido (permiso explícito + URL válida + eliminación EXIF)
    mockFetchHandler = async (url) => {
      assert.equal(url, 'https://cdn.partner.example.com/images/sku-boot-01.jpg');
      return {
        statusCode: 200,
        headers: { 'content-type': 'image/jpeg' },
        body: sampleJpegA,
        bytesRead: sampleJpegA.length,
        finalUrl: url,
        redirectsFollowed: 0,
      };
    };

    const reqMixedSnap = await createProcessingRequest(testPool, userA.user.id, 'dates');
    const snapResult = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqMixedSnap,
      generatedOutfits: [
        {
          name: 'Outfit Mixto Con Snapshot',
          explanation: 'Complementado con botines externos.',
          compatibilityScore: 88.0,
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            { type: 'external_suggestion', product: buildPartnerExternalProduct() },
          ],
        },
      ],
    });

    const snapExtElem = snapResult.outfits[0].elements.find(
      (e) => e.type === 'external_suggestion'
    );
    assert.ok(snapExtElem);
    assert.equal(snapExtElem.productSnapshot.imageUrl, `/api/v1/outfit-elements/${snapExtElem.id}/image`);
    assert.equal(snapExtElem.productSnapshot.provider, 'partner_api');
    assert.equal(snapExtElem.productSnapshot.providerProductId, 'sku-boot-01');
    assert.equal(snapExtElem.productSnapshot.priceAtRecommendation, 219.5);
    assert.equal(snapExtElem.productSnapshot.currency, 'PEN');
    assert.equal(snapExtElem.productSnapshot.store, 'Partner Retail Oficial');
    assert.equal(snapExtElem.productSnapshot.isDemo, false);
    assert.equal(snapExtElem.availability, 'available');
    assert.ok(snapExtElem.productSnapshot.availabilityCheckedAt);
    assert.equal('storageKey' in snapExtElem.productSnapshot, false);

    // Verificar fila en `archivos_subidos`: proposito = external_snapshot, estado = attached, entidad_tipo = outfit_element
    const dbSnapElem = (
      await testPool.query('SELECT * FROM outfit_elementos WHERE id = $1', [snapExtElem.id])
    ).rows[0];
    assert.equal(dbSnapElem.prenda_id, null);
    assert.ok(dbSnapElem.archivo_snapshot_id);
    const dbFile = (
      await testPool.query('SELECT * FROM archivos_subidos WHERE id = $1', [
        dbSnapElem.archivo_snapshot_id,
      ])
    ).rows[0];
    assert.equal(dbFile.proposito, 'external_snapshot');
    assert.equal(dbFile.estado, 'attached');
    assert.equal(dbFile.entidad_tipo, 'outfit_element');
    assert.equal(String(dbFile.entidad_id), String(snapExtElem.id));
    assert.equal(dbFile.fecha_expiracion, null);
    assert.equal(dbFile.mime_type, 'image/jpeg');

    // 4. Rechazo de estructuras externas inválidas (antes de descargar o escribir BD)
    const reqInvalid = await createProcessingRequest(testPool, userA.user.id, 'daily');
    for (const invalidExt of [
      { type: 'external_suggestion', product: { name: 'Sin provider ni rol' } },
      {
        type: 'external_suggestion',
        garmentId: garmentsA.shoes1.id,
        product: buildDemoExternalProduct(),
      },
      {
        type: 'external_suggestion',
        role: 'outerwear', // contradice outfitRole='footwear'
        product: buildDemoExternalProduct(),
      },
      {
        type: 'external_suggestion',
        product: buildPartnerExternalProduct({ originalUrl: 'http://inseguro.example.com/item' }),
      },
    ]) {
      await assert.rejects(
        () =>
          outfitsService.createGeneratedOutfitsForRequest({
            userId: userA.user.id,
            requestId: reqInvalid,
            generatedOutfits: [
              {
                name: 'Inválido',
                elements: [
                  { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
                  { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
                  invalidExt,
                ],
              },
            ],
          }),
        (err) => err.statusCode === 422 && err.code === 'VALIDATION_ERROR'
      );
    }

    // Confirmar que `prendas` jamás fue alterada por sugerencias externas
    const garmentsCountAfter = Number(
      (await testPool.query('SELECT COUNT(*)::int AS c FROM prendas')).rows[0].c
    );
    assert.equal(garmentsCountAfter, garmentsCountBefore);
  });

  it('realiza rollback SQL completo y elimina TODOS los archivos huérfanos nuevos, soporta lotes con fallos parciales y no duplica archivos compartidos', async () => {
    const filesBeforeRollback = await listFilesInDir(storageDir);
    const archivosCountBefore = Number(
      (await testPool.query('SELECT COUNT(*)::int AS c FROM archivos_subidos')).rows[0].c
    );
    const outfitsCountBefore = Number(
      (await testPool.query('SELECT COUNT(*)::int AS c FROM outfits')).rows[0].c
    );

    // 1. Lote con 2 imágenes snapshot distintas + fallo SQL al final (solicitud inexistente/no processing)
    mockFetchHandler = async (url) => ({
      statusCode: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: url.includes('acc-fail') ? sampleJpegB : sampleJpegA,
    });

    await assert.rejects(
      () =>
        outfitsService.createGeneratedOutfitsForRequest({
          userId: userA.user.id,
          requestId: '99999999', // provocará fallo y rollback en UPDATE solicitudes_outfit
          generatedOutfits: [
            {
              name: 'Outfit Que Hace Rollback',
              elements: [
                { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
                { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
                {
                  type: 'external_suggestion',
                  product: buildPartnerExternalProduct({
                    id: 'partner:shoe-fail',
                    providerProductId: 'shoe-fail',
                    imageUrl: 'https://cdn.partner.example.com/shoe-fail.jpg',
                  }),
                },
                {
                  type: 'external_suggestion',
                  product: buildPartnerExternalProduct({
                    id: 'partner:acc-fail',
                    providerProductId: 'acc-fail',
                    outfitRole: 'accessory',
                    name: 'Bolso rollback',
                    imageUrl: 'https://cdn.partner.example.com/acc-fail.jpg',
                  }),
                },
              ],
            },
          ],
        })
    );

    // Verificar rollback SQL completo y limpieza de AMBOS archivos huérfanos en disco
    const filesAfterRollback = await listFilesInDir(storageDir);
    const archivosCountAfter = Number(
      (await testPool.query('SELECT COUNT(*)::int AS c FROM archivos_subidos')).rows[0].c
    );
    const outfitsCountAfter = Number(
      (await testPool.query('SELECT COUNT(*)::int AS c FROM outfits')).rows[0].c
    );
    assert.deepEqual(filesAfterRollback, filesBeforeRollback);
    assert.equal(archivosCountAfter, archivosCountBefore);
    assert.equal(outfitsCountAfter, outfitsCountBefore);

    // 2. Lote con varias imágenes y fallo parcial + producto compartido entre 2 outfits sin duplicar archivo
    let sharedFetchCount = 0;
    mockFetchHandler = async (url) => {
      if (url.includes('timeout-acc')) {
        throw new SsrfGuardError(SSRF_ERROR_CODES.TIMEOUT, 'Timeout simulado');
      }
      if (url.includes('shared-shoe')) {
        sharedFetchCount += 1;
        return { statusCode: 200, headers: { 'content-type': 'image/png' }, body: samplePngC };
      }
      throw new Error(`URL inesperada: ${url}`);
    };

    const sharedShoe = buildPartnerExternalProduct({
      id: 'partner:shared-shoe',
      providerProductId: 'shared-shoe',
      name: 'Zapatilla compartida',
      imageUrl: 'https://cdn.partner.example.com/shared-shoe.png',
      imagePermission: true,
    });
    const failingAcc = buildPartnerExternalProduct({
      id: 'partner:timeout-acc',
      providerProductId: 'timeout-acc',
      outfitRole: 'accessory',
      name: 'Bolso con fallo de imagen',
      imageUrl: 'https://cdn.partner.example.com/timeout-acc.jpg',
      imagePermission: true,
    });

    const reqBatch = await createProcessingRequest(testPool, userA.user.id, 'travel');
    const batchRes = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqBatch,
      generatedOutfits: [
        {
          name: 'Lote Parcial 1',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            { type: 'external_suggestion', product: sharedShoe },
            { type: 'external_suggestion', product: failingAcc },
          ],
        },
        {
          name: 'Lote Parcial 2',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top2.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            { type: 'external_suggestion', product: sharedShoe },
          ],
        },
      ],
    });

    assert.equal(sharedFetchCount, 1, 'Debe descargar una sola vez el snapshot compartido en el lote');
    const elem1Shoe = batchRes.outfits[0].elements.find(
      (e) => e.type === 'external_suggestion' && e.role === 'footwear'
    );
    const elem1Acc = batchRes.outfits[0].elements.find(
      (e) => e.type === 'external_suggestion' && e.role === 'accessory'
    );
    const elem2Shoe = batchRes.outfits[1].elements.find(
      (e) => e.type === 'external_suggestion' && e.role === 'footwear'
    );

    assert.ok(elem1Shoe.productSnapshot.imageUrl);
    assert.equal(elem1Acc.productSnapshot.imageUrl, null, 'Fallo parcial persiste el producto sin imagen');
    assert.ok(elem2Shoe.productSnapshot.imageUrl);

    const dbSharedRows = (
      await testPool.query(
        'SELECT id, archivo_snapshot_id FROM outfit_elementos WHERE id = ANY($1::bigint[])',
        [[elem1Shoe.id, elem2Shoe.id]]
      )
    ).rows;
    assert.equal(
      String(dbSharedRows[0].archivo_snapshot_id),
      String(dbSharedRows[1].archivo_snapshot_id),
      'Ambos outfits del lote reutilizan exactamente el mismo archivo_snapshot_id'
    );
  });

  it('versiona outfits mixtos conservando inmutabilidad histórica, reutilizando snapshots sin duplicar y protegiendo versiones previas ante sustituciones y rollback', async () => {
    // 1. Crear V1 mixto con snapshot A (JPEG rojo)
    mockFetchHandler = async () => ({
      statusCode: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: sampleJpegA,
    });
    const reqVer = await createProcessingRequest(testPool, userA.user.id, 'formal_events');
    const v1Created = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqVer,
      generatedOutfits: [
        {
          name: 'Cadena Mixta V1',
          explanation: 'Versión inicial mixta.',
          compatibilityScore: 86.0,
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner:ver-shoe-1',
                providerProductId: 'ver-shoe-1',
                name: 'Zapato Externo V1',
                imageUrl: 'https://cdn.partner.example.com/ver-shoe-1.jpg',
              }),
            },
          ],
        },
      ],
    });
    const v1 = v1Created.outfits[0];
    const v1TopElem = v1.elements.find((e) => e.role === 'upper_body');
    const v1ExtElem = v1.elements.find((e) => e.type === 'external_suggestion');
    const v1SnapshotId = (
      await testPool.query('SELECT archivo_snapshot_id FROM outfit_elementos WHERE id = $1', [
        v1ExtElem.id,
      ])
    ).rows[0].archivo_snapshot_id;

    const filesBeforeV2 = await listFilesInDir(storageDir);
    const archivosBeforeV2 = Number(
      (await testPool.query('SELECT COUNT(*)::int AS c FROM archivos_subidos')).rows[0].c
    );

    // 2. Editar V1 vía HTTP PATCH /outfits/:id/elements cambiando solo la prenda superior -> V2
    const v2Res = await userA.client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: userA.csrf,
      body: {
        name: 'Cadena Mixta V2',
        operations: [
          { action: 'replace', elementId: v1TopElem.id, newGarmentId: garmentsA.top2.id },
        ],
      },
    });
    assert.equal(v2Res.status, 201);
    const v2 = v2Res.body.data;
    assert.equal(v2.versionNumber, 2);
    assert.equal(v2.parentOutfitId, v1.id);
    assert.equal(v2.rootOutfitId, v1.id);
    assert.equal(v2.explanation, null);
    assert.equal(v2.compatibilityScore, null);

    const v2ExtElem = v2.elements.find((e) => e.type === 'external_suggestion');
    assert.ok(v2ExtElem);
    assert.equal(v2ExtElem.productSnapshot.name, 'Zapato Externo V1');
    const v2SnapshotId = (
      await testPool.query('SELECT archivo_snapshot_id FROM outfit_elementos WHERE id = $1', [
        v2ExtElem.id,
      ])
    ).rows[0].archivo_snapshot_id;
    assert.equal(String(v2SnapshotId), String(v1SnapshotId), 'V2 debe reutilizar archivo_snapshot_id sin duplicar');
    assert.deepEqual(await listFilesInDir(storageDir), filesBeforeV2);
    assert.equal(
      Number((await testPool.query('SELECT COUNT(*)::int AS c FROM archivos_subidos')).rows[0].c),
      archivosBeforeV2
    );

    // 3. Sustituir el elemento externo de V2 por un nuevo producto externo con snapshot B (JPEG verde) -> V3
    mockFetchHandler = async () => ({
      statusCode: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: sampleJpegB,
    });
    const v3 = await outfitsService.replaceElementWithExternalProduct(userA.user.id, v2.id, {
      elementId: v2ExtElem.id,
      name: 'Cadena Mixta V3',
      externalProduct: buildPartnerExternalProduct({
        id: 'partner:ver-shoe-2',
        providerProductId: 'ver-shoe-2',
        name: 'Zapato Externo V3',
        mainColor: 'black',
        imageUrl: 'https://cdn.partner.example.com/ver-shoe-2.jpg',
      }),
    });
    assert.equal(v3.versionNumber, 3);
    assert.equal(v3.parentOutfitId, v2.id);
    assert.equal(v3.rootOutfitId, v1.id);

    const v3ExtElem = v3.elements.find((e) => e.type === 'external_suggestion');
    assert.equal(v3ExtElem.productSnapshot.name, 'Zapato Externo V3');
    const v3SnapshotId = (
      await testPool.query('SELECT archivo_snapshot_id FROM outfit_elementos WHERE id = $1', [
        v3ExtElem.id,
      ])
    ).rows[0].archivo_snapshot_id;
    assert.notEqual(String(v3SnapshotId), String(v1SnapshotId));

    // V1 y V2 deben seguir intactos y su imagen histórica sigue sirviéndose
    const v1Read = await userA.client.request('GET', `/api/v1/outfits/${v1.id}`);
    assert.equal(v1Read.status, 200);
    assert.equal(v1Read.body.data.isCurrentVersion, false);
    assert.equal(
      v1Read.body.data.elements.find((e) => e.type === 'external_suggestion').productSnapshot.name,
      'Zapato Externo V1'
    );

    const imgV1 = await userA.client.request('GET', `/api/v1/outfit-elements/${v1ExtElem.id}/image`, {
      binary: true,
    });
    const imgV3 = await userA.client.request('GET', `/api/v1/outfit-elements/${v3ExtElem.id}/image`, {
      binary: true,
    });
    assert.equal(imgV1.status, 200);
    assert.equal(imgV3.status, 200);
    assert.equal(imgV1.buffer.equals(imgV3.buffer), false, 'V1 y V3 deben servir sus snapshots independientes');

    // 4. Rollback al intentar sustituir con estructura inválida (ej. reemplazar calzado por outerwear):
    // debe borrar el snapshot nuevo huérfano y NO eliminar los snapshots históricos de V1/V2/V3
    const filesBeforeFailedEdit = await listFilesInDir(storageDir);
    mockFetchHandler = async () => ({
      statusCode: 200,
      headers: { 'content-type': 'image/png' },
      body: samplePngC,
    });
    await assert.rejects(
      () =>
        outfitsService.replaceElementWithExternalProduct(userA.user.id, v3.id, {
          elementId: v3ExtElem.id,
          externalProduct: buildPartnerExternalProduct({
            id: 'partner:wrong-role-outer',
            providerProductId: 'wrong-role-outer',
            outfitRole: 'outerwear', // deja al outfit sin calzado -> INVALID_OUTFIT_STRUCTURE
            name: 'Abrigo incompatible',
            imageUrl: 'https://cdn.partner.example.com/wrong-role.png',
          }),
        }),
      (err) => err.statusCode === 422 && err.code === 'INVALID_OUTFIT_STRUCTURE'
    );
    assert.deepEqual(
      await listFilesInDir(storageDir),
      filesBeforeFailedEdit,
      'El rollback debe borrar solo el snapshot recién descargado y conservar todos los históricos'
    );

    // 5. Reemplazar el elemento externo de V3 por una prenda propia -> V4; V1/V3 siguen con sus snapshots
    const v4Res = await userA.client.request('PATCH', `/api/v1/outfits/${v3.id}/elements`, {
      csrfToken: userA.csrf,
      body: {
        operations: [
          { action: 'replace', elementId: v3ExtElem.id, newGarmentId: garmentsA.shoes1.id },
        ],
      },
    });
    assert.equal(v4Res.status, 201);
    assert.equal(v4Res.body.data.versionNumber, 4);
    assert.ok(v4Res.body.data.elements.every((e) => e.type === 'wardrobe_garment'));

    const imgV3StillThere = await userA.client.request(
      'GET',
      `/api/v1/outfit-elements/${v3ExtElem.id}/image`,
      { binary: true }
    );
    assert.equal(imgV3StillThere.status, 200);
  });

  it('protege GET /api/v1/outfit-elements/:id/image (auth, aislamiento, inexistente, propio, sin snapshot, MIME, cabeceras y cero rutas internas)', async () => {
    mockFetchHandler = async () => ({
      statusCode: 200,
      headers: { 'content-type': 'image/png' },
      body: samplePngC,
    });

    const reqSec = await createProcessingRequest(testPool, userA.user.id, 'parties');
    const created = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqSec,
      generatedOutfits: [
        {
          name: 'Outfit Seguridad Imagen',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner:sec-shoe',
                providerProductId: 'sec-shoe',
                imageUrl: 'https://cdn.partner.example.com/sec-shoe.png',
                imagePermission: true,
              }),
            },
            {
              type: 'external_suggestion',
              product: buildDemoExternalProduct({
                id: 'local_catalog:demo-acc-sec',
                providerProductId: 'demo-acc-sec',
                outfitRole: 'accessory',
                name: 'Accesorio sin snapshot (Demostración)',
              }),
            },
          ],
        },
      ],
    });

    const outfit = created.outfits[0];
    const ownElem = outfit.elements.find((e) => e.type === 'wardrobe_garment');
    const extWithSnap = outfit.elements.find(
      (e) => e.type === 'external_suggestion' && e.role === 'footwear'
    );
    const extWithoutSnap = outfit.elements.find(
      (e) => e.type === 'external_suggestion' && e.role === 'accessory'
    );

    const dbFileRow = (
      await testPool.query(
        `SELECT a.storage_key
         FROM outfit_elementos oe
         JOIN archivos_subidos a ON a.id = oe.archivo_snapshot_id
         WHERE oe.id = $1`,
        [extWithSnap.id]
      )
    ).rows[0];
    assert.ok(dbFileRow && dbFileRow.storage_key);

    // 1. Propietaria autenticada -> 200 OK con PNG válido y cabeceras de seguridad
    const okRes = await userA.client.request('GET', `/api/v1/outfit-elements/${extWithSnap.id}/image`, {
      binary: true,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('content-type'), 'image/png');
    assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(okRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(okRes.headers.get('content-disposition'), 'inline');
    assert.ok(okRes.buffer.length > 0);
    const meta = await sharp(okRes.buffer).metadata();
    assert.equal(meta.format, 'png');
    // Ninguna cabecera expone storageKey ni rutas internas
    for (const [k, v] of okRes.headers.entries()) {
      assert.equal(v.includes(dbFileRow.storage_key), false, `Header ${k} no debe exponer storageKey`);
      assert.equal(v.includes(storageDir), false, `Header ${k} no debe exponer ruta física`);
    }

    // 2. Usuario no autenticado -> 401 UNAUTHENTICATED
    const anonClient = new HttpSessionClient(baseUrl);
    const anonRes = await anonClient.request('GET', `/api/v1/outfit-elements/${extWithSnap.id}/image`);
    assert.equal(anonRes.status, 401);
    assert.equal(anonRes.body.error.code, 'UNAUTHENTICATED');

    // 3. Otra usuaria autenticada (aislamiento estricto) -> 404 RESOURCE_NOT_FOUND
    const otherUserRes = await userB.client.request(
      'GET',
      `/api/v1/outfit-elements/${extWithSnap.id}/image`
    );
    assert.equal(otherUserRes.status, 404);
    assert.equal(otherUserRes.body.error.code, 'RESOURCE_NOT_FOUND');

    // 4. Elemento inexistente -> 404 RESOURCE_NOT_FOUND
    const missingRes = await userA.client.request('GET', '/api/v1/outfit-elements/999999/image');
    assert.equal(missingRes.status, 404);
    assert.equal(missingRes.body.error.code, 'RESOURCE_NOT_FOUND');

    // 5. Elemento propio (`wardrobe_garment`) -> 404 RESOURCE_NOT_FOUND
    const ownElemRes = await userA.client.request(
      'GET',
      `/api/v1/outfit-elements/${ownElem.id}/image`
    );
    assert.equal(ownElemRes.status, 404);
    assert.equal(ownElemRes.body.error.code, 'RESOURCE_NOT_FOUND');

    // 6. Elemento externo sin snapshot -> 404 RESOURCE_NOT_FOUND
    const noSnapRes = await userA.client.request(
      'GET',
      `/api/v1/outfit-elements/${extWithoutSnap.id}/image`
    );
    assert.equal(noSnapRes.status, 404);
    assert.equal(noSnapRes.body.error.code, 'RESOURCE_NOT_FOUND');

    // 7. Identificador inválido / intento de traversal -> 400 VALIDATION_ERROR sin exponer rutas
    const traversalRes = await userA.client.request(
      'GET',
      '/api/v1/outfit-elements/..%2F..%2F.env/image'
    );
    assert.equal(traversalRes.status, 400);
    assert.equal(traversalRes.body.error.code, 'VALIDATION_ERROR');
    assert.equal(JSON.stringify(traversalRes.body).includes(storageDir), false);
    assert.equal(JSON.stringify(traversalRes.body).includes(dbFileRow.storage_key), false);
  });

  it('protege archivos preexistentes ante conflicto 23505 y rollback (solo borra archivos nuevos creados en la operación actual y sin doble limpieza)', async () => {
    // 1. Persistir primero un outfit con un snapshot válido que quedará registrado en `archivos_subidos`
    mockFetchHandler = async () => ({
      statusCode: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: sampleJpegA,
    });

    const reqSeed = await createProcessingRequest(testPool, userA.user.id, 'work_study');
    const seeded = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqSeed,
      generatedOutfits: [
        {
          name: 'Outfit Preexistente Protegido',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner:preexisting-shoe',
                providerProductId: 'preexisting-shoe',
                imageUrl: 'https://cdn.partner.example.com/preexisting-shoe.jpg',
              }),
            },
          ],
        },
      ],
    });
    const seededExtElem = seeded.outfits[0].elements.find((e) => e.type === 'external_suggestion');
    const preexistingFile = (
      await testPool.query(
        `SELECT a.id, a.storage_key, a.mime_type, a.tamano_bytes
         FROM outfit_elementos oe
         JOIN archivos_subidos a ON a.id = oe.archivo_snapshot_id
         WHERE oe.id = $1`,
        [seededExtElem.id]
      )
    ).rows[0];
    assert.ok(preexistingFile && preexistingFile.storage_key);

    // Envolver `storageService.delete` con un espía para comprobar qué claves se eliminan realmente
    const deletedKeys = [];
    const origDelete = storageService.delete.bind(storageService);
    const spiedStorageService = {
      ...storageService,
      async delete(key) {
        deletedKeys.push(key);
        return origDelete(key);
      },
    };
    const spiedSnapshotService = createExternalImageSnapshotService({
      storageService: spiedStorageService,
      safeFetchExternalResource: (...args) => mockFetchHandler(...args),
      logger: () => {},
    });
    const spiedOutfitsService = createOutfitsService({
      outfitsRepository: createOutfitsRepository(testPool),
      intelligenceService: createIntelligenceService(),
      profileService: createProfileService(createProfileRepository(testPool)),
      storageService: spiedStorageService,
      externalImageSnapshotService: spiedSnapshotService,
    });

    const filesBeforeConflict = await listFilesInDir(storageDir);

    // 2. Lanzar una persistencia con:
    //    - Outfit 1: producto nuevo cuya imagen SÍ se descarga en esta operación (archivo nuevo -> debe borrarse en rollback)
    //    - Outfit 2: `preloadedSnapshot` con el `storageKey` ya existente en `archivos_subidos`
    //      (incluso intentando pasar `cleanupSnapshotOnRollback: true`) -> provoca conflicto PostgreSQL 23505 y rollback
    mockFetchHandler = async () => ({
      statusCode: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: sampleJpegB,
    });

    const reqConflict = await createProcessingRequest(testPool, userA.user.id, 'daily');
    await assert.rejects(
      () =>
        spiedOutfitsService.createGeneratedOutfitsForRequest({
          userId: userA.user.id,
          requestId: reqConflict,
          generatedOutfits: [
            {
              name: 'Outfit Con Snapshot Nuevo Que Debe Limpiarse',
              elements: [
                { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
                { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
                {
                  type: 'external_suggestion',
                  product: buildPartnerExternalProduct({
                    id: 'partner:fresh-before-23505',
                    providerProductId: 'fresh-before-23505',
                    imageUrl: 'https://cdn.partner.example.com/fresh-before-23505.jpg',
                  }),
                },
              ],
            },
            {
              name: 'Outfit Con Preloaded Duplicado 23505',
              elements: [
                { type: 'wardrobe_garment', garmentId: garmentsA.top2.id },
                { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
                {
                  type: 'external_suggestion',
                  product: buildPartnerExternalProduct({
                    id: 'partner:dup-key-23505',
                    providerProductId: 'dup-key-23505',
                    imageUrl: null,
                    imagePermission: false,
                  }),
                  snapshot: {
                    storageKey: preexistingFile.storage_key,
                    mimeType: preexistingFile.mime_type,
                    sizeBytes: Number(preexistingFile.tamano_bytes),
                  },
                  cleanupSnapshotOnRollback: true,
                },
              ],
            },
          ],
        }),
      (err) => err && err.code === '23505' && err.constraint === 'uq_archivos_subidos_storage_key'
    );

    // Comprobar que el archivo NUEVO sí fue eliminado y el PREEXISTENTE jamás fue pasado a `delete`
    assert.equal(deletedKeys.length, 1, 'Debe eliminarse exactamente el 1 archivo nuevo creado en esta operación');
    assert.equal(
      deletedKeys.includes(preexistingFile.storage_key),
      false,
      'storageService.delete NO debe invocarse jamás sobre un storageKey preexistente'
    );
    assert.equal(await storageService.exists(preexistingFile.storage_key), true);
    assert.deepEqual(await listFilesInDir(storageDir), filesBeforeConflict);

    // La imagen del outfit original sigue sirviéndose 200 OK
    const stillOk = await userA.client.request(
      'GET',
      `/api/v1/outfit-elements/${seededExtElem.id}/image`,
      { binary: true }
    );
    assert.equal(stillOk.status, 200);

    // 3. `replaceElementWithExternalProduct`:
    //    a) Ante outfit inexistente con descarga nueva -> limpia el archivo nuevo EXACTAMENTE UNA vez (camino único)
    deletedKeys.length = 0;
    await assert.rejects(
      () =>
        spiedOutfitsService.replaceElementWithExternalProduct(userA.user.id, '99999999', {
          elementId: seededExtElem.id,
          externalProduct: buildPartnerExternalProduct({
            id: 'partner:missing-outfit-single-cleanup',
            providerProductId: 'missing-outfit-single-cleanup',
            imageUrl: 'https://cdn.partner.example.com/missing-outfit.jpg',
          }),
        }),
      (err) => err.statusCode === 404 && err.code === 'RESOURCE_NOT_FOUND'
    );
    assert.equal(
      deletedKeys.length,
      1,
      'replaceElementWithExternalProduct debe ejecutar la limpieza exactamente una vez en el catch'
    );

    //    b) Ante `preloadedSnapshot` con clave preexistente -> conflicto 23505, 0 llamadas a `delete`, archivo intacto
    deletedKeys.length = 0;
    await assert.rejects(
      () =>
        spiedOutfitsService.replaceElementWithExternalProduct(userA.user.id, seeded.outfits[0].id, {
          elementId: seededExtElem.id,
          externalProduct: buildPartnerExternalProduct({
            id: 'partner:replace-dup-23505',
            providerProductId: 'replace-dup-23505',
            imageUrl: null,
            imagePermission: false,
          }),
          snapshot: {
            storageKey: preexistingFile.storage_key,
            mimeType: preexistingFile.mime_type,
            sizeBytes: Number(preexistingFile.tamano_bytes),
          },
        }),
      (err) => err && err.code === '23505'
    );
    assert.equal(deletedKeys.length, 0);
    assert.equal(await storageService.exists(preexistingFile.storage_key), true);
  });

  it('deduplica descargas estrictamente por (provider, providerProductId, imageUrl) solo con permiso explícito', async () => {
    const requestedUrls = [];
    mockFetchHandler = async (url) => {
      requestedUrls.push(url);
      if (url.includes('variant-b')) {
        return { statusCode: 200, headers: { 'content-type': 'image/jpeg' }, body: sampleJpegB };
      }
      if (url.includes('png-variant')) {
        return { statusCode: 200, headers: { 'content-type': 'image/png' }, body: samplePngC };
      }
      return { statusCode: 200, headers: { 'content-type': 'image/jpeg' }, body: sampleJpegA };
    };

    // Caso 1: Mismo proveedor, mismo ID, misma URL y permiso -> 1 descarga compartida
    requestedUrls.length = 0;
    const reqCase1 = await createProcessingRequest(testPool, userA.user.id, 'daily');
    const case1 = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqCase1,
      generatedOutfits: [
        {
          name: 'Dedup C1-A',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner_a:sku-1',
                provider: 'partner_a',
                providerProductId: 'sku-1',
                imageUrl: 'https://cdn.partner.example.com/sku-1-same.jpg',
                imagePermission: true,
              }),
            },
          ],
        },
        {
          name: 'Dedup C1-B',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top2.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner_a:sku-1',
                provider: 'partner_a',
                providerProductId: 'sku-1',
                imageUrl: 'https://cdn.partner.example.com/sku-1-same.jpg',
                imagePermission: true,
              }),
            },
          ],
        },
      ],
    });
    assert.equal(requestedUrls.length, 1);
    const c1Ids = case1.outfits.map(
      (o) => o.elements.find((e) => e.type === 'external_suggestion').id
    );
    const c1Snaps = (
      await testPool.query(
        'SELECT archivo_snapshot_id FROM outfit_elementos WHERE id = ANY($1::bigint[])',
        [c1Ids]
      )
    ).rows;
    assert.equal(String(c1Snaps[0].archivo_snapshot_id), String(c1Snaps[1].archivo_snapshot_id));

    // Caso 2: Mismo proveedor e ID, pero URLs de imagen diferentes -> 2 descargas independientes
    requestedUrls.length = 0;
    const reqCase2 = await createProcessingRequest(testPool, userA.user.id, 'daily');
    const case2 = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqCase2,
      generatedOutfits: [
        {
          name: 'Dedup C2-A',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner_a:sku-2',
                provider: 'partner_a',
                providerProductId: 'sku-2',
                imageUrl: 'https://cdn.partner.example.com/sku-2-variant-a.jpg',
                imagePermission: true,
              }),
            },
          ],
        },
        {
          name: 'Dedup C2-B',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top2.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner_a:sku-2',
                provider: 'partner_a',
                providerProductId: 'sku-2',
                imageUrl: 'https://cdn.partner.example.com/sku-2-variant-b.jpg',
                imagePermission: true,
              }),
            },
          ],
        },
      ],
    });
    assert.equal(requestedUrls.length, 2);
    const c2Ids = case2.outfits.map(
      (o) => o.elements.find((e) => e.type === 'external_suggestion').id
    );
    const c2Snaps = (
      await testPool.query(
        'SELECT archivo_snapshot_id FROM outfit_elementos WHERE id = ANY($1::bigint[])',
        [c2Ids]
      )
    ).rows;
    assert.notEqual(String(c2Snaps[0].archivo_snapshot_id), String(c2Snaps[1].archivo_snapshot_id));

    // Caso 3: Mismo proveedor e ID, primero sin permiso y segundo con permiso -> segundo SÍ descarga
    requestedUrls.length = 0;
    const reqCase3 = await createProcessingRequest(testPool, userA.user.id, 'daily');
    const case3 = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqCase3,
      generatedOutfits: [
        {
          name: 'Dedup C3-NoPerm',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner_a:sku-3',
                provider: 'partner_a',
                providerProductId: 'sku-3',
                imageUrl: 'https://cdn.partner.example.com/sku-3-png-variant.png',
                imagePermission: false,
              }),
            },
          ],
        },
        {
          name: 'Dedup C3-WithPerm',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top2.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner_a:sku-3',
                provider: 'partner_a',
                providerProductId: 'sku-3',
                imageUrl: 'https://cdn.partner.example.com/sku-3-png-variant.png',
                imagePermission: true,
              }),
            },
          ],
        },
      ],
    });
    assert.equal(requestedUrls.length, 1);
    const c3Elem1 = case3.outfits[0].elements.find((e) => e.type === 'external_suggestion');
    const c3Elem2 = case3.outfits[1].elements.find((e) => e.type === 'external_suggestion');
    assert.equal(c3Elem1.productSnapshot.imageUrl, null);
    assert.equal(c3Elem2.productSnapshot.imageUrl, `/api/v1/outfit-elements/${c3Elem2.id}/image`);

    // Caso 4: Mismo proveedor e ID, ambos sin permiso -> cero descargas
    requestedUrls.length = 0;
    const reqCase4 = await createProcessingRequest(testPool, userA.user.id, 'daily');
    const case4 = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqCase4,
      generatedOutfits: [
        {
          name: 'Dedup C4-A',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner_a:sku-4',
                provider: 'partner_a',
                providerProductId: 'sku-4',
                imageUrl: 'https://cdn.partner.example.com/sku-4.jpg',
                imagePermission: false,
              }),
            },
          ],
        },
        {
          name: 'Dedup C4-B',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top2.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner_a:sku-4',
                provider: 'partner_a',
                providerProductId: 'sku-4',
                imageUrl: 'https://cdn.partner.example.com/sku-4.jpg',
                imagePermission: false,
              }),
            },
          ],
        },
      ],
    });
    assert.equal(requestedUrls.length, 0);
    assert.equal(
      case4.outfits[0].elements.find((e) => e.type === 'external_suggestion').productSnapshot.imageUrl,
      null
    );
    assert.equal(
      case4.outfits[1].elements.find((e) => e.type === 'external_suggestion').productSnapshot.imageUrl,
      null
    );

    // Caso 5: Proveedores distintos (incluso con mismo providerProductId y misma imageUrl) -> nunca comparten descarga
    requestedUrls.length = 0;
    const reqCase5 = await createProcessingRequest(testPool, userA.user.id, 'daily');
    const case5 = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqCase5,
      generatedOutfits: [
        {
          name: 'Dedup C5-ProvA',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'provider_alpha:shared-sku',
                provider: 'provider_alpha',
                providerProductId: 'shared-sku',
                imageUrl: 'https://cdn.partner.example.com/same-url.jpg',
                imagePermission: true,
              }),
            },
          ],
        },
        {
          name: 'Dedup C5-ProvB',
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top2.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'provider_beta:shared-sku',
                provider: 'provider_beta',
                providerProductId: 'shared-sku',
                imageUrl: 'https://cdn.partner.example.com/same-url.jpg',
                imagePermission: true,
              }),
            },
          ],
        },
      ],
    });
    assert.equal(requestedUrls.length, 2);
    const c5Ids = case5.outfits.map(
      (o) => o.elements.find((e) => e.type === 'external_suggestion').id
    );
    const c5Snaps = (
      await testPool.query(
        'SELECT archivo_snapshot_id FROM outfit_elementos WHERE id = ANY($1::bigint[])',
        [c5Ids]
      )
    ).rows;
    assert.notEqual(String(c5Snaps[0].archivo_snapshot_id), String(c5Snaps[1].archivo_snapshot_id));
  });

  it('Etapa 10.6 — reordena y retira sugerencias externas vía PATCH /elements conservando versiones previas y snapshots 1:N', async () => {
    mockFetchHandler = async () => ({
      statusCode: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: sampleJpegA,
    });

    const reqId = await createProcessingRequest(testPool, userA.user.id, 'work_study');
    const created = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqId,
      generatedOutfits: [
        {
          name: 'Mixto Reorder-Remove V1',
          explanation: 'Outfit mixto con outerwear externo.',
          compatibilityScore: 83.5,
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.shoes1.id },
            {
              type: 'external_suggestion',
              product: buildPartnerExternalProduct({
                id: 'partner:e106-outer-1',
                providerProductId: 'e106-outer-1',
                outfitRole: 'outerwear',
                name: 'Gabardina Camel Externa E106',
                imageUrl: 'https://cdn.partner.example.com/e106-outer-1.jpg',
                imagePermission: true,
              }),
            },
          ],
        },
      ],
    });

    const v1 = created.outfits[0];
    const v1Top = v1.elements.find((e) => e.role === 'upper_body');
    const v1Bottom = v1.elements.find((e) => e.role === 'lower_body');
    const v1Shoes = v1.elements.find((e) => e.role === 'footwear');
    const v1Ext = v1.elements.find((e) => e.type === 'external_suggestion');
    assert.ok(v1Ext && v1Ext.productSnapshot.imageUrl === `/api/v1/outfit-elements/${v1Ext.id}/image`);

    const v1SnapId = (
      await testPool.query('SELECT archivo_snapshot_id FROM outfit_elementos WHERE id = $1', [v1Ext.id])
    ).rows[0].archivo_snapshot_id;
    assert.ok(v1SnapId);

    const filesBeforeReorder = await listFilesInDir(storageDir);
    const archivosBeforeReorder = Number(
      (await testPool.query('SELECT COUNT(*)::int AS c FROM archivos_subidos')).rows[0].c
    );

    // 1. Reordenar colocando la sugerencia externa en posición 1 -> V2
    const reorderRes = await userA.client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: userA.csrf,
      body: {
        name: 'Mixto Reorder V2',
        operations: [
          {
            action: 'reorder',
            elementOrder: [
              { ref: v1Ext.id, position: 1 },
              { ref: v1Top.id, position: 2 },
              { ref: v1Bottom.id, position: 3 },
              { ref: v1Shoes.id, position: 4 },
            ],
          },
        ],
      },
    });
    assert.equal(reorderRes.status, 201);
    const v2 = reorderRes.body.data;
    assert.equal(v2.versionNumber, 2);
    assert.equal(v2.parentOutfitId, v1.id);
    assert.equal(v2.rootOutfitId, v1.id);
    assert.equal(v2.elements[0].type, 'external_suggestion');
    assert.equal(v2.elements[0].position, 1);
    assert.equal(v2.elements[0].productSnapshot.name, 'Gabardina Camel Externa E106');

    const v2Ext = v2.elements[0];
    const v2SnapId = (
      await testPool.query('SELECT archivo_snapshot_id FROM outfit_elementos WHERE id = $1', [v2Ext.id])
    ).rows[0].archivo_snapshot_id;
    assert.equal(String(v2SnapId), String(v1SnapId), 'reorder debe reutilizar archivo_snapshot_id (1:N) sin duplicar');
    assert.deepEqual(await listFilesInDir(storageDir), filesBeforeReorder);
    assert.equal(
      Number((await testPool.query('SELECT COUNT(*)::int AS c FROM archivos_subidos')).rows[0].c),
      archivosBeforeReorder
    );

    const imgV2 = await userA.client.request('GET', `/api/v1/outfit-elements/${v2Ext.id}/image`, {
      binary: true,
    });
    assert.equal(imgV2.status, 200);

    // 2. Retirar (remove) la sugerencia externa de V2 -> V3 solo con prendas propias
    const removeRes = await userA.client.request('PATCH', `/api/v1/outfits/${v2.id}/elements`, {
      csrfToken: userA.csrf,
      body: {
        name: 'Mixto Remove V3',
        operations: [{ action: 'remove', elementId: v2Ext.id }],
      },
    });
    assert.equal(removeRes.status, 201);
    const v3 = removeRes.body.data;
    assert.equal(v3.versionNumber, 3);
    assert.equal(v3.parentOutfitId, v2.id);
    assert.equal(v3.rootOutfitId, v1.id);
    assert.equal(v3.elements.length, 3);
    assert.ok(v3.elements.every((e) => e.type === 'wardrobe_garment'));

    // V1 y V2 siguen intactos con su elemento externo y snapshot accesible
    const v1Read = await userA.client.request('GET', `/api/v1/outfits/${v1.id}`);
    assert.equal(v1Read.status, 200);
    assert.equal(v1Read.body.data.elements.length, 4);
    assert.ok(v1Read.body.data.elements.some((e) => e.type === 'external_suggestion'));

    const imgV1AfterRemove = await userA.client.request(
      'GET',
      `/api/v1/outfit-elements/${v1Ext.id}/image`,
      { binary: true }
    );
    const imgV2AfterRemove = await userA.client.request(
      'GET',
      `/api/v1/outfit-elements/${v2Ext.id}/image`,
      { binary: true }
    );
    assert.equal(imgV1AfterRemove.status, 200);
    assert.equal(imgV2AfterRemove.status, 200);
    assert.equal(imgV1AfterRemove.buffer.equals(imgV2AfterRemove.buffer), true);
  });

  it('Etapa 10.6 — calificación PUT /ratings con dislike_item sobre external_suggestion persiste sin errores ni contaminar preferencias_inferidas', async () => {
    const reqId = await createProcessingRequest(testPool, userA.user.id, 'daily');
    const created = await outfitsService.createGeneratedOutfitsForRequest({
      userId: userA.user.id,
      requestId: reqId,
      generatedOutfits: [
        {
          name: 'Mixto Calificación Externa',
          explanation: 'Outfit mixto para probar dislike_item externo.',
          compatibilityScore: 76.0,
          elements: [
            { type: 'wardrobe_garment', garmentId: garmentsA.top1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.bottom1.id },
            { type: 'wardrobe_garment', garmentId: garmentsA.shoes1.id },
            {
              type: 'external_suggestion',
              product: buildDemoExternalProduct({
                id: 'local_catalog:demo-ext-rate-orange',
                providerProductId: 'demo-ext-rate-orange',
                outfitRole: 'accessory',
                name: 'Pañuelo naranja deportivo (Demostración)',
                mainColor: 'orange',
                associatedStyles: ['sporty'],
              }),
            },
          ],
        },
      ],
    });

    const outfit = created.outfits[0];
    const extElem = outfit.elements.find((e) => e.type === 'external_suggestion');
    assert.ok(extElem);

    const reasonsRes = await userA.client.request('GET', '/api/v1/rating-reasons');
    assert.equal(reasonsRes.status, 200);
    const dislikeItemReason = reasonsRes.body.data.find((r) => r.code === 'dislike_item');
    assert.ok(dislikeItemReason, 'Debe existir el motivo dislike_item');

    const putRes = await userA.client.request('PUT', `/api/v1/outfits/${outfit.id}/ratings`, {
      csrfToken: userA.csrf,
      body: {
        score: 2,
        liked: false,
        comment: 'No me convenció el accesorio sugerido.',
        reasons: [{ reasonId: dislikeItemReason.id, outfitElementId: extElem.id }],
      },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.body.data.score, 2);
    assert.equal(putRes.body.data.liked, false);
    assert.equal(putRes.body.data.reasons.length, 1);
    assert.equal(putRes.body.data.reasons[0].code, 'dislike_item');
    assert.equal(putRes.body.data.reasons[0].outfitElementId, extElem.id);

    // Consulta posterior vía GET /ratings y GET /outfits/:id
    const getRatingRes = await userA.client.request('GET', `/api/v1/outfits/${outfit.id}/ratings`);
    assert.equal(getRatingRes.status, 200);
    assert.equal(getRatingRes.body.data.reasons[0].outfitElementId, extElem.id);

    const getDetailRes = await userA.client.request('GET', `/api/v1/outfits/${outfit.id}`);
    assert.equal(getDetailRes.status, 200);
    assert.equal(getDetailRes.body.data.currentRating.reasons[0].outfitElementId, extElem.id);

    // Verificar que los atributos exclusivos del elemento externo ('orange', 'sporty') NO contaminan preferencias_inferidas
    const profileRow = (
      await testPool.query('SELECT preferencias_inferidas FROM perfiles_estilo WHERE usuario_id = $1', [
        userA.user.id,
      ])
    ).rows[0];
    const inferred = profileRow.preferencias_inferidas || {};
    const colorAff = inferred.colorAffinities || {};
    const styleAff = inferred.styleAffinities || {};
    assert.equal(Object.prototype.hasOwnProperty.call(colorAff, 'orange'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(styleAff, 'sporty'), false);
  });
});
