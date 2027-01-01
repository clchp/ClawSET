'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Readable } = require('node:stream');
const sharp = require('sharp');
const ConnectionParameters = require('pg/lib/connection-parameters');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} = require('@aws-sdk/client-s3');

process.env.NODE_ENV = 'test';

const { loadEnv } = require('../src/config/env');
const {
  resolveDatabaseSslConfig,
  buildDatabasePoolConfig,
  closeDatabasePool,
} = require('../src/config/database');
const {
  createS3StorageDriver,
  buildS3ClientConfig,
} = require('../src/shared/storage/s3Storage.driver');
const {
  DB_CONNECT_MAX_ATTEMPTS,
  DB_CONNECT_RETRY_DELAY_MS,
  connectDatabaseWithRetry,
} = require('../src/server');
const { createStorageService } = require('../src/shared/storage/storage.service');
const {
  createExpiredUploadsCleanupScheduler,
} = require('../src/shared/storage/cleanupExpiredUploads');
const { createWardrobeService } = require('../src/modules/wardrobe/wardrobe.service');
const {
  sendPrivateImageStream: sendWardrobeImageStream,
} = require('../src/modules/wardrobe/wardrobe.controller');
const {
  sendPrivateImageStream: sendOutfitImageStream,
} = require('../src/modules/outfits/outfits.controller');
const { createApp } = require('../src/app');

const REPO_ROOT = path.resolve(__dirname, '../..');
const BACKEND_ROOT = path.resolve(__dirname, '..');

function buildProdEnvSource(overrides = {}) {
  return {
    PORT: '10000',
    NODE_ENV: 'production',
    DATABASE_URL:
      'postgresql://demo_user:demo_pass@ep-cool-lake-12345.us-east-2.aws.neon.tech/clawset_demo?sslmode=require',
    CORS_ORIGIN: 'https://clawset-demo.onrender.com',
    SESSION_SECRET: '9c4a8f1e7b2d6053a1e4c9f8b2d074615e8a3c9f1b4d7026e5a8c1f3d6b90472',
    SESSION_TTL_HOURS: '24',
    TRUST_PROXY: '1',
    STORAGE_DRIVER: 's3',
    S3_ENDPOINT: 'https://demoaccount123.r2.cloudflarestorage.com',
    S3_BUCKET: 'clawset-private-demo',
    S3_REGION: 'auto',
    S3_ACCESS_KEY_ID: 'r2_demo_access_key_id_0001',
    S3_SECRET_ACCESS_KEY: 'r2_demo_secret_access_key_0001_synthetic',
    S3_KEY_PREFIX: 'demo',
    AI_VISION_PROVIDER: 'disabled',
    AI_VISION_PROVIDER_API_KEY: '',
    EXTERNAL_PRODUCTS_PROVIDER: 'disabled',
    ...overrides,
  };
}

/**
 * Cliente S3/R2 simulado en memoria (sin llamadas de red ni buckets reales).
 */
