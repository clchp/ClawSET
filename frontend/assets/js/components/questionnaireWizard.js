/**
 * Componente reutilizable de Cuestionario de Estilo (v1 — 11 preguntas dinámicas desde API).
 * Usado tanto en Onboarding como en Mi Perfil (Cuestionario).
 */

import { COLOR_HEX } from '../config.js';
import { clear, createColorDot, el } from '../core/ui.js';

const COLOR_QUESTION_CODES = new Set(['preferred_colors', 'avoided_colors']);

/**
 * Crea un controlador de estado para las respuestas del cuestionario.
 * @param {object} questionnaireDto Objeto devuelto por GET /api/v1/questionnaire
 */
export function createQuestionnaireState(questionnaireDto) {
  const questions = [...(questionnaireDto?.questions || [])].sort(
    (a, b) => Number(a.order) - Number(b.order)
  );
  // Map<questionId, { optionIds: string[], text: string }>
  const answers = new Map();
  for (const q of questions) {
    answers.set(String(q.id), { optionIds: [], text: '' });
  }

  function getQuestionByCode(code) {
    return questions.find((q) => q.code === code) || null;
  }

  function getSelectedValuesForCode(code) {
    const q = getQuestionByCode(code);
    if (!q) return [];
    const ans = answers.get(String(q.id));
    if (!ans || !ans.optionIds.length) return [];
    const optMap = new Map(q.options.map((o) => [String(o.id), o.value]));
    return ans.optionIds.map((id) => optMap.get(String(id))).filter(Boolean);
  }

  function validateQuestion(question) {
    const ans = answers.get(String(question.id)) || { optionIds: [], text: '' };

    if (question.required) {
      if (question.type === 'free_text') {
        if (!ans.text.trim()) {
          return 'Esta pregunta es obligatoria para completar tu perfil de estilo.';
        }
      } else if (ans.optionIds.length === 0) {
        return 'Debes seleccionar una opción para continuar.';
      }
    }

    if (question.type === 'multiple_choice' && question.maxSelections) {
      if (ans.optionIds.length > question.maxSelections) {
        return `Puedes seleccionar un máximo de ${question.maxSelections} opciones.`;
      }
    }

    if (question.type === 'free_text' && question.maxLength) {
      if (ans.text.trim().length > question.maxLength) {
        return `El texto no puede superar los ${question.maxLength} caracteres.`;
      }
    }

    // Reglas cruzadas oficiales de M2
    const mainStyles = getSelectedValuesForCode('main_style');
    const secondaryStyles = getSelectedValuesForCode('secondary_styles');
    const avoidedStyles = getSelectedValuesForCode('avoided_styles');
    const preferredColors = getSelectedValuesForCode('preferred_colors');
    const avoidedColors = getSelectedValuesForCode('avoided_colors');

    if (question.code === 'secondary_styles' && mainStyles.length) {
      if (secondaryStyles.includes(mainStyles[0])) {
        return 'Tu estilo principal no puede seleccionarse también como estilo secundario.';
      }
    }

    if (question.code === 'avoided_styles') {
      if (mainStyles.length && avoidedStyles.includes(mainStyles[0])) {
        return 'Tu estilo principal no puede figurar entre los estilos evitados.';
      }
      if (secondaryStyles.some((s) => avoidedStyles.includes(s))) {
        return 'Un estilo secundario no puede figurar al mismo tiempo en estilos evitados.';
      }
    }

    if (question.code === 'avoided_colors') {
      if (preferredColors.some((c) => avoidedColors.includes(c))) {
        return 'Un color no puede estar simultáneamente en favoritos y evitados.';
      }
    }

    return null;
  }

  function validateAll() {
    for (let i = 0; i < questions.length; i += 1) {
      const error = validateQuestion(questions[i]);
      if (error) {
        return { index: i, message: error };
      }
    }
    return null;
  }

  /**
   * Construye el payload exacto para PUT /api/v1/questionnaire/responses.
   * Omite preguntas opcionales sin respuesta para respetar las reglas estrictas de Zod.
   */
  function buildSubmissionPayload() {
    const responses = [];

    for (const q of questions) {
      const ans = answers.get(String(q.id));
      if (!ans) continue;

      if (q.type === 'free_text') {
        const trimmed = ans.text.trim();
        if (trimmed.length > 0) {
          responses.push({
            questionId: String(q.id),
            text: trimmed,
          });
        }
      } else if (ans.optionIds.length > 0) {
        responses.push({
          questionId: String(q.id),
          optionIds: [...ans.optionIds],
        });
      }
    }

    return {
      version: Number(questionnaireDto.version),
      responses,
    };
  }

  function renderQuestion(container, question, { onChange } = {}) {
    clear(container);
    const qId = String(question.id);
    const ans = answers.get(qId) || { optionIds: [], text: '' };

    const metaBadges = [];
    metaBadges.push(
      el('span', {
        className: `badge ${question.required ? 'badge-primary' : 'badge-neutral'}`,
        text: question.required ? 'Obligatoria' : 'Opcional',
      })
    );
    if (question.type === 'single_choice') {
      metaBadges.push(el('span', { className: 'badge badge-neutral', text: 'Elige una opción' }));
    } else if (question.type === 'multiple_choice') {
      metaBadges.push(
        el('span', {
          className: 'badge badge-neutral',
          text: question.maxSelections
            ? `Hasta ${question.maxSelections} opciones`
            : 'Selección múltiple',
        })
      );
    } else if (question.type === 'free_text') {
      metaBadges.push(
        el('span', {
          className: 'badge badge-neutral',
          text: `Texto libre (máx. ${question.maxLength || 300} caracteres)`,
        })
      );
    }

    const header = el('div', { className: 'stack-sm' }, [
      el('div', { className: 'row-wrap' }, metaBadges),
      el('h2', { style: 'font-size: 1.55rem;', text: question.statement }),
    ]);

    container.appendChild(header);

    // Calcular conflictos dinámicos para guiar al usuario visualmente
    const mainStyles = getSelectedValuesForCode('main_style');
    const secondaryStyles = getSelectedValuesForCode('secondary_styles');
    const preferredColors = getSelectedValuesForCode('preferred_colors');

    if (question.type === 'free_text') {
      const maxLen = question.maxLength || 300;
      const counter = el('span', {
        className: 'font-mono text-xs text-subtle',
        text: `${ans.text.length} / ${maxLen}`,
      });

      const textarea = el('textarea', {
        className: 'field-textarea',
        maxlength: maxLen,
        rows: 4,
        placeholder: 'Escribe aquí tu respuesta (opcional)...',
        'aria-label': question.statement,
      });
      textarea.value = ans.text;
      textarea.addEventListener('input', () => {
        ans.text = textarea.value;
        counter.textContent = `${ans.text.length} / ${maxLen}`;
        if (onChange) onChange();
      });

      container.appendChild(
        el('div', { className: 'field' }, [
          el('div', { className: 'field-label' }, [
            el('span', { text: 'Tu respuesta' }),
            counter,
          ]),
          textarea,
        ])
      );
      return;
    }

    const isColorQuestion = COLOR_QUESTION_CODES.has(question.code);
    const chipList = el('div', {
      className: 'chip-group',
      role: question.type === 'single_choice' ? 'radiogroup' : 'group',
      'aria-label': question.statement,
    });

    for (const option of question.options || []) {
      const optId = String(option.id);
      const isSelected = ans.optionIds.includes(optId);

      // Bloquear opciones que generarían conflicto directo con respuestas anteriores
      let disabledReason = null;
      if (question.code === 'secondary_styles' && mainStyles.includes(option.value)) {
        disabledReason = 'Ya seleccionado como estilo principal';
      } else if (
        question.code === 'avoided_styles' &&
        (mainStyles.includes(option.value) || secondaryStyles.includes(option.value))
      ) {
        disabledReason = 'Ya forma parte de tus estilos seleccionados';
      } else if (question.code === 'avoided_colors' && preferredColors.includes(option.value)) {
        disabledReason = 'Ya seleccionado en tus colores favoritos';
      }

      const maxReached =
        !isSelected &&
        question.type === 'multiple_choice' &&
        question.maxSelections &&
        ans.optionIds.length >= question.maxSelections;

      const isDisabled = Boolean(disabledReason || maxReached);

      const children = [];
      if (isColorQuestion && COLOR_HEX[option.value]) {
        children.push(createColorDot(option.value));
      }
      children.push(el('span', { text: option.label }));

      const btn = el(
        'button',
        {
          type: 'button',
          className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
          disabled: isDisabled,
          title: disabledReason || (maxReached ? `Máximo ${question.maxSelections} opciones` : null),
          'aria-pressed': String(isSelected),
          onClick: () => {
            if (question.type === 'single_choice') {
              if (isSelected && !question.required) {
                ans.optionIds = [];
              } else {
                ans.optionIds = [optId];
              }
            } else {
              if (isSelected) {
                ans.optionIds = ans.optionIds.filter((id) => id !== optId);
              } else {
                if (question.maxSelections && ans.optionIds.length >= question.maxSelections) {
                  return;
                }
                ans.optionIds = [...ans.optionIds, optId];
              }
            }

            // Limpiar conflictos aguas abajo si cambió main_style, secondary_styles o preferred_colors
            pruneDownstreamConflicts();
            renderQuestion(container, question, { onChange });
            if (onChange) onChange();
          },
        },
        children
      );

      chipList.appendChild(btn);
    }

    container.appendChild(chipList);

    if (question.type === 'multiple_choice' && question.maxSelections) {
      container.appendChild(
        el('p', {
          className: 'text-xs text-muted font-mono',
          text: `Seleccionadas: ${ans.optionIds.length} / ${question.maxSelections}`,
        })
      );
    }
  }

  function pruneDownstreamConflicts() {
    const mainStyles = getSelectedValuesForCode('main_style');
    const secQ = getQuestionByCode('secondary_styles');
    if (secQ && mainStyles.length) {
      const secAns = answers.get(String(secQ.id));
      const mainVal = mainStyles[0];
      secAns.optionIds = secAns.optionIds.filter((optId) => {
        const opt = secQ.options.find((o) => String(o.id) === optId);
        return opt && opt.value !== mainVal;
      });
    }

    const secondaryStyles = getSelectedValuesForCode('secondary_styles');
    const avoidStylesQ = getQuestionByCode('avoided_styles');
    if (avoidStylesQ) {
      const avoidAns = answers.get(String(avoidStylesQ.id));
      const blocked = new Set([...mainStyles, ...secondaryStyles]);
      avoidAns.optionIds = avoidAns.optionIds.filter((optId) => {
        const opt = avoidStylesQ.options.find((o) => String(o.id) === optId);
        return opt && !blocked.has(opt.value);
      });
    }

    const preferredColors = getSelectedValuesForCode('preferred_colors');
    const avoidColorsQ = getQuestionByCode('avoided_colors');
    if (avoidColorsQ && preferredColors.length) {
      const avoidAns = answers.get(String(avoidColorsQ.id));
      const blocked = new Set(preferredColors);
      avoidAns.optionIds = avoidAns.optionIds.filter((optId) => {
        const opt = avoidColorsQ.options.find((o) => String(o.id) === optId);
        return opt && !blocked.has(opt.value);
      });
    }
  }

  return {
    questions,
    answers,
    validateQuestion,
    validateAll,
    buildSubmissionPayload,
    renderQuestion,
  };
}
