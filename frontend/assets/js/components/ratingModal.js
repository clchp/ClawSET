/**
 * Modal reutilizable "Calificar Outfit" (Etapa 9).
 * Accesible desde Estilista, Mis Outfits y Detalle de Outfit.
 *
 * Reglas implementadas:
 * - Estrellas de 1 a 5 (obligatorio) y Me gusta / No me gusta (booleano independiente).
 * - Motivos cargados desde `GET /api/v1/rating-reasons`.
 * - Selector de elemento del outfit (`outfitElementId`) habilitado exclusivamente para `dislike_item`.
 * - Comentario opcional de hasta 500 caracteres.
 * - Carga automática de valoración previa para permitir edición idempotente (`PUT /api/v1/outfits/:id/ratings`).
 */

import { getOutfitRoleLabel } from '../config.js';
import { getElementDisplayName } from './outfitElementView.js';
import {
  clear,
  clearFormAlert,
  el,
  icon,
  openModal,
  setButtonLoading,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import {
  getOutfitById,
  getOutfitRating,
  listRatingReasons,
  saveOutfitRating,
} from '../services/outfits.service.js';

let cachedReasons = null;

async function ensureReasonsLoaded() {
  if (Array.isArray(cachedReasons) && cachedReasons.length > 0) {
    return cachedReasons;
  }
  cachedReasons = await listRatingReasons();
  return cachedReasons;
}

function ensureModalHost() {
  let backdrop = document.getElementById('clawset-rating-modal');
  if (backdrop) return backdrop;

  backdrop = el(
    'div',
    {
      id: 'clawset-rating-modal',
      className: 'modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'rating-modal-title',
      hidden: true,
    },
    [
      el('div', { className: 'modal-dialog stack-md', style: 'max-width: 560px;' }, [
        el('div', { className: 'modal-header', style: 'align-items: flex-start;' }, [
          el('div', { className: 'stack-sm', style: 'gap: 0.15rem; min-width: 0; flex: 1;' }, [
            el('span', { className: 'eyebrow', text: 'Retroalimentación del outfit' }),
            el('h2', { id: 'rating-modal-title', text: 'Calificar outfit' }),
          ]),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              style: 'flex-shrink: 0;',
              'aria-label': 'Cerrar modal',
              'data-modal-close': true,
            },
            [icon('close')]
          ),
        ]),
        el('p', { id: 'rating-modal-subtitle', className: 'text-sm text-muted', style: 'margin: 0;' }),
        el('div', { id: 'rating-modal-alert', className: 'alert alert-error', role: 'alert', hidden: true }),
        el('div', { id: 'rating-modal-body', className: 'stack-md' }),
      ]),
    ]
  );

  document.body.appendChild(backdrop);
  return backdrop;
}

/**
 * Abre el modal de calificación para un outfit concreto.
 * @param {object} params
 * @param {object} params.outfit - Objeto outfit (puede incluir `elements` y `currentRating`, o se cargarán).
 * @param {function} [params.onSaved] - Callback invocado con la valoración guardada.
 */
