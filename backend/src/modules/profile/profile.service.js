'use strict';

const AppError = require('../../shared/errors/AppError');
const {
  QUESTION_RULES_BY_CODE,
  MAX_SECONDARY_STYLES,
  MAX_PREFERRED_FITS,
  MAX_FREE_TEXT_LENGTH,
} = require('./profile.catalogs');
const {
  toProfileDto,
  toQuestionnaireDto,
  toSubmissionDto,
  deriveProfileFromQuestionnaire,
} = require('./profile.mapper');

function validatePreferenceConsistency({ mainStyle, secondaryStyles, declaredPreferences }) {
  const details = [];
  const sec = Array.isArray(secondaryStyles) ? secondaryStyles : [];
  const prefs = declaredPreferences && typeof declaredPreferences === 'object' ? declaredPreferences : {};

  if (sec.length > MAX_SECONDARY_STYLES) {
    details.push({
      field: 'secondaryStyles',
      message: `No puedes seleccionar más de ${MAX_SECONDARY_STYLES} estilos secundarios.`,
    });
  }

  if (new Set(sec).size !== sec.length) {
    details.push({
      field: 'secondaryStyles',
      message: 'No se permiten estilos secundarios duplicados.',
    });
  }

  if (mainStyle && sec.includes(mainStyle)) {
    details.push({
      field: 'secondaryStyles',
      message: 'El estilo principal no puede seleccionarse también como estilo secundario.',
    });
  }

  const avoidedStyles = Array.isArray(prefs.avoidedStyles) ? prefs.avoidedStyles : [];
  if (mainStyle && avoidedStyles.includes(mainStyle)) {
    details.push({
      field: 'declaredPreferences.avoidedStyles',
      message: 'El estilo principal no puede figurar al mismo tiempo en los estilos evitados.',
    });
  }

  const overlappingStyles = sec.filter((s) => avoidedStyles.includes(s));
  if (overlappingStyles.length > 0) {
    details.push({
      field: 'declaredPreferences.avoidedStyles',
      message: 'Un estilo secundario no puede figurar simultáneamente en los estilos evitados.',
    });
  }

  const preferredColors = Array.isArray(prefs.preferredColors) ? prefs.preferredColors : [];
  const avoidedColors = Array.isArray(prefs.avoidedColors) ? prefs.avoidedColors : [];
  const overlappingColors = preferredColors.filter((c) => avoidedColors.includes(c));
  if (overlappingColors.length > 0) {
    details.push({
      field: 'declaredPreferences.avoidedColors',
      message: 'Un color no puede estar simultáneamente en colores favoritos y colores evitados.',
    });
  }

  const preferredFits = Array.isArray(prefs.preferredFits) ? prefs.preferredFits : [];
  if (preferredFits.length > MAX_PREFERRED_FITS) {
    details.push({
      field: 'declaredPreferences.preferredFits',
      message: `No puedes seleccionar más de ${MAX_PREFERRED_FITS} preferencias de ajuste y corte.`,
    });
  }

  if (details.length > 0) {
    throw AppError.validationError(details);
  }
}

function parseIncludeHistoryQuery(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return false;
  }
  if (raw === 'true' || raw === true) {
    return true;
  }
  if (raw === 'false' || raw === false) {
    return false;
  }
  throw AppError.validationError([
    {
      field: 'includeHistory',
      message: 'El parámetro includeHistory debe ser "true" o "false".',
    },
  ]);
}

