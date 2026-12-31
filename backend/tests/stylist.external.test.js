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
const TEST_DB_NAME = 'clawset_test_stylist_e10_4';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const { createStorageService } = require('../src/shared/storage/storage.service');
const { createIntelligenceService } = require('../src/modules/intelligence/intelligence.service');
const { GENERATION_LIMITS } = require('../src/modules/intelligence/recommendations/fuzzyOutfitRecommender');
const { evaluateOutfit } = require('../src/modules/intelligence/fuzzy/fuzzyEngine');
const {
  createLocalCatalogExternalProductsProvider,
} = require('../src/modules/stylist/external/localCatalogExternalProducts.provider');
const {
  createDisabledExternalProductsProvider,
} = require('../src/modules/stylist/external/disabledExternalProducts.provider');
const {
  EXTERNAL_PRODUCT_ERROR_CODES,
  ExternalProductProviderError,
  buildProviderSearchResult,
} = require('../src/modules/stylist/external/externalProductProvider.contract');
const {
  createExternalImageSnapshotService,
} = require('../src/modules/stylist/external/externalImageSnapshot.service');
const {
  EXTERNAL_COORDINATION_LIMITS,
} = require('../src/modules/stylist/stylist.externalCoordinator');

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
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, headers: res.headers, buffer: buf };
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

