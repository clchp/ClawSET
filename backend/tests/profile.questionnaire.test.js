'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');
const { Client, Pool } = require('pg');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const MIGRATE_BIN = path.join(BACKEND_ROOT, 'node_modules', 'node-pg-migrate', 'bin', 'node-pg-migrate.js');
const TEST_DB_NAME = 'clawset_test_profile_m2';

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

const { createApp } = require('../src/app');
const { loadEnv } = require('../src/config/env');
const { closeDatabasePool } = require('../src/config/database');
const { createProfileRepository } = require('../src/modules/profile/profile.repository');
const { createProfileService } = require('../src/modules/profile/profile.service');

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

  async request(method, routePath, { body, headers = {}, csrfToken } = {}) {
    const reqHeaders = { ...headers };
    const cookieHeader = this.getCookieHeader();
    if (cookieHeader) reqHeaders.Cookie = cookieHeader;
    if (csrfToken) reqHeaders['X-CSRF-Token'] = csrfToken;

    let payload;
    if (body !== undefined) {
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
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

function indexQuestionnaire(questionnaireData) {
  const byCode = new Map();
  for (const q of questionnaireData.questions) {
    const optByValue = new Map();
    for (const o of q.options) {
      optByValue.set(o.value, o);
    }
    byCode.set(q.code, { ...q, optByValue });
  }
  return byCode;
}

describe('Etapa 4 — Perfil y cuestionario de estilo M2 (base aislada)', () => {
  let adminUrl;
  let testDbUrl;
  let pool;
  let server;
  let baseUrl;

  const TEST_SECRET = 'clawset-m2-test-session-secret-with-at-least-32-chars-9876543210';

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

    const testEnv = loadEnv({
      PORT: '3000',
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      CORS_ORIGIN: 'http://localhost:5500',
      SESSION_SECRET: TEST_SECRET,
      SESSION_TTL_HOURS: '24',
    });

    const app = createApp({
      pool,
      envConfig: testEnv,
      rateLimitConfig: {
        loginIpMax: 300,
        loginEmailMax: 300,
        registerIpMax: 300,
        registerEmailMax: 300,
      },
    });
    const started = await listenOnEphemeralPort(app);
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    await closeServer(server);
    if (pool) await pool.end();
    await closeDatabasePool();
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

  it('cuestionario v1: devuelve exactamente las 11 preguntas ordenadas, 82 opciones, versión 1 e IDs string; protege acceso anónimo', async () => {
    // Sin autenticación: todos los endpoints de M2 devuelven 401
    const anon = new HttpSessionClient(baseUrl);
    assert.equal((await anon.request('GET', '/api/v1/profile')).status, 401);
    assert.equal((await anon.request('PUT', '/api/v1/profile', { body: { mainStyle: 'casual' } })).status, 401);
    assert.equal((await anon.request('POST', '/api/v1/profile/onboarding/skip')).status, 401);
    assert.equal((await anon.request('GET', '/api/v1/questionnaire')).status, 401);
    assert.equal((await anon.request('GET', '/api/v1/questionnaire/responses')).status, 401);
    assert.equal((await anon.request('PUT', '/api/v1/questionnaire/responses', { body: {} })).status, 401);

    const client = new HttpSessionClient(baseUrl);
    await client.registerAndRefreshCsrf({
      name: 'Camila',
      lastName: 'Rojas',
      email: 'camila.catalog@example.com',
    });

    const qRes = await client.request('GET', '/api/v1/questionnaire');
    assert.equal(qRes.status, 200);
    assert.equal(qRes.json.data.version, 1);

    const questions = qRes.json.data.questions;
    assert.equal(questions.length, 11);
    assert.deepEqual(
      questions.map((q) => [q.order, q.code, q.type]),
      [
        [1, 'main_style', 'single_choice'],
        [2, 'secondary_styles', 'multiple_choice'],
        [3, 'desired_feelings', 'multiple_choice'],
        [4, 'preferred_colors', 'multiple_choice'],
        [5, 'avoided_colors', 'multiple_choice'],
        [6, 'avoided_styles', 'multiple_choice'],
        [7, 'comfort_level', 'single_choice'],
        [8, 'preferred_fits', 'multiple_choice'],
        [9, 'avoided_details', 'free_text'],
        [10, 'frequent_occasions', 'multiple_choice'],
        [11, 'style_goal', 'free_text'],
      ]
    );

    const totalOptions = questions.reduce((acc, q) => acc + q.options.length, 0);
    assert.equal(totalOptions, 82);

    for (const q of questions) {
      assert.equal(typeof q.id, 'string');
      for (const o of q.options) {
        assert.equal(typeof o.id, 'string');
        assert.equal(typeof o.value, 'string');
        assert.equal(typeof o.label, 'string');
      }
    }
  });

  it('perfil y edición manual: validaciones estrictas, catálogos, rechazo de inferredPreferences, incremento de versión y aislamiento', async () => {
    const clientA = new HttpSessionClient(baseUrl);
    const { user: userA, csrfToken: csrfA } = await clientA.registerAndRefreshCsrf({
      name: 'Elena',
      lastName: 'Cruz',
      email: 'elena.profile@example.com',
    });

    const clientB = new HttpSessionClient(baseUrl);
    const { user: userB } = await clientB.registerAndRefreshCsrf({
      name: 'Valeria',
      lastName: 'Díaz',
      email: 'valeria.profile@example.com',
    });

    // Perfil inicial tras registro
    const initProfile = await clientA.request('GET', '/api/v1/profile');
    assert.equal(initProfile.status, 200);
    assert.equal(initProfile.json.data.userId, userA.id);
    assert.equal(initProfile.json.data.mainStyle, null);
    assert.deepEqual(initProfile.json.data.secondaryStyles, []);
    assert.equal(initProfile.json.data.onboardingCompleted, false);
    assert.equal(initProfile.json.data.questionnaireStatus, 'pending');
    assert.deepEqual(initProfile.json.data.declaredPreferences, {});
    assert.deepEqual(initProfile.json.data.inferredPreferences, {});
    assert.equal(initProfile.json.data.version, 1);

    // Simular preferencias inferidas preexistentes vía servicio interno M2 (como hará Etapa 9)
    const profileService = createProfileService(createProfileRepository(pool));
    const seededInferred = {
      colorAffinities: { black: 0.9 },
      styleAffinities: { minimalist: 0.85 },
    };
    await profileService.updateInferredPreferencesInternal(userA.id, seededInferred);

    // Negativas: sin CSRF -> 403
    const noCsrf = await clientA.request('PUT', '/api/v1/profile', {
      body: { mainStyle: 'minimalist' },
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json.error.code, 'CSRF_TOKEN_INVALID');

    // Negativa: cuerpo vacío
    assert.equal((await clientA.request('PUT', '/api/v1/profile', { csrfToken: csrfA, body: {} })).status, 400);

    // Negativa: enviar inferredPreferences o propiedades prohibidas/desconocidas
    const rejectInferred = await clientA.request('PUT', '/api/v1/profile', {
      csrfToken: csrfA,
      body: { mainStyle: 'minimalist', inferredPreferences: { hacked: true } },
    });
    assert.equal(rejectInferred.status, 400);
    assert.equal(rejectInferred.json.error.code, 'VALIDATION_ERROR');

    const rejectStatus = await clientA.request('PUT', '/api/v1/profile', {
      csrfToken: csrfA,
      body: { mainStyle: 'minimalist', questionnaireStatus: 'completed', onboardingCompleted: true },
    });
    assert.equal(rejectStatus.status, 400);

    // Negativa: valor fuera de catálogo
    const badCatalog = await clientA.request('PUT', '/api/v1/profile', {
      csrfToken: csrfA,
      body: { mainStyle: 'cyberpunk_inventado' },
    });
    assert.equal(badCatalog.status, 400);

    // Negativa: estilos secundarios duplicados
    const dupSec = await clientA.request('PUT', '/api/v1/profile', {
      csrfToken: csrfA,
      body: { mainStyle: 'minimalist', secondaryStyles: ['casual', 'casual'] },
    });
    assert.equal(dupSec.status, 400);

    // Negativa: estilo principal repetido como secundario
    const mainInSec = await clientA.request('PUT', '/api/v1/profile', {
      csrfToken: csrfA,
      body: { mainStyle: 'minimalist', secondaryStyles: ['minimalist', 'casual'] },
    });
    assert.equal(mainInSec.status, 400);

    // Negativa: colores simultáneamente favoritos y evitados
    const colorConflict = await clientA.request('PUT', '/api/v1/profile', {
      csrfToken: csrfA,
      body: {
        declaredPreferences: {
          preferredColors: ['black', 'white'],
          avoidedColors: ['black'],
        },
      },
    });
    assert.equal(colorConflict.status, 400);

    // Actualización válida (incrementa versión, conserva inferredPreferences, NO crea envío de cuestionario)
    const upd1 = await clientA.request('PUT', '/api/v1/profile', {
      csrfToken: csrfA,
      body: {
        mainStyle: 'minimalist',
        secondaryStyles: ['casual', 'classic'],
        declaredPreferences: {
          preferredColors: ['black', 'white'],
          comfortLevel: 'high',
          avoidedDetails: '  Evito el neón  ',
        },
      },
    });
    assert.equal(upd1.status, 200);
    assert.equal(upd1.json.data.mainStyle, 'minimalist');
    assert.deepEqual(upd1.json.data.secondaryStyles, ['casual', 'classic']);
    assert.equal(upd1.json.data.declaredPreferences.avoidedDetails, 'Evito el neón');
    assert.equal(upd1.json.data.version, 2);
    assert.deepEqual(upd1.json.data.inferredPreferences, seededInferred);
    assert.equal(upd1.json.data.questionnaireStatus, 'pending');

    // Actualización parcial conserva claves previas de declaredPreferences no incluidas
    const upd2 = await clientA.request('PUT', '/api/v1/profile', {
      csrfToken: csrfA,
      body: {
        declaredPreferences: {
          frequentOccasions: ['daily', 'work_study'],
        },
      },
    });
    assert.equal(upd2.status, 200);
    assert.equal(upd2.json.data.version, 3);
    assert.deepEqual(upd2.json.data.declaredPreferences.preferredColors, ['black', 'white']);
    assert.deepEqual(upd2.json.data.declaredPreferences.frequentOccasions, ['daily', 'work_study']);
    assert.deepEqual(upd2.json.data.inferredPreferences, seededInferred);

    // No se creó ningún envío de cuestionario por edición manual
    const respA = await clientA.request('GET', '/api/v1/questionnaire/responses');
    assert.equal(respA.status, 200);
    assert.equal(respA.json.data.currentSubmission, null);
    assert.deepEqual(respA.json.data.history, []);

    // Aislamiento: usuaria B sigue viendo solo su propio perfil vacío
    const profB = await clientB.request('GET', '/api/v1/profile');
    assert.equal(profB.status, 200);
    assert.equal(profB.json.data.userId, userB.id);
    assert.equal(profB.json.data.mainStyle, null);
    assert.deepEqual(profB.json.data.declaredPreferences, {});
  });

  it('onboarding, envío completo, reenvío, historial inmutable con snapshots y limpieza de opcionales', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { user, csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Mariana',
      lastName: 'Paz',
      email: 'mariana.onboarding@example.com',
    });

    // Inyectar preferencias inferidas + una clave externa no administrada por M2 para comprobar conservación
    const seededInferred = { colorAffinities: { beige: 0.77 } };
    await pool.query(
      `UPDATE perfiles_estilo
       SET preferencias_inferidas = $2::jsonb,
           preferencias_declaradas = '{"customModuleFlag": true}'::jsonb
       WHERE usuario_id = $1`,
      [user.id, JSON.stringify(seededInferred)]
    );

    // 1. Omitir onboarding: pending -> skipped (onboardingCompleted sigue false)
    const skip1 = await client.request('POST', '/api/v1/profile/onboarding/skip', { csrfToken });
    assert.equal(skip1.status, 200);
    assert.deepEqual(skip1.json.data, { onboardingCompleted: false, questionnaireStatus: 'skipped' });

    // Coherencia con GET /api/v1/users/me
    const meSkipped = await client.request('GET', '/api/v1/users/me');
    assert.equal(meSkipped.json.data.questionnaireStatus, 'skipped');
    assert.equal(meSkipped.json.data.onboardingCompleted, false);

    // Omisión repetida es idempotente
    const skip2 = await client.request('POST', '/api/v1/profile/onboarding/skip', { csrfToken });
    assert.equal(skip2.status, 200);
    assert.deepEqual(skip2.json.data, { onboardingCompleted: false, questionnaireStatus: 'skipped' });

    // Cargar cuestionario v1
    const qData = (await client.request('GET', '/api/v1/questionnaire')).json.data;
    const q = indexQuestionnaire(qData);

    // 2. Completar cuestionario completo tras haberlo omitido
    const submit1 = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('minimalist').id] },
          {
            questionId: q.get('secondary_styles').id,
            optionIds: [
              q.get('secondary_styles').optByValue.get('casual').id,
              q.get('secondary_styles').optByValue.get('classic').id,
            ],
          },
          {
            questionId: q.get('desired_feelings').id,
            optionIds: [
              q.get('desired_feelings').optByValue.get('elegant_sophisticated').id,
              q.get('desired_feelings').optByValue.get('comfortable_relaxed').id,
            ],
          },
          {
            questionId: q.get('preferred_colors').id,
            optionIds: [
              q.get('preferred_colors').optByValue.get('black').id,
              q.get('preferred_colors').optByValue.get('white').id,
              q.get('preferred_colors').optByValue.get('beige').id,
            ],
          },
          {
            questionId: q.get('avoided_colors').id,
            optionIds: [q.get('avoided_colors').optByValue.get('orange').id],
          },
          {
            questionId: q.get('avoided_styles').id,
            optionIds: [q.get('avoided_styles').optByValue.get('sporty').id],
          },
          {
            questionId: q.get('comfort_level').id,
            optionIds: [q.get('comfort_level').optByValue.get('high').id],
          },
          {
            questionId: q.get('preferred_fits').id,
            optionIds: [
              q.get('preferred_fits').optByValue.get('relaxed').id,
              q.get('preferred_fits').optByValue.get('straight_cut').id,
              q.get('preferred_fits').optByValue.get('high_rise').id,
            ],
          },
          {
            questionId: q.get('avoided_details').id,
            text: '  No me gustan los estampados florales.  ',
          },
          {
            questionId: q.get('frequent_occasions').id,
            optionIds: [
              q.get('frequent_occasions').optByValue.get('daily').id,
              q.get('frequent_occasions').optByValue.get('work_study').id,
            ],
          },
          {
            questionId: q.get('style_goal').id,
            text: 'Quiero verme elegante sin dejar de sentirme cómoda.',
          },
        ],
      },
    });

    assert.equal(submit1.status, 200);
    assert.equal(submit1.json.data.saved, true);
    assert.equal(submit1.json.data.profileUpdated, true);
    assert.equal(submit1.json.data.onboardingCompleted, true);
    assert.equal(submit1.json.data.questionnaireStatus, 'completed');
    const sub1Id = submit1.json.data.submissionId;

    // Verificar derivación exacta del perfil + conservación de clave externa e inferredPreferences
    const prof1 = (await client.request('GET', '/api/v1/profile')).json.data;
    assert.equal(prof1.mainStyle, 'minimalist');
    assert.deepEqual(prof1.secondaryStyles, ['casual', 'classic']);
    assert.equal(prof1.onboardingCompleted, true);
    assert.equal(prof1.questionnaireStatus, 'completed');
    assert.deepEqual(prof1.inferredPreferences, seededInferred);
    assert.deepEqual(prof1.declaredPreferences, {
      customModuleFlag: true,
      desiredFeelings: ['elegant_sophisticated', 'comfortable_relaxed'],
      preferredColors: ['black', 'white', 'beige'],
      avoidedColors: ['orange'],
      avoidedStyles: ['sporty'],
      comfortLevel: 'high',
      preferredFits: ['relaxed', 'straight_cut', 'high_rise'],
      avoidedDetails: 'No me gustan los estampados florales.',
      frequentOccasions: ['daily', 'work_study'],
      styleGoal: 'Quiero verme elegante sin dejar de sentirme cómoda.',
    });

    // Omisión después de completed NO degrada estado ni borra preferencias
    const skipAfterComplete = await client.request('POST', '/api/v1/profile/onboarding/skip', { csrfToken });
    assert.equal(skipAfterComplete.status, 200);
    assert.deepEqual(skipAfterComplete.json.data, { onboardingCompleted: true, questionnaireStatus: 'completed' });

    // Coherencia con GET /users/me
    const meCompleted = (await client.request('GET', '/api/v1/users/me')).json.data;
    assert.equal(meCompleted.onboardingCompleted, true);
    assert.equal(meCompleted.questionnaireStatus, 'completed');

    // 3. Reenvío parcial (solo estilo principal): reemplaza las 9 claves administradas con [] / null
    // sin arrastrar preferencias antiguas, conserva clave externa e inferredPreferences, y preserva envío 1 en historial
    const submit2 = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('romantic').id] },
        ],
      },
    });
    assert.equal(submit2.status, 200);
    const sub2Id = submit2.json.data.submissionId;
    assert.notEqual(sub2Id, sub1Id);

    const prof2 = (await client.request('GET', '/api/v1/profile')).json.data;
    assert.equal(prof2.mainStyle, 'romantic');
    assert.deepEqual(prof2.secondaryStyles, []);
    assert.equal(prof2.version, prof1.version + 1);
    assert.deepEqual(prof2.inferredPreferences, seededInferred);
    assert.deepEqual(prof2.declaredPreferences, {
      customModuleFlag: true,
      desiredFeelings: [],
      preferredColors: [],
      avoidedColors: [],
      avoidedStyles: [],
      comfortLevel: null,
      preferredFits: [],
      avoidedDetails: null,
      frequentOccasions: [],
      styleGoal: null,
    });

    // 4. Verificar historial (includeHistory=false vs includeHistory=true) y snapshots históricos
    const noHist = (await client.request('GET', '/api/v1/questionnaire/responses?includeHistory=false')).json.data;
    assert.equal(noHist.currentSubmission.submissionId, sub2Id);
    assert.equal(noHist.currentSubmission.isCurrent, true);
    assert.deepEqual(noHist.history, []);

    const withHist = (await client.request('GET', '/api/v1/questionnaire/responses?includeHistory=true')).json.data;
    assert.equal(withHist.currentSubmission.submissionId, sub2Id);
    assert.equal(withHist.history.length, 1);
    assert.equal(withHist.history[0].submissionId, sub1Id);
    assert.equal(withHist.history[0].isCurrent, false);
    assert.equal(withHist.history[0].responses.length, 11);

    // Comprobar snapshots inmutables en PostgreSQL
    const snapCheck = await pool.query(
      `SELECT pregunta_snapshot, opcion_snapshot
       FROM respuestas_cuestionario
       WHERE envio_id = $1 AND pregunta_id = $2`,
      [sub1Id, q.get('main_style').id]
    );
    assert.equal(snapCheck.rowCount, 1);
    assert.equal(snapCheck.rows[0].pregunta_snapshot.code, 'main_style');
    assert.equal(snapCheck.rows[0].opcion_snapshot.value, 'minimalist');
    assert.equal(snapCheck.rows[0].opcion_snapshot.label, 'Minimalista');
  });

  it('pruebas negativas del cuestionario y rollback atómico ante errores', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { user, csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Daniela',
      lastName: 'Núñez',
      email: 'daniela.neg@example.com',
    });

    const qData = (await client.request('GET', '/api/v1/questionnaire')).json.data;
    const q = indexQuestionnaire(qData);

    // 1. Falta estilo principal obligatorio
    const noMain = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [{ questionId: q.get('comfort_level').id, optionIds: [q.get('comfort_level').optByValue.get('high').id] }],
      },
    });
    assert.equal(noMain.status, 400);

    // 2. Versión inválida
    const badVer = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 99,
        responses: [{ questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] }],
      },
    });
    assert.equal(badVer.status, 400);

    // 3. Pregunta inexistente
    const missingQ = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
          { questionId: '999999', optionIds: ['1'] },
        ],
      },
    });
    assert.equal(missingQ.status, 400);

    // 4. Pregunta inactiva
    const inactiveQ = (
      await pool.query(
        `INSERT INTO preguntas_cuestionario (codigo, enunciado, tipo_respuesta, orden, activa, version_cuestionario)
         VALUES ('inactive_test_q', 'Pregunta inactiva', 'free_text', 99, FALSE, 1)
         RETURNING id`
      )
    ).rows[0];
    try {
      const inactiveRes = await client.request('PUT', '/api/v1/questionnaire/responses', {
        csrfToken,
        body: {
          version: 1,
          responses: [
            { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
            { questionId: String(inactiveQ.id), text: 'Texto' },
          ],
        },
      });
      assert.equal(inactiveRes.status, 400);
    } finally {
      await pool.query('DELETE FROM preguntas_cuestionario WHERE id = $1', [inactiveQ.id]);
    }

    // 5. Opción perteneciente a OTRA pregunta
    const wrongOpt = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          {
            questionId: q.get('main_style').id,
            optionIds: [q.get('preferred_colors').optByValue.get('black').id],
          },
        ],
      },
    });
    assert.equal(wrongOpt.status, 400);

    // 6. Preguntas duplicadas y opciones duplicadas
    const dupQ = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('classic').id] },
        ],
      },
    });
    assert.equal(dupQ.status, 400);

    const dupOpt = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
          {
            questionId: q.get('preferred_colors').id,
            optionIds: [
              q.get('preferred_colors').optByValue.get('black').id,
              q.get('preferred_colors').optByValue.get('black').id,
            ],
          },
        ],
      },
    });
    assert.equal(dupOpt.status, 400);

    // 7. Más de 4 estilos secundarios
    const secQ = q.get('secondary_styles');
    const tooManySec = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
          {
            questionId: secQ.id,
            optionIds: ['minimalist', 'classic', 'elegant', 'romantic', 'streetwear'].map((v) => secQ.optByValue.get(v).id),
          },
        ],
      },
    });
    assert.equal(tooManySec.status, 400);

    // 8. Más de 5 preferencias de ajuste
    const fitQ = q.get('preferred_fits');
    const tooManyFits = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
          {
            questionId: fitQ.id,
            optionIds: ['relaxed', 'fitted', 'oversized', 'straight_cut', 'tailored', 'high_rise'].map(
              (v) => fitQ.optByValue.get(v).id
            ),
          },
        ],
      },
    });
    assert.equal(tooManyFits.status, 400);

    // 9. Textos vacíos y textos > 300 caracteres
    const emptyText = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
          { questionId: q.get('avoided_details').id, text: '     ' },
        ],
      },
    });
    assert.equal(emptyText.status, 400);

    const longText = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
          { questionId: q.get('style_goal').id, text: 'x'.repeat(301) },
        ],
      },
    });
    assert.equal(longText.status, 400);

    // 10. Colores favoritos y evitados simultáneamente
    const colorOverlap = await client.request('PUT', '/api/v1/questionnaire/responses', {
      csrfToken,
      body: {
        version: 1,
        responses: [
          { questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] },
          { questionId: q.get('preferred_colors').id, optionIds: [q.get('preferred_colors').optByValue.get('red').id] },
          { questionId: q.get('avoided_colors').id, optionIds: [q.get('avoided_colors').optByValue.get('red').id] },
        ],
      },
    });
    assert.equal(colorOverlap.status, 400);

    // 11. Verificar que tras todos los rechazos NO quedó ningún envío huérfano ni perfil cambiado (rollback completo)
    const subsCount = (await pool.query('SELECT COUNT(*)::int AS c FROM envios_cuestionario WHERE usuario_id = $1', [user.id]))
      .rows[0].c;
    const respCount = (await pool.query('SELECT COUNT(*)::int AS c FROM respuestas_cuestionario WHERE usuario_id = $1', [user.id]))
      .rows[0].c;
    assert.equal(subsCount, 0);
    assert.equal(respCount, 0);

    // 12. Query includeHistory inválido -> 400
    const badQuery = await client.request('GET', '/api/v1/questionnaire/responses?includeHistory=invalid');
    assert.equal(badQuery.status, 400);
  });

  it('concurrencia: dos envíos simultáneos del mismo usuario se serializan con FOR UPDATE manteniendo exactamente 1 envío vigente', async () => {
    const client = new HttpSessionClient(baseUrl);
    const { user, csrfToken } = await client.registerAndRefreshCsrf({
      name: 'Paula',
      lastName: 'Concurrencia',
      email: 'paula.concurrent@example.com',
    });

    const qData = (await client.request('GET', '/api/v1/questionnaire')).json.data;
    const q = indexQuestionnaire(qData);

    const payloadA = {
      version: 1,
      responses: [{ questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('casual').id] }],
    };
    const payloadB = {
      version: 1,
      responses: [{ questionId: q.get('main_style').id, optionIds: [q.get('main_style').optByValue.get('elegant').id] }],
    };

    const [resA, resB] = await Promise.all([
      client.request('PUT', '/api/v1/questionnaire/responses', { csrfToken, body: payloadA }),
      client.request('PUT', '/api/v1/questionnaire/responses', { csrfToken, body: payloadB }),
    ]);

    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    assert.notEqual(resA.json.data.submissionId, resB.json.data.submissionId);

    // En PostgreSQL deben existir 2 envíos totales y EXACTAMENTE 1 vigente
    const dbSubs = (
      await pool.query(
        'SELECT id, es_vigente FROM envios_cuestionario WHERE usuario_id = $1 ORDER BY id ASC',
        [user.id]
      )
    ).rows;
    assert.equal(dbSubs.length, 2);
    assert.equal(dbSubs.filter((s) => s.es_vigente).length, 1);

    // Cada envío conserva sus propias respuestas intactas
    for (const s of dbSubs) {
      const c = (await pool.query('SELECT COUNT(*)::int AS c FROM respuestas_cuestionario WHERE envio_id = $1', [s.id]))
        .rows[0].c;
      assert.equal(c, 1);
    }
  });
});
