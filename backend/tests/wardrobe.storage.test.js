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
const TEST_DB_NAME = 'clawset_test_wardrobe_m3';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const { createLocalStorageDriver } = require('../src/shared/storage/localStorage.driver');
const { createStorageService } = require('../src/shared/storage/storage.service');
const { cleanupExpiredUploads } = require('../src/shared/storage/cleanupExpiredUploads');
const { createWardrobeRepository } = require('../src/modules/wardrobe/wardrobe.repository');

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
      return {
        status: res.status,
        headers: res.headers,
        buffer: Buffer.from(arrayBuf),
      };
    }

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

  async uploadImage(buffer, filename, mimeType, { csrfToken, fieldName = 'image', headers = {} } = {}) {
    const formData = new FormData();
    const blob = new Blob([buffer], { type: mimeType });
    formData.append(fieldName, blob, filename);
    return this.request('POST', '/api/v1/uploads/garments', { formData, csrfToken, headers });
  }

  async fetchCsrfToken(headers = {}) {
    const res = await this.request('GET', '/api/v1/auth/csrf-token', { headers });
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
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

async function makeTestJpeg({ width = 400, height = 300, withExif = false } = {}) {
  let img = sharp({
    create: { width, height, channels: 3, background: { r: 180, g: 120, b: 220 } },
  });
  if (withExif) {
    img = img.withExif({
      IFD0: { Make: 'ClawPhone', Model: 'TestCam 9000' },
      IFD3: { GPSLatitudeRef: 'S', GPSLongitudeRef: 'W' },
    });
  }
  return img.jpeg({ quality: 90 }).toBuffer();
}

async function makeTestPng(width = 200, height = 200) {
  return sharp({
    create: { width, height, channels: 4, background: { r: 40, g: 190, b: 140, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

async function makeTestWebp(width = 200, height = 200) {
  return sharp({
    create: { width, height, channels: 3, background: { r: 230, g: 170, b: 70 } },
  })
    .webp()
    .toBuffer();
}

describe('Etapa 5 — Armario digital e imágenes privadas M3 + shared/storage (base y disco aislados)', () => {
  let adminUrl;
  let testDbUrl;
  let pool;
  let tempStorageDir;
  let storageService;
  let mainServer;
  let mainBaseUrl;
  let rlServer;
  let rlBaseUrl;
  let baseTestEnv;

  const TEST_SECRET = 'clawset-m3-test-session-secret-with-at-least-32-chars-abcdef1234';

  before(async () => {
    const baseEnvUrl = process.env.DATABASE_URL;
    assert.ok(baseEnvUrl, 'DATABASE_URL debe existir en el entorno');

    const parsedBase = new URL(baseEnvUrl);
    assert.notEqual(parsedBase.pathname.replace(/^\//, ''), TEST_DB_NAME);

    adminUrl = buildDatabaseUrl(baseEnvUrl, 'postgres');
    testDbUrl = buildDatabaseUrl(baseEnvUrl, TEST_DB_NAME);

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
    pool = new Pool({ connectionString: testDbUrl });

    tempStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clawset-m3-storage-'));

    baseTestEnv = loadEnv({
      PORT: '3000',
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      CORS_ORIGIN: 'http://localhost:5500',
      SESSION_SECRET: TEST_SECRET,
      SESSION_TTL_HOURS: '24',
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_PATH: tempStorageDir,
      MAX_IMAGE_SIZE_BYTES: '5242880',
      TEMP_UPLOAD_TTL_MINUTES: '60',
    });

    storageService = createStorageService({ envConfig: baseTestEnv });

    const mainApp = createApp({
      pool,
      envConfig: baseTestEnv,
      storageService,
      rateLimitConfig: {
        loginIpMax: 300,
        loginEmailMax: 300,
        registerIpMax: 300,
        registerEmailMax: 300,
        uploadUserMax: 300,
        uploadIpMax: 300,
      },
    });
    const startedMain = await listenOnEphemeralPort(mainApp);
    mainServer = startedMain.server;
    mainBaseUrl = startedMain.baseUrl;

    // Servidor con límites estrictos para pruebas de rate limiting de subidas
    const rlEnv = loadEnv({
      PORT: '3000',
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      CORS_ORIGIN: 'http://localhost:5500',
      SESSION_SECRET: TEST_SECRET,
      SESSION_TTL_HOURS: '24',
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_PATH: tempStorageDir,
      MAX_IMAGE_SIZE_BYTES: '5242880',
      TEMP_UPLOAD_TTL_MINUTES: '60',
      TRUST_PROXY: '1',
    });
    const rlApp = createApp({
      pool,
      envConfig: rlEnv,
      storageService,
      rateLimitConfig: {
        windowMs: 60 * 1000,
        loginIpMax: 300,
        loginEmailMax: 300,
        registerIpMax: 300,
        registerEmailMax: 300,
        uploadUserMax: 2,
        uploadIpMax: 3,
      },
    });
    const startedRl = await listenOnEphemeralPort(rlApp);
    rlServer = startedRl.server;
    rlBaseUrl = startedRl.baseUrl;
  });

  after(async () => {
    await closeServer(mainServer);
    await closeServer(rlServer);
    if (pool) await pool.end();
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

  it('seguridad: los 14 endpoints rechazan acceso anónimo (401) y LocalStorageDriver bloquea traversal', async () => {
    const anon = new HttpSessionClient(mainBaseUrl);
    const checks = [
      ['GET', '/api/v1/categories'],
      ['GET', '/api/v1/categories/1/subcategories'],
      ['POST', '/api/v1/subcategories'],
      ['PUT', '/api/v1/subcategories/1'],
      ['DELETE', '/api/v1/subcategories/1'],
      ['POST', '/api/v1/uploads/garments'],
      ['GET', '/api/v1/uploads/garments/1/image'],
      ['POST', '/api/v1/garments'],
      ['GET', '/api/v1/garments'],
      ['GET', '/api/v1/garments/1'],
      ['GET', '/api/v1/garments/1/image'],
      ['PUT', '/api/v1/garments/1'],
      ['PATCH', '/api/v1/garments/1/status'],
      ['DELETE', '/api/v1/garments/1'],
    ];
    for (const [method, p] of checks) {
      const res = await anon.request(method, p);
      assert.equal(res.status, 401, `${method} ${p} debe devolver 401 sin sesión`);
      assert.equal(res.json.error.code, 'UNAUTHENTICATED');
    }

    // Protección anti-traversal en LocalStorageDriver
    const driver = createLocalStorageDriver({ baseDir: tempStorageDir });
    await assert.rejects(() => driver.read('../escape.jpg'));
    await assert.rejects(() => driver.read('sub/dir.jpg'));
    await assert.rejects(() => driver.read('malicious.svg'));
    await assert.rejects(() => driver.save('../evil.png', Buffer.from('x')));
  });

  it('categorías fijas y CRUD de subcategorías (duplicados, colisión con predeterminada, 403, aislamiento 404 y desactivación lógica)', async () => {
    const clientA = new HttpSessionClient(mainBaseUrl);
    const { csrfToken: csrfA } = await clientA.registerAndRefreshCsrf({
      name: 'Ana',
      lastName: 'Cat',
      email: 'ana.cat@example.com',
    });

    const clientB = new HttpSessionClient(mainBaseUrl);
    const { csrfToken: csrfB } = await clientB.registerAndRefreshCsrf({
      name: 'Bea',
      lastName: 'Cat',
      email: 'bea.cat@example.com',
    });

    // Las 7 categorías oficiales
    const catsRes = await clientA.request('GET', '/api/v1/categories');
    assert.equal(catsRes.status, 200);
    assert.equal(catsRes.json.data.length, 7);
    const footwearCat = catsRes.json.data.find((c) => c.code === 'footwear');
    assert.equal(footwearCat.outfitRole, 'footwear');

    // Categoría inexistente -> 404 CATEGORY_NOT_FOUND
    const missingCat = await clientA.request('GET', '/api/v1/categories/99999/subcategories');
    assert.equal(missingCat.status, 404);
    assert.equal(missingCat.json.error.code, 'CATEGORY_NOT_FOUND');

    // Insertar temporalmente una subcategoría predeterminada SOLO en la BD aislada de pruebas
    const defaultSub = (
      await pool.query(
        `INSERT INTO subcategorias_prenda (categoria_id, usuario_id, nombre, es_predeterminada, activa)
         VALUES ($1, NULL, 'Zapatillas', TRUE, TRUE)
         RETURNING id`,
        [footwearCat.id]
      )
    ).rows[0];

    // Colisión case-insensitive con predeterminada -> 409 SUBCATEGORY_ALREADY_EXISTS
    const collideDefault = await clientA.request('POST', '/api/v1/subcategories', {
      csrfToken: csrfA,
      body: { categoryId: footwearCat.id, name: 'zapatillas' },
    });
    assert.equal(collideDefault.status, 409);
    assert.equal(collideDefault.json.error.code, 'SUBCATEGORY_ALREADY_EXISTS');

    // Intentar modificar o eliminar predeterminada -> 403 FORBIDDEN
    const editDefault = await clientA.request('PUT', `/api/v1/subcategories/${defaultSub.id}`, {
      csrfToken: csrfA,
      body: { name: 'Hack' },
    });
    assert.equal(editDefault.status, 403);
    assert.equal(editDefault.json.error.code, 'FORBIDDEN');

    const delDefault = await clientA.request('DELETE', `/api/v1/subcategories/${defaultSub.id}`, {
      csrfToken: csrfA,
    });
    assert.equal(delDefault.status, 403);
    assert.equal(delDefault.json.error.code, 'FORBIDDEN');

    // Crear subcategoría personalizada propia
    const createSub = await clientA.request('POST', '/api/v1/subcategories', {
      csrfToken: csrfA,
      body: { categoryId: footwearCat.id, name: 'Zapatillas urbanas' },
    });
    assert.equal(createSub.status, 201);
    const subA = createSub.json.data;
    assert.equal(subA.isDefault, false);
    assert.equal(subA.isCustom, true);

    // Duplicado case-insensitive propio -> 409
    const dupOwn = await clientA.request('POST', '/api/v1/subcategories', {
      csrfToken: csrfA,
      body: { categoryId: footwearCat.id, name: 'ZAPATILLAS URBANAS' },
    });
    assert.equal(dupOwn.status, 409);
    assert.equal(dupOwn.json.error.code, 'SUBCATEGORY_ALREADY_EXISTS');

    // Aislamiento: usuaria B no ve la subcategoría personalizada de A ni puede editarla/eliminarla (404)
    const listB = await clientB.request('GET', `/api/v1/categories/${footwearCat.id}/subcategories`);
    assert.equal(listB.status, 200);
    assert.equal(listB.json.data.some((s) => s.id === subA.id), false);
    assert.equal(listB.json.data.some((s) => s.id === String(defaultSub.id)), true);

    const editAlien = await clientB.request('PUT', `/api/v1/subcategories/${subA.id}`, {
      csrfToken: csrfB,
      body: { name: 'Robada' },
    });
    assert.equal(editAlien.status, 404);
    assert.equal(editAlien.json.error.code, 'RESOURCE_NOT_FOUND');

    const delAlien = await clientB.request('DELETE', `/api/v1/subcategories/${subA.id}`, {
      csrfToken: csrfB,
    });
    assert.equal(delAlien.status, 404);
    assert.equal(delAlien.json.error.code, 'RESOURCE_NOT_FOUND');

    // Renombrar propia
    const renamed = await clientA.request('PUT', `/api/v1/subcategories/${subA.id}`, {
      csrfToken: csrfA,
      body: { name: 'Zapatillas deportivas' },
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.data.name, 'Zapatillas deportivas');

    // Desactivación lógica incluso sin prendas asociadas (activa = FALSE, fila conservada en BD)
    const delOwn = await clientA.request('DELETE', `/api/v1/subcategories/${subA.id}`, {
      csrfToken: csrfA,
    });
    assert.equal(delOwn.status, 204);

    const dbSub = (await pool.query('SELECT activa FROM subcategorias_prenda WHERE id = $1', [subA.id])).rows[0];
    assert.equal(dbSub.activa, false);

    // Ya inactiva -> no aparece en listado y devuelve 404 al intentar modificarla
    const listAfterDel = await clientA.request('GET', `/api/v1/categories/${footwearCat.id}/subcategories`);
    assert.equal(listAfterDel.json.data.some((s) => s.id === subA.id), false);

    // CSRF obligatorio en escritura
    const noCsrfSub = await clientA.request('POST', '/api/v1/subcategories', {
      body: { categoryId: footwearCat.id, name: 'Sin CSRF' },
    });
    assert.equal(noCsrfSub.status, 403);
    assert.equal(noCsrfSub.json.error.code, 'CSRF_TOKEN_INVALID');
  });

  it('procesamiento de imágenes: JPEG/PNG/WebP, eliminación EXIF/GPS, redimensionado 1600px, rechazo SVG/corruptos/>5MB y cabeceras privadas', async () => {
    const clientA = new HttpSessionClient(mainBaseUrl);
    const { csrfToken: csrfA } = await clientA.registerAndRefreshCsrf({
      name: 'ImgA',
      lastName: 'Test',
      email: 'img.a@example.com',
    });

    const clientB = new HttpSessionClient(mainBaseUrl);
    await clientB.registerAndRefreshCsrf({
      name: 'ImgB',
      lastName: 'Test',
      email: 'img.b@example.com',
    });

    // 1. JPEG 2200x1100 con EXIF/GPS -> debe redimensionar a 1600x800, mantener JPEG y eliminar EXIF
    const jpegWithExif = await makeTestJpeg({ width: 2200, height: 1100, withExif: true });
    const metaOrig = await sharp(jpegWithExif).metadata();
    assert.ok(metaOrig.exif, 'La imagen de prueba debe incluir EXIF antes de subirse');

    const upJpeg = await clientA.uploadImage(jpegWithExif, 'foto_gps.jpg', 'image/jpeg', { csrfToken: csrfA });
    assert.equal(upJpeg.status, 201);
    assert.equal(upJpeg.json.data.mimeType, 'image/jpeg');
    assert.equal(upJpeg.json.data.storageKey, undefined);
    assert.equal(upJpeg.json.data.storage_key, undefined);
    assert.doesNotMatch(JSON.stringify(upJpeg.json), /private_storage|foto_gps/);

    // Comprobar en disco que el archivo guardado no tiene EXIF y mide 1600x800
    const dbFile = (
      await pool.query('SELECT storage_key, mime_type, tamano_bytes FROM archivos_subidos WHERE id = $1', [
        upJpeg.json.data.uploadId,
      ])
    ).rows[0];
    const storedBuf = await storageService.read(dbFile.storage_key);
    const metaStored = await sharp(storedBuf).metadata();
    assert.equal(metaStored.format, 'jpeg');
    assert.equal(metaStored.width, 1600);
    assert.equal(metaStored.height, 800);
    assert.equal(metaStored.exif, undefined, 'Los metadatos EXIF/GPS deben haber sido eliminados');
    assert.equal(dbFile.tamano_bytes, storedBuf.length);

    // Previsualización temporal privada: cabeceras obligatorias y aislamiento para B
    const previewA = await clientA.request('GET', upJpeg.json.data.imageUrl, { binary: true });
    assert.equal(previewA.status, 200);
    assert.equal(previewA.headers.get('content-type'), 'image/jpeg');
    assert.equal(previewA.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(previewA.headers.get('cache-control'), 'private, no-store');
    assert.equal(previewA.headers.get('content-disposition'), 'inline');
    assert.equal(previewA.buffer.equals(storedBuf), true);

    const previewB = await clientB.request('GET', upJpeg.json.data.imageUrl);
    assert.equal(previewB.status, 404);
    assert.equal(previewB.json.error.code, 'RESOURCE_NOT_FOUND');

    // 2. PNG y WebP válidos conservan formato original
    const upPng = await clientA.uploadImage(await makeTestPng(), 'camisa.png', 'image/png', { csrfToken: csrfA });
    assert.equal(upPng.status, 201);
    assert.equal(upPng.json.data.mimeType, 'image/png');

    const upWebp = await clientA.uploadImage(await makeTestWebp(), 'falda.webp', 'image/webp', { csrfToken: csrfA });
    assert.equal(upWebp.status, 201);
    assert.equal(upWebp.json.data.mimeType, 'image/webp');

    // 3. SVG real -> 415 UNSUPPORTED_MEDIA_TYPE
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
    const upSvg = await clientA.uploadImage(svgBuf, 'evil.svg', 'image/svg+xml', { csrfToken: csrfA });
    assert.equal(upSvg.status, 415);
    assert.equal(upSvg.json.error.code, 'UNSUPPORTED_MEDIA_TYPE');

    // 4. SVG renombrado a .jpg con MIME image/jpeg declarado -> 415
    const upSvgSpoof = await clientA.uploadImage(svgBuf, 'disfraz.jpg', 'image/jpeg', { csrfToken: csrfA });
    assert.equal(upSvgSpoof.status, 415);
    assert.equal(upSvgSpoof.json.error.code, 'UNSUPPORTED_MEDIA_TYPE');

    // 5. Texto plano renombrado a .png -> 415
    const upText = await clientA.uploadImage(Buffer.from('no soy un png real', 'utf8'), 'falso.png', 'image/png', {
      csrfToken: csrfA,
    });
    assert.equal(upText.status, 415);
    assert.equal(upText.json.error.code, 'UNSUPPORTED_MEDIA_TYPE');

    // 6. Binario corrupto con firma JPEG -> 415
    const corruptJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('BASURA_CORRUPTA_1234567890')]);
    const upCorrupt = await clientA.uploadImage(corruptJpeg, 'roto.jpg', 'image/jpeg', { csrfToken: csrfA });
    assert.equal(upCorrupt.status, 415);
    assert.equal(upCorrupt.json.error.code, 'UNSUPPORTED_MEDIA_TYPE');

    // 7. Archivo > 5 MB -> 413 FILE_TOO_LARGE
    const tooBig = Buffer.alloc(5 * 1024 * 1024 + 100, 0x41);
    const upBig = await clientA.uploadImage(tooBig, 'enorme.jpg', 'image/jpeg', { csrfToken: csrfA });
    assert.equal(upBig.status, 413);
    assert.equal(upBig.json.error.code, 'FILE_TOO_LARGE');

    // 8. Petición sin campo image -> 400 VALIDATION_ERROR
    const emptyForm = new FormData();
    const noImageRes = await clientA.request('POST', '/api/v1/uploads/garments', {
      formData: emptyForm,
      csrfToken: csrfA,
    });
    assert.equal(noImageRes.status, 400);
    assert.equal(noImageRes.json.error.code, 'VALIDATION_ERROR');

    // 9. Sin CSRF -> 403
    const noCsrfUpload = await clientA.uploadImage(await makeTestPng(), 'nocsrf.png', 'image/png');
    assert.equal(noCsrfUpload.status, 403);
    assert.equal(noCsrfUpload.json.error.code, 'CSRF_TOKEN_INVALID');
  });

  it('prendas: CRUD completo, filtros/paginación, catálogos estrictos (streetwear), propiedad de subcategoría, borrado lógico e imagen histórica', async () => {
    const clientA = new HttpSessionClient(mainBaseUrl);
    const { csrfToken: csrfA } = await clientA.registerAndRefreshCsrf({
      name: 'GarmentA',
      lastName: 'User',
      email: 'garment.a@example.com',
    });

    const clientB = new HttpSessionClient(mainBaseUrl);
    const { csrfToken: csrfB } = await clientB.registerAndRefreshCsrf({
      name: 'GarmentB',
      lastName: 'User',
      email: 'garment.b@example.com',
    });

    const cats = (await clientA.request('GET', '/api/v1/categories')).json.data;
    const topCat = cats.find((c) => c.code === 'tops_blouses');
    const footCat = cats.find((c) => c.code === 'footwear');

    const subA = (
      await clientA.request('POST', '/api/v1/subcategories', {
        csrfToken: csrfA,
        body: { categoryId: topCat.id, name: 'Blusas de lino' },
      })
    ).json.data;

    const subB = (
      await clientB.request('POST', '/api/v1/subcategories', {
        csrfToken: csrfB,
        body: { categoryId: topCat.id, name: 'Privada de B' },
      })
    ).json.data;

    const up1 = (await clientA.uploadImage(await makeTestJpeg(), 'blusa.jpg', 'image/jpeg', { csrfToken: csrfA })).json.data;
    const up2 = (await clientA.uploadImage(await makeTestPng(), 'tenis.png', 'image/png', { csrfToken: csrfA })).json.data;
    const upB = (await clientB.uploadImage(await makeTestWebp(), 'ajena.webp', 'image/webp', { csrfToken: csrfB })).json.data;

    // Negativas: estilo 'urban' rechazado (debe ser 'streetwear'), campos internos rechazados
    const badStyle = await clientA.request('POST', '/api/v1/garments', {
      csrfToken: csrfA,
      body: {
        uploadId: up1.uploadId,
        name: 'Blusa',
        categoryId: topCat.id,
        mainColor: 'white',
        associatedStyles: ['urban'],
      },
    });
    assert.equal(badStyle.status, 400);

    const internalField = await clientA.request('POST', '/api/v1/garments', {
      csrfToken: csrfA,
      body: {
        uploadId: up1.uploadId,
        name: 'Blusa',
        categoryId: topCat.id,
        mainColor: 'white',
        status: 'unavailable',
      },
    });
    assert.equal(internalField.status, 400);

    // Negativa: subcategoría de otra categoría -> 422 INVALID_SUBCATEGORY
    const wrongCatSub = await clientA.request('POST', '/api/v1/garments', {
      csrfToken: csrfA,
      body: {
        uploadId: up1.uploadId,
        name: 'Zapatilla mal',
        categoryId: footCat.id,
        subcategoryId: subA.id,
        mainColor: 'white',
      },
    });
    assert.equal(wrongCatSub.status, 422);
    assert.equal(wrongCatSub.json.error.code, 'INVALID_SUBCATEGORY');

    // Negativa: subcategoría personalizada de OTRA usuaria (B) -> 422 INVALID_SUBCATEGORY
    const alienSub = await clientA.request('POST', '/api/v1/garments', {
      csrfToken: csrfA,
      body: {
        uploadId: up1.uploadId,
        name: 'Blusa con sub ajena',
        categoryId: topCat.id,
        subcategoryId: subB.id,
        mainColor: 'white',
      },
    });
    assert.equal(alienSub.status, 422);
    assert.equal(alienSub.json.error.code, 'INVALID_SUBCATEGORY');

    // Negativa: upload perteneciente a otra usuaria (B) -> 404 RESOURCE_NOT_FOUND
    const alienUpload = await clientA.request('POST', '/api/v1/garments', {
      csrfToken: csrfA,
      body: {
        uploadId: upB.uploadId,
        name: 'Robo de imagen',
        categoryId: topCat.id,
        mainColor: 'black',
      },
    });
    assert.equal(alienUpload.status, 404);
    assert.equal(alienUpload.json.error.code, 'RESOURCE_NOT_FOUND');

    // Creación válida de prenda 1 (con atributos_ia_preliminares simulados para confirmar copia a atributos_ia)
    await pool.query(
      `UPDATE archivos_subidos SET atributos_ia_preliminares = '{"detectedColor":"white"}'::jsonb WHERE id = $1`,
      [up1.uploadId]
    );
    const g1Res = await clientA.request('POST', '/api/v1/garments', {
      csrfToken: csrfA,
      body: {
        uploadId: up1.uploadId,
        name: 'Blusa de lino blanca',
        categoryId: topCat.id,
        subcategoryId: subA.id,
        description: 'Manga larga ligera',
        mainColor: 'white',
        secondaryColors: ['beige'],
        pattern: '  liso  ',
        material: '  lino natural  ',
        seasons: ['spring', 'summer'],
        associatedStyles: ['casual', 'streetwear'],
      },
    });
    assert.equal(g1Res.status, 201);
    const g1 = g1Res.json.data;
    assert.equal(g1.status, 'available');
    assert.equal(g1.pattern, 'liso');
    assert.equal(g1.material, 'lino natural');
    assert.deepEqual(g1.associatedStyles, ['casual', 'streetwear']);
    assert.deepEqual(g1.aiAttributes, { detectedColor: 'white' });

    // Reutilizar upload1 ya asociado -> 409 UPLOAD_NOT_AVAILABLE
    const reuseUpload = await clientA.request('POST', '/api/v1/garments', {
      csrfToken: csrfA,
      body: {
        uploadId: up1.uploadId,
        name: 'Segunda con misma foto',
        categoryId: topCat.id,
        mainColor: 'white',
      },
    });
    assert.equal(reuseUpload.status, 409);
    assert.equal(reuseUpload.json.error.code, 'UPLOAD_NOT_AVAILABLE');

    // Desactivar subcategoría con prenda asociada -> desactivación lógica exitosa (204)
    const delSubWithGarment = await clientA.request('DELETE', `/api/v1/subcategories/${subA.id}`, {
      csrfToken: csrfA,
    });
    assert.equal(delSubWithGarment.status, 204);

    // Crear prenda 2 para probar filtros y paginación
    const g2 = (
      await clientA.request('POST', '/api/v1/garments', {
        csrfToken: csrfA,
        body: {
          uploadId: up2.uploadId,
          name: 'Botines negros de cuero',
          categoryId: footCat.id,
          mainColor: 'black',
          seasons: ['autumn', 'winter'],
          associatedStyles: ['edgy'],
        },
      })
    ).json.data;

    // Listado, paginación y filtros
    const page1 = await clientA.request('GET', '/api/v1/garments?page=1&limit=1');
    assert.equal(page1.status, 200);
    assert.equal(page1.json.data.length, 1);
    assert.equal(page1.json.data[0].id, g2.id); // fecha_registro DESC, id DESC
    assert.deepEqual(page1.json.pagination, { page: 1, limit: 1, total: 2, totalPages: 2 });

    const byColor = await clientA.request('GET', '/api/v1/garments?color=beige');
    assert.equal(byColor.json.data.length, 1);
    assert.equal(byColor.json.data[0].id, g1.id);

    const bySearch = await clientA.request('GET', '/api/v1/garments?search=lino');
    assert.equal(bySearch.json.data.length, 1);
    assert.equal(bySearch.json.data[0].id, g1.id);

    // Detalle y edición (PUT no admite uploadId)
    const detailA = await clientA.request('GET', `/api/v1/garments/${g1.id}`);
    assert.equal(detailA.status, 200);
    assert.deepEqual(detailA.json.data.aiAttributes, { detectedColor: 'white' });

    const rejectUploadInPut = await clientA.request('PUT', `/api/v1/garments/${g1.id}`, {
      csrfToken: csrfA,
      body: {
        uploadId: up2.uploadId,
        name: 'Intento cambiar foto',
        categoryId: topCat.id,
        mainColor: 'white',
      },
    });
    assert.equal(rejectUploadInPut.status, 400);

    const updG1 = await clientA.request('PUT', `/api/v1/garments/${g1.id}`, {
      csrfToken: csrfA,
      body: {
        name: 'Blusa blanca actualizada',
        categoryId: topCat.id,
        subcategoryId: null,
        mainColor: 'white',
        associatedStyles: ['minimalist'],
      },
    });
    assert.equal(updG1.status, 200);
    assert.equal(updG1.json.data.name, 'Blusa blanca actualizada');

    // PATCH status bajo sobre estándar { data: { id, status } }
    const patchStatus = await clientA.request('PATCH', `/api/v1/garments/${g1.id}/status`, {
      csrfToken: csrfA,
      body: { status: 'unavailable' },
    });
    assert.equal(patchStatus.status, 200);
    assert.deepEqual(patchStatus.json, { data: { id: g1.id, status: 'unavailable' } });

    const filterUnavail = await clientA.request('GET', '/api/v1/garments?status=unavailable');
    assert.equal(filterUnavail.json.data.length, 1);
    assert.equal(filterUnavail.json.data[0].id, g1.id);

    // Aislamiento: usuaria B recibe 404 en detalle, imagen, edición, status y eliminación de g1
    assert.equal((await clientB.request('GET', `/api/v1/garments/${g1.id}`)).status, 404);
    assert.equal((await clientB.request('GET', `/api/v1/garments/${g1.id}/image`)).status, 404);
    assert.equal(
      (await clientB.request('PATCH', `/api/v1/garments/${g1.id}/status`, { csrfToken: csrfB, body: { status: 'available' } }))
        .status,
      404
    );
    assert.equal((await clientB.request('DELETE', `/api/v1/garments/${g1.id}`, { csrfToken: csrfB })).status, 404);

    // Eliminación lógica de g1 -> sale de listado/detalle/edición, PERO su imagen sigue disponible para su propietaria
    const delG1 = await clientA.request('DELETE', `/api/v1/garments/${g1.id}`, { csrfToken: csrfA });
    assert.equal(delG1.status, 204);

    assert.equal((await clientA.request('GET', `/api/v1/garments/${g1.id}`)).status, 404);
    assert.equal(
      (await clientA.request('PATCH', `/api/v1/garments/${g1.id}/status`, { csrfToken: csrfA, body: { status: 'available' } }))
        .status,
      404
    );
    const listAfterDel = await clientA.request('GET', '/api/v1/garments');
    assert.equal(listAfterDel.json.data.length, 1);
    assert.equal(listAfterDel.json.data[0].id, g2.id);

    const histImgA = await clientA.request('GET', `/api/v1/garments/${g1.id}/image`, { binary: true });
    assert.equal(histImgA.status, 200);
    assert.equal(histImgA.headers.get('content-type'), 'image/jpeg');
    assert.equal(histImgA.headers.get('content-disposition'), 'inline');
    assert.ok(histImgA.buffer.length > 0);
  });

  it('consistencia, concurrencia (doble asociación), fallos parciales de disco/BD, limpieza concurrente y rate limiting', async () => {
    const client = new HttpSessionClient(mainBaseUrl);
    const { user, csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Conc',
      lastName: 'User',
      email: 'conc.m3@example.com',
    });

    const topCat = (await client.request('GET', '/api/v1/categories')).json.data[0];

    // 1. Doble asociación concurrente del mismo uploadId -> exactamente 1x 201 y 1x 409 UPLOAD_NOT_AVAILABLE
    const upRace = (await client.uploadImage(await makeTestPng(), 'race.png', 'image/png', { csrfToken })).json.data;
    const [r1, r2] = await Promise.all([
      client.request('POST', '/api/v1/garments', {
        csrfToken,
        body: { uploadId: upRace.uploadId, name: 'Race 1', categoryId: topCat.id, mainColor: 'black' },
      }),
      client.request('POST', '/api/v1/garments', {
        csrfToken,
        body: { uploadId: upRace.uploadId, name: 'Race 2', categoryId: topCat.id, mainColor: 'black' },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 409]);
    const conflictResp = r1.status === 409 ? r1 : r2;
    assert.equal(conflictResp.json.error.code, 'UPLOAD_NOT_AVAILABLE');

    // 2. Upload expirado -> 409 UPLOAD_NOT_AVAILABLE al intentar asociar y 404 al intentar previsualizar
    const upExp = (await client.uploadImage(await makeTestPng(), 'exp.png', 'image/png', { csrfToken })).json.data;
    await pool.query(`UPDATE archivos_subidos SET fecha_expiracion = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [
      upExp.uploadId,
    ]);

    assert.equal((await client.request('GET', upExp.imageUrl)).status, 404);
    const attachExp = await client.request('POST', '/api/v1/garments', {
      csrfToken,
      body: { uploadId: upExp.uploadId, name: 'Expirada', categoryId: topCat.id, mainColor: 'blue' },
    });
    assert.equal(attachExp.status, 409);
    assert.equal(attachExp.json.error.code, 'UPLOAD_NOT_AVAILABLE');

    // 3. Limpieza de temporales: no toca vigentes ni attached, conserva 'expired' ante fallo I/O y no reclama dos veces en concurrencia
    const upValid = (await client.uploadImage(await makeTestPng(), 'vigente.png', 'image/png', { csrfToken })).json.data;
    const upExp2 = (await client.uploadImage(await makeTestPng(), 'exp2.png', 'image/png', { csrfToken })).json.data;
    await pool.query(`UPDATE archivos_subidos SET fecha_expiracion = NOW() - INTERVAL '5 minutes' WHERE id = $1`, [
      upExp2.uploadId,
    ]);

    // Simular fallo de I/O en delete sobre upExp -> debe quedar en 'expired'
    const expKey = (await pool.query('SELECT storage_key FROM archivos_subidos WHERE id = $1', [upExp.uploadId])).rows[0]
      .storage_key;
    const flakyStorage = {
      ...storageService,
      async delete(key) {
        if (key === expKey) {
          throw new Error('Simulated disk I/O error');
        }
        return storageService.delete(key);
      },
    };

    // Dos ejecuciones simultáneas de cleanupExpiredUploads
    const [clean1, clean2] = await Promise.all([
      cleanupExpiredUploads({ pool, storageService: flakyStorage }),
      cleanupExpiredUploads({ pool, storageService: flakyStorage }),
    ]);
    assert.equal(clean1.claimedCount + clean2.claimedCount, 2, 'Cada archivo expirado debe reclamarse exactamente una vez');
    assert.equal(clean1.deletedCount + clean2.deletedCount, 1);
    assert.equal(clean1.failedCount + clean2.failedCount, 1);

    const statesAfterClean = (
      await pool.query('SELECT id, estado FROM archivos_subidos WHERE id = ANY($1::bigint[])', [
        [upExp.uploadId, upExp2.uploadId, upValid.uploadId, upRace.uploadId],
      ])
    ).rows;
    const stateById = Object.fromEntries(statesAfterClean.map((r) => [String(r.id), r.estado]));
    assert.equal(stateById[upExp.uploadId], 'expired');
    assert.equal(stateById[upExp2.uploadId], 'deleted');
    assert.equal(stateById[upValid.uploadId], 'temporary');
    assert.equal(stateById[upRace.uploadId], 'attached');

    // Reintento limpio con retryExpired: true ahora elimina upExp y lo marca 'deleted'
    const retryRes = await cleanupExpiredUploads({ pool, storageService, retryExpired: true });
    assert.equal(retryRes.deletedCount, 1);
    assert.equal(await storageService.exists(expKey), false);
    assert.equal(
      (await pool.query('SELECT estado FROM archivos_subidos WHERE id = $1', [upExp.uploadId])).rows[0].estado,
      'deleted'
    );

    // 4. Fallo en INSERT tras escritura física -> debe borrar inmediatamente el archivo huérfano del disco
    const failDbDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clawset-m3-faildb-'));
    let failDbServer;
    try {
      const failDbStorage = createStorageService({ envConfig: baseTestEnv, baseDir: failDbDir });
      const baseRepo = createWardrobeRepository(pool);
      const failingRepo = {
        ...baseRepo,
        async createTemporaryUpload() {
          throw new Error('Simulated DB insert failure');
        },
      };
      const failDbApp = createApp({
        pool,
        envConfig: baseTestEnv,
        storageService: failDbStorage,
        wardrobeRepository: failingRepo,
      });
      const started = await listenOnEphemeralPort(failDbApp);
      failDbServer = started.server;

      const cFailDb = new HttpSessionClient(started.baseUrl);
      const { csrfToken: cFailCsrf } = await cFailDb.registerAndRefreshCsrf({
        name: 'FailDb',
        lastName: 'User',
        email: 'faildb.m3@example.com',
      });
      const failResp = await cFailDb.uploadImage(await makeTestPng(), 'huérfano.png', 'image/png', {
        csrfToken: cFailCsrf,
      });
      assert.equal(failResp.status, 500);
      assert.equal(failResp.json.error.code, 'INTERNAL_ERROR');

      const leftoverFiles = await fsp.readdir(failDbDir);
      assert.equal(leftoverFiles.length, 0, 'No debe quedar ningún archivo físico huérfano tras fallo de INSERT');
    } finally {
      await closeServer(failDbServer);
      await fsp.rm(failDbDir, { recursive: true, force: true });
    }

    // 5. Fallo de almacenamiento en disco -> no deja registros en PostgreSQL
    let failDiskServer;
    try {
      const failingDiskStorage = createStorageService({
        envConfig: baseTestEnv,
        driver: {
          async save() {
            throw new Error('Simulated ENOSPC');
          },
          async delete() {
            return false;
          },
          async getReadStream() {
            throw new Error('N/A');
          },
          async read() {
            throw new Error('N/A');
          },
          async exists() {
            return false;
          },
        },
      });
      const failDiskApp = createApp({
        pool,
        envConfig: baseTestEnv,
        storageService: failingDiskStorage,
      });
      const started = await listenOnEphemeralPort(failDiskApp);
      failDiskServer = started.server;

      const cDisk = new HttpSessionClient(started.baseUrl);
      const { user: uDisk, csrfToken: csrfDisk } = await cDisk.registerAndRefreshCsrf({
        name: 'FailDisk',
        lastName: 'User',
        email: 'faildisk.m3@example.com',
      });
      const diskResp = await cDisk.uploadImage(await makeTestPng(), 'enospc.png', 'image/png', {
        csrfToken: csrfDisk,
      });
      assert.equal(diskResp.status, 500);
      const countDisk = (
        await pool.query('SELECT COUNT(*)::int AS c FROM archivos_subidos WHERE usuario_id = $1', [uDisk.id])
      ).rows[0].c;
      assert.equal(countDisk, 0, 'No debe insertarse fila en archivos_subidos si falla el almacenamiento físico');
    } finally {
      await closeServer(failDiskServer);
    }

    // 6. Rate limiting en POST /api/v1/uploads/garments (por usuaria: 2; por IP: 3)
    const cRl1 = new HttpSessionClient(rlBaseUrl);
    const { user: uRl1, csrfToken: csrfRl1 } = await cRl1.registerAndRefreshCsrf({
      name: 'Rl1',
      lastName: 'User',
      email: 'rl1.upload@example.com',
    });
    const pngBuf = await makeTestPng();
    const ipHeader = { 'X-Forwarded-For': '198.51.100.77' };

    assert.equal((await cRl1.uploadImage(pngBuf, '1.png', 'image/png', { csrfToken: csrfRl1, headers: ipHeader })).status, 201);
    assert.equal((await cRl1.uploadImage(pngBuf, '2.png', 'image/png', { csrfToken: csrfRl1, headers: ipHeader })).status, 201);

    // 3.ª subida de la misma usuaria (aunque cambie IP) -> 429 por límite por usuaria
    const thirdUser = await cRl1.uploadImage(pngBuf, '3.png', 'image/png', {
      csrfToken: csrfRl1,
      headers: { 'X-Forwarded-For': '198.51.100.88' },
    });
    assert.equal(thirdUser.status, 429);
    assert.equal(thirdUser.json.error.code, 'RATE_LIMIT_EXCEEDED');

    // Verificar que no quedó un 3.er registro en BD para uRl1
    const countRl1 = (
      await pool.query('SELECT COUNT(*)::int AS c FROM archivos_subidos WHERE usuario_id = $1', [uRl1.id])
    ).rows[0].c;
    assert.equal(countRl1, 2);

    // Segunda usuaria desde la MISMA IP 198.51.100.77: la 1.ª pasa (total IP = 3) y la 2.ª cae por límite IP (429)
    const cRl2 = new HttpSessionClient(rlBaseUrl);
    const { csrfToken: csrfRl2 } = await cRl2.registerAndRefreshCsrf({
      name: 'Rl2',
      lastName: 'User',
      email: 'rl2.upload@example.com',
    });
    assert.equal((await cRl2.uploadImage(pngBuf, 'a.png', 'image/png', { csrfToken: csrfRl2, headers: ipHeader })).status, 201);
    const ipLimited = await cRl2.uploadImage(pngBuf, 'b.png', 'image/png', { csrfToken: csrfRl2, headers: ipHeader });
    assert.equal(ipLimited.status, 429);
    assert.equal(ipLimited.json.error.code, 'RATE_LIMIT_EXCEEDED');

    assert.ok(user.id);
  });
});