describe('Etapa 10.4 — Integración de M4 (estilista) con proveedores externos, motor difuso v1.1 y M6 (base y disco aislados)', () => {
  const baseDbUrl = process.env.DATABASE_URL;
  const adminDbUrl = buildDatabaseUrl(baseDbUrl, 'postgres');
  const testDbUrl = buildDatabaseUrl(baseDbUrl, TEST_DB_NAME);

  let testPool;
  let storageDir;
  let baseEnvConfig;
  let storageService;
  let categoriesByCode;
  let samplePng;
  let sampleJpeg;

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
    storageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clawset-e10-4-storage-'));

    baseEnvConfig = loadEnv({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      STORAGE_LOCAL_PATH: storageDir,
      CORS_ORIGIN: 'http://127.0.0.1:5500',
      AI_VISION_PROVIDER: 'disabled',
      AI_VISION_PROVIDER_API_KEY: '',
      EXTERNAL_PRODUCTS_PROVIDER: 'disabled',
    });

    storageService = createStorageService({ envConfig: baseEnvConfig, baseDir: storageDir });
    const catRes = await testPool.query('SELECT id, codigo FROM categorias_prenda WHERE activa = TRUE');
    categoriesByCode = new Map(catRes.rows.map((r) => [r.codigo, String(r.id)]));

    samplePng = await sharp({
      create: { width: 48, height: 48, channels: 3, background: { r: 90, g: 130, b: 190 } },
    })
      .png()
      .toBuffer();

    sampleJpeg = await sharp({
      create: { width: 48, height: 48, channels: 3, background: { r: 190, g: 90, b: 110 } },
    })
      .jpeg({ quality: 88 })
      .toBuffer();
  });

  after(async () => {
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

  async function withAppServer({ externalProductsProvider, externalImageSnapshotService } = {}, fn) {
    const app = createApp({
      pool: testPool,
      envConfig: baseEnvConfig,
      storageService,
      externalProductsProvider,
      externalImageSnapshotService,
      rateLimitConfig: { stylistUserMax: 200, stylistIpMax: 300, uploadUserMax: 200, uploadIpMax: 300 },
    });
    const { server, baseUrl } = await startServer(app);
    try {
      return await fn(baseUrl);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it('Caso A (includeExternalSuggestions=false): 0 consultas externas, comportamiento/puntuación/explicación idénticos y persiste FALSE', async () => {
    let providerCalls = 0;
    const spiedLocal = createLocalCatalogExternalProductsProvider();
    const provider = {
      id: spiedLocal.id,
      isEnabled: () => true,
      getMetadata: () => spiedLocal.getMetadata(),
      async searchProducts(ctx) {
        providerCalls += 1;
        return spiedLocal.searchProducts(ctx);
      },
    };

    await withAppServer({ externalProductsProvider: provider }, async (baseUrl) => {
      const { client, csrf } = await registerAndAuthenticate(baseUrl, {
        name: 'Sofia',
        lastName: 'Propia',
        email: 'sofia.casoA@clawset.test',
        password: 'Clave segura etapa 10.4 A',
      });

      const top = await createTestGarment(client, csrf, samplePng, {
        name: 'Camisa blanca',
        categoryId: categoriesByCode.get('tops_blouses'),
        mainColor: 'white',
        associatedStyles: ['classic', 'minimalist'],
        seasons: ['all_season'],
      });
      const bottom = await createTestGarment(client, csrf, samplePng, {
        name: 'Pantalón negro',
        categoryId: categoriesByCode.get('pants_jeans'),
        mainColor: 'black',
        associatedStyles: ['classic', 'minimalist'],
        seasons: ['all_season'],
      });
      const shoes = await createTestGarment(client, csrf, samplePng, {
        name: 'Mocasines negros',
        categoryId: categoriesByCode.get('footwear'),
        mainColor: 'black',
        associatedStyles: ['classic'],
        seasons: ['all_season'],
      });

      const resFalse = await client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: csrf,
        body: {
          occasion: 'work_study',
          desiredStyle: 'classic',
          weather: { temperature: 18, condition: 'mild' },
          includeExternalSuggestions: false,
        },
      });
      assert.equal(resFalse.status, 201);
      assert.equal(providerCalls, 0, 'Con includeExternalSuggestions=false jamás debe consultar proveedor');
      assert.equal(resFalse.body.data.request.includeExternalSuggestions, false);
      assert.equal(resFalse.body.data.externalSuggestions.requested, false);
      assert.equal(resFalse.body.data.externalSuggestions.consulted, false);
      assert.equal(resFalse.body.data.externalSuggestions.status, 'not_requested');
      assert.equal(resFalse.body.data.outfits.length, 1);

      const outfit = resFalse.body.data.outfits[0];
      assert.ok(outfit.elements.every((e) => e.type === 'wardrobe_garment'));
      assert.equal(outfit.explanation.includes('sugerencia externa'), false);

      // Comparación exacta con el motor difuso v1.1 sin externos
      const directEval = evaluateOutfit(
        [
          { id: top.id, outfitRole: 'upper_body', mainColor: 'white', associatedStyles: ['classic', 'minimalist'], seasons: ['all_season'] },
          { id: bottom.id, outfitRole: 'lower_body', mainColor: 'black', associatedStyles: ['classic', 'minimalist'], seasons: ['all_season'] },
          { id: shoes.id, outfitRole: 'footwear', mainColor: 'black', associatedStyles: ['classic'], seasons: ['all_season'] },
        ],
        { occasion: 'work_study', desiredStyle: 'classic', weather: { temperature: 18, condition: 'mild' } },
        null
      );
      assert.equal(outfit.compatibilityScore, directEval.compatibilityScore);

      // Verificar intención persistida en PostgreSQL
      const dbReq = (
        await testPool.query('SELECT incluir_sugerencias_externas FROM solicitudes_outfit WHERE id = $1', [
          resFalse.body.data.request.id,
        ])
      ).rows[0];
      assert.equal(dbReq.incluir_sugerencias_externas, false);
    });
  });

  it('Caso B1 (roles faltantes + local_catalog): completa calzado faltante, evalúa con motor difuso v1.1, persiste en M6 sin contaminar prendas ni preferencias y prohíbe 100% externos', async () => {
    const receivedContexts = [];
    const realLocal = createLocalCatalogExternalProductsProvider();
    const spiedLocal = {
      id: realLocal.id,
      isEnabled: () => true,
      getMetadata: () => realLocal.getMetadata(),
      async searchProducts(ctx) {
        receivedContexts.push(ctx);
        return realLocal.searchProducts(ctx);
      },
    };

    await withAppServer({ externalProductsProvider: spiedLocal }, async (baseUrl) => {
      // 1. Armario vacío -> 422 INSUFFICIENT_WARDROBE y 0 llamadas al proveedor (prohibido 100 % externo)
      const emptyUser = await registerAndAuthenticate(baseUrl, {
        name: 'Vacia',
        lastName: 'SinPrendas',
        email: 'vacia.e104@clawset.test',
        password: 'Clave segura etapa 10.4 vacia',
      });
      const emptyRes = await emptyUser.client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: emptyUser.csrf,
        body: { occasion: 'daily', includeExternalSuggestions: true },
      });
      assert.equal(emptyRes.status, 422);
      assert.equal(emptyRes.body.error.code, 'INSUFFICIENT_WARDROBE');
      assert.equal(receivedContexts.length, 0, 'Con 0 prendas propias jamás debe consultar proveedor');

      // 2. Usuaria con upper_body + lower_body pero SIN calzado -> completa con local_catalog
      const user = await registerAndAuthenticate(baseUrl, {
        name: 'Valentina',
        lastName: 'Mixta',
        email: 'valentina.mixta@clawset.test',
        password: 'Clave segura etapa 10.4 mixta',
      });

      const top = await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Blusa blanca estructurada',
        categoryId: categoriesByCode.get('tops_blouses'),
        mainColor: 'white',
        associatedStyles: ['classic', 'minimalist'],
        seasons: ['all_season'],
      });
      const bottom = await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Pantalón negro sastre',
        categoryId: categoriesByCode.get('pants_jeans'),
        mainColor: 'black',
        associatedStyles: ['classic', 'elegant'],
        seasons: ['all_season'],
      });

      const garmentsCountBefore = Number(
        (await testPool.query('SELECT COUNT(*)::int AS c FROM prendas WHERE usuario_id = $1', [user.user.id]))
          .rows[0].c
      );

      const res = await user.client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: user.csrf,
        body: {
          occasion: 'work_study',
          desiredStyle: 'classic',
          weather: { temperature: 16, condition: 'cloudy' },
          includeExternalSuggestions: true,
          additionalPreferences: {
            avoidColors: ['brown'],
            notes: 'Nota privada personal que jamás debe salir al proveedor',
          },
        },
      });

      assert.equal(res.status, 201);
      const { request, outfits, externalSuggestions } = res.body.data;
      assert.equal(request.includeExternalSuggestions, true);
      assert.equal(externalSuggestions.requested, true);
      assert.equal(externalSuggestions.consulted, true);
      assert.equal(externalSuggestions.status, 'applied');
      assert.equal(externalSuggestions.provider, 'local_catalog');
      assert.ok(externalSuggestions.includedCount >= 1);
      assert.ok(outfits.length >= 1 && outfits.length <= 3);

      // Verificar privacidad del contexto enviado y límite de consultas
      assert.ok(receivedContexts.length >= 1 && receivedContexts.length <= EXTERNAL_COORDINATION_LIMITS.MAX_PROVIDER_CALLS_PER_REQUEST);
      for (const ctx of receivedContexts) {
        assert.equal(ctx.outfitRole, 'footwear');
        assert.deepEqual(ctx.avoidColors, ['brown']);
        assert.equal(ctx.limit, EXTERNAL_COORDINATION_LIMITS.MAX_PRODUCTS_REQUESTED_PER_ROLE);
        assert.equal('userId' in ctx, false);
        assert.equal('email' in ctx, false);
        assert.equal('notes' in ctx, false);
        assert.equal('profile' in ctx, false);
      }

      // Verificar cada outfit: >= 1 prenda propia, calzado externo válido, avoidColors respetado, explicación menciona sugerencia externa
      for (const outfit of outfits) {
        const ownElems = outfit.elements.filter((e) => e.type === 'wardrobe_garment');
        const extElems = outfit.elements.filter((e) => e.type === 'external_suggestion');
        assert.equal(ownElems.length, 2);
        assert.equal(extElems.length, 1);
        assert.equal(extElems[0].role, 'footwear');
        assert.notEqual(extElems[0].productSnapshot.mainColor, 'brown');
        assert.equal(extElems[0].productSnapshot.isDemo, true);
        assert.equal(extElems[0].productSnapshot.imageUrl, null);
        assert.equal(typeof outfit.compatibilityScore, 'number');
        assert.match(outfit.explanation, /sugerencia externa de demostración/i);
      }

      // Confirmar intención persistida y 0 contaminación en `prendas`
      const dbReq = (
        await testPool.query('SELECT incluir_sugerencias_externas FROM solicitudes_outfit WHERE id = $1', [
          request.id,
        ])
      ).rows[0];
      assert.equal(dbReq.incluir_sugerencias_externas, true);

      const garmentsCountAfter = Number(
        (await testPool.query('SELECT COUNT(*)::int AS c FROM prendas WHERE usuario_id = $1', [user.user.id]))
          .rows[0].c
      );
      assert.equal(garmentsCountAfter, garmentsCountBefore);

      // Valorar el outfit mixto: los atributos del calzado externo NO deben contaminar `preferencias_inferidas`
      // (ej. si el calzado externo tiene color distinto a blanco/negro, no aparece en colorAffinities)
      const whiteFootwearOutfit = outfits.find((o) =>
        o.elements.some(
          (e) => e.type === 'external_suggestion' && e.productSnapshot.mainColor === 'white'
        )
      ) || outfits[0];

      const ratingRes = await user.client.request('PUT', `/api/v1/outfits/${whiteFootwearOutfit.id}/ratings`, {
        csrfToken: user.csrf,
        body: { score: 5, liked: true, reasons: [] },
      });
      assert.equal(ratingRes.status, 200);

      const profileRow = (
        await testPool.query('SELECT preferencias_inferidas FROM perfiles_estilo WHERE usuario_id = $1', [
          user.user.id,
        ])
      ).rows[0];
      const colorAff = profileRow.preferencias_inferidas.colorAffinities || {};
      // Solo deben existir colores de prendas propias (white y black), nunca colores exclusivos de productos externos
      for (const colorKey of Object.keys(colorAff)) {
        assert.ok(['white', 'black'].includes(colorKey), `Color externo contaminó preferencias_inferidas: ${colorKey}`);
      }
      assert.ok(top.id && bottom.id);
    });
  });

  it('Caso B2 (armario suficiente): máximo 1 sugerencia complementaria en 1 opción, respeta clima hot y protege accesorios/abrigos propios', async () => {
    const queriedRoles = [];
    const realLocal = createLocalCatalogExternalProductsProvider();
    const spiedLocal = {
      id: realLocal.id,
      isEnabled: () => true,
      getMetadata: () => realLocal.getMetadata(),
      async searchProducts(ctx) {
        queriedRoles.push(ctx.outfitRole);
        return realLocal.searchProducts(ctx);
      },
    };

    await withAppServer({ externalProductsProvider: spiedLocal }, async (baseUrl) => {
      const user = await registerAndAuthenticate(baseUrl, {
        name: 'Marina',
        lastName: 'Completa',
        email: 'marina.completa@clawset.test',
        password: 'Clave segura etapa 10.4 marina',
      });

      // Crear armario suficiente SIN outerwear ni accessory (múltiples tops para generar >= 2 outfits propios)
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Blusa blanca',
        categoryId: categoriesByCode.get('tops_blouses'),
        mainColor: 'white',
        associatedStyles: ['classic', 'minimalist'],
        seasons: ['all_season'],
      });
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Polo negro',
        categoryId: categoriesByCode.get('tops_blouses'),
        mainColor: 'black',
        associatedStyles: ['minimalist', 'casual'],
        seasons: ['all_season'],
      });
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Pantalón beige',
        categoryId: categoriesByCode.get('pants_jeans'),
        mainColor: 'beige',
        associatedStyles: ['classic', 'minimalist'],
        seasons: ['all_season'],
      });
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Mocasines negros',
        categoryId: categoriesByCode.get('footwear'),
        mainColor: 'black',
        associatedStyles: ['classic', 'minimalist'],
        seasons: ['all_season'],
      });

      // 1. Clima caluroso (30 °C, hot): NO debe consultar outerwear externo, solo accessory, y máx. 1 opción mixta
      queriedRoles.length = 0;
      const hotRes = await user.client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: user.csrf,
        body: {
          occasion: 'work_study',
          desiredStyle: 'classic',
          weather: { temperature: 30, condition: 'hot' },
          includeExternalSuggestions: true,
        },
      });
      assert.equal(hotRes.status, 201);
      assert.equal(queriedRoles.includes('outerwear'), false, 'En clima caluroso no debe sugerir outerwear externo');
      assert.equal(hotRes.body.data.externalSuggestions.status, 'applied');

      const hotMixed = hotRes.body.data.outfits.filter((o) =>
        o.elements.some((e) => e.type === 'external_suggestion')
      );
      assert.equal(hotMixed.length, 1, 'Solo se permite como máximo 1 opción mixta complementaria');
      const hotExts = hotMixed[0].elements.filter((e) => e.type === 'external_suggestion');
      assert.equal(hotExts.length, 1, 'La opción mixta complementaria debe incluir como máximo 1 producto externo');
      assert.equal(hotExts[0].role, 'accessory');

      // 2. Registrar ahora un accesorio propio y un abrigo propio -> protección de prendas propias:
      //    ningún accesorio ni abrigo propio puede ser desplazado por sugerencias externas
      const ownAcc = await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Bolso propio camel',
        categoryId: categoriesByCode.get('accessories'),
        mainColor: 'brown',
        associatedStyles: ['classic'],
        seasons: ['all_season'],
      });
      const ownJacket = await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Blazer propio gris',
        categoryId: categoriesByCode.get('jackets_coats'),
        mainColor: 'gray',
        associatedStyles: ['classic'],
        seasons: ['autumn', 'winter'],
      });

      queriedRoles.length = 0;
      const protectedRes = await user.client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: user.csrf,
        body: {
          occasion: 'work_study',
          desiredStyle: 'classic',
          weather: { temperature: 14, condition: 'cold' },
          includeExternalSuggestions: true,
        },
      });
      assert.equal(protectedRes.status, 201);
      assert.equal(queriedRoles.length, 0, 'Con abrigo y accesorio propios elegibles no debe desplazarlos con externos');
      assert.equal(protectedRes.body.data.externalSuggestions.status, 'no_matches');
      assert.equal(protectedRes.body.data.externalSuggestions.includedCount, 0);
      for (const outfit of protectedRes.body.data.outfits) {
        assert.ok(outfit.elements.every((e) => e.type === 'wardrobe_garment'));
      }
      assert.ok(ownAcc.id && ownJacket.id);
    });
  });

  it('Matriz de fallback y errores: disabled, no_matches, provider_unavailable (con armario suficiente e insuficiente), límites y snapshot privado', async () => {
    // 1. Proveedor disabled + armario insuficiente (falta calzado) -> 503 EXTERNAL_PROVIDER_UNAVAILABLE
    await withAppServer(
      { externalProductsProvider: createDisabledExternalProductsProvider() },
      async (baseUrl) => {
        const user = await registerAndAuthenticate(baseUrl, {
          name: 'Paula',
          lastName: 'Disabled',
          email: 'paula.disabled@clawset.test',
          password: 'Clave segura etapa 10.4 paula',
        });
        await createTestGarment(user.client, user.csrf, samplePng, {
          name: 'Blusa negra',
          categoryId: categoriesByCode.get('tops_blouses'),
          mainColor: 'black',
          associatedStyles: ['classic'],
        });
        await createTestGarment(user.client, user.csrf, samplePng, {
          name: 'Pantalón negro',
          categoryId: categoriesByCode.get('pants_jeans'),
          mainColor: 'black',
          associatedStyles: ['classic'],
        });

        const res503 = await user.client.request('POST', '/api/v1/stylist/requests', {
          csrfToken: user.csrf,
          body: { occasion: 'work_study', includeExternalSuggestions: true },
        });
        assert.equal(res503.status, 503);
        assert.equal(res503.body.error.code, 'EXTERNAL_PROVIDER_UNAVAILABLE');

        // Confirmar solicitud marcada como failed y 0 outfits creados
        const failedReq = (
          await testPool.query(
            'SELECT estado, incluir_sugerencias_externas FROM solicitudes_outfit WHERE usuario_id = $1 ORDER BY id DESC LIMIT 1',
            [user.user.id]
          )
        ).rows[0];
        assert.equal(failedReq.estado, 'failed');
        assert.equal(failedReq.incluir_sugerencias_externas, true);
      }
    );

    // 2. Proveedor con fallo (timeout / unavailable):
    //    - con armario insuficiente -> 503 EXTERNAL_PROVIDER_UNAVAILABLE
    //    - con armario suficiente -> 201 fallback propio + status='provider_unavailable'
    const failingProvider = {
      id: 'partner_down',
      isEnabled: () => true,
      getMetadata: () => ({ id: 'partner_down', enabled: true, isDemoCatalog: false, supportsLiveAvailability: false }),
      async searchProducts() {
        throw new ExternalProductProviderError(
          EXTERNAL_PRODUCT_ERROR_CODES.TIMEOUT,
          'Timeout simulado del proveedor',
          { provider: 'partner_down' }
        );
      },
    };

    await withAppServer({ externalProductsProvider: failingProvider }, async (baseUrl) => {
      const user = await registerAndAuthenticate(baseUrl, {
        name: 'Renata',
        lastName: 'Fallback',
        email: 'renata.fallback@clawset.test',
        password: 'Clave segura etapa 10.4 renata',
      });
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Camisa blanca',
        categoryId: categoriesByCode.get('tops_blouses'),
        mainColor: 'white',
        associatedStyles: ['classic'],
      });
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Pantalón azul',
        categoryId: categoriesByCode.get('pants_jeans'),
        mainColor: 'blue',
        associatedStyles: ['casual'],
      });

      const insuffRes = await user.client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: user.csrf,
        body: { occasion: 'daily', includeExternalSuggestions: true },
      });
      assert.equal(insuffRes.status, 503);
      assert.equal(insuffRes.body.error.code, 'EXTERNAL_PROVIDER_UNAVAILABLE');

      // Agregar calzado propio -> ahora armario suficiente -> 201 fallback con aviso
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Zapatillas blancas',
        categoryId: categoriesByCode.get('footwear'),
        mainColor: 'white',
        associatedStyles: ['casual'],
      });

      const suffRes = await user.client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: user.csrf,
        body: { occasion: 'daily', includeExternalSuggestions: true },
      });
      assert.equal(suffRes.status, 201);
      assert.equal(suffRes.body.data.request.includeExternalSuggestions, true);
      assert.equal(suffRes.body.data.externalSuggestions.status, 'provider_unavailable');
      assert.equal(suffRes.body.data.externalSuggestions.consulted, true);
      assert.equal(suffRes.body.data.externalSuggestions.includedCount, 0);
      assert.ok(suffRes.body.data.outfits.length >= 1);
    });

    // 3. Proveedor disponible pero sin coincidencias:
    //    - con armario insuficiente -> 422 INSUFFICIENT_WARDROBE (nunca inventa productos)
    //    - con armario suficiente -> 201 con outfits propios y status='no_matches'
    let emptyCalls = 0;
    const emptyProvider = {
      id: 'partner_empty',
      isEnabled: () => true,
      getMetadata: () => ({ id: 'partner_empty', enabled: true, isDemoCatalog: false, supportsLiveAvailability: false }),
      async searchProducts() {
        emptyCalls += 1;
        return buildProviderSearchResult({
          ok: true,
          provider: 'partner_empty',
          enabled: true,
          products: [],
          metadata: { totalMatched: 0 },
        });
      },
    };

    await withAppServer({ externalProductsProvider: emptyProvider }, async (baseUrl) => {
      const user = await registerAndAuthenticate(baseUrl, {
        name: 'Clara',
        lastName: 'Vacio',
        email: 'clara.vacio@clawset.test',
        password: 'Clave segura etapa 10.4 clara',
      });
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Polo blanco',
        categoryId: categoriesByCode.get('tops_blouses'),
        mainColor: 'white',
        associatedStyles: ['casual'],
      });

      // Solo upper_body (faltan lower_body y footwear): respeta límite <= 4 llamadas y responde 422
      emptyCalls = 0;
      const res422 = await user.client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: user.csrf,
        body: {
          occasion: 'daily',
          desiredStyle: 'casual',
          weather: { temperature: 20, condition: 'mild' },
          includeExternalSuggestions: true,
        },
      });
      assert.equal(res422.status, 422);
      assert.equal(res422.body.error.code, 'INSUFFICIENT_WARDROBE');
      assert.ok(emptyCalls <= EXTERNAL_COORDINATION_LIMITS.MAX_PROVIDER_CALLS_PER_REQUEST);

      // Completar armario propio -> 201 con status='no_matches'
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Jean azul',
        categoryId: categoriesByCode.get('pants_jeans'),
        mainColor: 'blue',
        associatedStyles: ['casual'],
      });
      await createTestGarment(user.client, user.csrf, samplePng, {
        name: 'Zapatillas blancas',
        categoryId: categoriesByCode.get('footwear'),
        mainColor: 'white',
        associatedStyles: ['casual'],
      });

      const resNoMatch = await user.client.request('POST', '/api/v1/stylist/requests', {
        csrfToken: user.csrf,
        body: { occasion: 'daily', includeExternalSuggestions: true },
      });
      assert.equal(resNoMatch.status, 201);
      assert.equal(resNoMatch.body.data.externalSuggestions.status, 'no_matches');
      assert.equal(resNoMatch.body.data.externalSuggestions.includedCount, 0);
    });

    // 4. Integración completa M4 -> M5 -> M6 con proveedor con permiso de imagen + snapshot privado 200 OK
    const partnerWithImage = {
      id: 'partner_img',
      isEnabled: () => true,
      getMetadata: () => ({ id: 'partner_img', enabled: true, isDemoCatalog: false, supportsLiveAvailability: true }),
      async searchProducts(ctx) {
        if (ctx.outfitRole !== 'footwear') {
          return buildProviderSearchResult({ ok: true, provider: 'partner_img', enabled: true, products: [] });
        }
        return buildProviderSearchResult({
          ok: true,
          provider: 'partner_img',
          enabled: true,
          products: [
            {
              id: 'partner_img:shoe-z',
              providerProductId: 'shoe-z',
              provider: 'partner_img',
              name: 'Zapato negro Z',
              brand: 'Partner',
              store: 'Tienda Partner',
              outfitRole: 'footwear',
              mainColor: 'black',
              associatedStyles: ['classic'],
              seasons: ['all_season'],
              material: 'leather',
              pattern: 'solid',
              priceAtRecommendation: 199.9,
              currency: 'PEN',
              originalUrl: 'https://partner.example.com/shoe-z',
              imageUrl: 'https://cdn.partner.example.com/shoe-z.jpg',
              imagePermission: true,
              availability: 'available',
              isDemo: false,
            },
            {
              id: 'partner_img:shoe-a',
              providerProductId: 'shoe-a',
              provider: 'partner_img',
              name: 'Zapato negro A',
              brand: 'Partner',
              store: 'Tienda Partner',
              outfitRole: 'footwear',
              mainColor: 'black',
              associatedStyles: ['classic'],
              seasons: ['all_season'],
              material: 'leather',
              pattern: 'solid',
              priceAtRecommendation: 199.9,
              currency: 'PEN',
              originalUrl: 'https://partner.example.com/shoe-a',
              imageUrl: 'https://cdn.partner.example.com/shoe-a.jpg',
              imagePermission: true,
              availability: 'available',
              isDemo: false,
            },
          ],
        });
      },
    };

    const snapshotSvc = createExternalImageSnapshotService({
      storageService,
      safeFetchExternalResource: async () => ({
        statusCode: 200,
        headers: { 'content-type': 'image/jpeg' },
        body: sampleJpeg,
      }),
      logger: () => {},
    });

    await withAppServer(
      { externalProductsProvider: partnerWithImage, externalImageSnapshotService: snapshotSvc },
      async (baseUrl) => {
        const user = await registerAndAuthenticate(baseUrl, {
          name: 'Nadia',
          lastName: 'Snapshot',
          email: 'nadia.snap@clawset.test',
          password: 'Clave segura etapa 10.4 nadia',
        });
        await createTestGarment(user.client, user.csrf, samplePng, {
          name: 'Camisa blanca',
          categoryId: categoriesByCode.get('tops_blouses'),
          mainColor: 'white',
          associatedStyles: ['classic'],
          seasons: ['all_season'],
        });
        await createTestGarment(user.client, user.csrf, samplePng, {
          name: 'Pantalón negro',
          categoryId: categoriesByCode.get('pants_jeans'),
          mainColor: 'black',
          associatedStyles: ['classic'],
          seasons: ['all_season'],
        });

        const res = await user.client.request('POST', '/api/v1/stylist/requests', {
          csrfToken: user.csrf,
          body: { occasion: 'work_study', desiredStyle: 'classic', includeExternalSuggestions: true },
        });
        assert.equal(res.status, 201);
        assert.equal(res.body.data.externalSuggestions.status, 'applied');
        assert.equal(res.body.data.outfits.length, 2);

        // Desempate determinista con identificadores externos idénticos en puntaje: shoe-a antes que shoe-z
        const firstExt = res.body.data.outfits[0].elements.find((e) => e.type === 'external_suggestion');
        const secondExt = res.body.data.outfits[1].elements.find((e) => e.type === 'external_suggestion');
        assert.equal(firstExt.productSnapshot.providerProductId, 'shoe-a');
        assert.equal(secondExt.productSnapshot.providerProductId, 'shoe-z');

        // Snapshot privado descargado y servido por el endpoint privado de Etapa 10.3
        assert.equal(firstExt.productSnapshot.imageUrl, `/api/v1/outfit-elements/${firstExt.id}/image`);
        const imgRes = await user.client.request('GET', firstExt.productSnapshot.imageUrl, { binary: true });
        assert.equal(imgRes.status, 200);
        assert.equal(imgRes.headers.get('content-type'), 'image/jpeg');
        assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff');
      }
    );
  });

  it('M5 respeta estrictamente MAX_FUZZY_EVALUATIONS y desempates deterministas con elementos externos', () => {
    const intelligenceService = createIntelligenceService();
    const ownTops = Array.from({ length: 8 }, (_, i) => ({
      id: String(i + 1),
      userId: '1',
      status: 'available',
      isDeleted: false,
      outfitRole: 'upper_body',
      mainColor: 'white',
      associatedStyles: ['classic'],
      seasons: ['all_season'],
    }));
    const ownBottoms = Array.from({ length: 8 }, (_, i) => ({
      id: String(100 + i),
      userId: '1',
      status: 'available',
      isDeleted: false,
      outfitRole: 'lower_body',
      mainColor: 'black',
      associatedStyles: ['classic'],
      seasons: ['all_season'],
    }));
    const extShoes = Array.from({ length: 5 }, (_, i) => ({
      id: `demo:shoe-${5 - i}`,
      provider: 'demo',
      providerProductId: `shoe-${5 - i}`,
      name: `Zapato ${5 - i}`,
      outfitRole: 'footwear',
      mainColor: 'black',
      associatedStyles: ['classic'],
      seasons: ['all_season'],
      isDemo: true,
    }));

    const gen1 = intelligenceService.generateOutfits({
      userId: '1',
      request: { occasion: 'work_study', desiredStyle: 'classic', weather: { temperature: 18 } },
      profile: null,
      availableGarments: [...ownTops, ...ownBottoms],
      includedGarments: [],
      externalByRole: { footwear: extShoes },
      externalMode: 'fill_missing',
    });
    const gen2 = intelligenceService.generateOutfits({
      userId: '1',
      request: { occasion: 'work_study', desiredStyle: 'classic', weather: { temperature: 18 } },
      profile: null,
      availableGarments: [...ownTops, ...ownBottoms],
      includedGarments: [],
      externalByRole: { footwear: extShoes },
      externalMode: 'fill_missing',
    });

    assert.equal(gen1.ok, true);
    assert.deepEqual(gen1.outfits, gen2.outfits, 'Generación mixta debe ser 100 % determinista');
    assert.ok(gen1.metrics.fuzzyEvaluations <= GENERATION_LIMITS.MAX_FUZZY_EVALUATIONS);
    assert.equal(gen1.outfits.length, 3);
  });
});
