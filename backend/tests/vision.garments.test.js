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
const TEST_DB_NAME = 'clawset_test_vision_8a';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const { createStorageService } = require('../src/shared/storage/storage.service');
const { createGeminiVisionProvider } = require('../src/modules/intelligence/providers/geminiVision.provider');
const { createDisabledVisionProvider } = require('../src/modules/intelligence/providers/disabledVision.provider');
const { VISION_ERROR_CODES, VisionProviderError } = require('../src/modules/intelligence/providers/visionProvider.contract');
const { normalizeVisionAttributes } = require('../src/modules/intelligence/vision/visionResponseNormalizer');

const SAMPLE_CATEGORIES = [
  { id: '1', code: 'tops_blouses', name: 'Polos y blusas', outfitRole: 'upper_body' },
  { id: '2', code: 'pants_jeans', name: 'Pantalones y jeans', outfitRole: 'lower_body' },
  { id: '3', code: 'skirts_shorts', name: 'Faldas y shorts', outfitRole: 'lower_body' },
  { id: '4', code: 'dresses_jumpsuits', name: 'Vestidos y enterizos', outfitRole: 'full_body' },
  { id: '5', code: 'jackets_coats', name: 'Chaquetas y abrigos', outfitRole: 'outerwear' },
  { id: '6', code: 'footwear', name: 'Calzado', outfitRole: 'footwear' },
  { id: '7', code: 'accessories', name: 'Accesorios', outfitRole: 'accessory' },
];

const SILENT_LOGGER = { error() {}, warn() {} };

function buildBaseEnvSource(overrides = {}) {
  return {
    PORT: '3000',
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/clawset_dev',
    CORS_ORIGIN: 'http://localhost:5500',
    SESSION_SECRET: 'a_very_secure_random_secret_string_for_tests_12345',
    SESSION_TTL_HOURS: '24',
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_PATH: './private_storage',
    MAX_IMAGE_SIZE_BYTES: '5242880',
    TEMP_UPLOAD_TTL_MINUTES: '60',
    ...overrides,
  };
}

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

async function uploadTempPng(client, csrf, pngBuffer) {
  const fd = new FormData();
  fd.append('image', new Blob([pngBuffer], { type: 'image/png' }), 'prenda.png');
  const res = await client.request('POST', '/api/v1/uploads/garments', {
    csrfToken: csrf,
    formData: fd,
  });
  assert.equal(res.status, 201);
  return res.body.data;
}

// ── 1. PRUEBAS UNITARIAS DE CONFIGURACIÓN ──────────────────────────────────

describe('Etapa 8A — Configuración de visión artificial (env.js)', () => {
  it('usa disabled como proveedor predeterminado seguro y defaults esperados', () => {
    const cfg = loadEnv(buildBaseEnvSource());
    assert.equal(cfg.vision.provider, 'disabled');
    assert.equal(cfg.vision.enabled, false);
    assert.equal(cfg.vision.apiKey, null);
    assert.equal(cfg.vision.model, 'gemini-3.8-flash');
    assert.equal(cfg.vision.timeoutMs, 15000);
  });

  it('desactiva de forma segura gemini sin clave o con marcador de ejemplo en development/test', () => {
    const noKey = loadEnv(
      buildBaseEnvSource({
        NODE_ENV: 'test',
        AI_VISION_PROVIDER: 'gemini',
        AI_VISION_PROVIDER_API_KEY: '',
      })
    );
    assert.equal(noKey.vision.provider, 'gemini');
    assert.equal(noKey.vision.enabled, false);
    assert.equal(noKey.vision.apiKey, null);

    const placeholderKey = loadEnv(
      buildBaseEnvSource({
        NODE_ENV: 'test',
        AI_VISION_PROVIDER: 'gemini',
        AI_VISION_PROVIDER_API_KEY: 'REEMPLAZAR_POR_TU_API_KEY',
      })
    );
    assert.equal(placeholderKey.vision.enabled, false);
    assert.equal(placeholderKey.vision.apiKey, null);
  });

  it('habilita gemini cuando existe clave válida, timeout válido y modelo válido', () => {
    const cfg = loadEnv(
      buildBaseEnvSource({
        AI_VISION_PROVIDER: 'gemini',
        AI_VISION_PROVIDER_API_KEY: 'AIzaSyFakeUnitTestKeyNotReal000000000',
        AI_VISION_MODEL: 'gemini-3.8-flash',
        AI_VISION_TIMEOUT_MS: '12000',
      })
    );
    assert.equal(cfg.vision.provider, 'gemini');
    assert.equal(cfg.vision.enabled, true);
    assert.equal(cfg.vision.model, 'gemini-3.8-flash');
    assert.equal(cfg.vision.timeoutMs, 12000);
    assert.ok(cfg.vision.apiKey);
  });

  it('rechaza proveedor desconocido, timeout fuera de rango, modelo inválido y production sin clave', () => {
    assert.throws(
      () => loadEnv(buildBaseEnvSource({ AI_VISION_PROVIDER: 'unknown_provider' })),
      /AI_VISION_PROVIDER/
    );

    assert.throws(
      () => loadEnv(buildBaseEnvSource({ AI_VISION_TIMEOUT_MS: '1000' })),
      /AI_VISION_TIMEOUT_MS/
    );
    assert.throws(
      () => loadEnv(buildBaseEnvSource({ AI_VISION_TIMEOUT_MS: '60000' })),
      /AI_VISION_TIMEOUT_MS/
    );

    assert.throws(
      () => loadEnv(buildBaseEnvSource({ AI_VISION_MODEL: 'modelo invalido!' })),
      /AI_VISION_MODEL/
    );

    // En producción, gemini sin clave válida debe fallar al arrancar
    assert.throws(
      () =>
        loadEnv(
          buildBaseEnvSource({
            NODE_ENV: 'production',
            CORS_ORIGIN: 'https://clawset.example.com',
            SESSION_SECRET: 'prod_secret_cryptographically_strong_value_99999',
            AI_VISION_PROVIDER: 'gemini',
            AI_VISION_PROVIDER_API_KEY: '',
          })
        ),
      /AI_VISION_PROVIDER_API_KEY/
    );
  });
});

