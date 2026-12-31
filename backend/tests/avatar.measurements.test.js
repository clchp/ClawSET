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
const TEST_DB_NAME = 'clawset_test_avatar_m7';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const { createStorageService } = require('../src/shared/storage/storage.service');
const {
  updateAvatarSchema,
  updateMeasurementsSchema,
} = require('../src/modules/avatar/avatar.schemas');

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

    const text = await res.text();
    let json = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
    }

    return { status: res.status, headers: res.headers, json, text };
  }

  async fetchCsrfToken() {
    const res = await this.request('GET', '/api/v1/auth/csrf-token');
    assert.equal(res.status, 200);
    return res.json.data.csrfToken;
  }

  async registerAndRefreshCsrf({ name, lastName, email, password = 'mi contraseña larga segura 2026' }) {
    const preCsrf = await this.fetchCsrfToken();
    const reg = await this.request('POST', '/api/v1/auth/register', {
      csrfToken: preCsrf,
      body: { name, lastName, email, password },
    });
    assert.equal(reg.status, 201);
    const csrfToken = await this.fetchCsrfToken();
    return { user: reg.json.data.user, csrfToken };
  }
}

function listenOnEphemeralPort(app) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.on('error', reject);
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function createMinimalGarment(client, csrfToken, samplePng, { categoryId, name, mainColor = 'black', style = 'casual' }) {
  const form = new FormData();
  form.append('image', new Blob([samplePng], { type: 'image/png' }), 'garment.png');
  const uploaded = await client.request('POST', '/api/v1/uploads/garments', {
    csrfToken,
    formData: form,
  });
  assert.equal(uploaded.status, 201);

  const created = await client.request('POST', '/api/v1/garments', {
    csrfToken,
    body: {
      uploadId: uploaded.json.data.uploadId,
      name,
      categoryId,
      mainColor,
      secondaryColors: [],
      seasons: ['all_season'],
      associatedStyles: [style],
    },
  });
  assert.equal(created.status, 201);
  return created.json.data;
}

