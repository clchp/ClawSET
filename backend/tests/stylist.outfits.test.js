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
const TEST_DB_NAME = 'clawset_test_stylist_e7';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const { createStorageService } = require('../src/shared/storage/storage.service');
const { createOutfitsRepository } = require('../src/modules/outfits/outfits.repository');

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

  async request(method, routePath, { body, formData, headers = {}, csrfToken } = {}) {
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
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
  };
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

async function createTestGarment(client, csrf, pngBuffer, attrs) {
  const fd = new FormData();
  fd.append('image', new Blob([pngBuffer], { type: 'image/png' }), 'garment.png');
  const upload = await client.request('POST', '/api/v1/uploads/garments', {
    csrfToken: csrf,
    formData: fd,
  });
  assert.equal(upload.status, 201);

  const body = {
    uploadId: upload.body.data.uploadId,
    name: attrs.name,
    categoryId: String(attrs.categoryId),
    mainColor: attrs.mainColor || 'black',
    secondaryColors: attrs.secondaryColors || [],
    seasons: attrs.seasons || ['all_season'],
    associatedStyles: attrs.associatedStyles || ['minimalist'],
  };
  if (attrs.pattern !== undefined) body.pattern = attrs.pattern;
  if (attrs.material !== undefined) body.material = attrs.material;

  const created = await client.request('POST', '/api/v1/garments', {
    csrfToken: csrf,
    body,
  });
  assert.equal(created.status, 201);
  return created.body.data;
}

