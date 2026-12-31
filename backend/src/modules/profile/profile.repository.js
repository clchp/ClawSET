'use strict';

const { pool: defaultPool } = require('../../config/database');

async function loadActiveQuestionnaire(queryable) {
  const versionResult = await queryable.query(
    `SELECT MAX(version_cuestionario) AS active_version
     FROM preguntas_cuestionario
     WHERE activa = TRUE`
  );

  const activeVersion = versionResult.rows[0]?.active_version
    ? Number(versionResult.rows[0].active_version)
    : null;

  if (activeVersion === null) {
    return { activeVersion: null, questions: [], options: [] };
  }

  const questionsResult = await queryable.query(
    `SELECT id, codigo, enunciado, tipo_respuesta, orden, activa, version_cuestionario
     FROM preguntas_cuestionario
     WHERE version_cuestionario = $1 AND activa = TRUE
     ORDER BY orden ASC, id ASC`,
    [activeVersion]
  );

  const questionIds = questionsResult.rows.map((q) => q.id);
  let options = [];

  if (questionIds.length > 0) {
    const optionsResult = await queryable.query(
      `SELECT id, pregunta_id, texto, valor, orden
       FROM opciones_cuestionario
       WHERE pregunta_id = ANY($1::bigint[])
       ORDER BY pregunta_id ASC, orden ASC, id ASC`,
      [questionIds]
    );
    options = optionsResult.rows;
  }

  return {
    activeVersion,
    questions: questionsResult.rows,
    options,
  };
}