function createProfileService(profileRepository) {
  return {
    async getProfile(userId) {
      const row = await profileRepository.findProfileByUserId(userId);
      if (!row) {
        throw AppError.notFound('No se encontró el perfil de estilo del usuario.');
      }
      return toProfileDto(row);
    },

    async updateProfile(userId, payload) {
      const updatedRow = await profileRepository.updateManualProfileTransaction(userId, (currentRow) => {
        if (!currentRow) {
          throw AppError.notFound('No se encontró el perfil de estilo del usuario.');
        }

        const nextMainStyle =
          payload.mainStyle !== undefined ? payload.mainStyle : currentRow.estilo_principal ?? null;

        const nextSecondaryStyles =
          payload.secondaryStyles !== undefined
            ? payload.secondaryStyles
            : Array.isArray(currentRow.estilos_secundarios)
              ? currentRow.estilos_secundarios
              : [];

        const existingDeclared =
          currentRow.preferencias_declaradas && typeof currentRow.preferencias_declaradas === 'object'
            ? currentRow.preferencias_declaradas
            : {};

        const nextDeclaredPreferences =
          payload.declaredPreferences !== undefined
            ? {
                ...existingDeclared,
                ...payload.declaredPreferences,
              }
            : { ...existingDeclared };

        validatePreferenceConsistency({
          mainStyle: nextMainStyle,
          secondaryStyles: nextSecondaryStyles,
          declaredPreferences: nextDeclaredPreferences,
        });

        return {
          mainStyle: nextMainStyle,
          secondaryStyles: nextSecondaryStyles,
          declaredPreferences: nextDeclaredPreferences,
        };
      });

      return toProfileDto(updatedRow);
    },

    async skipOnboarding(userId) {
      const result = await profileRepository.skipOnboarding(userId);
      if (!result) {
        throw AppError.notFound('No se encontró el perfil de estilo del usuario.');
      }

      const questionnaireStatus = result.cuestionario_estado;
      return {
        onboardingCompleted: questionnaireStatus === 'completed',
        questionnaireStatus,
      };
    },

    async getQuestionnaire() {
      const { activeVersion, questions, options } = await profileRepository.findActiveQuestionnaire();
      if (activeVersion === null || questions.length === 0) {
        throw AppError.notFound('No hay un cuestionario de estilo activo disponible.');
      }
      return toQuestionnaireDto(activeVersion, questions, options);
    },

    async getQuestionnaireResponses(userId, { includeHistory: rawIncludeHistory } = {}) {
      const includeHistory = parseIncludeHistoryQuery(rawIncludeHistory);
      const { submissions, responsesBySubmissionId } =
        await profileRepository.findSubmissionsWithResponses(userId, includeHistory);

      if (submissions.length === 0) {
        return {
          currentSubmission: null,
          history: [],
        };
      }

      let currentSubmission = null;
      const history = [];

      for (const sub of submissions) {
        const subRows = responsesBySubmissionId.get(String(sub.id)) || [];
        const dto = toSubmissionDto(sub, subRows);
        if (sub.es_vigente) {
          currentSubmission = dto;
        } else if (includeHistory) {
          history.push(dto);
        }
      }

      return {
        currentSubmission,
        history,
      };
    },

    async submitQuestionnaire(userId, payload) {
      const result = await profileRepository.submitQuestionnaireTransaction(
        userId,
        ({ profileRow, activeVersion, questions, options }) => {
          if (!profileRow) {
            throw AppError.notFound('No se encontró el perfil de estilo del usuario.');
          }

          if (activeVersion === null || questions.length === 0) {
            throw AppError.notFound('No hay un cuestionario de estilo activo disponible.');
          }

          if (payload.version !== activeVersion) {
            throw AppError.validationError([
              {
                field: 'version',
                message: `La versión del cuestionario debe corresponder a la versión vigente (${activeVersion}).`,
              },
            ]);
          }

          const questionsById = new Map();
          for (const q of questions) {
            questionsById.set(String(q.id), q);
          }

          const optionsByQuestionId = new Map();
          for (const opt of options) {
            const qId = String(opt.pregunta_id);
            if (!optionsByQuestionId.has(qId)) {
              optionsByQuestionId.set(qId, new Map());
            }
            optionsByQuestionId.get(qId).set(String(opt.id), opt);
          }

          const details = [];
          const answersByCode = new Map();
          const responseRows = [];

          for (let i = 0; i < payload.responses.length; i += 1) {
            const item = payload.responses[i];
            const question = questionsById.get(item.questionId);

            if (!question) {
              details.push({
                field: `responses.${i}.questionId`,
                message: 'La pregunta no existe, está inactiva o no pertenece a la versión vigente.',
              });
              continue;
            }

            const questionSnapshot = {
              code: question.codigo,
              statement: question.enunciado,
              type: question.tipo_respuesta,
              order: Number(question.orden),
            };
            const rules = QUESTION_RULES_BY_CODE[question.codigo] || {};
            const validOptionsMap = optionsByQuestionId.get(String(question.id)) || new Map();

            if (question.tipo_respuesta === 'single_choice' || question.tipo_respuesta === 'multiple_choice') {
              if (item.text !== undefined && item.text !== null) {
                details.push({
                  field: `responses.${i}.text`,
                  message: 'Las preguntas de selección no admiten respuesta de texto libre.',
                });
                continue;
              }

              if (!Array.isArray(item.optionIds) || item.optionIds.length === 0) {
                details.push({
                  field: `responses.${i}.optionIds`,
                  message: 'Debes seleccionar al menos una opción válida.',
                });
                continue;
              }

              if (question.tipo_respuesta === 'single_choice' && item.optionIds.length !== 1) {
                details.push({
                  field: `responses.${i}.optionIds`,
                  message: 'Esta pregunta solo admite exactamente una opción.',
                });
                continue;
              }

              if (
                rules.maxSelections !== undefined &&
                rules.maxSelections !== null &&
                item.optionIds.length > rules.maxSelections
              ) {
                details.push({
                  field: `responses.${i}.optionIds`,
                  message: `Esta pregunta permite un máximo de ${rules.maxSelections} opciones.`,
                });
                continue;
              }

              const selectedValues = [];
              let invalidOptionFound = false;

              for (const optId of item.optionIds) {
                const option = validOptionsMap.get(optId);
                if (!option) {
                  details.push({
                    field: `responses.${i}.optionIds`,
                    message: `La opción ${optId} no existe o no pertenece a la pregunta indicada.`,
                  });
                  invalidOptionFound = true;
                  continue;
                }

                selectedValues.push(option.valor);
                responseRows.push({
                  questionId: question.id,
                  optionId: option.id,
                  text: null,
                  questionSnapshot,
                  optionSnapshot: {
                    value: option.valor,
                    label: option.texto,
                  },
                });
              }

              if (!invalidOptionFound) {
                answersByCode.set(question.codigo, { values: selectedValues, text: null });
              }
            } else if (question.tipo_respuesta === 'free_text') {
              if (item.optionIds !== undefined && item.optionIds.length > 0) {
                details.push({
                  field: `responses.${i}.optionIds`,
                  message: 'Las preguntas de texto libre no admiten optionIds.',
                });
                continue;
              }

              if (typeof item.text !== 'string') {
                details.push({
                  field: `responses.${i}.text`,
                  message: 'Debes proporcionar una respuesta de texto válida.',
                });
                continue;
              }

              const normalizedText = item.text.trim();
              if (normalizedText.length === 0) {
                details.push({
                  field: `responses.${i}.text`,
                  message: 'La respuesta de texto no puede estar vacía.',
                });
                continue;
              }

              const maxLen = rules.maxLength || MAX_FREE_TEXT_LENGTH;
              if (normalizedText.length > maxLen) {
                details.push({
                  field: `responses.${i}.text`,
                  message: `La respuesta de texto no puede superar los ${maxLen} caracteres.`,
                });
                continue;
              }

              answersByCode.set(question.codigo, { values: [], text: normalizedText });
              responseRows.push({
                questionId: question.id,
                optionId: null,
                text: normalizedText,
                questionSnapshot,
                optionSnapshot: null,
              });
            }
          }

          // Validar obligatoriedad del estilo principal (y de cualquier pregunta marcada como required)
          for (const q of questions) {
            const rules = QUESTION_RULES_BY_CODE[q.codigo] || {};
            if (rules.required && !answersByCode.has(q.codigo)) {
              details.push({
                field: 'responses',
                message: `La pregunta obligatoria "${q.enunciado}" debe ser respondida.`,
              });
            }
          }

          if (details.length > 0) {
            throw AppError.validationError(details);
          }

          const derivedProfile = deriveProfileFromQuestionnaire(
            answersByCode,
            profileRow.preferencias_declaradas
          );

          // Validar coherencia cruzada entre respuestas (mainStyle vs secondaryStyles/avoidedStyles, colores)
          validatePreferenceConsistency(derivedProfile);

          return {
            version: activeVersion,
            responseRows,
            derivedProfile,
          };
        }
      );

      return {
        submissionId: result.submissionId,
        saved: true,
        profileUpdated: true,
        onboardingCompleted: true,
        questionnaireStatus: 'completed',
      };
    },

    /**
     * Interfaces internas reservadas para módulos futuros (M4 Estilista en Etapa 7 y M6/M5 en Etapa 9).
     * Nunca se exponen mediante endpoints públicos de M2.
     */
    async getInternalProfileByUserId(userId) {
      return this.getProfile(userId);
    },

    async updateInferredPreferencesInternal(userId, inferredPreferences, options = {}) {
      return profileRepository.updateInferredPreferencesInternal(
        userId,
        inferredPreferences,
        options
      );
    },
  };
}

module.exports = {
  createProfileService,
  validatePreferenceConsistency,
  parseIncludeHistoryQuery,
};