describe('Etapa 7 — M4 Estilista + M5/rules + M6 Persistencia base (base y disco aislados)', () => {
  let adminUrl;
  let testDbUrl;
  let testPool;
  let tempStorageDir;
  let testEnv;
  let mainServer;
  let baseUrl;
  let samplePng;
  let categoriesByCode;

  before(async () => {
    const devUrl = process.env.DATABASE_URL;
    assert.ok(devUrl, 'DATABASE_URL debe existir en backend/.env');

    adminUrl = buildDatabaseUrl(devUrl, 'postgres');
    testDbUrl = buildDatabaseUrl(devUrl, TEST_DB_NAME);

    const adminClient = new Client({ connectionString: adminUrl });
    await adminClient.connect();
    try {
      await adminClient.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [TEST_DB_NAME]
      );
      await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME}`);
      await adminClient.query(`CREATE DATABASE ${TEST_DB_NAME}`);
    } finally {
      await adminClient.end();
    }

    runMigrateUp(testDbUrl);
    testPool = new Pool({ connectionString: testDbUrl });

    tempStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clawset-stylist-e7-'));
    testEnv = loadEnv({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_PATH: tempStorageDir,
      AI_VISION_PROVIDER: 'disabled',
      AI_VISION_PROVIDER_API_KEY: '',
      EXTERNAL_PRODUCTS_PROVIDER: 'disabled',
    });

    const storageService = createStorageService({ envConfig: testEnv });
    const app = createApp({
      pool: testPool,
      envConfig: testEnv,
      storageService,
      rateLimitConfig: { stylistUserMax: 100, stylistIpMax: 150, uploadUserMax: 100, uploadIpMax: 150 },
    });

    const started = await startServer(app);
    mainServer = started.server;
    baseUrl = started.baseUrl;

    samplePng = await sharp({
      create: { width: 120, height: 160, channels: 4, background: { r: 98, g: 70, b: 141, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const catsRes = await testPool.query('SELECT id, codigo, rol_outfit FROM categorias_prenda ORDER BY id');
    categoriesByCode = new Map(catsRes.rows.map((r) => [r.codigo, String(r.id)]));
  });

  after(async () => {
    if (mainServer) {
      await new Promise((resolve) => mainServer.close(resolve));
    }
    if (testPool) {
      await testPool.end();
    }
    await closeDatabasePool();

    if (tempStorageDir) {
      await fsp.rm(tempStorageDir, { recursive: true, force: true });
    }

    const adminClient = new Client({ connectionString: adminUrl });
    await adminClient.connect();
    try {
      await adminClient.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [TEST_DB_NAME]
      );
      await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME}`);
    } finally {
      await adminClient.end();
    }
  });

  it('seguridad: rechaza anónimos (401), POST sin CSRF (403) y aplica rate limit específico (429)', async () => {
    const anon = new HttpSessionClient(baseUrl);
    assert.equal((await anon.request('GET', '/api/v1/stylist/requests')).status, 401);
    assert.equal((await anon.request('GET', '/api/v1/stylist/requests/1')).status, 401);
    assert.equal((await anon.request('GET', '/api/v1/outfits/1')).status, 401);

    const anonCsrf = await anon.getCsrfToken();
    assert.equal(
      (
        await anon.request('POST', '/api/v1/stylist/requests', {
          csrfToken: anonCsrf,
          body: { occasion: 'daily' },
        })
      ).status,
      401
    );

    const { client, csrf } = await registerAndAuthenticate(baseUrl, {
      name: 'Sofía',
      lastName: 'Seguridad',
      email: 'sofia.sec@clawset.test',
      password: 'Clave segura etapa 7!',
    });

    // POST sin CSRF -> 403 CSRF_TOKEN_INVALID
    const noCsrf = await client.request('POST', '/api/v1/stylist/requests', {
      body: { occasion: 'daily' },
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.body.error.code, 'CSRF_TOKEN_INVALID');

    // Rate limit específico en instancia aislada (max 2)
    const storageService = createStorageService({ envConfig: testEnv });
    const rlApp = createApp({
      pool: testPool,
      envConfig: testEnv,
      storageService,
      rateLimitConfig: { stylistUserMax: 2, stylistIpMax: 10 },
    });
    const rlStarted = await startServer(rlApp);
    try {
      const rlClient = new HttpSessionClient(rlStarted.baseUrl);
      const rlCsrf0 = await rlClient.getCsrfToken();
      const loginRes = await rlClient.request('POST', '/api/v1/auth/login', {
        csrfToken: rlCsrf0,
        body: { email: 'sofia.sec@clawset.test', password: 'Clave segura etapa 7!' },
      });
      assert.equal(loginRes.status, 200);
      const rlCsrf = await rlClient.getCsrfToken();

      const r1 = await rlClient.request('POST', '/api/v1/stylist/requests', {
        csrfToken: rlCsrf,
        body: { occasion: 'daily' },
      });
      const r2 = await rlClient.request('POST', '/api/v1/stylist/requests', {
        csrfToken: rlCsrf,
        body: { occasion: 'daily' },
      });
      const r3 = await rlClient.request('POST', '/api/v1/stylist/requests', {
        csrfToken: rlCsrf,
        body: { occasion: 'daily' },
      });

      assert.equal(r1.status, 422); // armario vacío pero contó en rate limit
      assert.equal(r2.status, 422);
      assert.equal(r3.status, 429);
      assert.equal(r3.body.error.code, 'RATE_LIMIT_EXCEEDED');
    } finally {
      await new Promise((resolve) => rlStarted.server.close(resolve));
    }

    // Limpiar sesión de prueba previa no afecta otras pruebas
    assert.ok(csrf);
  });

  it('armario insuficiente devuelve 422 INSUFFICIENT_WARDROBE con roles faltantes y persiste solicitud failed sin outfits', async () => {
    const { client, csrf, user } = await registerAndAuthenticate(baseUrl, {
      name: 'Camila',
      lastName: 'Insuficiente',
      email: 'camila.insuf@clawset.test',
      password: 'Clave segura etapa 7!',
    });

    // Registrar solo una blusa (falta lower_body/full_body y footwear)
    await createTestGarment(client, csrf, samplePng, {
      name: 'Polo blanco',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'white',
    });

    const res = await client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: csrf,
      body: { occasion: 'daily', desiredStyle: 'minimalist' },
    });

    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'INSUFFICIENT_WARDROBE');
    assert.ok(Array.isArray(res.body.error.details) && res.body.error.details.length >= 2);
    assert.ok(res.body.error.details.some((d) => d.role === 'footwear'));
    assert.ok(res.body.error.details.some((d) => d.role === 'lower_body'));

    // Verificar persistencia real en PostgreSQL: solicitud en failed y 0 outfits
    const dbReq = await testPool.query(
      'SELECT estado, incluir_sugerencias_externas FROM solicitudes_outfit WHERE usuario_id = $1',
      [user.id]
    );
    assert.equal(dbReq.rowCount, 1);
    assert.equal(dbReq.rows[0].estado, 'failed');
    assert.equal(dbReq.rows[0].incluir_sugerencias_externas, false);

    const dbOutfits = await testPool.query('SELECT COUNT(*)::int AS total FROM outfits WHERE usuario_id = $1', [user.id]);
    assert.equal(dbOutfits.rows[0].total, 0);
  });

  it('flujo positivo completo: genera outfits V1, persiste intención includeExternalSuggestions=true con fallback disabled y expone GET requests y GET /outfits/:id', async () => {
    const { client, csrf, user } = await registerAndAuthenticate(baseUrl, {
      name: 'Elena',
      lastName: 'Estilo',
      email: 'elena.estilo@clawset.test',
      password: 'Clave segura etapa 7!',
    });

    const top = await createTestGarment(client, csrf, samplePng, {
      name: 'Blusa lino beige',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'beige',
      seasons: ['spring', 'autumn'],
      associatedStyles: ['minimalist'],
    });
    const bottom = await createTestGarment(client, csrf, samplePng, {
      name: 'Pantalón negro recto',
      categoryId: categoriesByCode.get('pants_jeans'),
      mainColor: 'black',
      seasons: ['all_season'],
      associatedStyles: ['minimalist'],
    });
    const dress = await createTestGarment(client, csrf, samplePng, {
      name: 'Vestido lavanda',
      categoryId: categoriesByCode.get('dresses_jumpsuits'),
      mainColor: 'purple',
      seasons: ['spring'],
      associatedStyles: ['romantic'],
    });
    const jacket = await createTestGarment(client, csrf, samplePng, {
      name: 'Blazer gris',
      categoryId: categoriesByCode.get('jackets_coats'),
      mainColor: 'gray',
      seasons: ['autumn', 'winter'],
      associatedStyles: ['minimalist'],
    });
    const shoes = await createTestGarment(client, csrf, samplePng, {
      name: 'Botines negros',
      categoryId: categoriesByCode.get('footwear'),
      mainColor: 'black',
      seasons: ['all_season'],
      associatedStyles: ['minimalist'],
    });

    // Etapa 10.4: con proveedor disabled, persiste la intención solicitada (true) y usa fallback propio
    const createRes = await client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: csrf,
      body: {
        occasion: 'work_study',
        desiredStyle: 'minimalist',
        weather: { temperature: 15, condition: 'cloudy' },
        includeExternalSuggestions: true,
        additionalPreferences: {
          preferredColors: ['beige', 'black'],
          avoidColors: ['red'],
          includedGarmentIds: [top.id],
          excludedGarmentIds: [],
          notes: 'Algo cómodo para oficina.',
        },
      },
    });

    assert.equal(createRes.status, 201);
    const { request, outfits, externalSuggestions } = createRes.body.data;
    assert.equal(request.status, 'completed');
    assert.equal(request.includeExternalSuggestions, true);
    assert.equal(externalSuggestions.requested, true);
    assert.equal(externalSuggestions.consulted, false);
    assert.equal(externalSuggestions.status, 'provider_disabled');
    assert.equal(externalSuggestions.includedCount, 0);
    assert.equal(request.occasion, 'work_study');
    assert.ok(outfits.length >= 1 && outfits.length <= 2); // con blazer y sin blazer para el único bottom y shoes

    const o1 = outfits[0];
    assert.equal(o1.rootOutfitId, o1.id);
    assert.equal(o1.parentOutfitId, null);
    assert.equal(o1.versionNumber, 1);
    assert.equal(o1.isCurrentVersion, true);
    assert.equal(o1.origin, 'stylist');
    assert.equal(typeof o1.compatibilityScore, 'number');
    assert.ok(o1.compatibilityScore >= 0 && o1.compatibilityScore <= 100);
    assert.equal(typeof o1.explanation, 'string');
    assert.ok(o1.explanation.trim().length > 20);
    assert.equal(o1.currentRating, null);
    assert.ok(o1.elements.every((e) => e.type === 'wardrobe_garment'));

    // Posiciones consecutivas desde 1 y blazer incluido en la opción mejor puntuada a 15 °C
    assert.deepEqual(
      o1.elements.map((e) => e.position),
      o1.elements.map((_, i) => i + 1)
    );
    const elemGarmentIds = o1.elements.map((e) => e.garment.id);
    assert.ok(elemGarmentIds.includes(top.id));
    assert.ok(elemGarmentIds.includes(bottom.id));
    assert.ok(elemGarmentIds.includes(jacket.id));
    assert.ok(elemGarmentIds.includes(shoes.id));
    assert.equal(elemGarmentIds.includes(dress.id), false);

    // Verificar en PostgreSQL las filas persistidas (incluyendo puntuación y explicación reales)
    const dbOutfit = await testPool.query('SELECT * FROM outfits WHERE id = $1 AND usuario_id = $2', [o1.id, user.id]);
    assert.equal(dbOutfit.rowCount, 1);
    assert.equal(dbOutfit.rows[0].outfit_raiz_id, dbOutfit.rows[0].id);
    assert.equal(dbOutfit.rows[0].outfit_padre_id, null);
    assert.equal(dbOutfit.rows[0].numero_version, 1);
    assert.equal(dbOutfit.rows[0].es_version_vigente, true);
    assert.equal(dbOutfit.rows[0].explicacion, o1.explanation);
    assert.equal(Number(dbOutfit.rows[0].puntuacion_compatibilidad), o1.compatibilityScore);

    // Consultar listado de solicitudes y detalle de solicitud
    const listRes = await client.request('GET', '/api/v1/stylist/requests?page=1&limit=10');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.pagination.total, 1);
    assert.equal(listRes.body.data[0].id, request.id);
    assert.equal(listRes.body.data[0].outfitsCount, outfits.length);

    const reqDetail = await client.request('GET', `/api/v1/stylist/requests/${request.id}`);
    assert.equal(reqDetail.status, 200);
    assert.equal(reqDetail.body.data.request.id, request.id);
    assert.equal(reqDetail.body.data.outfits.length, outfits.length);
    assert.equal(reqDetail.body.data.outfits[0].id, o1.id);
    assert.equal(reqDetail.body.data.outfits[0].compatibilityScore, o1.compatibilityScore);
    assert.equal(reqDetail.body.data.outfits[0].explanation, o1.explanation);

    // Marcar una prenda como unavailable y eliminar lógicamente otra -> GET /outfits/:id debe reflejarlo
    const patchStatus = await client.request('PATCH', `/api/v1/garments/${jacket.id}/status`, {
      csrfToken: csrf,
      body: { status: 'unavailable' },
    });
    assert.equal(patchStatus.status, 200);

    const softDelete = await client.request('DELETE', `/api/v1/garments/${top.id}`, {
      csrfToken: csrf,
    });
    assert.equal(softDelete.status, 204);

    const outfitDetail = await client.request('GET', `/api/v1/outfits/${o1.id}`);
    assert.equal(outfitDetail.status, 200);
    assert.equal(outfitDetail.body.data.compatibilityScore, o1.compatibilityScore);
    assert.equal(outfitDetail.body.data.explanation, o1.explanation);
    const elems = outfitDetail.body.data.elements;
    const deletedElem = elems.find((e) => e.garment.id === top.id);
    const unavailableElem = elems.find((e) => e.garment.id === jacket.id);
    assert.equal(deletedElem.garment.isDeleted, true);
    assert.equal(deletedElem.garment.imageUrl, `/api/v1/garments/${top.id}/image`);
    assert.equal(unavailableElem.garment.status, 'unavailable');
    assert.equal(unavailableElem.garment.isDeleted, false);

    // Una nueva solicitud ya no puede usar ni la prenda eliminada ni la unavailable
    const secondReq = await client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: csrf,
      body: { occasion: 'dates', desiredStyle: 'romantic' },
    });
    assert.equal(secondReq.status, 201);
    const secondIds = secondReq.body.data.outfits.flatMap((o) => o.elements.map((e) => e.garment.id));
    assert.equal(secondIds.includes(top.id), false);
    assert.equal(secondIds.includes(jacket.id), false);
    assert.ok(secondIds.includes(dress.id));
  });

  it('aislamiento estricto entre usuarias, validaciones Zod y prendas incluidas no disponibles/inexistentes', async () => {
    const userA = await registerAndAuthenticate(baseUrl, {
      name: 'Ana',
      lastName: 'A',
      email: 'ana.a@clawset.test',
      password: 'Clave segura etapa 7!',
    });
    const userB = await registerAndAuthenticate(baseUrl, {
      name: 'Berta',
      lastName: 'B',
      email: 'berta.b@clawset.test',
      password: 'Clave segura etapa 7!',
    });

    const dressA = await createTestGarment(userA.client, userA.csrf, samplePng, {
      name: 'Vestido A',
      categoryId: categoriesByCode.get('dresses_jumpsuits'),
      mainColor: 'black',
    });
    const shoeA = await createTestGarment(userA.client, userA.csrf, samplePng, {
      name: 'Calzado A',
      categoryId: categoriesByCode.get('footwear'),
      mainColor: 'black',
    });
    const unavailA = await createTestGarment(userA.client, userA.csrf, samplePng, {
      name: 'Chaqueta lavandería A',
      categoryId: categoriesByCode.get('jackets_coats'),
      mainColor: 'gray',
    });
    await userA.client.request('PATCH', `/api/v1/garments/${unavailA.id}/status`, {
      csrfToken: userA.csrf,
      body: { status: 'unavailable' },
    });

    const reqA = await userA.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userA.csrf,
      body: { occasion: 'parties' },
    });
    assert.equal(reqA.status, 201);
    const requestAId = reqA.body.data.request.id;
    const outfitAId = reqA.body.data.outfits[0].id;

    // Usuaria B no puede ver solicitud ni outfit de Usuaria A (404)
    assert.equal((await userB.client.request('GET', `/api/v1/stylist/requests/${requestAId}`)).status, 404);
    assert.equal((await userB.client.request('GET', `/api/v1/outfits/${outfitAId}`)).status, 404);
    const listB = await userB.client.request('GET', '/api/v1/stylist/requests');
    assert.equal(listB.status, 200);
    assert.equal(listB.body.pagination.total, 0);

    // Usuaria B intentando incluir o excluir una prenda de Usuaria A -> 404 sin revelar existencia
    const crossInclude = await userB.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userB.csrf,
      body: { occasion: 'daily', additionalPreferences: { includedGarmentIds: [dressA.id] } },
    });
    assert.equal(crossInclude.status, 404);
    assert.equal(crossInclude.body.error.code, 'RESOURCE_NOT_FOUND');

    const crossExclude = await userB.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userB.csrf,
      body: { occasion: 'daily', additionalPreferences: { excludedGarmentIds: [shoeA.id] } },
    });
    assert.equal(crossExclude.status, 404);

    // Usuaria A intentando incluir prenda propia unavailable -> 422 GARMENT_UNAVAILABLE
    const includeUnavail = await userA.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userA.csrf,
      body: { occasion: 'daily', additionalPreferences: { includedGarmentIds: [unavailA.id] } },
    });
    assert.equal(includeUnavail.status, 422);
    assert.equal(includeUnavail.body.error.code, 'GARMENT_UNAVAILABLE');

    // Validaciones Zod: casual_outing rechazado, temperatura fuera de rango, solapamientos y campos desconocidos
    const badOccasion = await userA.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userA.csrf,
      body: { occasion: 'casual_outing' },
    });
    assert.equal(badOccasion.status, 400);

    const badTemp = await userA.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userA.csrf,
      body: { occasion: 'daily', weather: { temperature: 70, condition: 'sunny' } },
    });
    assert.equal(badTemp.status, 400);

    const colorOverlap = await userA.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userA.csrf,
      body: {
        occasion: 'daily',
        additionalPreferences: { preferredColors: ['black'], avoidColors: ['black'] },
      },
    });
    assert.equal(colorOverlap.status, 400);

    const garmentOverlap = await userA.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userA.csrf,
      body: {
        occasion: 'daily',
        additionalPreferences: { includedGarmentIds: [dressA.id], excludedGarmentIds: [dressA.id] },
      },
    });
    assert.equal(garmentOverlap.status, 400);

    const badParamId = await userA.client.request('GET', '/api/v1/outfits/abc');
    assert.equal(badParamId.status, 400);
  });

  it('transacciones: revalida prendas en M6 ante cambio concurrente (rollback total) y marca solicitud failed ante error inesperado', async () => {
    const { client, csrf, user } = await registerAndAuthenticate(baseUrl, {
      name: 'Lucía',
      lastName: 'Transacciones',
      email: 'lucia.tx@clawset.test',
      password: 'Clave segura etapa 7!',
    });

    const dress = await createTestGarment(client, csrf, samplePng, {
      name: 'Vestido concurrente',
      categoryId: categoriesByCode.get('dresses_jumpsuits'),
      mainColor: 'blue',
    });
    const shoe = await createTestGarment(client, csrf, samplePng, {
      name: 'Zapato concurrente',
      categoryId: categoriesByCode.get('footwear'),
      mainColor: 'white',
    });

    // Escenario A: la prenda cambia a unavailable justo antes de persistir en M6
    const realOutfitsRepo = createOutfitsRepository(testPool);
    const racingOutfitsRepo = {
      ...realOutfitsRepo,
      async createGeneratedOutfitsForRequest(args) {
        // Simula carrera concurrente entre lectura de M3 y transacción de M6
        await testPool.query(`UPDATE prendas SET estado = 'unavailable' WHERE id = $1`, [shoe.id]);
        return realOutfitsRepo.createGeneratedOutfitsForRequest(args);
      },
    };

    const storageService = createStorageService({ envConfig: testEnv });
    const raceApp = createApp({
      pool: testPool,
      envConfig: testEnv,
      storageService,
      outfitsRepository: racingOutfitsRepo,
    });
    const raceStarted = await startServer(raceApp);
    try {
      const raceClient = new HttpSessionClient(raceStarted.baseUrl);
      const c0 = await raceClient.getCsrfToken();
      await raceClient.request('POST', '/api/v1/auth/login', {
        csrfToken: c0,
        body: { email: 'lucia.tx@clawset.test', password: 'Clave segura etapa 7!' },
      });
      const c1 = await raceClient.getCsrfToken();

      const res = await raceClient.request('POST', '/api/v1/stylist/requests', {
        csrfToken: c1,
        body: { occasion: 'dates' },
      });
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'GARMENT_UNAVAILABLE');

      // Confirmar 0 outfits parciales y solicitud en estado failed
      const outfitsCount = await testPool.query('SELECT COUNT(*)::int AS c FROM outfits WHERE usuario_id = $1', [user.id]);
      assert.equal(outfitsCount.rows[0].c, 0);

      const reqs = await testPool.query(
        'SELECT estado FROM solicitudes_outfit WHERE usuario_id = $1 ORDER BY id DESC LIMIT 1',
        [user.id]
      );
      assert.equal(reqs.rows[0].estado, 'failed');
    } finally {
      await new Promise((resolve) => raceStarted.server.close(resolve));
    }

    // Rehabilitar zapato para Escenario B: error inesperado en M5 -> 500 STYLIST_GENERATION_FAILED + solicitud failed
    await testPool.query(`UPDATE prendas SET estado = 'available' WHERE id = $1`, [shoe.id]);
    assert.ok(dress.id);

    const brokenIntelligence = {
      generateRuleBasedOutfits() {
        throw new Error('SENSITIVE_INTERNAL_SQL_ERROR_SHOULD_NOT_LEAK');
      },
    };
    const errApp = createApp({
      pool: testPool,
      envConfig: testEnv,
      storageService,
      intelligenceService: brokenIntelligence,
    });
    const errStarted = await startServer(errApp);
    try {
      const errClient = new HttpSessionClient(errStarted.baseUrl);
      const c0 = await errClient.getCsrfToken();
      await errClient.request('POST', '/api/v1/auth/login', {
        csrfToken: c0,
        body: { email: 'lucia.tx@clawset.test', password: 'Clave segura etapa 7!' },
      });
      const c1 = await errClient.getCsrfToken();

      const res = await errClient.request('POST', '/api/v1/stylist/requests', {
        csrfToken: c1,
        body: { occasion: 'daily' },
      });
      assert.equal(res.status, 500);
      assert.equal(res.body.error.code, 'STYLIST_GENERATION_FAILED');
      assert.equal(JSON.stringify(res.body).includes('SENSITIVE_INTERNAL'), false);

      const lastReq = await testPool.query(
        'SELECT estado FROM solicitudes_outfit WHERE usuario_id = $1 ORDER BY id DESC LIMIT 1',
        [user.id]
      );
      assert.equal(lastReq.rows[0].estado, 'failed');
    } finally {
      await new Promise((resolve) => errStarted.server.close(resolve));
    }
  });

  it('Etapa 8B.3: ordena por compatibilityScore DESC, propaga pattern/material sin fugar trazas y persiste NULL real cuando el score no está disponible', async () => {
    const { client, csrf, user } = await registerAndAuthenticate(baseUrl, {
      name: 'Camila',
      lastName: 'Difusa',
      email: 'camila.fuzzy@clawset.test',
      password: 'Clave segura etapa 8b3!',
    });

    const formalShirt = await createTestGarment(client, csrf, samplePng, {
      name: 'Camisa blanca de algodón',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'white',
      associatedStyles: ['elegant'],
      pattern: 'solid',
      material: 'cotton',
      seasons: ['all_season'],
    });
    const sportyTop = await createTestGarment(client, csrf, samplePng, {
      name: 'Polo deportivo estampado',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'orange',
      associatedStyles: ['sporty'],
      pattern: 'graphic',
      material: 'polyester',
      seasons: ['summer'],
    });
    const formalPants = await createTestGarment(client, csrf, samplePng, {
      name: 'Pantalón negro sastre',
      categoryId: categoriesByCode.get('pants_jeans'),
      mainColor: 'black',
      associatedStyles: ['elegant'],
      pattern: 'solid',
      material: 'wool',
      seasons: ['all_season'],
    });
    const formalShoes = await createTestGarment(client, csrf, samplePng, {
      name: 'Mocasines negros',
      categoryId: categoriesByCode.get('footwear'),
      mainColor: 'black',
      associatedStyles: ['classic'],
      pattern: 'solid',
      material: 'leather',
      seasons: ['all_season'],
    });

    const genRes = await client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: csrf,
      body: {
        occasion: 'formal_events',
        weather: { condition: 'mild', temperature: 20 },
        additionalPreferences: {
          includedGarmentIds: [formalPants.id],
        },
      },
    });
    assert.equal(genRes.status, 201);
    assert.ok(genRes.body.data.outfits.length >= 2);

    const scores = genRes.body.data.outfits.map((o) => o.compatibilityScore);
    for (let i = 1; i < scores.length; i += 1) {
      assert.ok(scores[i - 1] >= scores[i], `Se esperaba orden descendente: ${scores[i - 1]} >= ${scores[i]}`);
    }

    // El outfit formal (camisa blanca + pantalón negro + mocasines negros) debe superar al sporty
    const topOutfitIds = genRes.body.data.outfits[0].elements.map((e) => e.garment.id);
    assert.ok(topOutfitIds.includes(formalShirt.id));
    assert.ok(topOutfitIds.includes(formalPants.id));
    assert.ok(topOutfitIds.includes(formalShoes.id));
    assert.ok(!topOutfitIds.includes(sportyTop.id));

    // Confirmar que GET /stylist/requests/:id conserva el orden DESC y no expone trazas internas
    const getReq = await client.request('GET', `/api/v1/stylist/requests/${genRes.body.data.request.id}`);
    assert.equal(getReq.status, 200);
    assert.deepEqual(
      getReq.body.data.outfits.map((o) => o.id),
      genRes.body.data.outfits.map((o) => o.id)
    );
    const serialized = JSON.stringify(getReq.body);
    assert.equal(serialized.includes('activatedRules'), false);
    assert.equal(serialized.includes('normalizedWeights'), false);
    assert.equal(serialized.includes('dimensionSeparation'), false);
    assert.equal(serialized.includes('centroid'), false);

    // Escenario de score no disponible (null) -> debe persistir SQL NULL y jamás 0
    const nullScoreIntelligence = {
      generateOutfits() {
        return {
          ok: true,
          outfits: [
            {
              name: 'Propuesta sin datos suficientes',
              explanation: 'No hay suficientes atributos estructurados en las prendas o en el contexto para calcular la compatibilidad.',
              compatibilityScore: null,
              elements: [
                { garmentId: formalShirt.id, role: 'upper_body', position: 1 },
                { garmentId: formalPants.id, role: 'lower_body', position: 2 },
                { garmentId: formalShoes.id, role: 'footwear', position: 3 },
              ],
            },
          ],
          profileStatus: 'pending',
          profileIncompleteNotice: true,
        };
      },
    };
    const storageService = createStorageService({ envConfig: testEnv });
    const nullApp = createApp({
      pool: testPool,
      envConfig: testEnv,
      storageService,
      intelligenceService: nullScoreIntelligence,
    });
    const nullStarted = await startServer(nullApp);
    try {
      const nullClient = new HttpSessionClient(nullStarted.baseUrl);
      const c0 = await nullClient.getCsrfToken();
      await nullClient.request('POST', '/api/v1/auth/login', {
        csrfToken: c0,
        body: { email: 'camila.fuzzy@clawset.test', password: 'Clave segura etapa 8b3!' },
      });
      const c1 = await nullClient.getCsrfToken();

      const nullRes = await nullClient.request('POST', '/api/v1/stylist/requests', {
        csrfToken: c1,
        body: { occasion: 'daily' },
      });
      assert.equal(nullRes.status, 201);
      const nullOutfitId = nullRes.body.data.outfits[0].id;
      assert.equal(nullRes.body.data.outfits[0].compatibilityScore, null);
      assert.ok(nullRes.body.data.outfits[0].explanation.includes('No hay suficientes atributos'));

      const dbNullRow = await testPool.query(
        'SELECT puntuacion_compatibilidad, explicacion FROM outfits WHERE id = $1 AND usuario_id = $2',
        [nullOutfitId, user.id]
      );
      assert.equal(dbNullRow.rows[0].puntuacion_compatibilidad, null);
      assert.ok(dbNullRow.rows[0].explicacion.includes('No hay suficientes atributos'));

      const detailRes = await nullClient.request('GET', `/api/v1/outfits/${nullOutfitId}`);
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.body.data.compatibilityScore, null);
      assert.notEqual(detailRes.body.data.compatibilityScore, 0);
    } finally {
      await new Promise((resolve) => nullStarted.server.close(resolve));
    }
  });
});