// ── 2. PRUEBAS UNITARIAS DE PROVEEDOR GEMINI Y NORMALIZADOR ────────────────

describe('Etapa 8A — Proveedor Gemini REST (fetch simulado) y normalizador puro', () => {
  it('invoca generateContent con cabecera x-goog-api-key (sin ?key= ni store) y normaliza respuesta válida', async () => {
    let capturedUrl = null;
    let capturedOptions = null;

    const fakeFetch = async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        categoryCode: 'jackets_coats',
                        subcategory: 'Blazer estructurado',
                        mainColor: 'beige',
                        secondaryColors: ['beige', 'white', 'color_inventado'],
                        pattern: 'Liso',
                        estimatedMaterial: 'Lino',
                        associatedStyles: ['minimalist', 'urban', 'streetwear'],
                        seasons: ['spring', 'autumn', 'monsoon'],
                      }),
                    },
                  ],
                },
              },
            ],
          };
        },
      };
    };

    const provider = createGeminiVisionProvider({
      apiKey: 'AIzaSyFakeSecretDoNotLeak123456',
      model: 'gemini-3.8-flash',
      timeoutMs: 10000,
      fetchImpl: fakeFetch,
      logger: SILENT_LOGGER,
    });

    const result = await provider.analyzeGarmentImage({
      buffer: Buffer.from([1, 2, 3, 4]),
      mimeType: 'image/png',
      categories: SAMPLE_CATEGORIES,
    });

    assert.equal(
      capturedUrl,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent'
    );
    assert.equal(capturedUrl.includes('key='), false);
    assert.equal(capturedOptions.headers['x-goog-api-key'], 'AIzaSyFakeSecretDoNotLeak123456');

    const sentBody = JSON.parse(capturedOptions.body);
    assert.equal(sentBody.store, undefined);
    assert.equal(sentBody.generationConfig.store, undefined);
    assert.equal(sentBody.generationConfig.responseMimeType, 'application/json');
    assert.ok(sentBody.generationConfig.responseSchema);

    // DTO normalizado: descarta valores inventados, evita repetir mainColor en secondaryColors y deja confidence en null
    assert.equal(result.suggestedCategoryId, '5');
    assert.equal(result.category, 'Chaquetas y abrigos');
    assert.equal(result.subcategory, 'Blazer estructurado');
    assert.equal(result.mainColor, 'beige');
    assert.deepEqual(result.secondaryColors, ['white']);
    assert.equal(result.pattern, 'Liso');
    assert.equal(result.estimatedMaterial, 'Lino');
    assert.deepEqual(result.associatedStyles, ['minimalist', 'streetwear']);
    assert.deepEqual(result.seasons, ['spring', 'autumn']);
    assert.equal(result.confidence, null);
    assert.equal(result.requiresUserConfirmation, true);
  });

  it('normaliza atributos incompletos, categorías desconocidas, colores fuera de catálogo y confianza calibrada vs no calibrada', () => {
    const uncalibrated = normalizeVisionAttributes(
      {
        categoryCode: 'invented_category',
        mainColor: 'turquoise_neon',
        secondaryColors: ['black', 'black', 'neon'],
        associatedStyles: ['urban', 'classic'],
        seasons: [],
        confidence: { category: 0.99, mainColor: 0.85 },
      },
      { categories: SAMPLE_CATEGORIES, calibratedConfidence: false }
    );

    assert.equal(uncalibrated.suggestedCategoryId, null);
    assert.equal(uncalibrated.category, null);
    assert.equal(uncalibrated.mainColor, null);
    assert.deepEqual(uncalibrated.secondaryColors, ['black']);
    assert.deepEqual(uncalibrated.associatedStyles, ['classic']);
    assert.equal(uncalibrated.confidence, null);
    assert.equal(uncalibrated.requiresUserConfirmation, true);

    const calibrated = normalizeVisionAttributes(
      {
        category: 'Calzado',
        mainColor: 'white',
        confidence: { category: 0.92, mainColor: 1.5, estimatedMaterial: 0.45 },
      },
      { categories: SAMPLE_CATEGORIES, calibratedConfidence: true }
    );

    assert.equal(calibrated.suggestedCategoryId, '6');
    assert.equal(calibrated.category, 'Calzado');
    assert.deepEqual(calibrated.confidence, {
      category: 0.92,
      mainColor: null,
      estimatedMaterial: 0.45,
    });
  });

  it('clasifica correctamente errores 401/403, 429, 5xx, timeout, JSON inválido y proveedor desactivado sin filtrar secretos', async () => {
    const loggedEntries = [];
    const spyLogger = {
      error(msg, meta) {
        loggedEntries.push({ msg, meta });
      },
    };
    const secret = 'AIzaSyTopSecretNeverLog99999';

    async function assertProviderError(fetchImpl, expectedCode) {
      const provider = createGeminiVisionProvider({
        apiKey: secret,
        model: 'gemini-3.8-flash',
        timeoutMs: 5000,
        fetchImpl,
        logger: spyLogger,
      });

      await assert.rejects(
        provider.analyzeGarmentImage({
          buffer: Buffer.from([1, 2, 3]),
          mimeType: 'image/png',
          categories: SAMPLE_CATEGORIES,
        }),
        (err) => err instanceof VisionProviderError && err.code === expectedCode
      );
    }

    // 401 y 403 -> AUTH_ERROR
    await assertProviderError(async () => ({ ok: false, status: 401 }), VISION_ERROR_CODES.AUTH_ERROR);
    await assertProviderError(async () => ({ ok: false, status: 403 }), VISION_ERROR_CODES.AUTH_ERROR);

    // 429 -> QUOTA_EXCEEDED
    await assertProviderError(async () => ({ ok: false, status: 429 }), VISION_ERROR_CODES.QUOTA_EXCEEDED);

    // 5xx -> PROVIDER_UNAVAILABLE
    await assertProviderError(async () => ({ ok: false, status: 503 }), VISION_ERROR_CODES.PROVIDER_UNAVAILABLE);

    // Timeout -> TIMEOUT
    await assertProviderError(async () => {
      const err = new Error('Timed out');
      err.name = 'TimeoutError';
      throw err;
    }, VISION_ERROR_CODES.TIMEOUT);

    // Respuesta HTTP sin JSON parseable -> INVALID_RESPONSE
    await assertProviderError(
      async () => ({
        ok: true,
        status: 200,
        async json() {
          throw new SyntaxError('Unexpected token');
        },
      }),
      VISION_ERROR_CODES.INVALID_RESPONSE
    );

    // Texto JSON malformado en candidate -> INVALID_RESPONSE
    await assertProviderError(
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return { candidates: [{ content: { parts: [{ text: '{malformed json' }] } }] };
        },
      }),
      VISION_ERROR_CODES.INVALID_RESPONSE
    );

    // Respuesta sin candidates -> INVALID_RESPONSE
    await assertProviderError(
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return { candidates: [] };
        },
      }),
      VISION_ERROR_CODES.INVALID_RESPONSE
    );

    // Ningún log debe contener el secreto
    assert.equal(JSON.stringify(loggedEntries).includes(secret), false);

    // Proveedor desactivado
    const disabled = createDisabledVisionProvider();
    await assert.rejects(
      disabled.analyzeGarmentImage({ buffer: Buffer.from([1]), mimeType: 'image/png', categories: [] }),
      (err) => err instanceof VisionProviderError && err.code === VISION_ERROR_CODES.PROVIDER_DISABLED
    );
  });
});

