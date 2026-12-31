'use strict';

const {
  QUESTION_RULES_BY_CODE,
  createEmptyManagedDeclaredPreferences,
} = require('./profile.catalogs');

function toIsoUtc(value) {
  if (!value) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toProfileDto(row) {
  const questionnaireStatus = row.cuestionario_estado;
  return {
    userId: String(row.usuario_id),
    mainStyle: row.estilo_principal ?? null,
    secondaryStyles: Array.isArray(row.estilos_secundarios) ? row.estilos_secundarios : [],
    onboardingCompleted: questionnaireStatus === 'completed',
    questionnaireStatus,
    declaredPreferences:
      row.preferencias_declaradas && typeof row.preferencias_declaradas === 'object'
        ? row.preferencias_declaradas
        : {},
    inferredPreferences:
      row.preferencias_inferidas && typeof row.preferencias_inferidas === 'object'
        ? row.preferencias_inferidas
        : {},
    version: Number(row.version_perfil),
    updatedAt: toIsoUtc(row.fecha_actualizacion),
  };
}

function toQuestionnaireDto(version, questionRows, optionRows) {
  const optionsByQuestion = new Map();
  for (const opt of optionRows) {
    const qId = String(opt.pregunta_id);
    if (!optionsByQuestion.has(qId)) {
      optionsByQuestion.set(qId, []);
    }
    optionsByQuestion.get(qId).push({
      id: String(opt.id),
      value: opt.valor,
      label: opt.texto,
    });
  }

  return {
    version: Number(version),
    questions: questionRows.map((q) => {
      const qId = String(q.id);
      const rules = QUESTION_RULES_BY_CODE[q.codigo] || {};
      const item = {
        id: qId,
        code: q.codigo,
        statement: q.enunciado,
        type: q.tipo_respuesta,
        order: Number(q.orden),
        required: Boolean(rules.required),
        options: optionsByQuestion.get(qId) || [],
      };
      if (rules.maxSelections !== undefined && rules.maxSelections !== null) {
        item.maxSelections = rules.maxSelections;
      }
      if (rules.maxLength !== undefined && rules.maxLength !== null) {
        item.maxLength = rules.maxLength;
      }
      return item;
    }),
  };
}

function toSubmissionDto(submissionRow, responseRows) {
  const grouped = new Map();

  for (const row of responseRows) {
    const qId = String(row.pregunta_id);
    const qSnap = row.pregunta_snapshot || {};
    const questionOrder = Number(qSnap.order ?? row.pregunta_orden ?? 0);

    if (!grouped.has(qId)) {
      grouped.set(qId, {
        _order: questionOrder,
        questionId: qId,
        questionCode: qSnap.code ?? row.pregunta_codigo ?? null,
        questionStatement: qSnap.statement ?? row.pregunta_enunciado ?? null,
        questionType: qSnap.type ?? row.pregunta_tipo ?? null,
        optionIds: [],
        options: [],
        text: null,
      });
    }

    const entry = grouped.get(qId);

    if (row.opcion_id !== null && row.opcion_id !== undefined) {
      const oSnap = row.opcion_snapshot || {};
      const optId = String(row.opcion_id);
      entry.optionIds.push(optId);
      entry.options.push({
        id: optId,
        value: oSnap.value ?? row.opcion_valor ?? null,
        label: oSnap.label ?? row.opcion_texto ?? null,
      });
    }

    if (row.respuesta_texto !== null && row.respuesta_texto !== undefined) {
      entry.text = row.respuesta_texto;
    }
  }

  const responses = Array.from(grouped.values())
    .sort((a, b) => a._order - b._order || Number(a.questionId) - Number(b.questionId))
    .map(({ _order, ...clean }) => clean);

  return {
    submissionId: String(submissionRow.id),
    version: Number(submissionRow.version_cuestionario),
    isCurrent: Boolean(submissionRow.es_vigente),
    submittedAt: toIsoUtc(submissionRow.fecha_envio),
    responses,
  };
}

/**
 * Derivación determinista de `mainStyle`, `secondaryStyles` y `declaredPreferences`
 * a partir de las respuestas validadas de un envío del cuestionario v1.
 *
 * - Sustituye TODAS las claves administradas por M2 (dejando [] en listas sin selección
 *   y null en escalares sin respuesta, sin arrastrar preferencias antiguas de envíos previos).
 * - Conserva cualquier clave adicional de `declaredPreferences` ajena a las 9 administradas por M2.
 * - Nunca modifica `inferredPreferences`.
 */
function deriveProfileFromQuestionnaire(answersByCode, existingDeclaredPreferences = {}) {
  const preservedExtraKeys = {};
  const managedSet = new Set(Object.keys(createEmptyManagedDeclaredPreferences()));

  if (existingDeclaredPreferences && typeof existingDeclaredPreferences === 'object') {
    for (const [key, val] of Object.entries(existingDeclaredPreferences)) {
      if (!managedSet.has(key)) {
        preservedExtraKeys[key] = val;
      }
    }
  }

  const managed = createEmptyManagedDeclaredPreferences();

  const mainStyle = answersByCode.get('main_style')?.values?.[0] ?? null;
  const secondaryStyles = answersByCode.get('secondary_styles')?.values ?? [];

  managed.desiredFeelings = answersByCode.get('desired_feelings')?.values ?? [];
  managed.preferredColors = answersByCode.get('preferred_colors')?.values ?? [];
  managed.avoidedColors = answersByCode.get('avoided_colors')?.values ?? [];
  managed.avoidedStyles = answersByCode.get('avoided_styles')?.values ?? [];
  managed.comfortLevel = answersByCode.get('comfort_level')?.values?.[0] ?? null;
  managed.preferredFits = answersByCode.get('preferred_fits')?.values ?? [];
  managed.avoidedDetails = answersByCode.get('avoided_details')?.text ?? null;
  managed.frequentOccasions = answersByCode.get('frequent_occasions')?.values ?? [];
  managed.styleGoal = answersByCode.get('style_goal')?.text ?? null;

  return {
    mainStyle,
    secondaryStyles,
    declaredPreferences: {
      ...preservedExtraKeys,
      ...managed,
    },
  };
}

module.exports = {
  toIsoUtc,
  toProfileDto,
  toQuestionnaireDto,
  toSubmissionDto,
  deriveProfileFromQuestionnaire,
};