function createInMemoryS3Client() {
  const objects = new Map();
  const sentCommands = [];

  return {
    objects,
    sentCommands,
    async send(command) {
      sentCommands.push(command);

      if (command instanceof PutObjectCommand) {
        const { Bucket, Key, Body, ContentType, CacheControl, ACL, IfNoneMatch } = command.input;
        const mapKey = `${Bucket}/${Key}`;
        if (IfNoneMatch === '*' && objects.has(mapKey)) {
          const err = new Error('At least one of the pre-conditions you specified did not hold');
          err.name = 'PreconditionFailed';
          err.$metadata = { httpStatusCode: 412 };
          throw err;
        }
        objects.set(mapKey, {
          body: Buffer.isBuffer(Body) ? Buffer.from(Body) : Buffer.from(Body),
          contentType: ContentType,
          cacheControl: CacheControl,
          acl: ACL,
          ifNoneMatch: IfNoneMatch,
        });
        return { ETag: '"mock-etag"' };
      }

      if (command instanceof GetObjectCommand) {
        const { Bucket, Key } = command.input;
        const entry = objects.get(`${Bucket}/${Key}`);
        if (!entry) {
          const err = new Error('The specified key does not exist.');
          err.name = 'NoSuchKey';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {
          ContentType: entry.contentType,
          Body: Readable.from([Buffer.from(entry.body)]),
        };
      }

      if (command instanceof HeadObjectCommand) {
        const { Bucket, Key } = command.input;
        if (!objects.has(`${Bucket}/${Key}`)) {
          const err = new Error('Not Found');
          err.name = 'NotFound';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return { ContentLength: objects.get(`${Bucket}/${Key}`).body.length };
      }

      if (command instanceof DeleteObjectCommand) {
        const { Bucket, Key } = command.input;
        if (!objects.has(`${Bucket}/${Key}`)) {
          const err = new Error('NoSuchKey');
          err.name = 'NoSuchKey';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        objects.delete(`${Bucket}/${Key}`);
        return {};
      }

      throw new Error(`Comando S3 no esperado en prueba: ${command.constructor.name}`);
    },
  };
}

async function createSamplePngBuffer() {
  return sharp({
    create: {
      width: 64,
      height: 64,
      channels: 4,
      background: { r: 185, g: 166, b: 232, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

describe('Etapa 13.2 — Preparación técnica para producción (R2/S3, TLS Neon, limpieza, cuotas y Docker)', () => {
  it('valida configuración de producción con R2/S3, rechaza HTTP/marcadores y conserva modo local', () => {
    const prod = loadEnv(buildProdEnvSource());
    assert.equal(prod.isProduction, true);
    assert.equal(prod.port, 10000);
    assert.equal(prod.trustProxy, 1);
    assert.equal(prod.storageDriver, 's3');
    assert.equal(prod.s3Storage.endpoint, 'https://demoaccount123.r2.cloudflarestorage.com');
    assert.equal(prod.s3Storage.bucket, 'clawset-private-demo');
    assert.equal(prod.s3Storage.region, 'auto');
    assert.equal(prod.s3Storage.keyPrefix, 'demo/');
    assert.equal(prod.vision.provider, 'disabled');
    assert.equal(prod.vision.enabled, false);
    assert.equal(prod.externalProducts.provider, 'disabled');
    assert.equal(prod.externalProducts.enabled, false);
    assert.equal(prod.tempUploadCleanupIntervalMinutes, 60);
    assert.equal(prod.apiRateLimitMax, 300);
    assert.equal(prod.maxGarmentsPerUser, 150);
    assert.equal(prod.maxPendingTempUploadsPerUser, 20);

    // Rechazar endpoint HTTP en STORAGE_DRIVER=s3
    assert.throws(
      () => loadEnv(buildProdEnvSource({ S3_ENDPOINT: 'http://insecure.r2.example' })),
      /S3_ENDPOINT debe utilizar el protocolo HTTPS/
    );

    // Rechazar marcadores de ejemplo en credenciales S3 en producción
    assert.throws(
      () => loadEnv(buildProdEnvSource({ S3_SECRET_ACCESS_KEY: 'REEMPLAZAR_POR_TU_API_KEY' })),
      /S3_SECRET_ACCESS_KEY en producción no puede usar un marcador/
    );

    // Rechazar DATABASE_SSL=disable contra PostgreSQL remoto en producción
    assert.throws(
      () => loadEnv(buildProdEnvSource({ DATABASE_SSL: 'disable' })),
      /DATABASE_SSL=disable no está permitido en producción/
    );

    // Mantener STORAGE_DRIVER=local completamente operativo sin variables S3_*
    const localCfg = loadEnv({
      PORT: '3000',
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://postgres:localpass@localhost:5432/clawset_local_only',
      CORS_ORIGIN: 'http://localhost:3000',
      SESSION_SECRET: 'secreto_desarrollo_local_de_prueba_con_mas_de_32_caracteres',
      STORAGE_DRIVER: 'local',
    });
    assert.equal(localCfg.storageDriver, 'local');
    assert.equal(localCfg.s3Storage, null);
    assert.equal(localCfg.databaseSsl, 'auto');
  });

  it('C1: configura TLS PostgreSQL verificado inspeccionando ConnectionParameters real de pg y bloquea cualquier bypass SSL', () => {
    const neonRequireEnv = loadEnv(buildProdEnvSource());
    const cpNeonRequire = new ConnectionParameters(buildDatabasePoolConfig(neonRequireEnv));
    assert.deepEqual(cpNeonRequire.ssl, { rejectUnauthorized: true });

    const neonVerifyFullEnv = loadEnv(
      buildProdEnvSource({
        DATABASE_URL:
          'postgresql://demo_user:demo_pass@ep-cool-lake-12345.us-east-2.aws.neon.tech/clawset_demo?sslmode=verify-full',
      })
    );
    const cpNeonVerifyFull = new ConnectionParameters(buildDatabasePoolConfig(neonVerifyFullEnv));
    assert.deepEqual(cpNeonVerifyFull.ssl, { rejectUnauthorized: true });

    const neonNoParamEnv = loadEnv(
      buildProdEnvSource({
        DATABASE_URL:
          'postgresql://demo_user:demo_pass@ep-cool-lake-12345.us-east-2.aws.neon.tech/clawset_demo',
      })
    );
    const cpNeonNoParam = new ConnectionParameters(buildDatabasePoolConfig(neonNoParamEnv));
    assert.deepEqual(cpNeonNoParam.ssl, { rejectUnauthorized: true });

    // Localhost en desarrollo/pruebas sigue funcionando sin TLS y es inmune a PGSSLMODE=no-verify
    const prevPgSslMode = process.env.PGSSLMODE;
    process.env.PGSSLMODE = 'no-verify';
    try {
      const localCfg = {
        databaseUrl: 'postgresql://postgres:local@localhost:5432/clawset_local',
        databaseSsl: 'auto',
        isProduction: false,
      };
      const cpLocal = new ConnectionParameters(buildDatabasePoolConfig(localCfg));
      assert.equal(cpLocal.ssl, false);
      assert.notDeepEqual(cpLocal.ssl, { rejectUnauthorized: false });
    } finally {
      if (prevPgSslMode === undefined) {
        delete process.env.PGSSLMODE;
      } else {
        process.env.PGSSLMODE = prevPgSslMode;
      }
    }

    // Localhost con DATABASE_SSL=require activa TLS verificado efectivo en ConnectionParameters
    const localRequirePoolCfg = buildDatabasePoolConfig({
      databaseUrl: 'postgresql://postgres:local@localhost:5432/clawset_local',
      databaseSsl: 'require',
      isProduction: false,
    });
    assert.equal(localRequirePoolCfg.connectionTimeoutMillis, 15000);
    const cpLocalRequire = new ConnectionParameters(localRequirePoolCfg);
    assert.deepEqual(cpLocalRequire.ssl, { rejectUnauthorized: true });

    // Todos los parámetros débiles o contradictorios deben rechazarse tanto en loadEnv() como en buildDatabasePoolConfig()
    const forbiddenUrls = [
      {
        url: 'postgresql://u:p@ep-x.aws.neon.tech/neondb?sslmode=no-verify',
        ssl: 'auto',
        prod: true,
      },
      {
        url: 'postgresql://u:p@ep-x.aws.neon.tech/neondb?ssl=no-verify',
        ssl: 'auto',
        prod: true,
      },
      {
        url: 'postgresql://u:p@ep-x.aws.neon.tech/neondb?sslmode=require&uselibpqcompat=true',
        ssl: 'auto',
        prod: true,
      },
      {
        url: 'postgresql://u:p@ep-x.aws.neon.tech/neondb?ssl=0',
        ssl: 'require',
        prod: true,
      },
      {
        url: 'postgresql://u:p@ep-x.aws.neon.tech/neondb?ssl=false',
        ssl: 'auto',
        prod: true,
      },
      {
        url: 'postgresql://u:p@ep-x.aws.neon.tech/neondb?sslmode=disable',
        ssl: 'require',
        prod: true,
      },
      {
        url: 'postgresql://u:p@ep-x.aws.neon.tech/neondb?sslmode=disable',
        ssl: 'auto',
        prod: true,
      },
    ];

    for (const item of forbiddenUrls) {
      assert.throws(
        () =>
          loadEnv(
            buildProdEnvSource({
              NODE_ENV: item.prod ? 'production' : 'development',
              DATABASE_URL: item.url,
              DATABASE_SSL: item.ssl,
            })
          ),
        /TLS|no-verify|uselibpqcompat|DATABASE_SSL|DATABASE_URL/,
        `loadEnv debe rechazar ${item.url}`
      );
      assert.throws(
        () =>
          resolveDatabaseSslConfig({
            databaseUrl: item.url,
            databaseSsl: item.ssl,
            isProduction: item.prod,
          }),
        /TLS|no-verify|uselibpqcompat|DATABASE_SSL|DATABASE_URL/,
        `resolveDatabaseSslConfig debe rechazar ${item.url}`
      );
    }
  });

  it('driver Cloudflare R2 / S3 privado: PutObject, GetObject (stream y buffer), HeadObject, DeleteObject, ENOENT y bloqueo traversal', async () => {
    const mockClient = createInMemoryS3Client();
    const prodEnv = loadEnv(buildProdEnvSource());
    const storageService = createStorageService({
      envConfig: prodEnv,
      s3Client: mockClient,
    });

    const pngBuffer = await createSamplePngBuffer();
    const saved = await storageService.processAndSaveImage(pngBuffer);

    assert.match(saved.storageKey, /^[0-9a-f-]{36}\.png$/);
    assert.equal(saved.mimeType, 'image/png');
    assert.ok(saved.sizeBytes > 0);

    // Verificar PutObject privado (sin ACL público, IfNoneMatch: '*', ContentType y CacheControl privado)
    const storedEntry = mockClient.objects.get(`clawset-private-demo/demo/${saved.storageKey}`);
    assert.ok(storedEntry, 'Debe almacenar el objeto bajo bucket y prefijo configurados');
    assert.equal(storedEntry.contentType, 'image/png');
    assert.equal(storedEntry.cacheControl, 'private, no-store');
    assert.equal(storedEntry.acl, undefined, 'No debe establecer ACL público');
    assert.equal(storedEntry.ifNoneMatch, '*', 'Debe enviar IfNoneMatch: "*" contra sobrescritura');

    // I2: intentar sobrescribir la misma clave existente debe fallar con EEXIST y conservar contenido original
    const otherBuffer = Buffer.from('contenido-que-no-debe-sobrescribir');
    await assert.rejects(
      () => storageService.driver.save(saved.storageKey, otherBuffer),
      (err) => err && err.code === 'EEXIST'
    );
    assert.deepEqual(
      mockClient.objects.get(`clawset-private-demo/demo/${saved.storageKey}`).body,
      storedEntry.body
    );

    // exists -> true
    assert.equal(await storageService.exists(saved.storageKey), true);

    // read -> Buffer válido
    const readBuf = await storageService.read(saved.storageKey);
    assert.equal(Buffer.isBuffer(readBuf), true);
    assert.deepEqual(readBuf, storedEntry.body);

    // getReadStream -> stream Node.js Readable con los mismos bytes
    const stream = await storageService.getReadStream(saved.storageKey);
    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }
    assert.deepEqual(Buffer.concat(chunks), storedEntry.body);

    // delete -> elimina y segunda eliminación devuelve false (idempotente)
    assert.equal(await storageService.delete(saved.storageKey), true);
    assert.equal(await storageService.exists(saved.storageKey), false);
    assert.equal(await storageService.delete(saved.storageKey), false);

    // Lectura de objeto inexistente normaliza a ENOENT (paridad con LocalStorageDriver)
    await assert.rejects(
      () => storageService.getReadStream(saved.storageKey),
      (err) => err && err.code === 'ENOENT'
    );
    await assert.rejects(
      () => storageService.read(saved.storageKey),
      (err) => err && err.code === 'ENOENT'
    );

    // Bloqueo estricto de traversal / extensiones inválidas
    const driver = createS3StorageDriver({
      bucket: 'clawset-private-demo',
      client: mockClient,
    });
    for (const badKey of ['../secret.png', 'dir/file.png', '11111111-1111-1111-1111-111111111111.svg', '']) {
      await assert.rejects(() => driver.save(badKey, pngBuffer));
      await assert.rejects(() => driver.getReadStream(badKey));
      await assert.rejects(() => driver.delete(badKey));
    }
  });

  it('planificador de limpieza periódica evita múltiples timers, usa unref(), se detiene limpiamente y evita solapamiento', async () => {
    let calls = 0;
    let releaseRun;
    const silentLogger = { log() {}, error() {} };

    const scheduler = createExpiredUploadsCleanupScheduler({
      pool: {},
      storageService: {},
      intervalMinutes: 60,
      logger: silentLogger,
      cleanupFn: async () => {
        calls += 1;
        await new Promise((resolve) => {
          releaseRun = resolve;
        });
        return { claimedCount: 1, deletedCount: 1, failedCount: 0, failedIds: [] };
      },
    });

    assert.equal(scheduler.isScheduled(), false);
    assert.equal(scheduler.start(), true);
    assert.equal(scheduler.isScheduled(), true);
    // Segunda llamada a start() no debe crear otro temporizador
    assert.equal(scheduler.start(), false);

    // Evitar solapamiento si ya hay una ejecución en curso
    const firstRun = scheduler.runNow();
    const overlappingRun = await scheduler.runNow();
    assert.deepEqual(overlappingRun, { skipped: true, reason: 'already_running' });

    releaseRun();
    const firstResult = await firstRun;
    assert.equal(firstResult.deletedCount, 1);
    assert.equal(calls, 1);

    assert.equal(scheduler.stop(), true);
    assert.equal(scheduler.isScheduled(), false);
    assert.equal(scheduler.stop(), false);
  });

  it('protección de recursos: cuotas configurables de prendas y cargas temporales en wardrobeService', async () => {
    const mockClient = createInMemoryS3Client();
    const prodEnv = loadEnv(
      buildProdEnvSource({
        MAX_GARMENTS_PER_USER: '2',
        MAX_PENDING_TEMP_UPLOADS_PER_USER: '1',
      })
    );
    const storageService = createStorageService({
      envConfig: prodEnv,
      s3Client: mockClient,
    });

    const mockRepo = {
      async countActivePendingTemporaryUploads() {
        return 1; // ya alcanzó el límite de 1 temporal pendiente
      },
      async createGarmentWithUploadTransaction({ onValidateGarmentQuota }) {
        onValidateGarmentQuota(2); // ya alcanzó el límite de 2 prendas activas
        throw new Error('No debe llegar a insertar prenda si excede cuota');
      },
    };

    const wardrobeService = createWardrobeService({
      wardrobeRepository: mockRepo,
      storageService,
      envConfig: prodEnv,
    });

    const pngBuffer = await createSamplePngBuffer();

    // Debe bloquear antes de escribir bytes en R2
    await assert.rejects(
      () => wardrobeService.uploadTemporaryGarmentImage('10', pngBuffer),
      (err) => err && err.statusCode === 422 && err.code === 'VALIDATION_ERROR'
    );
    assert.equal(mockClient.objects.size, 0, 'No debe subir objeto a R2 cuando la cuota está llena');

    // Debe bloquear creación de prenda al superar MAX_GARMENTS_PER_USER
    await assert.rejects(
      () => wardrobeService.createGarment('10', { uploadId: '1', categoryId: '1' }),
      (err) => err && err.statusCode === 422 && err.code === 'VALIDATION_ERROR'
    );
  });

  it('ejecución simulada en NODE_ENV=production: health, frontend mismo origen, cookie Secure tras proxy, CORS HTTPS, aislamiento y rate limit global', async () => {
    const prodEnv = loadEnv(buildProdEnvSource({ API_RATE_LIMIT_MAX: '30' }));
    const mockClient = createInMemoryS3Client();
    const storageService = createStorageService({
      envConfig: prodEnv,
      s3Client: mockClient,
    });

    const stubPool = {
      async query(sql) {
        const text = String(sql).trim();
        if (text === 'SELECT 1') {
          return { rows: [{ '?column?': 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };

    const app = createApp({
      pool: stubPool,
      envConfig: prodEnv,
      storageService,
      rateLimitConfig: { apiGlobalMax: 3, windowMs: 60_000 },
    });

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Frontend y favicon en el mismo origen
      const homeRes = await fetch(`${baseUrl}/`);
      assert.equal(homeRes.status, 200);
      assert.match(homeRes.headers.get('content-type') || '', /text\/html/i);

      const favRes = await fetch(`${baseUrl}/favicon.ico`);
      assert.equal(favRes.status, 200);

      // 2. Health check funciona y está exento del rate limiter global
      for (let i = 0; i < 5; i += 1) {
        const healthRes = await fetch(`${baseUrl}/api/v1/health`);
        assert.equal(healthRes.status, 200);
        const body = await healthRes.json();
        assert.equal(body.data.status, 'ok');
        assert.equal(body.data.database, 'connected');
      }

      // 3. Cookie de sesión en producción tras proxy HTTPS lleva HttpOnly, SameSite=Lax y Secure
      const csrfRes = await fetch(`${baseUrl}/api/v1/auth/csrf-token`, {
        headers: {
          'X-Forwarded-Proto': 'https',
          Origin: 'https://clawset-demo.onrender.com',
        },
      });
      assert.equal(csrfRes.status, 200);
      assert.equal(
        csrfRes.headers.get('access-control-allow-origin'),
        'https://clawset-demo.onrender.com'
      );
      const setCookie = csrfRes.headers.get('set-cookie') || '';
      assert.match(setCookie, /clawset\.sid=/);
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Lax/i);
      assert.match(setCookie, /Secure/i);

      // 4. Ruta privada de imagen y /users/me rechazan anónimos con 401 sin filtrar secretos S3
      const anonImg = await fetch(`${baseUrl}/api/v1/garments/1/image`);
      assert.equal(anonImg.status, 401);
      const anonText = await anonImg.text();
      assert.equal(anonText.includes('r2_demo_secret_access_key'), false);

      // 5. Origen CORS no autorizado rechazado con 403
      const evilRes = await fetch(`${baseUrl}/api/v1/users/me`, {
        headers: { Origin: 'https://malicioso.example' },
      });
      assert.equal(evilRes.status, 403);

      // 6. Rate limiter global (apiGlobalMax = 3): tras csrf (1), img (2) y users/me (3), la 4.ª devuelve 429
      const thirdAllowed = await fetch(`${baseUrl}/api/v1/users/me`);
      assert.equal(thirdAllowed.status, 401);

      const limitedRes = await fetch(`${baseUrl}/api/v1/users/me`);
      assert.equal(limitedRes.status, 429);
      const limitedJson = await limitedRes.json();
      assert.equal(limitedJson.error.code, 'RATE_LIMIT_EXCEEDED');

      // 7. Incluso con rate limit global agotado, /api/v1/health sigue respondiendo 200 OK
      const healthStillOk = await fetch(`${baseUrl}/api/v1/health`);
      assert.equal(healthStillOk.status, 200);
    } finally {
      if (app.locals && app.locals.sessionStore && typeof app.locals.sessionStore.close === 'function') {
        app.locals.sessionStore.close();
      }
      await new Promise((resolve) => server.close(resolve));
      await closeDatabasePool();
    }
  });

  it('I1: sendPrivateImageStream completa descargas normales sin destruir prematuramente y destruye el stream si el cliente se desconecta', async () => {
    for (const [label, sendFn] of [
      ['wardrobe', sendWardrobeImageStream],
      ['outfits', sendOutfitImageStream],
    ]) {
      // 1. Descarga normal completa
      let normalStreamDestroyedBeforeEnd = false;
      let normalEnded = false;
      const normalPayload = Buffer.from(`imagen-${label}-completa-1234567890`);

      const normalServer = http.createServer((req, res) => {
        const stream = Readable.from([normalPayload]);
        const origDestroy = stream.destroy.bind(stream);
        stream.destroy = (...args) => {
          if (!normalEnded) {
            normalStreamDestroyedBeforeEnd = true;
          }
          return origDestroy(...args);
        };
        stream.once('end', () => {
          normalEnded = true;
        });
        sendFn(res, () => {}, { stream, mimeType: 'image/png' });
      });

      await new Promise((resolve) => normalServer.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = normalServer.address();
        const res = await fetch(`http://127.0.0.1:${port}/img`);
        assert.equal(res.status, 200);
        const received = Buffer.from(await res.arrayBuffer());
        assert.deepEqual(received, normalPayload);
        assert.equal(normalEnded, true);
        assert.equal(normalStreamDestroyedBeforeEnd, false);
      } finally {
        await new Promise((resolve) => normalServer.close(resolve));
      }

      // 2. Cliente desconectado prematuramente a mitad del stream
      let activeStream = null;
      let streamDestroyedResolve;
      const streamDestroyedPromise = new Promise((resolve) => {
        streamDestroyedResolve = resolve;
      });
      let firstChunkSentResolve;
      const firstChunkSentPromise = new Promise((resolve) => {
        firstChunkSentResolve = resolve;
      });

      const abortServer = http.createServer((req, res) => {
        let sentFirst = false;
        activeStream = new Readable({
          read() {
            if (!sentFirst) {
              sentFirst = true;
              this.push(Buffer.alloc(16 * 1024, 0x41));
              firstChunkSentResolve();
            }
            // No emite EOF para simular un stream remoto largo en vuelo desde R2
          },
        });
        activeStream.once('close', () => {
          streamDestroyedResolve(true);
        });
        sendFn(res, () => {}, { stream: activeStream, mimeType: 'image/png' });
      });

      await new Promise((resolve) => abortServer.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = abortServer.address();
        const req = http.get(`http://127.0.0.1:${port}/img`, (res) => {
          res.once('data', () => {
            // Abortar conexión de cliente tras recibir primer bloque
            req.destroy();
          });
        });
        req.on('error', () => {
          // Error esperado por destrucción manual del socket cliente
        });

        await firstChunkSentPromise;
        const destroyed = await Promise.race([
          streamDestroyedPromise,
          new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
        ]);

        assert.equal(destroyed, true, `[${label}] El stream debe destruirse al desconectarse el cliente`);
        assert.equal(activeStream.destroyed, true);
      } finally {
        if (activeStream && !activeStream.destroyed) {
          activeStream.destroy();
        }
        await new Promise((resolve) => abortServer.close(resolve));
      }
    }
  });

  it('P1 Cloudflare R2: S3Client configura requestChecksumCalculation y responseChecksumValidation en WHEN_REQUIRED', async () => {
    const clientCfg = buildS3ClientConfig({
      endpoint: 'https://demoaccount123.r2.cloudflarestorage.com',
      region: 'auto',
      accessKeyId: 'r2_demo_access_key_id_0001',
      secretAccessKey: 'r2_demo_secret_access_key_0001_synthetic',
    });

    assert.equal(clientCfg.requestChecksumCalculation, 'WHEN_REQUIRED');
    assert.equal(clientCfg.responseChecksumValidation, 'WHEN_REQUIRED');
    assert.equal(clientCfg.forcePathStyle, true);
    assert.equal(clientCfg.region, 'auto');

    // Verificar sobre una instancia real de S3Client (sin realizar llamadas de red)
    const realClient = new S3Client(clientCfg);
    try {
      const resolvedRequestChecksum =
        typeof realClient.config.requestChecksumCalculation === 'function'
          ? await realClient.config.requestChecksumCalculation()
          : realClient.config.requestChecksumCalculation;
      const resolvedResponseChecksum =
        typeof realClient.config.responseChecksumValidation === 'function'
          ? await realClient.config.responseChecksumValidation()
          : realClient.config.responseChecksumValidation;

      assert.equal(resolvedRequestChecksum, 'WHEN_REQUIRED');
      assert.equal(resolvedResponseChecksum, 'WHEN_REQUIRED');
    } finally {
      realClient.destroy();
    }
  });

  it('P3 Neon: reintento inicial de conexión está acotado a 3 intentos con 2000 ms y respeta apagado seguro', async () => {
    assert.equal(DB_CONNECT_MAX_ATTEMPTS, 3);
    assert.equal(DB_CONNECT_RETRY_DELAY_MS, 2000);

    const silentLogger = { warn() {} };

    // Caso 1: falla 2 veces (cold start Neon) y conecta en el 3.er intento
    let attemptsOk = 0;
    const delaysOk = [];
    const attemptUsed = await connectDatabaseWithRetry({
      checkFn: async () => {
        attemptsOk += 1;
        if (attemptsOk < 3) {
          throw new Error('cold_start_timeout');
        }
        return true;
      },
      waitFn: async (ms) => {
        delaysOk.push(ms);
      },
      logger: silentLogger,
    });
    assert.equal(attemptUsed, 3);
    assert.equal(attemptsOk, 3);
    assert.deepEqual(delaysOk, [2000, 2000]);

    // Caso 2: falla siempre -> se detiene exactamente en 3 intentos (sin bucle infinito)
    let attemptsFail = 0;
    const delaysFail = [];
    await assert.rejects(
      () =>
        connectDatabaseWithRetry({
          checkFn: async () => {
            attemptsFail += 1;
            throw new Error('db_unreachable');
          },
          waitFn: async (ms) => {
            delaysFail.push(ms);
          },
          logger: silentLogger,
        }),
      /db_unreachable/
    );
    assert.equal(attemptsFail, 3);
    assert.deepEqual(delaysFail, [2000, 2000]);

    // Caso 3: si inicia apagado seguro tras el primer fallo, aborta sin reintentar más
    let abortFlag = false;
    let attemptsAbort = 0;
    await assert.rejects(
      () =>
        connectDatabaseWithRetry({
          checkFn: async () => {
            attemptsAbort += 1;
            abortFlag = true;
            throw new Error('interrupted_by_shutdown');
          },
          shouldAbort: () => abortFlag,
          waitFn: async () => {
            throw new Error('No debe esperar si ya está en apagado');
          },
          logger: silentLogger,
        }),
      /interrupted_by_shutdown/
    );
    assert.equal(attemptsAbort, 1);
  });

  it('verifica estructura de Dockerfile, .dockerignore y backend/package.json para producción', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(BACKEND_ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.engines && pkg.engines.node, '>=24.0.0');
    assert.ok(pkg.dependencies['node-pg-migrate'], 'node-pg-migrate debe estar en dependencies');
    assert.ok(pkg.dependencies['@aws-sdk/client-s3'], '@aws-sdk/client-s3 debe estar en dependencies');
    assert.ok(pkg.scripts['migrate:prod'], 'Debe existir script migrate:prod');
    assert.equal(
      pkg.scripts['migrate:prod'].includes('--envPath'),
      false,
      'migrate:prod no debe depender de .env'
    );

    const dockerfile = fs.readFileSync(path.join(REPO_ROOT, 'Dockerfile'), 'utf8');
    assert.match(dockerfile, /^FROM node:24-slim/m);
    assert.match(dockerfile, /npm ci --omit=dev/);
    assert.match(dockerfile, /COPY backend\/src \.\/backend\/src/);
    assert.match(dockerfile, /COPY backend\/migrations \.\/backend\/migrations/);
    assert.match(dockerfile, /COPY frontend \.\/frontend/);
    assert.match(dockerfile, /^USER node/m);
    assert.match(dockerfile, /CMD \["node", "src\/server\.js"\]/);

    const dockerignore = fs.readFileSync(path.join(REPO_ROOT, '.dockerignore'), 'utf8');
    for (const pattern of ['.env', 'node_modules', 'private_storage', '*.pem', '*.key', '*.sqlite', '*.db', '*.dump']) {
      assert.ok(dockerignore.includes(pattern), `.dockerignore debe excluir ${pattern}`);
    }
  });
});