// ── 3. PRUEBAS DE INTEGRACIÓN DEL ENDPOINT, CACHÉ, CONCURRENCIA Y GUARDADO ─

describe('Etapa 8A — Endpoint POST /api/v1/garments/analyze-image e integración M3 (base aislada)', () => {
  let adminUrl;
  let testDbUrl;
  let testPool;
  let tempStorageDir;
  let testEnv;
  let samplePng;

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

    tempStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clawset-vision-8a-'));
    testEnv = loadEnv({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_PATH: tempStorageDir,
      AI_VISION_PROVIDER: 'disabled',
    });

    samplePng = await sharp({
      create: { width: 200, height: 260, channels: 4, background: { r: 245, g: 240, b: 250, alpha: 1 } },
    })
      .png()
      .toBuffer();
  });

  after(async () => {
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

  it('valida seguridad, propiedad, vigencia, expiración, archivo consumido, proveedor desactivado y fallback manual', async () => {
    const storageService = createStorageService({ envConfig: testEnv });
    const app = createApp({
      pool: testPool,
      envConfig: testEnv,
      storageService,
      visionProvider: createDisabledVisionProvider(),
      rateLimitConfig: { visionUserMax: 50, visionIpMax: 100, uploadUserMax: 50, uploadIpMax: 100 },
    });
    const { server, baseUrl } = await startServer(app);

    try {
      // 1. Anónimo -> 401
      const anon = new HttpSessionClient(baseUrl);
      const anonCsrf = await anon.getCsrfToken();
      const unauth = await anon.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: anonCsrf,
        body: { uploadId: '1' },
      });
      assert.equal(unauth.status, 401);

      const userA = await registerAndAuthenticate(baseUrl, {
        name: 'Marina',
        lastName: 'Visión',
        email: 'marina.vision@clawset.test',
        password: 'Clave segura etapa 8a!',
      });
      const userB = await registerAndAuthenticate(baseUrl, {
        name: 'Laura',
        lastName: 'Ajena',
        email: 'laura.ajena@clawset.test',
        password: 'Clave segura etapa 8a!',
      });

      // 2. Sin CSRF -> 403
      const noCsrf = await userA.client.request('POST', '/api/v1/garments/analyze-image', {
        body: { uploadId: '1' },
      });
      assert.equal(noCsrf.status, 403);
      assert.equal(noCsrf.body.error.code, 'CSRF_TOKEN_INVALID');

      // 3. uploadId inválido -> 400
      const badId = await userA.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: userA.csrf,
        body: { uploadId: 'not-a-number' },
      });
      assert.equal(badId.status, 400);

      // 4. Archivo inexistente -> 404
      const missing = await userA.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: userA.csrf,
        body: { uploadId: '999999' },
      });
      assert.equal(missing.status, 404);

      // 5. Subir imagen de Usuaria A; Usuaria B intenta analizarla -> 404
      const uploadA = await uploadTempPng(userA.client, userA.csrf, samplePng);
      const crossUser = await userB.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: userB.csrf,
        body: { uploadId: uploadA.uploadId },
      });
      assert.equal(crossUser.status, 404);

      // 6. Proveedor desactivado -> 503 IMAGE_ANALYSIS_FAILED y fallback manual conserva uploadId
      const disabledRes = await userA.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: userA.csrf,
        body: { uploadId: uploadA.uploadId },
      });
      assert.equal(disabledRes.status, 503);
      assert.equal(disabledRes.body.error.code, 'IMAGE_ANALYSIS_FAILED');

      const manualCreate = await userA.client.request('POST', '/api/v1/garments', {
        csrfToken: userA.csrf,
        body: {
          uploadId: uploadA.uploadId,
          name: 'Blusa manual tras 503',
          categoryId: '1',
          mainColor: 'white',
        },
      });
      assert.equal(manualCreate.status, 201);
      assert.equal(manualCreate.body.data.aiAttributes, null);

      // 7. Archivo ya consumido (attached) -> 409 UPLOAD_NOT_AVAILABLE
      const attachedRes = await userA.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: userA.csrf,
        body: { uploadId: uploadA.uploadId },
      });
      assert.equal(attachedRes.status, 409);
      assert.equal(attachedRes.body.error.code, 'UPLOAD_NOT_AVAILABLE');

      // 8. Archivo expirado -> 409 UPLOAD_NOT_AVAILABLE
      const uploadExp = await uploadTempPng(userA.client, userA.csrf, samplePng);
      await testPool.query(
        `UPDATE archivos_subidos SET fecha_expiracion = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
        [uploadExp.uploadId]
      );
      const expiredRes = await userA.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: userA.csrf,
        body: { uploadId: uploadExp.uploadId },
      });
      assert.equal(expiredRes.status, 409);
      assert.equal(expiredRes.body.error.code, 'UPLOAD_NOT_AVAILABLE');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('cubre análisis exitoso, caché, concurrencia single-flight, reintento tras fallo, corrección manual preservada y rate limit', async () => {
    let providerCalls = 0;
    let shouldFailNext = false;
    let delayMs = 0;

    const mockVisionProvider = {
      name: 'mock-gemini',
      isEnabled: true,
      async analyzeGarmentImage({ buffer, mimeType, categories }) {
        assert.ok(Buffer.isBuffer(buffer) && buffer.length > 0);
        assert.equal(mimeType, 'image/png');
        assert.equal(categories.length, 7);
        providerCalls += 1;

        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }

        if (shouldFailNext) {
          shouldFailNext = false;
          throw new VisionProviderError(
            VISION_ERROR_CODES.PROVIDER_UNAVAILABLE,
            'Fallo transitorio simulado',
            { provider: 'mock-gemini', httpStatus: 503 }
          );
        }

        return {
          categoryCode: 'tops_blouses',
          subcategory: 'Blusa blanca',
          mainColor: 'white',
          secondaryColors: ['beige'],
          pattern: 'Liso',
          estimatedMaterial: 'Algodón',
          associatedStyles: ['minimalist', 'casual'],
          seasons: ['spring', 'summer'],
          confidence: null,
        };
      },
    };

    const storageService = createStorageService({ envConfig: testEnv });
    const app = createApp({
      pool: testPool,
      envConfig: testEnv,
      storageService,
      visionProvider: mockVisionProvider,
      rateLimitConfig: { visionUserMax: 20, visionIpMax: 40, uploadUserMax: 50, uploadIpMax: 100 },
    });
    const { server, baseUrl } = await startServer(app);

    try {
      const user = await registerAndAuthenticate(baseUrl, {
        name: 'Andrea',
        lastName: 'Confirmación',
        email: 'andrea.conf@clawset.test',
        password: 'Clave segura etapa 8a!',
      });

      // A. Reintento seguro tras fallo (fallo no se cachea; segundo intento sí)
      const uploadRetry = await uploadTempPng(user.client, user.csrf, samplePng);
      shouldFailNext = true;
      const failRes = await user.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: user.csrf,
        body: { uploadId: uploadRetry.uploadId },
      });
      assert.equal(failRes.status, 503);
      assert.equal(failRes.body.error.code, 'IMAGE_ANALYSIS_FAILED');
      assert.equal(providerCalls, 1);

      const dbAfterFail = await testPool.query(
        'SELECT atributos_ia_preliminares FROM archivos_subidos WHERE id = $1',
        [uploadRetry.uploadId]
      );
      assert.equal(dbAfterFail.rows[0].atributos_ia_preliminares, null);

      const retryOk = await user.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: user.csrf,
        body: { uploadId: uploadRetry.uploadId },
      });
      assert.equal(retryOk.status, 200);
      assert.equal(retryOk.body.data.requiresUserConfirmation, true);
      assert.equal(retryOk.body.data.suggestedAttributes.suggestedCategoryId, '1');
      assert.equal(retryOk.body.data.suggestedAttributes.category, 'Polos y blusas');
      assert.equal(retryOk.body.data.suggestedAttributes.confidence, null);
      assert.equal(providerCalls, 2);

      // Confirmar que NO se creó ninguna prenda automáticamente
      const garmentsBeforeConfirm = await testPool.query(
        'SELECT COUNT(*)::int AS c FROM prendas WHERE usuario_id = $1',
        [user.user.id]
      );
      assert.equal(garmentsBeforeConfirm.rows[0].c, 0);

      // B. Caché: llamada repetida al mismo uploadId NO vuelve a llamar al proveedor
      const cachedRes = await user.client.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: user.csrf,
        body: { uploadId: uploadRetry.uploadId },
      });
      assert.equal(cachedRes.status, 200);
      assert.equal(providerCalls, 2);
      assert.deepEqual(cachedRes.body.data.suggestedAttributes, retryOk.body.data.suggestedAttributes);

      // C. Confirmación con corrección manual: conserva correcciones de la usuaria + copia atributos_ia
      const savedGarment = await user.client.request('POST', '/api/v1/garments', {
        csrfToken: user.csrf,
        body: {
          uploadId: uploadRetry.uploadId,
          name: 'Camisa de lino corregida',
          categoryId: '1',
          mainColor: 'beige', // corregido respecto a white sugerido por IA
          secondaryColors: ['white'],
          material: 'Lino puro', // corregido respecto a Algodón estimado
          pattern: 'Rayas finas',
          associatedStyles: ['classic', 'streetwear'],
          seasons: ['all_season'],
        },
      });
      assert.equal(savedGarment.status, 201);
      assert.equal(savedGarment.body.data.mainColor, 'beige');
      assert.equal(savedGarment.body.data.material, 'Lino puro');
      assert.equal(savedGarment.body.data.aiAttributes.mainColor, 'white');
      assert.equal(savedGarment.body.data.aiAttributes.estimatedMaterial, 'Algodón');

      const detailRes = await user.client.request('GET', `/api/v1/garments/${savedGarment.body.data.id}`);
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.body.data.mainColor, 'beige');
      assert.equal(detailRes.body.data.aiAttributes.estimatedMaterial, 'Algodón');

      // D. Concurrencia sobre el mismo uploadId: 3 llamadas simultáneas -> 1 sola invocación al proveedor
      const uploadConc = await uploadTempPng(user.client, user.csrf, samplePng);
      const callsBeforeConc = providerCalls;
      delayMs = 120;

      const [c1, c2, c3] = await Promise.all([
        user.client.request('POST', '/api/v1/garments/analyze-image', {
          csrfToken: user.csrf,
          body: { uploadId: uploadConc.uploadId },
        }),
        user.client.request('POST', '/api/v1/garments/analyze-image', {
          csrfToken: user.csrf,
          body: { uploadId: uploadConc.uploadId },
        }),
        user.client.request('POST', '/api/v1/garments/analyze-image', {
          csrfToken: user.csrf,
          body: { uploadId: uploadConc.uploadId },
        }),
      ]);
      delayMs = 0;

      assert.equal(c1.status, 200);
      assert.equal(c2.status, 200);
      assert.equal(c3.status, 200);
      assert.equal(providerCalls, callsBeforeConc + 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // E. Rate limiting específico del endpoint de visión (max 2)
    const rlApp = createApp({
      pool: testPool,
      envConfig: testEnv,
      storageService,
      visionProvider: createDisabledVisionProvider(),
      rateLimitConfig: { visionUserMax: 2, visionIpMax: 10 },
    });
    const rlStarted = await startServer(rlApp);
    try {
      const rlClient = new HttpSessionClient(rlStarted.baseUrl);
      const c0 = await rlClient.getCsrfToken();
      await rlClient.request('POST', '/api/v1/auth/login', {
        csrfToken: c0,
        body: { email: 'andrea.conf@clawset.test', password: 'Clave segura etapa 8a!' },
      });
      const c1 = await rlClient.getCsrfToken();

      const r1 = await rlClient.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: c1,
        body: { uploadId: '999999' },
      });
      const r2 = await rlClient.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: c1,
        body: { uploadId: '999999' },
      });
      const r3 = await rlClient.request('POST', '/api/v1/garments/analyze-image', {
        csrfToken: c1,
        body: { uploadId: '999999' },
      });

      assert.equal(r1.status, 404);
      assert.equal(r2.status, 404);
      assert.equal(r3.status, 429);
      assert.equal(r3.body.error.code, 'RATE_LIMIT_EXCEEDED');
    } finally {
      await new Promise((resolve) => rlStarted.server.close(resolve));
    }
  });
});