export async function openRatingModal({ outfit, onSaved } = {}) {
  if (!outfit || !outfit.id) return;

  const backdrop = ensureModalHost();
  const titleEl = backdrop.querySelector('#rating-modal-title');
  const subtitleEl = backdrop.querySelector('#rating-modal-subtitle');
  const alertEl = backdrop.querySelector('#rating-modal-alert');
  const bodyEl = backdrop.querySelector('#rating-modal-body');

  clearFormAlert(alertEl);
  clear(bodyEl);

  titleEl.textContent = `Calificar: ${outfit.name || 'Outfit'}`;
  subtitleEl.textContent = `Versión ${outfit.versionNumber ?? 1} · Tu valoración ajusta gradualmente tus preferencias inferidas sin modificar tus preferencias declaradas.`;

  bodyEl.appendChild(
    el('p', { className: 'text-sm text-muted', text: 'Cargando opciones de calificación...' })
  );

  const closeCurrentModal = openModal(backdrop);

  try {
    const [reasonsCatalog, fullOutfit, existingRating] = await Promise.all([
      ensureReasonsLoaded(),
      Array.isArray(outfit.elements) && outfit.elements.length > 0
        ? Promise.resolve(outfit)
        : getOutfitById(outfit.id),
      outfit.currentRating !== undefined
        ? Promise.resolve(outfit.currentRating)
        : getOutfitRating(outfit.id),
    ]);

    const elements = Array.isArray(fullOutfit?.elements) ? fullOutfit.elements : [];
    const dislikeItemReason = reasonsCatalog.find((r) => r.code === 'dislike_item') || null;

    const state = {
      score: existingRating ? Number(existingRating.score) : 4,
      liked: existingRating ? Boolean(existingRating.liked) : true,
      selectedGeneralReasonIds: new Set(),
      dislikeItemSelected: false,
      dislikedElementIds: new Set(),
      comment: existingRating?.comment || '',
    };

    if (existingRating && Array.isArray(existingRating.reasons)) {
      for (const r of existingRating.reasons) {
        if (dislikeItemReason && String(r.reasonId) === String(dislikeItemReason.id)) {
          state.dislikeItemSelected = true;
          if (r.outfitElementId) {
            state.dislikedElementIds.add(String(r.outfitElementId));
          }
        } else {
          state.selectedGeneralReasonIds.add(String(r.reasonId));
        }
      }
    }

    clear(bodyEl);

    // 1. Estrellas 1..5
    const starsContainer = el('div', { className: 'row-wrap', style: 'gap: 0.45rem;' });
    const scoreHint = el('span', { className: 'text-xs text-muted font-mono' });

    function renderStars() {
      clear(starsContainer);
      scoreHint.textContent = `${state.score} / 5`;
      for (let s = 1; s <= 5; s += 1) {
        const active = s <= state.score;
        starsContainer.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `btn btn-sm ${active ? 'btn-primary' : 'btn-outline'}`,
              'aria-label': `${s} de 5 estrellas`,
              'aria-pressed': String(s === state.score),
              onClick: () => {
                state.score = s;
                renderStars();
              },
            },
            [icon('star', { filled: active }), el('span', { text: String(s) })]
          )
        );
      }
    }
    renderStars();

    // 2. Me gusta / No me gusta (independiente de score)
    const likedContainer = el('div', { className: 'row-wrap', style: 'gap: 0.5rem;' });

    function renderLikedToggle() {
      clear(likedContainer);
      likedContainer.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${state.liked ? ' is-selected' : ''}`,
            'aria-pressed': String(state.liked),
            onClick: () => {
              state.liked = true;
              renderLikedToggle();
            },
          },
          [icon('thumb_up', { filled: state.liked }), el('span', { text: 'Me gusta' })]
        )
      );
      likedContainer.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${!state.liked ? ' is-selected' : ''}`,
            'aria-pressed': String(!state.liked),
            onClick: () => {
              state.liked = false;
              renderLikedToggle();
            },
          },
          [icon('thumb_down', { filled: !state.liked }), el('span', { text: 'No me gusta' })]
        )
      );
    }
    renderLikedToggle();

    // 3. Motivos generales y específico `dislike_item`
    const reasonsContainer = el('div', { className: 'chip-group' });
    const elementPickerSection = el('div', {
      className: 'card-tonal stack-sm',
      style: 'padding: var(--space-3);',
      hidden: true,
    });
    const elementChipsBox = el('div', { className: 'chip-group' });

    elementPickerSection.appendChild(
      el('span', {
        className: 'text-xs eyebrow',
        text: '¿Qué prenda específica no te convenció? (Opcional, evita penalizar el resto)',
      })
    );
    elementPickerSection.appendChild(elementChipsBox);

    function renderElementPicker() {
      elementPickerSection.hidden = !state.dislikeItemSelected || elements.length === 0;
      clear(elementChipsBox);
      for (const elem of elements) {
        const elemId = String(elem.id);
        const isPicked = state.dislikedElementIds.has(elemId);
        const displayName = getElementDisplayName(elem, { includeExternalTag: true });
        const roleLabel = getOutfitRoleLabel(elem.role);
        const label = roleLabel ? `${displayName} · ${roleLabel}` : displayName;

        elementChipsBox.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `chip chip-selectable text-xs${isPicked ? ' is-selected' : ''}`,
              'aria-pressed': String(isPicked),
              onClick: () => {
                if (isPicked) {
                  state.dislikedElementIds.delete(elemId);
                } else {
                  state.dislikedElementIds.add(elemId);
                }
                renderElementPicker();
              },
            },
            [el('span', { text: label })]
          )
        );
      }
    }

    function renderReasons() {
      clear(reasonsContainer);
      for (const reason of reasonsCatalog) {
        const isDislikeItem = dislikeItemReason && String(reason.id) === String(dislikeItemReason.id);
        const isSelected = isDislikeItem
          ? state.dislikeItemSelected
          : state.selectedGeneralReasonIds.has(String(reason.id));

        reasonsContainer.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `chip chip-selectable text-xs${isSelected ? ' is-selected' : ''}`,
              'aria-pressed': String(isSelected),
              onClick: () => {
                if (isDislikeItem) {
                  state.dislikeItemSelected = !state.dislikeItemSelected;
                  if (!state.dislikeItemSelected) {
                    state.dislikedElementIds.clear();
                  }
                } else if (isSelected) {
                  state.selectedGeneralReasonIds.delete(String(reason.id));
                } else {
                  state.selectedGeneralReasonIds.add(String(reason.id));
                }
                renderReasons();
                renderElementPicker();
                if (isDislikeItem && state.dislikeItemSelected && !elementPickerSection.hidden) {
                  elementPickerSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
              },
            },
            [el('span', { text: reason.name })]
          )
        );
      }
    }

    renderReasons();
    renderElementPicker();

    // 4. Comentario opcional (máx 500 caracteres)
    const commentCounter = el('span', {
      className: 'text-xs text-subtle font-mono',
      text: `${state.comment.length} / 500`,
    });
    const commentInput = el('textarea', {
      className: 'field-textarea',
      rows: '3',
      maxlength: '500',
      placeholder: 'Escribe una nota breve sobre esta combinación (opcional)...',
    });
    commentInput.value = state.comment;
    commentInput.addEventListener('input', () => {
      state.comment = commentInput.value;
      commentCounter.textContent = `${state.comment.length} / 500`;
    });

    const saveBtn = el(
      'button',
      { type: 'submit', className: 'btn btn-primary' },
      [icon('check'), el('span', { text: existingRating ? 'Actualizar calificación' : 'Guardar calificación' })]
    );

    const form = el('form', { className: 'stack-md' }, [
      el('div', { className: 'stack-sm', style: 'gap: 0.35rem;' }, [
        el('div', { className: 'row-between' }, [
          el('label', { className: 'field-label', text: 'Puntuación general *' }),
          scoreHint,
        ]),
        starsContainer,
      ]),
      el('div', { className: 'stack-sm', style: 'gap: 0.35rem;' }, [
        el('label', { className: 'field-label', text: '¿Te gustó esta propuesta? *' }),
        likedContainer,
      ]),
      el('div', { className: 'stack-sm', style: 'gap: 0.35rem;' }, [
        el('label', { className: 'field-label', text: 'Motivos (opcional)' }),
        reasonsContainer,
        elementPickerSection,
      ]),
      el('div', { className: 'stack-sm', style: 'gap: 0.35rem;' }, [
        el('div', { className: 'row-between' }, [
          el('label', { className: 'field-label', text: 'Comentario (opcional)' }),
          commentCounter,
        ]),
        commentInput,
      ]),
      el('div', { className: 'row-between', style: 'padding-top: 0.25rem;' }, [
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost',
            onClick: () => {
              if (typeof closeCurrentModal === 'function') closeCurrentModal();
            },
          },
          [el('span', { text: 'Cancelar' })]
        ),
        saveBtn,
      ]),
    ]);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearFormAlert(alertEl);

      const trimmedComment = commentInput.value.trim();
      if (trimmedComment.length > 500) {
        showFormAlert(alertEl, 'El comentario no puede superar los 500 caracteres.', 'error');
        return;
      }

      const reasonsPayload = [];
      for (const rId of state.selectedGeneralReasonIds) {
        reasonsPayload.push({ reasonId: rId });
      }
      if (state.dislikeItemSelected && dislikeItemReason) {
        if (state.dislikedElementIds.size > 0) {
          for (const elemId of state.dislikedElementIds) {
            reasonsPayload.push({
              reasonId: String(dislikeItemReason.id),
              outfitElementId: elemId,
            });
          }
        } else {
          reasonsPayload.push({ reasonId: String(dislikeItemReason.id) });
        }
      }

      setButtonLoading(saveBtn, true, 'Guardando...');
      try {
        const saved = await saveOutfitRating(outfit.id, {
          score: state.score,
          liked: state.liked,
          comment: trimmedComment.length > 0 ? trimmedComment : null,
          reasons: reasonsPayload,
        });
        if (typeof closeCurrentModal === 'function') closeCurrentModal();
        showToast('Calificación guardada correctamente.', { type: 'success' });
        if (typeof onSaved === 'function') {
          await onSaved(saved);
        }
      } catch (err) {
        showFormAlert(
          alertEl,
          err?.message || 'No se pudo guardar la calificación en este momento.',
          'error'
        );
      } finally {
        setButtonLoading(saveBtn, false);
      }
    });

    bodyEl.appendChild(form);
  } catch (err) {
    clear(bodyEl);
    showFormAlert(
      alertEl,
      err?.message || 'No se pudieron cargar los datos de calificación del outfit.',
      'error'
    );
  }
}
