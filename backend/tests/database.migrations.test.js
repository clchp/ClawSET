'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');
const { Client, Pool } = require('pg');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const MIGRATE_BIN = path.join(BACKEND_ROOT, 'node_modules', 'node-pg-migrate', 'bin', 'node-pg-migrate.js');
const TEST_DB_NAME = 'clawset_test_migrations';

// Cargar .env sin sobrescribir variables ya presentes en el entorno
dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

function buildDatabaseUrl(baseUrl, targetDbName) {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${targetDbName}`;
  return parsed.toString();
}

function runMigrate(args, databaseUrl) {
  return execFileSync(
    process.execPath,
    [MIGRATE_BIN, ...args, '-m', 'migrations', '-t', 'pgmigrations', '-d', 'DATABASE_URL'],
    {
      cwd: BACKEND_ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: 'utf8',
    }
  );
}

async function assertPgError(promise, expectedCode) {
  await assert.rejects(
    promise,
    (err) => {
      assert.equal(
        err.code,
        expectedCode,
        `Se esperaba código PostgreSQL ${expectedCode}, se recibió ${err.code}: ${err.message}`
      );
      return true;
    }
  );
}

const EXPECTED_TABLES = [
  'archivos_subidos',
  'avatares',
  'categorias_prenda',
  'envios_cuestionario',
  'medidas_corporales',
  'motivos_valoracion',
  'opciones_cuestionario',
  'outfit_elementos',
  'outfits',
  'perfiles_estilo',
  'preguntas_cuestionario',
  'prendas',
  'respuestas_cuestionario',
  'sesiones',
  'solicitudes_outfit',
  'subcategorias_prenda',
  'usuarios',
  'valoracion_motivos',
  'valoraciones_outfit',
];

const EXPECTED_TRIGGER_TABLES = [
  'avatares',
  'medidas_corporales',
  'outfits',
  'perfiles_estilo',
  'prendas',
  'usuarios',
  'valoraciones_outfit',
];

describe('Etapa 2 — Migraciones, esquema completo y restricciones PostgreSQL (base aislada)', () => {
  let adminUrl;
  let testDbUrl;
  let pool;

  before(async () => {
    const baseUrl = process.env.DATABASE_URL;
    assert.ok(baseUrl, 'DATABASE_URL debe estar definida para construir la conexión de pruebas aisladas');

    // Proteger clawset_dev: nunca ejecutar pruebas destructivas sobre la BD de desarrollo
    const parsedBase = new URL(baseUrl);
    assert.notEqual(
      parsedBase.pathname.replace(/^\//, ''),
      TEST_DB_NAME,
      'DATABASE_URL no debe apuntar directamente a la base temporal de pruebas'
    );

    adminUrl = buildDatabaseUrl(baseUrl, 'postgres');
    testDbUrl = buildDatabaseUrl(baseUrl, TEST_DB_NAME);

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

    // Probar ciclo completo: up -> down 0 -> up sobre base aislada
    runMigrate(['up'], testDbUrl);
    runMigrate(['down', '0'], testDbUrl);

    // Verificar limpieza tras rollback completo
    const checkClient = new Client({ connectionString: testDbUrl });
    await checkClient.connect();
    try {
      const remaining = await checkClient.query(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
          AND table_name <> 'pgmigrations'
      `);
      assert.equal(
        remaining.rowCount,
        0,
        `Tras migrate:down 0 no deben quedar tablas de negocio; quedaron: ${remaining.rows.map((r) => r.table_name).join(', ')}`
      );
    } finally {
      await checkClient.end();
    }

    // Volver a levantar esquema completo para el resto de pruebas
    runMigrate(['up'], testDbUrl);

    pool = new Pool({ connectionString: testDbUrl });
  });

  after(async () => {
    if (pool) {
      await pool.end();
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

  it('crea exactamente las 19 tablas del modelo y registra las 8 migraciones en pgmigrations', async () => {
    const tablesRes = await pool.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
        AND table_name <> 'pgmigrations'
      ORDER BY table_name
    `);
    const actualTables = tablesRes.rows.map((r) => r.table_name);
    assert.deepEqual(actualTables, EXPECTED_TABLES);

    const migRes = await pool.query('SELECT name FROM pgmigrations ORDER BY id');
    assert.equal(migRes.rowCount, 8);
  });

  it('crea triggers de fecha_actualizacion únicamente en las 7 tablas correspondientes', async () => {
    const res = await pool.query(`
      SELECT DISTINCT event_object_table AS table_name
      FROM information_schema.triggers
      WHERE trigger_schema = 'public'
      ORDER BY table_name
    `);
    assert.deepEqual(
      res.rows.map((r) => r.table_name),
      EXPECTED_TRIGGER_TABLES
    );
  });

  it('verifica existencia de índices únicos, parciales, funcionales y compuestos clave', async () => {
    const res = await pool.query(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
    `);
    const indexNames = new Set(res.rows.map((r) => r.indexname));
    const requiredIndexes = [
      'uq_usuarios_correo_lower',
      'idx_sesiones_expire',
      'idx_sesiones_user_id',
      'uq_envios_cuestionario_vigente',
      'uq_subcat_default',
      'uq_subcat_custom',
      'idx_archivos_subidos_temporales_expiracion',
      'idx_archivos_subidos_usuario_estado',
      'uq_prendas_archivo_id',
      'idx_prendas_armario_activo',
      'idx_prendas_usuario_subcategoria_activa',
      'idx_solicitudes_outfit_usuario_fecha',
      'uq_outfits_version_vigente',
      'idx_outfits_usuario_fecha',
      'idx_outfits_usuario_vigente_fecha',
      'idx_outfits_usuario_favoritos_fecha',
      'idx_outfits_solicitud_id',
      'idx_outfit_elementos_prenda_id',
      'idx_valoraciones_outfit_usuario_fecha',
      'uq_valoracion_motivo_elemento',
    ];
    for (const idx of requiredIndexes) {
      assert.ok(indexNames.has(idx), `Falta el índice requerido: ${idx}`);
    }
  });

  it('precarga las 7 categorías fijas, los 7 motivos de valoración y el cuestionario v1 (11 preguntas / 82 opciones) de forma idempotente', async () => {
    const catRes = await pool.query('SELECT codigo, nombre, rol_outfit FROM categorias_prenda ORDER BY id');
    assert.equal(catRes.rowCount, 7);
    assert.deepEqual(
      catRes.rows.map((r) => [r.codigo, r.nombre, r.rol_outfit]),
      [
        ['tops_blouses', 'Polos y blusas', 'upper_body'],
        ['pants_jeans', 'Pantalones y jeans', 'lower_body'],
        ['skirts_shorts', 'Faldas y shorts', 'lower_body'],
        ['dresses_jumpsuits', 'Vestidos y enterizos', 'full_body'],
        ['jackets_coats', 'Chaquetas y abrigos', 'outerwear'],
        ['footwear', 'Calzado', 'footwear'],
        ['accessories', 'Accesorios', 'accessory'],
      ]
    );

    const reasonRes = await pool.query('SELECT codigo, polaridad FROM motivos_valoracion ORDER BY id');
    assert.equal(reasonRes.rowCount, 7);
    assert.deepEqual(
      reasonRes.rows.map((r) => [r.codigo, r.polaridad]),
      [
        ['like_combination', 'positive'],
        ['comfortable', 'positive'],
        ['not_my_style', 'negative'],
        ['unsuitable_occasion', 'negative'],
        ['unsuitable_weather', 'negative'],
        ['dislike_colors', 'negative'],
        ['dislike_item', 'negative'],
      ]
    );

    // Re-ejecutar inserciones con ON CONFLICT no crea duplicados
    await pool.query(`
      INSERT INTO categorias_prenda (codigo, nombre, rol_outfit, activa)
      VALUES ('tops_blouses', 'Polos y blusas', 'upper_body', TRUE)
      ON CONFLICT (codigo) DO NOTHING
    `);
    await pool.query(`
      INSERT INTO motivos_valoracion (codigo, nombre, polaridad, activa)
      VALUES ('like_combination', 'Me gusta la combinación', 'positive', TRUE)
      ON CONFLICT (codigo) DO NOTHING
    `);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS c FROM categorias_prenda')).rows[0].c, 7);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS c FROM motivos_valoracion')).rows[0].c, 7);

    // Cuestionario v1 precargado en migración 0008 (11 preguntas y 82 opciones)
    assert.equal((await pool.query('SELECT COUNT(*)::int AS c FROM preguntas_cuestionario WHERE version_cuestionario = 1')).rows[0].c, 11);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS c FROM opciones_cuestionario')).rows[0].c, 82);

    // Verificar restricción UNIQUE (pregunta_id, valor) en opciones_cuestionario
    const firstQuestionId = (
      await pool.query(`SELECT id FROM preguntas_cuestionario WHERE codigo = 'main_style' AND version_cuestionario = 1`)
    ).rows[0].id;
    await assertPgError(
      pool.query(
        `INSERT INTO opciones_cuestionario (pregunta_id, valor, texto, orden) VALUES ($1, 'casual', 'Duplicado', 99)`,
        [firstQuestionId]
      ),
      '23505'
    );
  });

  it('valida usuarios, correos case-insensitive, desactivación lógica y compatibilidad de sesiones con connect-pg-simple', async () => {
    const u1 = await pool.query(
      `INSERT INTO usuarios (nombre, apellido, correo, password_hash)
       VALUES ('Ana', 'Pérez', 'ana@clawset.test', 'hash_1')
       RETURNING id, fecha_registro, fecha_actualizacion`
    );
    const u1Id = u1.rows[0].id;

    // Negativa: correo duplicado con diferente capitalización
    await assertPgError(
      pool.query(
        `INSERT INTO usuarios (nombre, apellido, correo, password_hash)
         VALUES ('Ana2', 'Pérez', 'ANA@ClawSET.Test', 'hash_2')`
      ),
      '23505'
    );

    // Negativa: estado deactivated sin fecha_desactivacion
    await assertPgError(
      pool.query(`UPDATE usuarios SET estado = 'deactivated', fecha_desactivacion = NULL WHERE id = $1`, [u1Id]),
      '23514'
    );

    // Negativa: estado active con fecha_desactivacion no nula
    await assertPgError(
      pool.query(`UPDATE usuarios SET estado = 'active', fecha_desactivacion = NOW() WHERE id = $1`, [u1Id]),
      '23514'
    );

    // Desactivación lógica válida y bloqueo de reutilización de correo desactivado
    const uDeact = await pool.query(
      `INSERT INTO usuarios (nombre, apellido, correo, password_hash, estado, fecha_desactivacion)
       VALUES ('Baja', 'Test', 'baja@clawset.test', 'hash_b', 'deactivated', NOW())
       RETURNING id`
    );
    assert.ok(uDeact.rows[0].id);
    await assertPgError(
      pool.query(
        `INSERT INTO usuarios (nombre, apellido, correo, password_hash)
         VALUES ('Otra', 'Cuenta', 'BAJA@clawset.test', 'hash_b2')`
      ),
      '23505'
    );

    // Compatibilidad connect-pg-simple: inserción con to_timestamp e invalidación por sess->>'userId'
    await pool.query(
      `INSERT INTO sesiones (sid, sess, expire)
       VALUES ($1, $2::json, to_timestamp($3))`,
      ['sid_test_1', JSON.stringify({ cookie: { httpOnly: true }, userId: String(u1Id), csrfToken: 'tok1' }), Math.floor(Date.now() / 1000) + 3600]
    );
    await pool.query(
      `INSERT INTO sesiones (sid, sess, expire)
       VALUES ($1, $2::json, to_timestamp($3))`,
      ['sid_test_2', JSON.stringify({ cookie: { httpOnly: true }, userId: String(u1Id), csrfToken: 'tok2' }), Math.floor(Date.now() / 1000) + 3600]
    );
    const delRes = await pool.query(`DELETE FROM sesiones WHERE (sess->>'userId') = $1`, [String(u1Id)]);
    assert.equal(delRes.rowCount, 2);
  });

  it('valida historial de cuestionarios, único envío vigente y FKs compuestas de aislamiento', async () => {
    const [u1, u2] = (
      await pool.query(
        `INSERT INTO usuarios (nombre, apellido, correo, password_hash)
         VALUES ('U1', 'Q', 'u1q@clawset.test', 'h'), ('U2', 'Q', 'u2q@clawset.test', 'h')
         RETURNING id`
      )
    ).rows;

    const p1 = (
      await pool.query(
        `INSERT INTO preguntas_cuestionario (codigo, enunciado, tipo_respuesta, orden)
         VALUES ('q_style', '¿Cuál es tu estilo?', 'single_choice', 1),
                ('q_color', '¿Color favorito?', 'single_choice', 2)
         RETURNING id`
      )
    ).rows;

    const o1 = (
      await pool.query(
        `INSERT INTO opciones_cuestionario (pregunta_id, texto, valor, orden)
         VALUES ($1, 'Casual', 'casual', 1), ($2, 'Negro', 'black', 1)
         RETURNING id`,
        [p1[0].id, p1[1].id]
      )
    ).rows;

    // Envío 1 (vigente)
    const e1 = (
      await pool.query(
        `INSERT INTO envios_cuestionario (usuario_id, version_cuestionario, es_vigente)
         VALUES ($1, 1, TRUE) RETURNING id`,
        [u1.id]
      )
    ).rows[0];

    // Negativa: dos envíos vigentes para la misma usuaria
    await assertPgError(
      pool.query(
        `INSERT INTO envios_cuestionario (usuario_id, version_cuestionario, es_vigente)
         VALUES ($1, 1, TRUE)`,
        [u1.id]
      ),
      '23505'
    );

    // Transición válida: desmarcar envío 1 y crear envío 2 vigente conservando historial
    await pool.query(`UPDATE envios_cuestionario SET es_vigente = FALSE WHERE id = $1`, [e1.id]);
    const e2 = (
      await pool.query(
        `INSERT INTO envios_cuestionario (usuario_id, version_cuestionario, es_vigente)
         VALUES ($1, 1, TRUE) RETURNING id`,
        [u1.id]
      )
    ).rows[0];

    // Respuesta válida en envío 2
    await pool.query(
      `INSERT INTO respuestas_cuestionario (envio_id, usuario_id, pregunta_id, opcion_id)
       VALUES ($1, $2, $3, $4)`,
      [e2.id, u1.id, p1[0].id, o1[0].id]
    );

    // Negativa: aislamiento entre usuarios (u2 intentando insertar en envío de u1)
    await assertPgError(
      pool.query(
        `INSERT INTO respuestas_cuestionario (envio_id, usuario_id, pregunta_id, opcion_id)
         VALUES ($1, $2, $3, $4)`,
        [e2.id, u2.id, p1[0].id, o1[0].id]
      ),
      '23503'
    );

    // Negativa: opción perteneciente a otra pregunta
    await assertPgError(
      pool.query(
        `INSERT INTO respuestas_cuestionario (envio_id, usuario_id, pregunta_id, opcion_id)
         VALUES ($1, $2, $3, $4)`,
        [e2.id, u1.id, p1[0].id, o1[1].id]
      ),
      '23503'
    );

    // Negativa: respuesta vacía (opcion_id NULL y texto en blanco)
    await assertPgError(
      pool.query(
        `INSERT INTO respuestas_cuestionario (envio_id, usuario_id, pregunta_id, opcion_id, respuesta_texto)
         VALUES ($1, $2, $3, NULL, '   ')`,
        [e2.id, u1.id, p1[0].id]
      ),
      '23514'
    );
  });

  it('valida archivos temporales (5 MB, sin SVG, ciclo atómico), subcategorías y aislamiento en prendas', async () => {
    const [u1, u2] = (
      await pool.query(
        `INSERT INTO usuarios (nombre, apellido, correo, password_hash)
         VALUES ('U1', 'W', 'u1w@clawset.test', 'h'), ('U2', 'W', 'u2w@clawset.test', 'h')
         RETURNING id`
      )
    ).rows;

    const cats = (await pool.query(`SELECT id, codigo FROM categorias_prenda WHERE codigo IN ('tops_blouses', 'footwear')`)).rows;
    const topCatId = cats.find((c) => c.codigo === 'tops_blouses').id;
    const footCatId = cats.find((c) => c.codigo === 'footwear').id;

    // Subcategorías: negativa por inconsistencia predeterminada/usuario
    await assertPgError(
      pool.query(
        `INSERT INTO subcategorias_prenda (categoria_id, usuario_id, nombre, es_predeterminada)
         VALUES ($1, $2, 'Inválida', TRUE)`,
        [topCatId, u1.id]
      ),
      '23514'
    );
    await assertPgError(
      pool.query(
        `INSERT INTO subcategorias_prenda (categoria_id, usuario_id, nombre, es_predeterminada)
         VALUES ($1, NULL, 'Inválida2', FALSE)`,
        [topCatId]
      ),
      '23514'
    );

    const customSub = (
      await pool.query(
        `INSERT INTO subcategorias_prenda (categoria_id, usuario_id, nombre, es_predeterminada)
         VALUES ($1, $2, 'Blusas Oversize', FALSE) RETURNING id`,
        [topCatId, u1.id]
      )
    ).rows[0];

    // Negativa: duplicado case-insensitive para misma usuaria y categoría
    await assertPgError(
      pool.query(
        `INSERT INTO subcategorias_prenda (categoria_id, usuario_id, nombre, es_predeterminada)
         VALUES ($1, $2, 'blusas oversize', FALSE)`,
        [topCatId, u1.id]
      ),
      '23505'
    );

    // Negativa: archivo > 5 MB
    await assertPgError(
      pool.query(
        `INSERT INTO archivos_subidos (usuario_id, storage_key, proposito, mime_type, tamano_bytes, estado, fecha_expiracion)
         VALUES ($1, 'key_big', 'garment_image', 'image/jpeg', 5242881, 'temporary', NOW() + INTERVAL '1 hour')`,
        [u1.id]
      ),
      '23514'
    );

    // Negativa: archivo SVG rechazado
    await assertPgError(
      pool.query(
        `INSERT INTO archivos_subidos (usuario_id, storage_key, proposito, mime_type, tamano_bytes, estado, fecha_expiracion)
         VALUES ($1, 'key_svg', 'garment_image', 'image/svg+xml', 1024, 'temporary', NOW() + INTERVAL '1 hour')`,
        [u1.id]
      ),
      '23514'
    );

    // Negativa: archivo temporary sin fecha_expiracion
    await assertPgError(
      pool.query(
        `INSERT INTO archivos_subidos (usuario_id, storage_key, proposito, mime_type, tamano_bytes, estado, fecha_expiracion)
         VALUES ($1, 'key_no_exp', 'garment_image', 'image/webp', 1024, 'temporary', NULL)`,
        [u1.id]
      ),
      '23514'
    );

    // Ciclo de vida válido: archivo temporal -> prenda -> transición atómica condicional -> attached
    const f1 = (
      await pool.query(
        `INSERT INTO archivos_subidos (usuario_id, storage_key, proposito, mime_type, tamano_bytes, estado, fecha_expiracion)
         VALUES ($1, 'key_u1_ok', 'garment_image', 'image/webp', 250000, 'temporary', NOW() + INTERVAL '1 hour')
         RETURNING id`,
        [u1.id]
      )
    ).rows[0];

    const g1 = (
      await pool.query(
        `INSERT INTO prendas (usuario_id, categoria_id, subcategoria_id, archivo_id, nombre, color_principal)
         VALUES ($1, $2, $3, $4, 'Blusa blanca', 'white') RETURNING id`,
        [u1.id, topCatId, customSub.id, f1.id]
      )
    ).rows[0];

    const attachRes = await pool.query(
      `UPDATE archivos_subidos
       SET estado = 'attached', entidad_tipo = 'garment', entidad_id = $3, fecha_expiracion = NULL
       WHERE id = $1 AND usuario_id = $2 AND estado = 'temporary' AND fecha_expiracion > NOW()`,
      [f1.id, u1.id, g1.id]
    );
    assert.equal(attachRes.rowCount, 1);

    // Reintentar transición condicional sobre archivo ya asociado devuelve 0 filas
    const secondAttach = await pool.query(
      `UPDATE archivos_subidos
       SET estado = 'attached', entidad_tipo = 'garment', entidad_id = $3, fecha_expiracion = NULL
       WHERE id = $1 AND usuario_id = $2 AND estado = 'temporary' AND fecha_expiracion > NOW()`,
      [f1.id, u1.id, g1.id]
    );
    assert.equal(secondAttach.rowCount, 0);

    // Limpieza atómica de archivo vencido
    const fExp = (
      await pool.query(
        `INSERT INTO archivos_subidos (usuario_id, storage_key, proposito, mime_type, tamano_bytes, estado, fecha_expiracion)
         VALUES ($1, 'key_u1_expired', 'garment_image', 'image/png', 1024, 'temporary', NOW() - INTERVAL '5 minutes')
         RETURNING id`,
        [u1.id]
      )
    ).rows[0];

    const claimed = await pool.query(
      `UPDATE archivos_subidos
       SET estado = 'expired'
       WHERE estado = 'temporary' AND fecha_expiracion <= NOW()
       RETURNING id, storage_key`
    );
    assert.equal(claimed.rowCount, 1);
    assert.equal(claimed.rows[0].id, fExp.id);

    // Negativa: UNIQUE (archivo_id) impide reusar el mismo archivo en otra prenda
    await assertPgError(
      pool.query(
        `INSERT INTO prendas (usuario_id, categoria_id, archivo_id, nombre, color_principal)
         VALUES ($1, $2, $3, 'Duplicada', 'black')`,
        [u1.id, topCatId, f1.id]
      ),
      '23505'
    );

    // Negativa: referencia cruzada de archivo entre usuarios
    const f1Extra = (
      await pool.query(
        `INSERT INTO archivos_subidos (usuario_id, storage_key, proposito, mime_type, tamano_bytes, estado, fecha_expiracion)
         VALUES ($1, 'key_u1_extra', 'garment_image', 'image/jpeg', 2048, 'temporary', NOW() + INTERVAL '1 hour')
         RETURNING id`,
        [u1.id]
      )
    ).rows[0];

    await assertPgError(
      pool.query(
        `INSERT INTO prendas (usuario_id, categoria_id, archivo_id, nombre, color_principal)
         VALUES ($1, $2, $3, 'Robo de archivo', 'red')`,
        [u2.id, topCatId, f1Extra.id]
      ),
      '23503'
    );

    // Negativa: subcategoría perteneciente a otra categoría principal
    await assertPgError(
      pool.query(
        `INSERT INTO prendas (usuario_id, categoria_id, subcategoria_id, archivo_id, nombre, color_principal)
         VALUES ($1, $2, $3, $4, 'Categoría cruzada', 'blue')`,
        [u1.id, footCatId, customSub.id, f1Extra.id]
      ),
      '23503'
    );
  });

  it('valida versionado de outfits (V1, V2, V3 y edición de V1 -> V4), elementos, aislamiento y valoracion_motivos con NULLS NOT DISTINCT', async () => {
    const [u1, u2] = (
      await pool.query(
        `INSERT INTO usuarios (nombre, apellido, correo, password_hash)
         VALUES ('U1', 'O', 'u1o@clawset.test', 'h'), ('U2', 'O', 'u2o@clawset.test', 'h')
         RETURNING id`
      )
    ).rows;

    const cats = (await pool.query(`SELECT id, codigo FROM categorias_prenda`)).rows;
    const catByCode = Object.fromEntries(cats.map((c) => [c.codigo, c.id]));

    // Archivos y prendas para u1 y u2
    const [fTop, fPant, fSnap, fU2] = (
      await pool.query(
        `INSERT INTO archivos_subidos (usuario_id, storage_key, proposito, mime_type, tamano_bytes, estado, fecha_expiracion)
         VALUES
           ($1, 'k_top', 'garment_image', 'image/webp', 5000, 'temporary', NOW() + INTERVAL '1 hour'),
           ($1, 'k_pant', 'garment_image', 'image/webp', 5000, 'temporary', NOW() + INTERVAL '1 hour'),
           ($1, 'k_snap', 'external_snapshot', 'image/jpeg', 4000, 'temporary', NOW() + INTERVAL '1 hour'),
           ($2, 'k_u2', 'garment_image', 'image/png', 5000, 'temporary', NOW() + INTERVAL '1 hour')
         RETURNING id`,
        [u1.id, u2.id]
      )
    ).rows;

    const [gTop, gPant, gU2] = (
      await pool.query(
        `INSERT INTO prendas (usuario_id, categoria_id, archivo_id, nombre, color_principal)
         VALUES
           ($1, $3, $5, 'Polo negro', 'black'),
           ($1, $4, $6, 'Jean recto', 'blue'),
           ($2, $3, $7, 'Polo ajeno', 'green')
         RETURNING id`,
        [u1.id, u2.id, catByCode.tops_blouses, catByCode.pants_jeans, fTop.id, fPant.id, fU2.id]
      )
    ).rows;

    const sol1 = (
      await pool.query(
        `INSERT INTO solicitudes_outfit (usuario_id, ocasion, estilo_deseado, estado)
         VALUES ($1, 'universidad', 'casual', 'completed') RETURNING id`,
        [u1.id]
      )
    ).rows[0];

    // Inserción válida de V1 mediante nextval + OVERRIDING SYSTEM VALUE
    const v1Id = (await pool.query(`SELECT nextval(pg_get_serial_sequence('outfits', 'id')) AS new_id`)).rows[0].new_id;
    const v1 = (
      await pool.query(
        `INSERT INTO outfits (
           id, usuario_id, origen, solicitud_id,
           outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente,
           nombre, explicacion, puntuacion_compatibilidad, es_favorito
         )
         OVERRIDING SYSTEM VALUE
         VALUES ($1, $2, 'stylist', $3, $1, NULL, 1, TRUE, 'Outfit V1', 'Combinación equilibrada', 88.50, TRUE)
         RETURNING *`,
        [v1Id, u1.id, sol1.id]
      )
    ).rows[0];
    assert.equal(v1.outfit_raiz_id, v1.id);
    assert.equal(v1.numero_version, 1);

    // Segunda cadena independiente (para probar prohibición de saltos entre cadenas)
    const otherRootId = (await pool.query(`SELECT nextval(pg_get_serial_sequence('outfits', 'id')) AS new_id`)).rows[0].new_id;
    await pool.query(
      `INSERT INTO outfits (
         id, usuario_id, origen, solicitud_id,
         outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente, nombre
       )
       OVERRIDING SYSTEM VALUE
       VALUES ($1, $2, 'stylist', $3, $1, NULL, 1, TRUE, 'Otra cadena')`,
      [otherRootId, u1.id, sol1.id]
    );

    // Negativa: V1 con outfit_raiz_id distinto de id
    const badV1Id = (await pool.query(`SELECT nextval(pg_get_serial_sequence('outfits', 'id')) AS new_id`)).rows[0].new_id;
    await assertPgError(
      pool.query(
        `INSERT INTO outfits (
           id, usuario_id, origen, solicitud_id,
           outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente, nombre
         )
         OVERRIDING SYSTEM VALUE
         VALUES ($1, $2, 'stylist', $3, $4, NULL, 1, FALSE, 'V1 inválida')`,
        [badV1Id, u1.id, sol1.id, v1.id]
      ),
      '23514'
    );

    // Negativa: dos versiones vigentes en la misma cadena
    await assertPgError(
      pool.query(
        `INSERT INTO outfits (
           usuario_id, origen, solicitud_id,
           outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente, nombre
         )
         VALUES ($1, 'stylist', $2, $3, $3, 2, TRUE, 'Dos vigentes')`,
        [u1.id, sol1.id, v1.id]
      ),
      '23505'
    );

    // Crear V2 (desde V1) y V3 (desde V2)
    await pool.query(`UPDATE outfits SET es_version_vigente = FALSE WHERE id = $1`, [v1.id]);
    const v2 = (
      await pool.query(
        `INSERT INTO outfits (
           usuario_id, origen, solicitud_id,
           outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente,
           nombre, explicacion, puntuacion_compatibilidad, es_favorito
         )
         VALUES ($1, 'stylist', $2, $3, $3, 2, TRUE, 'Outfit V2', NULL, NULL, $4)
         RETURNING *`,
        [u1.id, sol1.id, v1.id, v1.es_favorito]
      )
    ).rows[0];

    await pool.query(`UPDATE outfits SET es_version_vigente = FALSE WHERE id = $1`, [v2.id]);
    const v3 = (
      await pool.query(
        `INSERT INTO outfits (
           usuario_id, origen, solicitud_id,
           outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente,
           nombre, explicacion, puntuacion_compatibilidad, es_favorito
         )
         VALUES ($1, 'stylist', $2, $3, $4, 3, TRUE, 'Outfit V3', NULL, NULL, FALSE)
         RETURNING *`,
        [u1.id, sol1.id, v1.id, v2.id]
      )
    ).rows[0];

    // Edición de versión histórica V1 -> debe crear V4 con bloqueo FOR UPDATE en la raíz
    const tx = await pool.connect();
    let v4;
    try {
      await tx.query('BEGIN');
      await tx.query('SELECT id FROM outfits WHERE id = $1 AND usuario_id = $2 FOR UPDATE', [v1.id, u1.id]);
      const nextNum = (
        await tx.query(
          'SELECT MAX(numero_version) + 1 AS next_version FROM outfits WHERE outfit_raiz_id = $1 AND usuario_id = $2',
          [v1.id, u1.id]
        )
      ).rows[0].next_version;
      assert.equal(nextNum, 4);

      await tx.query(
        'UPDATE outfits SET es_version_vigente = FALSE WHERE outfit_raiz_id = $1 AND es_version_vigente = TRUE',
        [v1.id]
      );
      v4 = (
        await tx.query(
          `INSERT INTO outfits (
             usuario_id, origen, solicitud_id,
             outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente,
             nombre, explicacion, puntuacion_compatibilidad, es_favorito
           )
           VALUES ($1, 'stylist', $2, $3, $4, $5, TRUE, 'Outfit V4 desde V1', NULL, NULL, $6)
           RETURNING *`,
          [u1.id, sol1.id, v1.id, v1.id, nextNum, v1.es_favorito]
        )
      ).rows[0];
      await tx.query('COMMIT');
    } catch (err) {
      await tx.query('ROLLBACK');
      throw err;
    } finally {
      tx.release();
    }

    assert.equal(v4.numero_version, 4);
    assert.equal(v4.outfit_padre_id, v1.id);
    assert.equal(v4.outfit_raiz_id, v1.id);
    assert.equal(v4.explicacion, null);
    assert.equal(v4.puntuacion_compatibilidad, null);
    assert.equal(v4.es_favorito, true);

    // Verificar que V1, V2, V3 y V4 coexisten intactos y solo V4 es vigente
    const chain = (
      await pool.query(
        'SELECT numero_version, es_version_vigente, outfit_padre_id FROM outfits WHERE outfit_raiz_id = $1 ORDER BY numero_version',
        [v1.id]
      )
    ).rows;
    assert.equal(chain.length, 4);
    assert.deepEqual(
      chain.map((r) => [r.numero_version, r.es_version_vigente]),
      [
        [1, false],
        [2, false],
        [3, false],
        [4, true],
      ]
    );

    // Negativa: autorreferencia en outfit_padre_id (V5 apuntándose a sí mismo)
    const selfId = (await pool.query(`SELECT nextval(pg_get_serial_sequence('outfits', 'id')) AS new_id`)).rows[0].new_id;
    await assertPgError(
      pool.query(
        `INSERT INTO outfits (
           id, usuario_id, origen, solicitud_id,
           outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente, nombre
         )
         OVERRIDING SYSTEM VALUE
         VALUES ($1, $2, 'stylist', $3, $4, $1, 5, FALSE, 'Auto-padre')`,
        [selfId, u1.id, sol1.id, v1.id]
      ),
      '23514'
    );

    // Negativa: padre perteneciente a otra cadena
    await assertPgError(
      pool.query(
        `INSERT INTO outfits (
           usuario_id, origen, solicitud_id,
           outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente, nombre
         )
         VALUES ($1, 'stylist', $2, $3, $4, 5, FALSE, 'Padre de otra cadena')`,
        [u1.id, sol1.id, v1.id, otherRootId]
      ),
      '23503'
    );

    // Negativa: solicitud perteneciente a otro usuario
    const u2RootId = (await pool.query(`SELECT nextval(pg_get_serial_sequence('outfits', 'id')) AS new_id`)).rows[0].new_id;
    await assertPgError(
      pool.query(
        `INSERT INTO outfits (
           id, usuario_id, origen, solicitud_id,
           outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente, nombre
         )
         OVERRIDING SYSTEM VALUE
         VALUES ($1, $2, 'stylist', $3, $1, NULL, 1, TRUE, 'Solicitud ajena')`,
        [u2RootId, u2.id, sol1.id]
      ),
      '23503'
    );

    // Elementos: combinar prenda propia y sugerencia externa, y compartir archivo_snapshot_id entre V1 y V4
    const [eV1Top, eV1Ext] = (
      await pool.query(
        `INSERT INTO outfit_elementos (
           usuario_id, outfit_id, tipo_elemento, prenda_id, archivo_snapshot_id,
           datos_snapshot, tienda_nombre, url_producto, posicion, rol
         )
         VALUES
           ($1, $2, 'wardrobe_garment', $3, NULL, NULL, NULL, NULL, 1, 'upper_body'),
           ($1, $2, 'external_suggestion', NULL, $4, '{"title":"Botines negros"}'::jsonb, 'Tienda Demo', 'https://tienda.example/botines', 2, 'footwear')
         RETURNING id`,
        [u1.id, v1.id, gTop.id, fSnap.id]
      )
    ).rows;

    const eV4Ext = (
      await pool.query(
        `INSERT INTO outfit_elementos (
           usuario_id, outfit_id, tipo_elemento, prenda_id, archivo_snapshot_id,
           datos_snapshot, tienda_nombre, url_producto, posicion, rol
         )
         VALUES
           ($1, $2, 'external_suggestion', NULL, $3, '{"title":"Botines negros"}'::jsonb, 'Tienda Demo', 'https://tienda.example/botines', 1, 'footwear')
         RETURNING id`,
        [u1.id, v4.id, fSnap.id]
      )
    ).rows[0];
    assert.ok(eV4Ext.id);

    // Negativa: referencia cruzada de prenda de u2 en outfit de u1
    await assertPgError(
      pool.query(
        `INSERT INTO outfit_elementos (usuario_id, outfit_id, tipo_elemento, prenda_id, posicion, rol)
         VALUES ($1, $2, 'wardrobe_garment', $3, 3, 'upper_body')`,
        [u1.id, v1.id, gU2.id]
      ),
      '23503'
    );

    // Negativa: external_suggestion sin datos_snapshot
    await assertPgError(
      pool.query(
        `INSERT INTO outfit_elementos (usuario_id, outfit_id, tipo_elemento, prenda_id, datos_snapshot, posicion, rol)
         VALUES ($1, $2, 'external_suggestion', NULL, NULL, 4, 'accessory')`,
        [u1.id, v1.id]
      ),
      '23514'
    );

    // Negativa: wardrobe_garment con url_producto
    await assertPgError(
      pool.query(
        `INSERT INTO outfit_elementos (usuario_id, outfit_id, tipo_elemento, prenda_id, url_producto, posicion, rol)
         VALUES ($1, $2, 'wardrobe_garment', $3, 'https://example.com', 5, 'lower_body')`,
        [u1.id, v1.id, gPant.id]
      ),
      '23514'
    );

    // Valoraciones y motivos (NULLS NOT DISTINCT + aislamiento por outfit)
    const reasonId = (await pool.query(`SELECT id FROM motivos_valoracion WHERE codigo = 'dislike_item'`)).rows[0].id;
    const valV1 = (
      await pool.query(
        `INSERT INTO valoraciones_outfit (usuario_id, outfit_id, puntuacion, le_gusta, comentario)
         VALUES ($1, $2, 4, TRUE, 'Me gustó salvo un detalle') RETURNING id`,
        [u1.id, v1.id]
      )
    ).rows[0];

    // Negativa: puntuación fuera de rango (1..5)
    await assertPgError(
      pool.query(
        `INSERT INTO valoraciones_outfit (usuario_id, outfit_id, puntuacion, le_gusta)
         VALUES ($1, $2, 6, TRUE)`,
        [u1.id, v4.id]
      ),
      '23514'
    );

    // Negativa: u2 intentando valorar el outfit de u1
    await assertPgError(
      pool.query(
        `INSERT INTO valoraciones_outfit (usuario_id, outfit_id, puntuacion, le_gusta)
         VALUES ($1, $2, 5, TRUE)`,
        [u2.id, v1.id]
      ),
      '23503'
    );

    // Motivo general (outfit_elemento_id IS NULL) y motivo específico sobre elemento del mismo outfit
    await pool.query(
      `INSERT INTO valoracion_motivos (valoracion_id, outfit_id, motivo_id, outfit_elemento_id)
       VALUES ($1, $2, $3, NULL), ($1, $2, $3, $4)`,
      [valV1.id, v1.id, reasonId, eV1Ext.id]
    );

    // Negativa: duplicado de motivo general cuando outfit_elemento_id IS NULL (prueba UNIQUE NULLS NOT DISTINCT)
    await assertPgError(
      pool.query(
        `INSERT INTO valoracion_motivos (valoracion_id, outfit_id, motivo_id, outfit_elemento_id)
         VALUES ($1, $2, $3, NULL)`,
        [valV1.id, v1.id, reasonId]
      ),
      '23505'
    );

    // Negativa: elemento perteneciente a otro outfit (eV4Ext pertenece a v4, no a v1)
    await assertPgError(
      pool.query(
        `INSERT INTO valoracion_motivos (valoracion_id, outfit_id, motivo_id, outfit_elemento_id)
         VALUES ($1, $2, $3, $4)`,
        [valV1.id, v1.id, reasonId, eV4Ext.id]
      ),
      '23503'
    );

    // Verificar trigger de fecha_actualizacion y validación de medidas corporales
    await assertPgError(
      pool.query(`INSERT INTO medidas_corporales (usuario_id, altura) VALUES ($1, 300)`, [u1.id]),
      '23514'
    );

    const beforeProfile = (
      await pool.query(
        `INSERT INTO perfiles_estilo (usuario_id, estilo_principal, fecha_actualizacion)
         VALUES ($1, 'casual', NOW() - INTERVAL '1 hour')
         RETURNING fecha_actualizacion`,
        [u1.id]
      )
    ).rows[0].fecha_actualizacion;

    const afterProfile = (
      await pool.query(
        `UPDATE perfiles_estilo SET estilo_principal = 'urban' WHERE usuario_id = $1 RETURNING fecha_actualizacion`,
        [u1.id]
      )
    ).rows[0].fecha_actualizacion;

    assert.ok(
      new Date(afterProfile).getTime() > new Date(beforeProfile).getTime(),
      'El trigger debe actualizar fecha_actualizacion automáticamente al hacer UPDATE'
    );

    // Asegurar uso de eV1Top para evitar variable sin usar
    assert.ok(eV1Top.id);
  });
});