function createProfileRepository(pgPool = defaultPool) {
  return {
    async findProfileByUserId(userId) {
      const result = await pgPool.query(
        `SELECT
           id,
           usuario_id,
           estilo_principal,
           estilos_secundarios,
           preferencias_declaradas,
           preferencias_inferidas,
           cuestionario_estado,
           version_perfil,
           fecha_actualizacion
         FROM perfiles_estilo
         WHERE usuario_id = $1`,
        [userId]
      );
      return result.rows[0] || null;
    },

    async updateManualProfileTransaction(userId, buildMergedProfile) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        const currentResult = await client.query(
          `SELECT
             id,
             usuario_id,
             estilo_principal,
             estilos_secundarios,
             preferencias_declaradas,
             preferencias_inferidas,
             cuestionario_estado,
             version_perfil,
             fecha_actualizacion
           FROM perfiles_estilo
           WHERE usuario_id = $1
           FOR UPDATE`,
          [userId]
        );

        const currentRow = currentResult.rows[0] || null;
        const nextValues = buildMergedProfile(currentRow);

        const updatedResult = await client.query(
          `UPDATE perfiles_estilo
           SET
             estilo_principal = $2,
             estilos_secundarios = $3::jsonb,
             preferencias_declaradas = $4::jsonb,
             version_perfil = version_perfil + 1
           WHERE usuario_id = $1
           RETURNING
             id,
             usuario_id,
             estilo_principal,
             estilos_secundarios,
             preferencias_declaradas,
             preferencias_inferidas,
             cuestionario_estado,
             version_perfil,
             fecha_actualizacion`,
          [
            userId,
            nextValues.mainStyle,
            JSON.stringify(nextValues.secondaryStyles),
            JSON.stringify(nextValues.declaredPreferences),
          ]
        );

        await client.query('COMMIT');
        return updatedResult.rows[0];
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async skipOnboarding(userId) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        const lockResult = await client.query(
          `SELECT cuestionario_estado
           FROM perfiles_estilo
           WHERE usuario_id = $1
           FOR UPDATE`,
          [userId]
        );

        const current = lockResult.rows[0];
        if (!current) {
          await client.query('ROLLBACK');
          return null;
        }

        let finalStatus = current.cuestionario_estado;
        if (current.cuestionario_estado === 'pending') {
          const updateResult = await client.query(
            `UPDATE perfiles_estilo
             SET cuestionario_estado = 'skipped'
             WHERE usuario_id = $1 AND cuestionario_estado = 'pending'
             RETURNING cuestionario_estado`,
            [userId]
          );
          finalStatus = updateResult.rows[0].cuestionario_estado;
        }

        await client.query('COMMIT');
        return { cuestionario_estado: finalStatus };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async findActiveQuestionnaire() {
      return loadActiveQuestionnaire(pgPool);
    },

    async findSubmissionsWithResponses(userId, includeHistory = false) {
      const submissionsQuery = includeHistory
        ? `SELECT id, usuario_id, version_cuestionario, es_vigente, fecha_envio
           FROM envios_cuestionario
           WHERE usuario_id = $1
           ORDER BY es_vigente DESC, fecha_envio DESC, id DESC`
        : `SELECT id, usuario_id, version_cuestionario, es_vigente, fecha_envio
           FROM envios_cuestionario
           WHERE usuario_id = $1 AND es_vigente = TRUE
           ORDER BY fecha_envio DESC, id DESC`;

      const submissionsResult = await pgPool.query(submissionsQuery, [userId]);
      const submissions = submissionsResult.rows;

      if (submissions.length === 0) {
        return { submissions: [], responsesBySubmissionId: new Map() };
      }

      const submissionIds = submissions.map((s) => s.id);
      const responsesResult = await pgPool.query(
        `SELECT
           r.id,
           r.envio_id,
           r.pregunta_id,
           r.opcion_id,
           r.respuesta_texto,
           r.pregunta_snapshot,
           r.opcion_snapshot,
           p.codigo AS pregunta_codigo,
           p.enunciado AS pregunta_enunciado,
           p.tipo_respuesta AS pregunta_tipo,
           p.orden AS pregunta_orden,
           o.valor AS opcion_valor,
           o.texto AS opcion_texto,
           o.orden AS opcion_orden
         FROM respuestas_cuestionario r
         JOIN preguntas_cuestionario p ON p.id = r.pregunta_id
         LEFT JOIN opciones_cuestionario o ON o.id = r.opcion_id
         WHERE r.usuario_id = $1
           AND r.envio_id = ANY($2::bigint[])
         ORDER BY r.envio_id ASC, p.orden ASC, COALESCE(o.orden, 0) ASC, r.id ASC`,
        [userId, submissionIds]
      );

      const responsesBySubmissionId = new Map();
      for (const row of responsesResult.rows) {
        const key = String(row.envio_id);
        if (!responsesBySubmissionId.has(key)) {
          responsesBySubmissionId.set(key, []);
        }
        responsesBySubmissionId.get(key).push(row);
      }

      return { submissions, responsesBySubmissionId };
    },

    async submitQuestionnaireTransaction(userId, prepareSubmission) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');

        // 1. Bloquear perfil del usuario para serializar envíos concurrentes
        const profileResult = await client.query(
          `SELECT
             id,
             usuario_id,
             estilo_principal,
             estilos_secundarios,
             preferencias_declaradas,
             preferencias_inferidas,
             cuestionario_estado,
             version_perfil
           FROM perfiles_estilo
           WHERE usuario_id = $1
           FOR UPDATE`,
          [userId]
        );
        const profileRow = profileResult.rows[0] || null;

        // 2. Cargar catálogo activo dentro de la transacción
        const catalog = await loadActiveQuestionnaire(client);

        // 3. Validar reglas de negocio y construir filas de respuesta + perfil derivado
        const prepared = prepareSubmission({
          profileRow,
          activeVersion: catalog.activeVersion,
          questions: catalog.questions,
          options: catalog.options,
        });

        // 4. Desmarcar envío vigente previo sin modificar sus respuestas históricas
        await client.query(
          `UPDATE envios_cuestionario
           SET es_vigente = FALSE
           WHERE usuario_id = $1 AND es_vigente = TRUE`,
          [userId]
        );

        // 5. Crear nuevo envío vigente
        const submissionResult = await client.query(
          `INSERT INTO envios_cuestionario (usuario_id, version_cuestionario, es_vigente)
           VALUES ($1, $2, TRUE)
           RETURNING id, version_cuestionario, es_vigente, fecha_envio`,
          [userId, prepared.version]
        );
        const submissionRow = submissionResult.rows[0];

        // 6. Insertar todas las respuestas junto con sus snapshots históricos inmutables
        for (const row of prepared.responseRows) {
          await client.query(
            `INSERT INTO respuestas_cuestionario (
               envio_id,
               usuario_id,
               pregunta_id,
               opcion_id,
               respuesta_texto,
               pregunta_snapshot,
               opcion_snapshot
             )
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
            [
              submissionRow.id,
              userId,
              row.questionId,
              row.optionId,
              row.text,
              JSON.stringify(row.questionSnapshot),
              row.optionSnapshot ? JSON.stringify(row.optionSnapshot) : null,
            ]
          );
        }

        // 7. Actualizar perfil derivado e incrementar versión SIN alterar preferencias_inferidas
        await client.query(
          `UPDATE perfiles_estilo
           SET
             estilo_principal = $2,
             estilos_secundarios = $3::jsonb,
             preferencias_declaradas = $4::jsonb,
             cuestionario_estado = 'completed',
             version_perfil = version_perfil + 1
           WHERE usuario_id = $1`,
          [
            userId,
            prepared.derivedProfile.mainStyle,
            JSON.stringify(prepared.derivedProfile.secondaryStyles),
            JSON.stringify(prepared.derivedProfile.declaredPreferences),
          ]
        );

        await client.query('COMMIT');

        return {
          submissionId: String(submissionRow.id),
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    /**
     * Operación interna transaccional para módulos autorizados (M6/M5 en Etapa 9).
     * Bloquea la fila de `perfiles_estilo` con `FOR UPDATE` y actualiza exclusivamente
     * `preferencias_inferidas` sin tocar jamás `preferencias_declaradas`, `estilo_principal`
     * ni `estilos_secundarios`. Admite un `client` externo para integrarse atómicamente
     * en la misma transacción que la valoración.
     */
    async updateInferredPreferencesInternal(userId, inferredPreferences, options = {}) {
      const externalClient = options && options.client ? options.client : null;
      const serialized = JSON.stringify(inferredPreferences ?? {});

      if (externalClient) {
        const lockRes = await externalClient.query(
          `SELECT id
           FROM perfiles_estilo
           WHERE usuario_id = $1
           FOR UPDATE`,
          [userId]
        );
        if (lockRes.rowCount !== 1) {
          return null;
        }

        const updateRes = await externalClient.query(
          `UPDATE perfiles_estilo
           SET preferencias_inferidas = $2::jsonb
           WHERE usuario_id = $1
           RETURNING id, usuario_id, preferencias_inferidas, fecha_actualizacion`,
          [userId, serialized]
        );
        return updateRes.rows[0] || null;
      }

      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');
        const lockRes = await client.query(
          `SELECT id
           FROM perfiles_estilo
           WHERE usuario_id = $1
           FOR UPDATE`,
          [userId]
        );
        if (lockRes.rowCount !== 1) {
          await client.query('ROLLBACK');
          return null;
        }

        const updateRes = await client.query(
          `UPDATE perfiles_estilo
           SET preferencias_inferidas = $2::jsonb
           WHERE usuario_id = $1
           RETURNING id, usuario_id, preferencias_inferidas, fecha_actualizacion`,
          [userId, serialized]
        );
        await client.query('COMMIT');
        return updateRes.rows[0] || null;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

module.exports = {
  createProfileRepository,
};