describe('Etapa 11.1 — M7 Avatar y medidas corporales privadas (PostgreSQL real)', () => {
  let adminUrl;
  let testDbUrl;
  let testPool;
  let tempStorageDir;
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

    tempStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clawset-avatar-m7-'));
    const testEnv = loadEnv({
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
      rateLimitConfig: {
        authRegisterIpMax: 100,
        authLoginIpMax: 100,
        stylistUserMax: 100,
        stylistIpMax: 150,
        uploadUserMax: 100,
        uploadIpMax: 150,
      },
    });

    const started = await listenOnEphemeralPort(app);
    mainServer = started.server;
    baseUrl = started.baseUrl;

    samplePng = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 120, g: 100, b: 160 } },
    })
      .png()
      .toBuffer();

    const catsRes = await testPool.query(`SELECT id, codigo FROM categorias_prenda`);
    categoriesByCode = Object.fromEntries(catsRes.rows.map((r) => [r.codigo, String(r.id)]));
  });

  after(async () => {
    if (mainServer) {
      await closeServer(mainServer);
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

  it('1. Los seis endpoints de M7 rechazan solicitudes sin sesión con 401', async () => {
    const anon = new HttpSessionClient(baseUrl);

    const endpoints = [
      ['GET', '/api/v1/avatar'],
      ['PUT', '/api/v1/avatar', { type: 'generic' }],
      ['DELETE', '/api/v1/avatar'],
      ['GET', '/api/v1/profile/measurements'],
      ['PUT', '/api/v1/profile/measurements', { height: 165 }],
      ['DELETE', '/api/v1/profile/measurements'],
    ];

    for (const [method, route, body] of endpoints) {
      const res = await anon.request(method, route, { body });
      assert.equal(res.status, 401, `${method} ${route} debe devolver 401 sin sesión`);
      assert.equal(res.json.error.code, 'UNAUTHENTICATED');
    }
  });

  it('2. Las operaciones mutantes de M7 rechazan CSRF ausente o inválido con 403', async () => {
    const client = new HttpSessionClient(baseUrl);
    await client.registerAndRefreshCsrf({
      name: 'Camila',
      lastName: 'CSRF',
      email: 'm7.csrf@example.com',
    });

    const mutations = [
      ['PUT', '/api/v1/avatar', { type: 'generic' }],
      ['DELETE', '/api/v1/avatar', undefined],
      ['PUT', '/api/v1/profile/measurements', { height: 162 }],
      ['DELETE', '/api/v1/profile/measurements', undefined],
    ];

    for (const [method, route, body] of mutations) {
      const missingRes = await client.request(method, route, { body });
      assert.equal(missingRes.status, 403, `${method} ${route} sin CSRF debe devolver 403`);
      assert.equal(missingRes.json.error.code, 'CSRF_TOKEN_INVALID');

      const invalidRes = await client.request(method, route, {
        body,
        csrfToken: 'token-invalido-0000',
      });
      assert.equal(invalidRes.status, 403, `${method} ${route} con CSRF inválido debe devolver 403`);
      assert.equal(invalidRes.json.error.code, 'CSRF_TOKEN_INVALID');
    }
  });

  it('3. Una cuenta desactivada no puede acceder a ninguno de los seis endpoints de M7', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { user, csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Daniela',
      lastName: 'Desactivada',
      email: 'm7.deactivated@example.com',
    });

    // Guardamos avatar y medidas antes de desactivar para verificar bloqueo real
    const saveAvatar = await client.request('PUT', '/api/v1/avatar', {
      csrfToken,
      body: { type: 'custom', configuration: { skinTone: 'medium' } },
    });
    assert.equal(saveAvatar.status, 200);

    const saveMeas = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: { height: 164, otherMeasurements: { waist: 68 } },
    });
    assert.equal(saveMeas.status, 200);

    // Desactivar cuenta directamente en BD manteniendo la cookie de sesión para verificar rechazo en requireAuth
    await testPool.query(
      `UPDATE usuarios SET estado = 'deactivated', fecha_desactivacion = NOW() WHERE id = $1`,
      [user.id]
    );

    const checks = [
      ['GET', '/api/v1/avatar', undefined],
      ['PUT', '/api/v1/avatar', { type: 'generic' }],
      ['DELETE', '/api/v1/avatar', undefined],
      ['GET', '/api/v1/profile/measurements', undefined],
      ['PUT', '/api/v1/profile/measurements', { height: 170 }],
      ['DELETE', '/api/v1/profile/measurements', undefined],
    ];

    for (const [method, route, body] of checks) {
      const res = await client.request(method, route, { csrfToken, body });
      assert.equal(res.status, 401, `${method} ${route} debe bloquear cuentas desactivadas con 401`);
      assert.equal(res.json.error.code, 'UNAUTHENTICATED');
    }
  });

  it('4. Aislamiento absoluto entre dos usuarias y rechazo de userId inyectado', async () => {
    const clientA = new HttpSessionClient(baseUrl);
    const clientB = new HttpSessionClient(baseUrl);

    const userA = await clientA.registerAndRefreshCsrf({
      name: 'Elena',
      lastName: 'Uno',
      email: 'm7.iso.a@example.com',
    });
    const userB = await clientB.registerAndRefreshCsrf({
      name: 'Lucia',
      lastName: 'Dos',
      email: 'm7.iso.b@example.com',
    });

    // A configura avatar y medidas
    assert.equal(
      (
        await clientA.request('PUT', '/api/v1/avatar', {
          csrfToken: userA.csrfToken,
          body: {
            type: 'custom',
            configuration: { skinTone: 'tan', hairStyle: 'wavy', hairColor: 'dark_brown' },
          },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await clientA.request('PUT', '/api/v1/profile/measurements', {
          csrfToken: userA.csrfToken,
          body: { height: 171.5, otherMeasurements: { bust: 90, waist: 66, hips: 96 } },
        })
      ).status,
      200
    );

    // B intenta consultar con query userId de A -> recibe solo su propio estado por defecto
    const bAvatar = await clientB.request('GET', `/api/v1/avatar?userId=${userA.user.id}`);
    assert.equal(bAvatar.status, 200);
    assert.deepEqual(bAvatar.json.data, {
      type: 'generic',
      configuration: {},
      isDefault: true,
      updatedAt: null,
    });

    const bMeas = await clientB.request('GET', `/api/v1/profile/measurements?userId=${userA.user.id}`);
    assert.equal(bMeas.status, 200);
    assert.deepEqual(bMeas.json.data, {
      height: null,
      otherMeasurements: {},
      updatedAt: null,
    });

    // B intenta inyectar userId de A en PUT -> rechazado por Zod .strict() con 400
    const spoofAvatar = await clientB.request('PUT', '/api/v1/avatar', {
      csrfToken: userB.csrfToken,
      body: { userId: userA.user.id, type: 'generic' },
    });
    assert.equal(spoofAvatar.status, 400);
    assert.equal(spoofAvatar.json.error.code, 'VALIDATION_ERROR');

    const spoofMeas = await clientB.request('PUT', '/api/v1/profile/measurements', {
      csrfToken: userB.csrfToken,
      body: { userId: userA.user.id, height: 155 },
    });
    assert.equal(spoofMeas.status, 400);
    assert.equal(spoofMeas.json.error.code, 'VALIDATION_ERROR');

    // B elimina sus propios registros (inexistentes) -> los de A permanecen intactos
    assert.equal(
      (await clientB.request('DELETE', `/api/v1/avatar?userId=${userA.user.id}`, { csrfToken: userB.csrfToken }))
        .status,
      204
    );
    assert.equal(
      (
        await clientB.request('DELETE', `/api/v1/profile/measurements?userId=${userA.user.id}`, {
          csrfToken: userB.csrfToken,
        })
      ).status,
      204
    );

    // Verificamos que A sigue intacta
    const aAvatarAfter = await clientA.request('GET', '/api/v1/avatar');
    assert.equal(aAvatarAfter.status, 200);
    assert.equal(aAvatarAfter.json.data.type, 'custom');
    assert.equal(aAvatarAfter.json.data.configuration.skinTone, 'tan');

    const aMeasAfter = await clientA.request('GET', '/api/v1/profile/measurements');
    assert.equal(aMeasAfter.status, 200);
    assert.equal(aMeasAfter.json.data.height, 171.5);
    assert.deepEqual(aMeasAfter.json.data.otherMeasurements, { bust: 90, waist: 66, hips: 96 });
  });

  it('5–8. Ciclo completo de avatar: GET por defecto sin insertar, PUT custom, PUT generic limpia y DELETE idempotente', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { user, csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Sofia',
      lastName: 'Avatar',
      email: 'm7.avatar.lifecycle@example.com',
    });

    // 5. GET sin registro devuelve generic por defecto sin insertar fila en BD
    const initial = await client.request('GET', '/api/v1/avatar');
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.json.data, {
      type: 'generic',
      configuration: {},
      isDefault: true,
      updatedAt: null,
    });
    assert.equal(initial.json.data.id, undefined);
    assert.equal(initial.json.data.userId, undefined);

    const rowsAfterGet = await testPool.query(`SELECT COUNT(*)::int AS total FROM avatares WHERE usuario_id = $1`, [
      user.id,
    ]);
    assert.equal(rowsAfterGet.rows[0].total, 0, 'GET /api/v1/avatar no debe insertar filas');

    // 6. PUT custom persiste correctamente
    const customConfig = {
      skinTone: 'light',
      hairStyle: 'long_straight',
      hairColor: 'pastel_lavender',
      faceShape: 'oval',
      bodyProportions: 'balanced',
      approximateHeight: 'average',
      accessories: ['glasses', 'earrings', 'necklace'],
    };
    const putCustom = await client.request('PUT', '/api/v1/avatar', {
      csrfToken,
      body: { type: 'custom', configuration: customConfig },
    });
    assert.equal(putCustom.status, 200);
    assert.equal(putCustom.json.data.type, 'custom');
    assert.deepEqual(putCustom.json.data.configuration, customConfig);
    assert.equal(putCustom.json.data.isDefault, false);
    assert.ok(typeof putCustom.json.data.updatedAt === 'string');
    assert.equal(putCustom.json.data.id, undefined);
    assert.equal(putCustom.json.data.userId, undefined);

    const getCustom = await client.request('GET', '/api/v1/avatar');
    assert.equal(getCustom.status, 200);
    assert.equal(getCustom.json.data.type, 'custom');
    assert.deepEqual(getCustom.json.data.configuration, customConfig);

    // 7. PUT generic limpia la configuración incluso si se envían atributos en el payload
    const putGeneric = await client.request('PUT', '/api/v1/avatar', {
      csrfToken,
      body: { type: 'generic', configuration: { skinTone: 'deep', hairStyle: 'bob' } },
    });
    assert.equal(putGeneric.status, 200);
    assert.equal(putGeneric.json.data.type, 'generic');
    assert.deepEqual(putGeneric.json.data.configuration, {});
    assert.equal(putGeneric.json.data.isDefault, false);
    assert.ok(typeof putGeneric.json.data.updatedAt === 'string');

    const dbGeneric = await testPool.query(`SELECT tipo, configuracion FROM avatares WHERE usuario_id = $1`, [
      user.id,
    ]);
    assert.equal(dbGeneric.rows[0].tipo, 'generic');
    assert.deepEqual(dbGeneric.rows[0].configuracion, {});

    // 8. DELETE elimina el registro y es idempotente
    const del1 = await client.request('DELETE', '/api/v1/avatar', { csrfToken });
    assert.equal(del1.status, 204);
    assert.equal(del1.text, '');

    const del2 = await client.request('DELETE', '/api/v1/avatar', { csrfToken });
    assert.equal(del2.status, 204);

    const afterDel = await client.request('GET', '/api/v1/avatar');
    assert.equal(afterDel.status, 200);
    assert.deepEqual(afterDel.json.data, {
      type: 'generic',
      configuration: {},
      isDefault: true,
      updatedAt: null,
    });
  });

  it('9–10. Validación estricta de avatar: rechaza claves desconocidas, valores inválidos, duplicados y custom vacío', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Valeria',
      lastName: 'Validacion',
      email: 'm7.avatar.validation@example.com',
    });

    const invalidPayloads = [
      // 10. custom vacío
      { type: 'custom' },
      { type: 'custom', configuration: {} },
      { type: 'custom', configuration: { accessories: [] } },
      // 9. claves desconocidas en raíz y en configuration
      { type: 'generic', extraField: true },
      { type: 'custom', configuration: { skinTone: 'light', eyeColor: 'green' } },
      { type: 'generic', configuration: { unknownKey: 'x' } },
      // 9. valores fuera de catálogo y tipos inválidos
      { type: 'photo', configuration: { skinTone: 'light' } },
      { type: 'custom', configuration: { skinTone: 'blue' } },
      { type: 'custom', configuration: { hairStyle: 'mohawk' } },
      { type: 'custom', configuration: { hairColor: 'neon_green' } },
      { type: 'custom', configuration: { faceShape: 'triangle' } },
      { type: 'custom', configuration: { bodyProportions: 'giant' } },
      { type: 'custom', configuration: { approximateHeight: 170 } },
      { type: 'custom', configuration: { accessories: 'glasses' } },
      { type: 'custom', configuration: { accessories: ['hat'] } },
      // 9. accesorios duplicados y más de 3 accesorios
      { type: 'custom', configuration: { accessories: ['glasses', 'glasses'] } },
      {
        type: 'custom',
        configuration: { accessories: ['glasses', 'sunglasses', 'earrings', 'necklace'] },
      },
      // configuración null
      { type: 'custom', configuration: null },
    ];

    for (const payload of invalidPayloads) {
      const res = await client.request('PUT', '/api/v1/avatar', { csrfToken, body: payload });
      assert.equal(
        res.status,
        400,
        `Payload inválido debía responder 400: ${JSON.stringify(payload)}`
      );
      assert.equal(res.json.error.code, 'VALIDATION_ERROR');
    }

    // Validación directa con Zod para tipos no representables en JSON
    assert.equal(updateAvatarSchema.safeParse({ type: 'custom', configuration: { skinTone: 123 } }).success, false);
  });

  it('11–15 y 17. Medidas corporales: GET sin registro, actualización parcial, null elimina campo, {} conserva y DELETE idempotente', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { user, csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Paula',
      lastName: 'Medidas',
      email: 'm7.measurements.lifecycle@example.com',
    });

    // 11. GET sin registro devuelve valores nulos sin insertar fila
    const initial = await client.request('GET', '/api/v1/profile/measurements');
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.json.data, {
      height: null,
      otherMeasurements: {},
      updatedAt: null,
    });
    assert.equal(initial.json.data.id, undefined);
    assert.equal(initial.json.data.userId, undefined);

    const rowsAfterGet = await testPool.query(
      `SELECT COUNT(*)::int AS total FROM medidas_corporales WHERE usuario_id = $1`,
      [user.id]
    );
    assert.equal(rowsAfterGet.rows[0].total, 0, 'GET /api/v1/profile/measurements no debe insertar filas');

    // 12. Creación inicial con altura y varias medidas
    const createRes = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: {
        height: 165.5,
        otherMeasurements: {
          bust: 88,
          waist: 66,
          hips: 94,
          shoeSize: 38,
        },
      },
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.json.data.height, 165.5);
    assert.deepEqual(createRes.json.data.otherMeasurements, {
      bust: 88,
      waist: 66,
      hips: 94,
      shoeSize: 38,
    });
    assert.ok(typeof createRes.json.data.updatedAt === 'string');

    // 13. Actualización parcial omitiendo height y campos previos de otherMeasurements -> se conservan
    const partialRes1 = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: {
        otherMeasurements: {
          shoulders: 39,
          waist: 65,
        },
      },
    });
    assert.equal(partialRes1.status, 200);
    assert.equal(partialRes1.json.data.height, 165.5);
    assert.deepEqual(partialRes1.json.data.otherMeasurements, {
      bust: 88,
      waist: 65,
      hips: 94,
      shoulders: 39,
      shoeSize: 38,
    });

    // 13b. Actualización parcial omitiendo otherMeasurements por completo -> conserva todo otherMeasurements
    const partialRes2 = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: { height: 166 },
    });
    assert.equal(partialRes2.status, 200);
    assert.equal(partialRes2.json.data.height, 166);
    assert.deepEqual(partialRes2.json.data.otherMeasurements, {
      bust: 88,
      waist: 65,
      hips: 94,
      shoulders: 39,
      shoeSize: 38,
    });

    // 15. otherMeasurements: {} NO borra medidas existentes
    const emptyObjRes = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: { otherMeasurements: {} },
    });
    assert.equal(emptyObjRes.status, 200);
    assert.equal(emptyObjRes.json.data.height, 166);
    assert.deepEqual(emptyObjRes.json.data.otherMeasurements, {
      bust: 88,
      waist: 65,
      hips: 94,
      shoulders: 39,
      shoeSize: 38,
    });

    // 14. Enviar null elimina únicamente el campo indicado (en JSONB y en altura)
    const nullFieldRes = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: {
        otherMeasurements: {
          bust: null,
          inseam: 78,
        },
      },
    });
    assert.equal(nullFieldRes.status, 200);
    assert.equal(nullFieldRes.json.data.height, 166);
    assert.deepEqual(nullFieldRes.json.data.otherMeasurements, {
      waist: 65,
      hips: 94,
      shoulders: 39,
      inseam: 78,
      shoeSize: 38,
    });

    // Confirmar en PostgreSQL que la clave 'bust' fue eliminada realmente del JSONB (no guardada como null)
    const dbJson = await testPool.query(`SELECT otras_medidas FROM medidas_corporales WHERE usuario_id = $1`, [
      user.id,
    ]);
    assert.equal(Object.prototype.hasOwnProperty.call(dbJson.rows[0].otras_medidas, 'bust'), false);

    // Eliminar solo height con null manteniendo otherMeasurements
    const nullHeightRes = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: { height: null },
    });
    assert.equal(nullHeightRes.status, 200);
    assert.equal(nullHeightRes.json.data.height, null);
    assert.deepEqual(nullHeightRes.json.data.otherMeasurements, {
      waist: 65,
      hips: 94,
      shoulders: 39,
      inseam: 78,
      shoeSize: 38,
    });

    // 17. DELETE elimina el registro y es idempotente
    const del1 = await client.request('DELETE', '/api/v1/profile/measurements', { csrfToken });
    assert.equal(del1.status, 204);
    assert.equal(del1.text, '');

    const del2 = await client.request('DELETE', '/api/v1/profile/measurements', { csrfToken });
    assert.equal(del2.status, 204);

    const afterDel = await client.request('GET', '/api/v1/profile/measurements');
    assert.equal(afterDel.status, 200);
    assert.deepEqual(afterDel.json.data, {
      height: null,
      otherMeasurements: {},
      updatedAt: null,
    });
  });

  it('16. Validación exhaustiva de límites numéricos, claves desconocidas, tipos inválidos y NaN/Infinity', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Andrea',
      lastName: 'Limites',
      email: 'm7.measurements.bounds@example.com',
    });

    // Límites mínimos exactos aceptados
    const minRes = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: {
        height: 50,
        otherMeasurements: {
          bust: 50,
          waist: 40,
          hips: 50,
          shoulders: 25,
          inseam: 40,
          shoeSize: 30,
        },
      },
    });
    assert.equal(minRes.status, 200);
    assert.equal(minRes.json.data.height, 50);

    // Límites máximos exactos aceptados
    const maxRes = await client.request('PUT', '/api/v1/profile/measurements', {
      csrfToken,
      body: {
        height: 260,
        otherMeasurements: {
          bust: 180,
          waist: 170,
          hips: 190,
          shoulders: 75,
          inseam: 120,
          shoeSize: 50,
        },
      },
    });
    assert.equal(maxRes.status, 200);
    assert.equal(maxRes.json.data.height, 260);

    const invalidPayloads = [
      {},
      { height: 49.99 },
      { height: 260.01 },
      { height: -10 },
      { height: '165' },
      { otherMeasurements: { bust: 49.9 } },
      { otherMeasurements: { bust: 180.1 } },
      { otherMeasurements: { waist: 39.9 } },
      { otherMeasurements: { waist: 170.1 } },
      { otherMeasurements: { hips: 49.9 } },
      { otherMeasurements: { hips: 190.1 } },
      { otherMeasurements: { shoulders: 24.9 } },
      { otherMeasurements: { shoulders: 75.1 } },
      { otherMeasurements: { inseam: 39.9 } },
      { otherMeasurements: { inseam: 120.1 } },
      { otherMeasurements: { shoeSize: 29.9 } },
      { otherMeasurements: { shoeSize: 50.1 } },
      { otherMeasurements: { bust: '88' } },
      { otherMeasurements: { weight: 60 } },
      { weight: 60 },
      { otherMeasurements: null },
      { otherMeasurements: [88] },
    ];

    for (const payload of invalidPayloads) {
      const res = await client.request('PUT', '/api/v1/profile/measurements', {
        csrfToken,
        body: payload,
      });
      assert.equal(
        res.status,
        400,
        `Payload de medidas inválido debía responder 400: ${JSON.stringify(payload)}`
      );
      assert.equal(res.json.error.code, 'VALIDATION_ERROR');
    }

    // NaN e Infinity probados directamente contra el esquema Zod (no representables en JSON válido)
    assert.equal(updateMeasurementsSchema.safeParse({ height: Number.NaN }).success, false);
    assert.equal(updateMeasurementsSchema.safeParse({ height: Number.POSITIVE_INFINITY }).success, false);
    assert.equal(updateMeasurementsSchema.safeParse({ height: Number.NEGATIVE_INFINITY }).success, false);
    assert.equal(
      updateMeasurementsSchema.safeParse({ otherMeasurements: { waist: Number.NaN } }).success,
      false
    );
    assert.equal(
      updateMeasurementsSchema.safeParse({ otherMeasurements: { hips: Number.POSITIVE_INFINITY } }).success,
      false
    );
  });

  it('Concurrencia atómica: múltiples PUT parciales simultáneos no generan 23505 ni pierden campos', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Renata',
      lastName: 'Concurrencia',
      email: 'm7.measurements.concurrent@example.com',
    });

    const [r1, r2, r3] = await Promise.all([
      client.request('PUT', '/api/v1/profile/measurements', {
        csrfToken,
        body: { height: 168, otherMeasurements: { bust: 89 } },
      }),
      client.request('PUT', '/api/v1/profile/measurements', {
        csrfToken,
        body: { otherMeasurements: { waist: 67 } },
      }),
      client.request('PUT', '/api/v1/profile/measurements', {
        csrfToken,
        body: { otherMeasurements: { hips: 95, shoeSize: 39 } },
      }),
    ]);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);

    const finalRes = await client.request('GET', '/api/v1/profile/measurements');
    assert.equal(finalRes.status, 200);
    assert.equal(finalRes.json.data.height, 168);
    assert.deepEqual(finalRes.json.data.otherMeasurements, {
      bust: 89,
      waist: 67,
      hips: 95,
      shoeSize: 39,
    });
  });

  it('18–19. Privacidad: avatar y medidas no aparecen en usuario, perfil ni estilista y no contaminan preferencias inferidas', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { user, csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Martina',
      lastName: 'Privacidad',
      email: 'm7.privacy@example.com',
    });

    const beforeProfileDb = await testPool.query(
      `SELECT preferencias_inferidas, version_perfil FROM perfiles_estilo WHERE usuario_id = $1`,
      [user.id]
    );
    const initialInferred = beforeProfileDb.rows[0].preferencias_inferidas;
    const initialVersion = Number(beforeProfileDb.rows[0].version_perfil);

    // Guardar avatar personalizado y medidas corporales privadas
    assert.equal(
      (
        await client.request('PUT', '/api/v1/avatar', {
          csrfToken,
          body: {
            type: 'custom',
            configuration: { skinTone: 'medium', hairStyle: 'curly', accessories: ['glasses'] },
          },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await client.request('PUT', '/api/v1/profile/measurements', {
          csrfToken,
          body: {
            height: 163.25,
            otherMeasurements: { bust: 86, waist: 64, hips: 92, shoeSize: 37 },
          },
        })
      ).status,
      200
    );

    // 18a. GET /api/v1/users/me no expone avatar ni medidas
    const meRes = await client.request('GET', '/api/v1/users/me');
    assert.equal(meRes.status, 200);
    const meSerialized = JSON.stringify(meRes.json);
    assert.equal(meSerialized.includes('163.25'), false);
    assert.equal(meSerialized.includes('otherMeasurements'), false);
    assert.equal(meSerialized.includes('measurements'), false);
    assert.equal(meSerialized.includes('skinTone'), false);
    assert.equal(meSerialized.includes('avatar'), false);

    // 18b. GET /api/v1/profile no expone avatar ni medidas y mantiene intactas las preferencias inferidas
    const profileRes = await client.request('GET', '/api/v1/profile');
    assert.equal(profileRes.status, 200);
    const profileSerialized = JSON.stringify(profileRes.json);
    assert.equal(profileSerialized.includes('163.25'), false);
    assert.equal(profileSerialized.includes('otherMeasurements'), false);
    assert.equal(profileSerialized.includes('bust'), false);
    assert.equal(profileSerialized.includes('skinTone'), false);
    assert.deepEqual(profileRes.json.data.inferredPreferences, initialInferred);

    // 19. Confirmar en PostgreSQL que perfiles_estilo no fue alterado ni contaminado
    const afterProfileDb = await testPool.query(
      `SELECT preferencias_inferidas, version_perfil FROM perfiles_estilo WHERE usuario_id = $1`,
      [user.id]
    );
    assert.deepEqual(afterProfileDb.rows[0].preferencias_inferidas, initialInferred);
    assert.equal(Number(afterProfileDb.rows[0].version_perfil), initialVersion);

    // 18c. Crear prendas mínimas y ejecutar POST /api/v1/stylist/requests -> respuesta sin rastro de avatar ni medidas
    await createMinimalGarment(client, csrfToken, samplePng, {
      categoryId: categoriesByCode.tops_blouses,
      name: 'Polo básico blanco',
      mainColor: 'white',
    });
    await createMinimalGarment(client, csrfToken, samplePng, {
      categoryId: categoriesByCode.pants_jeans,
      name: 'Jean azul clásico',
      mainColor: 'blue',
    });
    await createMinimalGarment(client, csrfToken, samplePng, {
      categoryId: categoriesByCode.footwear,
      name: 'Zapatillas blancas',
      mainColor: 'white',
    });

    const stylistRes = await client.request('POST', '/api/v1/stylist/requests', {
      csrfToken,
      body: {
        occasion: 'daily',
        weather: { temperature: 22 },
        includeExternalSuggestions: false,
      },
    });
    assert.equal(stylistRes.status, 201);

    const stylistSerialized = JSON.stringify(stylistRes.json);
    assert.equal(stylistSerialized.includes('163.25'), false);
    assert.equal(stylistSerialized.includes('otherMeasurements'), false);
    assert.equal(stylistSerialized.includes('skinTone'), false);
    assert.equal(stylistSerialized.includes('bust'), false);
    assert.equal(stylistSerialized.includes('waist'), false);

    const listStylistRes = await client.request('GET', '/api/v1/stylist/requests');
    assert.equal(listStylistRes.status, 200);
    const listSerialized = JSON.stringify(listStylistRes.json);
    assert.equal(listSerialized.includes('163.25'), false);
    assert.equal(listSerialized.includes('otherMeasurements'), false);
    assert.equal(listSerialized.includes('skinTone'), false);
  });
});
