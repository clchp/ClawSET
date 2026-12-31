'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'test';

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');

let server;
let baseUrl;
let healthQueryCount = 0;

before(async () => {
  const isolatedEnv = loadEnv({
    PORT: '3000',
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://stub:stub@127.0.0.1:5432/clawset_stub_unused',
    CORS_ORIGIN: 'http://localhost:3000,http://127.0.0.1:3000',
    SESSION_SECRET: 'secreto_aislado_solo_para_pruebas_frontend_serving_2026',
    SESSION_TTL_HOURS: '24',
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_PATH: './private_storage',
    AI_VISION_PROVIDER: 'disabled',
    AI_VISION_PROVIDER_API_KEY: '',
    EXTERNAL_PRODUCTS_PROVIDER: 'disabled',
  });

  const stubPool = {
    async query(sql) {
      if (String(sql).trim() === 'SELECT 1') {
        healthQueryCount += 1;
        return { rows: [{ '?column?': 1 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  const app = createApp({
    pool: stubPool,
    envConfig: isolatedEnv,
  });
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await closeDatabasePool();
});

test('sirve las 14 páginas HTML y los módulos CSS/JS del frontend desde el mismo origen', async () => {
  const htmlPaths = [
    '/',
    '/index.html',
    '/pages/register.html',
    '/pages/login.html',
    '/pages/onboarding.html',
    '/pages/dashboard.html',
    '/pages/profile.html',
    '/pages/wardrobe.html',
    '/pages/garment-form.html',
    '/pages/garment-detail.html',
    '/pages/stylist.html',
    '/pages/outfits.html',
    '/pages/outfit-detail.html',
    '/pages/outfit-edit.html',
    '/pages/avatar.html',
  ];

  for (const route of htmlPaths) {
    const res = await fetch(`${baseUrl}${route}`);
    assert.equal(res.status, 200, `Expected 200 for ${route}`);
    const contentType = res.headers.get('content-type') || '';
    assert.match(contentType, /text\/html/i, `Expected text/html for ${route}`);
    const html = await res.text();
    assert.match(html, /ClawSET/, `Expected ClawSET markup in ${route}`);
  }

  const assetPaths = [
    { path: '/assets/css/tokens.css', type: /text\/css/i },
    { path: '/assets/css/base.css', type: /text\/css/i },
    { path: '/assets/css/layout.css', type: /text\/css/i },
    { path: '/assets/css/components.css', type: /text\/css/i },
    { path: '/assets/css/avatar.css', type: /text\/css/i },
    { path: '/assets/js/config.js', type: /javascript/i },
    { path: '/assets/js/core/apiClient.js', type: /javascript/i },
    { path: '/assets/js/core/authGuard.js', type: /javascript/i },
    { path: '/assets/js/core/ui.js', type: /javascript/i },
    { path: '/assets/js/services/auth.service.js', type: /javascript/i },
    { path: '/assets/js/services/profile.service.js', type: /javascript/i },
    { path: '/assets/js/services/wardrobe.service.js', type: /javascript/i },
    { path: '/assets/js/services/stylist.service.js', type: /javascript/i },
    { path: '/assets/js/services/outfits.service.js', type: /javascript/i },
    { path: '/assets/js/services/avatar.service.js', type: /javascript/i },
    { path: '/assets/js/components/questionnaireWizard.js', type: /javascript/i },
    { path: '/assets/js/components/outfitElementView.js', type: /javascript/i },
    { path: '/assets/js/components/avatarFigure.js', type: /javascript/i },
    { path: '/assets/js/components/ratingModal.js', type: /javascript/i },
    { path: '/assets/js/pages/welcome.page.js', type: /javascript/i },
    { path: '/assets/js/pages/register.page.js', type: /javascript/i },
    { path: '/assets/js/pages/login.page.js', type: /javascript/i },
    { path: '/assets/js/pages/onboarding.page.js', type: /javascript/i },
    { path: '/assets/js/pages/dashboard.page.js', type: /javascript/i },
    { path: '/assets/js/pages/profile.page.js', type: /javascript/i },
    { path: '/assets/js/pages/wardrobe.page.js', type: /javascript/i },
    { path: '/assets/js/pages/garmentForm.page.js', type: /javascript/i },
    { path: '/assets/js/pages/garmentDetail.page.js', type: /javascript/i },
    { path: '/assets/js/pages/stylist.page.js', type: /javascript/i },
    { path: '/assets/js/pages/outfits.page.js', type: /javascript/i },
    { path: '/assets/js/pages/outfitDetail.page.js', type: /javascript/i },
    { path: '/assets/js/pages/outfitEdit.page.js', type: /javascript/i },
    { path: '/assets/js/pages/avatar.page.js', type: /javascript/i },
  ];

  for (const asset of assetPaths) {
    const res = await fetch(`${baseUrl}${asset.path}`);
    assert.equal(res.status, 200, `Expected 200 for ${asset.path}`);
    assert.match(res.headers.get('content-type') || '', asset.type);
  }
});

test('las rutas inexistentes de /api/v1/* devuelven JSON 404 RESOURCE_NOT_FOUND y nunca HTML', async () => {
  const res = await fetch(`${baseUrl}/api/v1/no-existe-esta-ruta`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type') || '', /application\/json/i);
  const body = await res.json();
  assert.equal(body.error.code, 'RESOURCE_NOT_FOUND');
});

test('no expone archivos sensibles del backend, .env, private_storage ni traversal fuera de frontend/', async () => {
  const blockedPaths = [
    '/.env',
    '/backend/.env',
    '/backend/package.json',
    '/package.json',
    '/private_storage/anything.jpg',
    '/migrations/0001_initial_schema.js',
    '/..%2fbackend%2f.env',
    '/..%2fbackend%2fpackage.json',
  ];

  for (const path of blockedPaths) {
    const res = await fetch(`${baseUrl}${path}`);
    assert.equal(res.status, 404, `Expected 404 for sensitive path ${path}, got ${res.status}`);
  }
});

test('CORS permite peticiones del mismo origen del servidor y rechaza orígenes externos no autorizados', async () => {
  // Mismo origen exacto permitido (200 sin exponer cabeceras cross-origin innecesarias)
  const beforeCount = healthQueryCount;
  const sameOriginRes = await fetch(`${baseUrl}/api/v1/health`, {
    headers: { Origin: baseUrl },
  });
  assert.equal(sameOriginRes.status, 200);
  assert.equal(sameOriginRes.headers.get('access-control-allow-origin'), null);
  const healthBody = await sameOriginRes.json();
  assert.equal(healthBody.data.status, 'ok');
  assert.equal(healthBody.data.database, 'connected');
  assert.equal(healthQueryCount, beforeCount + 1, 'Debe usar el stubPool aislado y no clawset_dev');

  // Origen externo no autorizado bloqueado
  const evilRes = await fetch(`${baseUrl}/api/v1/health`, {
    headers: { Origin: 'https://atacante-no-autorizado.example' },
  });
  assert.equal(evilRes.status, 403);
  const body = await evilRes.json();
  assert.equal(body.error.code, 'FORBIDDEN');
});
