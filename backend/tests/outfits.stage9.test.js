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
const TEST_DB_NAME = 'clawset_test_outfits_e9';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const { createStorageService } = require('../src/shared/storage/storage.service');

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
      name: attrs.name,
      categoryId: String(attrs.categoryId),
      mainColor: attrs.mainColor || 'black',
      secondaryColors: attrs.secondaryColors || [],
      seasons: attrs.seasons || ['all_season'],
      associatedStyles: attrs.associatedStyles || ['minimalist'],
    },
  });
  assert.equal(created.status, 201);
  return created.body.data;
}

describe('Etapa 9 — Historial, Favoritos, Edición Versionada, Valoraciones y Preferencias Inferidas (base aislada)', () => {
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

    tempStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clawset-outfits-e9-'));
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
      create: { width: 64, height: 64, channels: 3, background: { r: 150, g: 120, b: 190 } },
    })
      .png()
      .toBuffer();

    const catRes = await testPool.query('SELECT id, codigo FROM categorias_prenda WHERE activa = TRUE');
    categoriesByCode = new Map(catRes.rows.map((r) => [r.codigo, String(r.id)]));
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
    if (adminUrl) {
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
    }
  });

  it('seguridad: rechaza anónimos (401), mutaciones sin CSRF (403), cuenta desactivada (401) y accesos cruzados (404)', async () => {
    const anon = new HttpSessionClient(baseUrl);
    assert.equal((await anon.request('GET', '/api/v1/outfits')).status, 401);
    assert.equal((await anon.request('GET', '/api/v1/rating-reasons')).status, 401);
    assert.equal((await anon.request('GET', '/api/v1/outfits/1/ratings')).status, 401);

    const anonCsrf = await anon.getCsrfToken();
    assert.equal(
      (await anon.request('PATCH', '/api/v1/outfits/1/favorite', { csrfToken: anonCsrf, body: { isFavorite: true } })).status,
      401
    );
    assert.equal(
      (await anon.request('PATCH', '/api/v1/outfits/1/elements', { csrfToken: anonCsrf, body: { operations: [] } })).status,
      401
    );
    assert.equal(
      (await anon.request('PUT', '/api/v1/outfits/1/ratings', { csrfToken: anonCsrf, body: { score: 4, liked: true } })).status,
      401
    );

    const userA = await registerAndAuthenticate(baseUrl, {
      name: 'Valeria',
      lastName: 'Propietaria',
      email: 'valeria.e9@clawset.test',
      password: 'Clave segura etapa 9!',
    });
    const userB = await registerAndAuthenticate(baseUrl, {
      name: 'Marta',
      lastName: 'Ajena',
      email: 'marta.e9@clawset.test',
      password: 'Clave segura etapa 9!',
    });

    const topA = await createTestGarment(userA.client, userA.csrf, samplePng, {
      name: 'Blusa Valeria',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'white',
    });
    const pantsA = await createTestGarment(userA.client, userA.csrf, samplePng, {
      name: 'Pantalón Valeria',
      categoryId: categoriesByCode.get('pants_jeans'),
      mainColor: 'black',
    });
    const shoesA = await createTestGarment(userA.client, userA.csrf, samplePng, {
      name: 'Zapatos Valeria',
      categoryId: categoriesByCode.get('footwear'),
      mainColor: 'beige',
    });
    assert.ok(topA.id && pantsA.id && shoesA.id);

    const reqA = await userA.client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: userA.csrf,
      body: { occasion: 'work_study' },
    });
    assert.equal(reqA.status, 201);
    const outfitIdA = reqA.body.data.outfits[0].id;

    // Sin CSRF en mutaciones -> 403 CSRF_TOKEN_INVALID
    const noCsrfFav = await userA.client.request('PATCH', `/api/v1/outfits/${outfitIdA}/favorite`, {
      body: { isFavorite: true },
    });
    assert.equal(noCsrfFav.status, 403);
    assert.equal(noCsrfFav.body.error.code, 'CSRF_TOKEN_INVALID');

    const noCsrfEdit = await userA.client.request('PATCH', `/api/v1/outfits/${outfitIdA}/elements`, {
      body: { operations: [] },
    });
    assert.equal(noCsrfEdit.status, 403);
    assert.equal(noCsrfEdit.body.error.code, 'CSRF_TOKEN_INVALID');

    const noCsrfRate = await userA.client.request('PUT', `/api/v1/outfits/${outfitIdA}/ratings`, {
      body: { score: 5, liked: true },
    });
    assert.equal(noCsrfRate.status, 403);
    assert.equal(noCsrfRate.body.error.code, 'CSRF_TOKEN_INVALID');

    // Aislamiento estricto: userB recibe 404 en todos los endpoints sobre outfit de userA
    assert.equal((await userB.client.request('GET', `/api/v1/outfits/${outfitIdA}`)).status, 404);
    assert.equal((await userB.client.request('GET', `/api/v1/outfits/${outfitIdA}/ratings`)).status, 404);
    assert.equal(
      (
        await userB.client.request('PATCH', `/api/v1/outfits/${outfitIdA}/favorite`, {
          csrfToken: userB.csrf,
          body: { isFavorite: true },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await userB.client.request('PATCH', `/api/v1/outfits/${outfitIdA}/elements`, {
          csrfToken: userB.csrf,
          body: { operations: [{ action: 'remove', elementId: '1' }] },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await userB.client.request('PUT', `/api/v1/outfits/${outfitIdA}/ratings`, {
          csrfToken: userB.csrf,
          body: { score: 5, liked: true },
        })
      ).status,
      404
    );

    const listB = await userB.client.request('GET', '/api/v1/outfits');
    assert.equal(listB.status, 200);
    assert.equal(listB.body.data.length, 0);

    // Cuenta desactivada pierde acceso inmediatamente (401)
    const delB = await userB.client.request('DELETE', '/api/v1/users/me', {
      csrfToken: userB.csrf,
      body: { currentPassword: 'Clave segura etapa 9!' },
    });
    assert.equal(delB.status, 204);
    assert.equal((await userB.client.request('GET', '/api/v1/outfits')).status, 401);
  });

  it('versionado completo (V1->V2->V3 y editar V1->V4), operaciones, validaciones, favoritos, historial y concurrencia real', async () => {
    const { client, csrf, user } = await registerAndAuthenticate(baseUrl, {
      name: 'Sofía',
      lastName: 'Versionado',
      email: 'sofia.versionado@clawset.test',
      password: 'Clave segura etapa 9!',
    });

    const other = await registerAndAuthenticate(baseUrl, {
      name: 'Ajena',
      lastName: 'Prenda',
      email: 'ajena.prenda@clawset.test',
      password: 'Clave segura etapa 9!',
    });
    const foreignGarment = await createTestGarment(other.client, other.csrf, samplePng, {
      name: 'Prenda ajena',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'red',
    });

    const top1 = await createTestGarment(client, csrf, samplePng, {
      name: 'Blusa blanca',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'white',
      associatedStyles: ['minimalist'],
    });
    const top2 = await createTestGarment(client, csrf, samplePng, {
      name: 'Polo beige',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'beige',
      associatedStyles: ['casual'],
    });
    const top3 = await createTestGarment(client, csrf, samplePng, {
      name: 'Camisa azul',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'blue',
      associatedStyles: ['classic'],
    });
    const pants1 = await createTestGarment(client, csrf, samplePng, {
      name: 'Pantalón negro',
      categoryId: categoriesByCode.get('pants_jeans'),
      mainColor: 'black',
      associatedStyles: ['minimalist'],
    });
    const shoes1 = await createTestGarment(client, csrf, samplePng, {
      name: 'Mocasines marrones',
      categoryId: categoriesByCode.get('footwear'),
      mainColor: 'brown',
      associatedStyles: ['classic'],
    });
    const jacket1 = await createTestGarment(client, csrf, samplePng, {
      name: 'Blazer gris',
      categoryId: categoriesByCode.get('jackets_coats'),
      mainColor: 'gray',
      associatedStyles: ['classic'],
    });
    const acc1 = await createTestGarment(client, csrf, samplePng, {
      name: 'Bolso negro',
      categoryId: categoriesByCode.get('accessories'),
      mainColor: 'black',
      associatedStyles: ['minimalist'],
    });

    // Generar V1 para ocasión work_study fijando exactamente top1 + pants1 + shoes1
    const genRes = await client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: csrf,
      body: {
        occasion: 'work_study',
        weather: { condition: 'mild', temperature: 20 },
        additionalPreferences: {
          includedGarmentIds: [top1.id, pants1.id, shoes1.id],
          excludedGarmentIds: [top2.id, top3.id, jacket1.id, acc1.id],
        },
      },
    });
    assert.equal(genRes.status, 201);
    const requestId = genRes.body.data.request.id;
    const v1 = genRes.body.data.outfits[0];
    assert.equal(v1.versionNumber, 1);
    assert.equal(v1.rootOutfitId, v1.id);
    assert.equal(v1.parentOutfitId, null);
    assert.equal(v1.isCurrentVersion, true);
    assert.equal(v1.isFavorite, false);
    assert.ok(typeof v1.compatibilityScore === 'number');
    assert.ok(typeof v1.explanation === 'string' && v1.explanation.length > 0);

    // Marcar V1 como favorita
    const favV1 = await client.request('PATCH', `/api/v1/outfits/${v1.id}/favorite`, {
      csrfToken: csrf,
      body: { isFavorite: true },
    });
    assert.equal(favV1.status, 200);
    assert.deepEqual(favV1.body.data, { id: v1.id, isFavorite: true });

    // Editar V1 -> V2 (replace top1 por top2 + cambio de nombre)
    const v1TopEl = v1.elements.find((e) => e.role === 'upper_body');
    const v1PantsEl = v1.elements.find((e) => e.role === 'lower_body');
    const v1ShoesEl = v1.elements.find((e) => e.role === 'footwear');

    const editV2 = await client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: csrf,
      body: {
        name: 'Outfit oficina versión 2',
        operations: [
          { action: 'replace', elementId: v1TopEl.id, newGarmentId: top2.id },
        ],
      },
    });
    assert.equal(editV2.status, 201);
    const v2 = editV2.body.data;
    assert.equal(v2.versionNumber, 2);
    assert.equal(v2.rootOutfitId, v1.id);
    assert.equal(v2.parentOutfitId, v1.id);
    assert.equal(v2.isCurrentVersion, true);
    assert.equal(v2.isFavorite, true, 'V2 debe heredar es_favorito de V1');
    assert.equal(v2.compatibilityScore, null);
    assert.equal(v2.explanation, null);
    assert.equal(v2.occasion, 'work_study');
    assert.equal(v2.name, 'Outfit oficina versión 2');

    // Editar V2 -> V3 (add jacket1 + add acc1 + reorder)
    const v2ElByRole = new Map(v2.elements.map((e) => [e.role, e]));
    const editV3 = await client.request('PATCH', `/api/v1/outfits/${v2.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [
          { action: 'add', garmentId: jacket1.id },
          { action: 'add', garmentId: acc1.id },
          {
            action: 'reorder',
            elementOrder: [
              { ref: `added:${jacket1.id}`, position: 1 },
              { ref: v2ElByRole.get('upper_body').id, position: 2 },
              { ref: v2ElByRole.get('lower_body').id, position: 3 },
              { ref: v2ElByRole.get('footwear').id, position: 4 },
              { ref: `added:${acc1.id}`, position: 5 },
            ],
          },
        ],
      },
    });
    assert.equal(editV3.status, 201);
    const v3 = editV3.body.data;
    assert.equal(v3.versionNumber, 3);
    assert.equal(v3.rootOutfitId, v1.id);
    assert.equal(v3.parentOutfitId, v2.id);
    assert.equal(v3.elements.length, 5);
    assert.equal(v3.elements[0].role, 'outerwear', 'El rol debe derivarse de categorias_prenda.rol_outfit');
    assert.equal(v3.elements[0].position, 1);
    assert.equal(v3.elements[4].role, 'accessory');
    assert.equal(v3.elements[4].position, 5);

    // Editar versión HISTÓRICA V1 existiendo V1, V2 y V3 -> debe crear V4 con padre=V1 y raíz=V1
    const editV4FromV1 = await client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: csrf,
      body: {
        name: 'Rama desde V1 hacia V4',
        operations: [
          { action: 'replace', elementId: v1TopEl.id, newGarmentId: top3.id },
        ],
      },
    });
    assert.equal(editV4FromV1.status, 201);
    const v4 = editV4FromV1.body.data;
    assert.equal(v4.versionNumber, 4);
    assert.equal(v4.rootOutfitId, v1.id);
    assert.equal(v4.parentOutfitId, v1.id);
    assert.equal(v4.isCurrentVersion, true);
    assert.equal(v4.isFavorite, true);

    // Confirmar inmutabilidad total de V1 (conserva score/explanation originales, elementos originales y solo cambia isCurrentVersion a false)
    const v1Reloaded = await client.request('GET', `/api/v1/outfits/${v1.id}`);
    assert.equal(v1Reloaded.status, 200);
    assert.equal(v1Reloaded.body.data.isCurrentVersion, false);
    assert.equal(v1Reloaded.body.data.compatibilityScore, v1.compatibilityScore);
    assert.equal(v1Reloaded.body.data.explanation, v1.explanation);
    assert.deepEqual(
      v1Reloaded.body.data.elements.map((e) => e.garment.id),
      v1.elements.map((e) => e.garment.id)
    );

    // Confirmar que GET /api/v1/stylist/requests/:id devuelve ÚNICAMENTE las versiones 1
    const reqReloaded = await client.request('GET', `/api/v1/stylist/requests/${requestId}`);
    assert.equal(reqReloaded.status, 200);
    assert.equal(reqReloaded.body.data.outfits.length, 1);
    assert.equal(reqReloaded.body.data.outfits[0].id, v1.id);
    assert.equal(reqReloaded.body.data.outfits[0].versionNumber, 1);

    // Probar remove sobre V3 (quitar outerwear -> V5) y normalización automática de posiciones sin reorder
    const v3JacketEl = v3.elements.find((e) => e.role === 'outerwear');
    const editV5 = await client.request('PATCH', `/api/v1/outfits/${v3.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [{ action: 'remove', elementId: v3JacketEl.id }],
      },
    });
    assert.equal(editV5.status, 201);
    const v5 = editV5.body.data;
    assert.equal(v5.versionNumber, 5);
    assert.deepEqual(
      v5.elements.map((e) => e.position),
      [1, 2, 3, 4]
    );

    // Historial y filtros: default currentVersionOnly=false devuelve las 5 versiones con versionsCount=5
    const listAll = await client.request('GET', '/api/v1/outfits');
    assert.equal(listAll.status, 200);
    assert.equal(listAll.body.pagination.total, 5);
    assert.ok(listAll.body.data.every((o) => o.versionsCount === 5));

    // currentVersionOnly=true devuelve exactamente 1 (V5)
    const listCurrent = await client.request('GET', '/api/v1/outfits?currentVersionOnly=true&occasion=work_study');
    assert.equal(listCurrent.status, 200);
    assert.equal(listCurrent.body.pagination.total, 1);
    assert.equal(listCurrent.body.data[0].id, v5.id);

    // Quitar favorito a V5 NO elimina del historial y NO desmarca V1 histórica
    const unfavV5 = await client.request('PATCH', `/api/v1/outfits/${v5.id}/favorite`, {
      csrfToken: csrf,
      body: { isFavorite: false },
    });
    assert.equal(unfavV5.status, 200);
    assert.equal(unfavV5.body.data.isFavorite, false);

    const favCurrent = await client.request('GET', '/api/v1/outfits?favorite=true&currentVersionOnly=true');
    assert.equal(favCurrent.body.pagination.total, 0);

    const favAll = await client.request('GET', '/api/v1/outfits?favorite=true');
    assert.equal(favAll.body.pagination.total, 4, 'V1..V4 históricas conservan su estado de favorito');

    // rootOutfitId lista la cadena completa ordenada por numero_version DESC
    const chainRes = await client.request('GET', `/api/v1/outfits?rootOutfitId=${v1.id}&page=1&limit=2`);
    assert.equal(chainRes.status, 200);
    assert.equal(chainRes.body.pagination.total, 5);
    assert.equal(chainRes.body.pagination.totalPages, 3);
    assert.deepEqual(
      chainRes.body.data.map((o) => o.versionNumber),
      [5, 4]
    );

    // Validaciones negativas de PATCH /elements
    // 1. Operaciones vacías -> 422 VALIDATION_ERROR
    const emptyOps = await client.request('PATCH', `/api/v1/outfits/${v5.id}/elements`, {
      csrfToken: csrf,
      body: { operations: [] },
    });
    assert.equal(emptyOps.status, 422);
    assert.equal(emptyOps.body.error.code, 'VALIDATION_ERROR');

    // 2. Contradicción sobre mismo elementId -> 422 VALIDATION_ERROR
    const contradictOps = await client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [
          { action: 'replace', elementId: v1TopEl.id, newGarmentId: top2.id },
          { action: 'remove', elementId: v1TopEl.id },
        ],
      },
    });
    assert.equal(contradictOps.status, 422);
    assert.equal(contradictOps.body.error.code, 'VALIDATION_ERROR');

    // 3. elementId de otra versión -> 422 VALIDATION_ERROR
    const wrongElem = await client.request('PATCH', `/api/v1/outfits/${v5.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [{ action: 'remove', elementId: v1TopEl.id }],
      },
    });
    assert.equal(wrongElem.status, 422);

    // 4. Duplicar prenda ya presente -> 422 VALIDATION_ERROR
    const dupGarment = await client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [{ action: 'add', garmentId: pants1.id }],
      },
    });
    assert.equal(dupGarment.status, 422);

    // 5. Intentar forzar role desde cliente -> 400 VALIDATION_ERROR (Zod strict)
    const forcedRole = await client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [{ action: 'add', garmentId: jacket1.id, role: 'footwear' }],
      },
    });
    assert.equal(forcedRole.status, 400);

    // 6. Prenda ajena -> 404 RESOURCE_NOT_FOUND
    const foreignReplace = await client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [{ action: 'replace', elementId: v1TopEl.id, newGarmentId: foreignGarment.id }],
      },
    });
    assert.equal(foreignReplace.status, 404);

    // 7. Estructura resultante inválida (quitar calzado) -> 422 INVALID_OUTFIT_STRUCTURE
    const badStruct = await client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [{ action: 'remove', elementId: v1ShoesEl.id }],
      },
    });
    assert.equal(badStruct.status, 422);
    assert.equal(badStruct.body.error.code, 'INVALID_OUTFIT_STRUCTURE');

    // 8. Decisión 1.2: prenda heredada marcada unavailable/eliminada que NO se reemplaza -> 422 GARMENT_UNAVAILABLE
    await client.request('PATCH', `/api/v1/garments/${pants1.id}/status`, {
      csrfToken: csrf,
      body: { status: 'unavailable' },
    });
    const retiredInherited = await client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [{ action: 'replace', elementId: v1TopEl.id, newGarmentId: top2.id }],
      },
    });
    assert.equal(retiredInherited.status, 422);
    assert.equal(retiredInherited.body.error.code, 'GARMENT_UNAVAILABLE');

    // Re-habilitar pants1 para probar concurrencia real de ediciones sobre la misma cadena
    await client.request('PATCH', `/api/v1/garments/${pants1.id}/status`, {
      csrfToken: csrf,
      body: { status: 'available' },
    });
    assert.ok(v1PantsEl.id);

    // Concurrencia real: dos PATCH /elements simultáneos sobre la misma cadena
    const [concA, concB] = await Promise.all([
      client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
        csrfToken: csrf,
        body: {
          name: 'Edición concurrente A',
          operations: [{ action: 'replace', elementId: v1TopEl.id, newGarmentId: top2.id }],
        },
      }),
      client.request('PATCH', `/api/v1/outfits/${v1.id}/elements`, {
        csrfToken: csrf,
        body: {
          name: 'Edición concurrente B',
          operations: [{ action: 'replace', elementId: v1TopEl.id, newGarmentId: top3.id }],
        },
      }),
    ]);

    assert.equal(concA.status, 201);
    assert.equal(concB.status, 201);
    const concurrentVersions = [concA.body.data.versionNumber, concB.body.data.versionNumber].sort((a, b) => a - b);
    assert.deepEqual(concurrentVersions, [6, 7]);

    const currentInDb = await testPool.query(
      `SELECT COUNT(*)::int AS c FROM outfits WHERE outfit_raiz_id = $1 AND usuario_id = $2 AND es_version_vigente = TRUE`,
      [v1.id, user.id]
    );
    assert.equal(currentInDb.rows[0].c, 1, 'Debe existir exactamente una versión vigente tras ediciones concurrentes');
  });

  it('valoraciones, catálogo de 7 motivos, preferencias inferidas idempotentes, aislamiento de declaradas y concurrencia', async () => {
    const { client, csrf, user } = await registerAndAuthenticate(baseUrl, {
      name: 'Elena',
      lastName: 'Feedback',
      email: 'elena.feedback@clawset.test',
      password: 'Clave segura etapa 9!',
    });

    // Establecer preferencias declaradas iniciales para comprobar que NUNCA se sobrescriben
    const setProfile = await client.request('PUT', '/api/v1/profile', {
      csrfToken: csrf,
      body: {
        mainStyle: 'minimalist',
        secondaryStyles: ['classic'],
        declaredPreferences: {
          preferredColors: ['white', 'black'],
          avoidedColors: ['orange'],
        },
      },
    });
    assert.equal(setProfile.status, 200);
    const initialDeclared = setProfile.body.data.declaredPreferences;

    // 1. Catálogo de 7 motivos activos en orden estable
    const reasonsRes = await client.request('GET', '/api/v1/rating-reasons');
    assert.equal(reasonsRes.status, 200);
    assert.equal(reasonsRes.body.data.length, 7);
    const reasonByCode = new Map(reasonsRes.body.data.map((r) => [r.code, r]));
    assert.ok(reasonByCode.has('like_combination'));
    assert.ok(reasonByCode.has('dislike_item'));
    assert.ok(reasonByCode.has('unsuitable_weather'));
    assert.ok(reasonByCode.has('dislike_colors'));

    // Crear prendas y generar 2 outfits distintos
    const topWhite = await createTestGarment(client, csrf, samplePng, {
      name: 'Blusa blanca',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'white',
      associatedStyles: ['minimalist'],
    });
    const topRed = await createTestGarment(client, csrf, samplePng, {
      name: 'Polo rojo',
      categoryId: categoriesByCode.get('tops_blouses'),
      mainColor: 'red',
      associatedStyles: ['edgy'],
    });
    const pantsBlack = await createTestGarment(client, csrf, samplePng, {
      name: 'Pantalón negro',
      categoryId: categoriesByCode.get('pants_jeans'),
      mainColor: 'black',
      associatedStyles: ['classic'],
    });
    const shoesBeige = await createTestGarment(client, csrf, samplePng, {
      name: 'Mocasines beige',
      categoryId: categoriesByCode.get('footwear'),
      mainColor: 'beige',
      associatedStyles: ['classic'],
    });

    const gen = await client.request('POST', '/api/v1/stylist/requests', {
      csrfToken: csrf,
      body: { occasion: 'daily' },
    });
    assert.equal(gen.status, 201);
    assert.ok(gen.body.data.outfits.length >= 2);

    const outfit1 = gen.body.data.outfits.find((o) =>
      o.elements.some((e) => e.garment.id === topWhite.id)
    );
    const outfit2 = gen.body.data.outfits.find((o) =>
      o.elements.some((e) => e.garment.id === topRed.id)
    );
    assert.ok(outfit1 && outfit2);

    // Antes de valorar -> GET /ratings devuelve data: null
    const emptyRating = await client.request('GET', `/api/v1/outfits/${outfit1.id}/ratings`);
    assert.equal(emptyRating.status, 200);
    assert.equal(emptyRating.body.data, null);

    // Validaciones negativas de PUT /ratings
    // Comentario > 500 -> 400
    const longComment = await client.request('PUT', `/api/v1/outfits/${outfit1.id}/ratings`, {
      csrfToken: csrf,
      body: { score: 4, liked: true, comment: 'a'.repeat(501) },
    });
    assert.equal(longComment.status, 400);

    // Motivo duplicado -> 422
    const dupReason = await client.request('PUT', `/api/v1/outfits/${outfit1.id}/ratings`, {
      csrfToken: csrf,
      body: {
        score: 4,
        liked: true,
        reasons: [
          { reasonId: reasonByCode.get('like_combination').id },
          { reasonId: reasonByCode.get('like_combination').id },
        ],
      },
    });
    assert.equal(dupReason.status, 422);

    // Motivo inexistente -> 422
    const fakeReason = await client.request('PUT', `/api/v1/outfits/${outfit1.id}/ratings`, {
      csrfToken: csrf,
      body: {
        score: 4,
        liked: true,
        reasons: [{ reasonId: '999999' }],
      },
    });
    assert.equal(fakeReason.status, 422);

    // outfitElementId en motivo distinto de dislike_item -> 422 (Decisión 1.3)
    const wrongReasonElem = await client.request('PUT', `/api/v1/outfits/${outfit1.id}/ratings`, {
      csrfToken: csrf,
      body: {
        score: 4,
        liked: true,
        reasons: [
          {
            reasonId: reasonByCode.get('like_combination').id,
            outfitElementId: outfit1.elements[0].id,
          },
        ],
      },
    });
    assert.equal(wrongReasonElem.status, 422);

    // outfitElementId perteneciente a otro outfit/versión -> 422
    const otherVersionElem = await client.request('PUT', `/api/v1/outfits/${outfit1.id}/ratings`, {
      csrfToken: csrf,
      body: {
        score: 2,
        liked: false,
        reasons: [
          {
            reasonId: reasonByCode.get('dislike_item').id,
            outfitElementId: outfit2.elements[0].id,
          },
        ],
      },
    });
    assert.equal(otherVersionElem.status, 422);

    // Valoración válida con score y liked independientes (ej. score=5, liked=false aceptado)
    // y dislike_item focalizado solo en topRed de outfit2
    const redElem = outfit2.elements.find((e) => e.garment.id === topRed.id);
    const rateOutfit2 = await client.request('PUT', `/api/v1/outfits/${outfit2.id}/ratings`, {
      csrfToken: csrf,
      body: {
        score: 5,
        liked: false,
        comment: '  El polo rojo no me convenció hoy  ',
        reasons: [
          { reasonId: reasonByCode.get('dislike_item').id, outfitElementId: redElem.id },
          { reasonId: reasonByCode.get('unsuitable_weather').id },
        ],
      },
    });
    assert.equal(rateOutfit2.status, 200);
    assert.equal(rateOutfit2.body.data.score, 5);
    assert.equal(rateOutfit2.body.data.liked, false);
    assert.equal(rateOutfit2.body.data.comment, 'El polo rojo no me convenció hoy');
    assert.equal(rateOutfit2.body.data.reasons.length, 2);

    // Verificar preferencias inferidas: solo red/edgy penalizados suavemente; black/beige/classic intactos
    const profAfter1 = await client.request('GET', '/api/v1/profile');
    assert.equal(profAfter1.status, 200);
    const inf1 = profAfter1.body.data.inferredPreferences;
    assert.equal(inf1.updatedFromRatingsCount, 1);
    assert.deepEqual(Object.keys(inf1.colorAffinities), ['red']);
    assert.deepEqual(Object.keys(inf1.styleAffinities), ['edgy']);
    assert.ok(inf1.colorAffinities.red < 0.5 && inf1.colorAffinities.red >= 0.4);
    assert.deepEqual(profAfter1.body.data.declaredPreferences, initialDeclared);
    assert.equal(profAfter1.body.data.mainStyle, 'minimalist');

    // IDEMPOTENCIA: repetir exactamente el mismo PUT produce resultado 100 % idéntico
    const repeatPut = await client.request('PUT', `/api/v1/outfits/${outfit2.id}/ratings`, {
      csrfToken: csrf,
      body: {
        score: 5,
        liked: false,
        comment: 'El polo rojo no me convenció hoy',
        reasons: [
          { reasonId: reasonByCode.get('unsuitable_weather').id },
          { reasonId: reasonByCode.get('dislike_item').id, outfitElementId: redElem.id },
        ],
      },
    });
    assert.equal(repeatPut.status, 200);
    const profAfterRepeat = await client.request('GET', '/api/v1/profile');
    assert.deepEqual(profAfterRepeat.body.data.inferredPreferences, inf1);

    // Crear V2 desde outfit2: V2 NO hereda valoración y editar NO altera preferencias inferidas
    const editedV2 = await client.request('PATCH', `/api/v1/outfits/${outfit2.id}/elements`, {
      csrfToken: csrf,
      body: {
        operations: [{ action: 'replace', elementId: redElem.id, newGarmentId: topWhite.id }],
      },
    });
    assert.equal(editedV2.status, 201);
    assert.equal(editedV2.body.data.currentRating, null);
    const profAfterEdit = await client.request('GET', '/api/v1/profile');
    assert.deepEqual(profAfterEdit.body.data.inferredPreferences, inf1);

    // V1 conserva su valoración histórica intacta en GET /outfits/:id
    const v1Detail = await client.request('GET', `/api/v1/outfits/${outfit2.id}`);
    assert.equal(v1Detail.status, 200);
    assert.equal(v1Detail.body.data.currentRating.score, 5);

    // MODIFICAR valoración reemplaza señal anterior (no suma vieja + nueva)
    const modPut = await client.request('PUT', `/api/v1/outfits/${outfit2.id}/ratings`, {
      csrfToken: csrf,
      body: {
        score: 4,
        liked: true,
        comment: 'Al final sí me gustó',
        reasons: [{ reasonId: reasonByCode.get('like_combination').id }],
      },
    });
    assert.equal(modPut.status, 200);
    const profAfterMod = await client.request('GET', '/api/v1/profile');
    assert.equal(profAfterMod.body.data.inferredPreferences.updatedFromRatingsCount, 1);
    assert.ok(profAfterMod.body.data.inferredPreferences.colorAffinities.red > 0.5);

    // CONCURRENCIA de valoraciones simultáneas de la misma usuaria
    const [concRate1, concRate2] = await Promise.all([
      client.request('PUT', `/api/v1/outfits/${outfit1.id}/ratings`, {
        csrfToken: csrf,
        body: {
          score: 5,
          liked: true,
          reasons: [{ reasonId: reasonByCode.get('like_combination').id }],
        },
      }),
      client.request('PUT', `/api/v1/outfits/${editedV2.body.data.id}/ratings`, {
        csrfToken: csrf,
        body: {
          score: 4,
          liked: true,
          reasons: [{ reasonId: reasonByCode.get('comfortable').id }],
        },
      }),
    ]);
    assert.equal(concRate1.status, 200);
    assert.equal(concRate2.status, 200);

    const finalProfile = await client.request('GET', '/api/v1/profile');
    assert.equal(
      finalProfile.body.data.inferredPreferences.updatedFromRatingsCount,
      3,
      'Las 3 valoraciones (incluyendo 2 concurrentes) deben quedar reflejadas sin pérdida por carrera'
    );
    assert.deepEqual(finalProfile.body.data.declaredPreferences, initialDeclared);
    assert.ok(pantsBlack.id && shoesBeige.id && user.id);
  });
});
