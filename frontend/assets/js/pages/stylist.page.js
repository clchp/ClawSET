import {
  createElementMediaNode,
  createOriginBadges,
  describeExternalSuggestionsStatus,
  getElementDisplayModel,
  summarizeOutfitElements,
} from '../components/outfitElementView.js';
import { openRatingModal } from '../components/ratingModal.js';
import {
  COLOR_CATALOG,
  FREQUENT_OCCASIONS_CATALOG,
  ROUTES,
  STYLE_CATALOG,
  WEATHER_CONDITION_CATALOG,
  getColorLabel,
  getOccasionLabel,
  getOutfitRoleLabel,
  getStyleLabel,
  getStylistRequestStatusLabel,
  getWeatherConditionLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  applyApiValidationErrors,
  clear,
  clearFieldErrors,
  clearFormAlert,
  createColorDot,
  el,
  formatDateEs,
  icon,
  renderAppShell,
  setButtonLoading,
  setFieldError,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import { toggleOutfitFavorite } from '../services/outfits.service.js';
import { getProfile } from '../services/profile.service.js';
import {
  createStylistRequest,
  getStylistRequestById,
  listStylistRequests,
} from '../services/stylist.service.js';
import { listGarments } from '../services/wardrobe.service.js';

async function init() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  renderAppShell({ activeNav: 'stylist', user });

  const skippedBanner = document.getElementById('stylist-skipped-banner');
  const formAlert = document.getElementById('stylist-form-alert');
  const insufficientCard = document.getElementById('stylist-insufficient-card');
  const insufficientSummary = document.getElementById('insufficient-summary');
  const insufficientRolesList = document.getElementById('insufficient-roles-list');
  const externalUnavailableCard = document.getElementById('stylist-external-unavailable-card');
  const externalUnavailableSummary = document.getElementById('external-unavailable-summary');

  const form = document.getElementById('stylist-form');
  const occasionSelect = document.getElementById('stylist-occasion');
  const styleSelect = document.getElementById('stylist-style');
  const tempInput = document.getElementById('stylist-temperature');
  const conditionSelect = document.getElementById('stylist-condition');
  const notesInput = document.getElementById('stylist-notes');
  const notesCount = document.getElementById('stylist-notes-count');
  const includeExternalCheckbox = document.getElementById('stylist-include-external');
  const submitBtn = document.getElementById('stylist-submit-btn');

  const requestsListEl = document.getElementById('stylist-requests-list');
  const requestsTotalBadge = document.getElementById('requests-total-badge');

  const resultsSection = document.getElementById('stylist-results-section');
  const resultsTitle = document.getElementById('stylist-results-title');
  const resultsSubtitle = document.getElementById('stylist-results-subtitle');
  const resultsCount = document.getElementById('stylist-results-count');
  const externalNoticeEl = document.getElementById('stylist-external-notice');
  const resultsGrid = document.getElementById('stylist-results-grid');

  // Poblar selects desde catálogos oficiales
  for (const occ of FREQUENT_OCCASIONS_CATALOG) {
    occasionSelect.appendChild(el('option', { value: occ.value, text: occ.label }));
  }
  for (const style of STYLE_CATALOG) {
    styleSelect.appendChild(el('option', { value: style.value, text: style.label }));
  }
  for (const cond of WEATHER_CONDITION_CATALOG) {
    conditionSelect.appendChild(el('option', { value: cond.value, text: cond.label }));
  }

  let availableGarments = [];

  const state = {
    preferredColors: [],
    avoidColors: [],
    includedGarmentIds: [],
    excludedGarmentIds: [],
  };

  function renderColorChips() {
    const prefBox = document.getElementById('stylist-preferred-colors');
    const avoidBox = document.getElementById('stylist-avoid-colors');
    clear(prefBox);
    clear(avoidBox);

    for (const color of COLOR_CATALOG) {
      const isPref = state.preferredColors.includes(color.value);
      const isAvoid = state.avoidColors.includes(color.value);

      prefBox.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${isPref ? ' is-selected' : ''}`,
            'aria-pressed': String(isPref),
            onClick: () => {
              if (isPref) {
                state.preferredColors = state.preferredColors.filter((c) => c !== color.value);
              } else {
                state.preferredColors = [...state.preferredColors, color.value];
                state.avoidColors = state.avoidColors.filter((c) => c !== color.value);
              }
              renderColorChips();
            },
          },
          [createColorDot(color.value), el('span', { text: color.label })]
        )
      );

      avoidBox.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${isAvoid ? ' is-selected' : ''}`,
            disabled: isPref,
            'aria-pressed': String(isAvoid),
            onClick: () => {
              state.avoidColors = isAvoid
                ? state.avoidColors.filter((c) => c !== color.value)
                : [...state.avoidColors, color.value];
              renderColorChips();
            },
          },
          [createColorDot(color.value), el('span', { text: color.label })]
        )
      );
    }
  }

  function renderGarmentPickers() {
    const incBox = document.getElementById('stylist-included-garments');
    const excBox = document.getElementById('stylist-excluded-garments');
    document.getElementById('stylist-included-count').textContent = `${state.includedGarmentIds.length} seleccionadas`;
    document.getElementById('stylist-excluded-count').textContent = `${state.excludedGarmentIds.length} excluidas`;

    clear(incBox);
    clear(excBox);

    if (availableGarments.length === 0) {
      const emptyMsg = el('p', {
        className: 'text-sm text-subtle',
        text: 'Todavía no tienes prendas disponibles en tu armario.',
      });
      incBox.appendChild(emptyMsg.cloneNode(true));
      excBox.appendChild(emptyMsg);
      return;
    }

    for (const g of availableGarments) {
      const gId = String(g.id);
      const isInc = state.includedGarmentIds.includes(gId);
      const isExc = state.excludedGarmentIds.includes(gId);

      incBox.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable text-xs${isInc ? ' is-selected' : ''}`,
            disabled: isExc,
            'aria-pressed': String(isInc),
            onClick: () => {
              state.includedGarmentIds = isInc
                ? state.includedGarmentIds.filter((id) => id !== gId)
                : [...state.includedGarmentIds, gId];
              renderGarmentPickers();
            },
          },
          [createColorDot(g.mainColor), el('span', { text: g.name })]
        )
      );

      excBox.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable text-xs${isExc ? ' is-selected' : ''}`,
            disabled: isInc,
            'aria-pressed': String(isExc),
            onClick: () => {
              state.excludedGarmentIds = isExc
                ? state.excludedGarmentIds.filter((id) => id !== gId)
                : [...state.excludedGarmentIds, gId];
              renderGarmentPickers();
            },
          },
          [createColorDot(g.mainColor), el('span', { text: g.name })]
        )
      );
    }
  }

  function renderInsufficientWardrobe(err) {
    clear(insufficientRolesList);
    insufficientSummary.textContent =
      err?.message ||
      'Tu armario disponible no cuenta con las prendas mínimas necesarias para generar un outfit válido.';

    const details = Array.isArray(err?.details) ? err.details : [];
    if (details.length > 0) {
      for (const item of details) {
        insufficientRolesList.appendChild(
          el('li', { text: item.message || `Falta prenda para ${getOutfitRoleLabel(item.role)}` })
        );
      }
    } else {
      insufficientRolesList.appendChild(
        el('li', {
          text: 'Registra o habilita parte superior + parte inferior + calzado (o vestido/enterizo + calzado).',
        })
      );
    }

    insufficientCard.hidden = false;
  }

  function renderExternalProviderUnavailable(err) {
    externalUnavailableSummary.textContent =
      err?.message ||
      'No se pudo completar la generación porque faltan prendas propias para cubrir la estructura mínima del outfit y el proveedor externo no está disponible.';
    externalUnavailableCard.hidden = false;
  }

  function renderExternalSuggestionsBanner(externalSuggestions, outfits) {
    clear(externalNoticeEl);
    const descriptor = describeExternalSuggestionsStatus(externalSuggestions, outfits);
    if (!descriptor) {
      externalNoticeEl.hidden = true;
      return;
    }

    externalNoticeEl.className = `alert alert-${descriptor.tone} external-status-banner`;
    externalNoticeEl.appendChild(icon(descriptor.iconName));
    externalNoticeEl.appendChild(
      el('div', { className: 'external-status-banner-body' }, [
        el('div', { className: 'badge-group-responsive' }, [
          el('strong', { className: 'text-sm', text: descriptor.title }),
          descriptor.badgeText
            ? el('span', {
                className: `badge ${descriptor.isDemo ? 'badge-demo' : 'badge-external'}`,
                text: descriptor.badgeText,
              })
            : null,
        ]),
        el('span', { className: 'text-xs', text: descriptor.message }),
      ])
    );
    externalNoticeEl.hidden = false;
  }

  function createCompatibilityBadge(score) {
    if (typeof score === 'number' && Number.isFinite(score)) {
      const formatted = Number.isInteger(score) ? String(score) : score.toFixed(1);
      const badgeClass =
        score >= 70 ? 'badge-success' : score >= 45 ? 'badge-primary' : 'badge-warning';
      return el('span', {
        className: `badge ${badgeClass} font-mono`,
        text: `Compatibilidad ${formatted} / 100`,
      });
    }
    return el('span', {
      className: 'badge badge-neutral',
      text: 'Compatibilidad no disponible',
    });
  }

  function renderOutfitResultCard(outfit) {
    const elements = Array.isArray(outfit.elements) ? outfit.elements : [];
    const summary = summarizeOutfitElements(elements);

    const thumbs = el(
      'div',
      {
        style: 'display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 0.6rem;',
      },
      elements.map((elem) => {
        const model = getElementDisplayModel(elem);
        const originBadges = summary.hasExternal
          ? createOriginBadges(model, { compact: true, includeOwnBadge: true })
          : [];

        return el('div', { className: 'stack-sm', style: 'gap: 0.25rem; min-width: 0;' }, [
          createElementMediaNode(model, { variant: 'thumb' }),
          el('span', {
            className: 'text-xs',
            style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
            text: model.name,
            title: model.name,
          }),
          el('span', {
            className: 'text-xs text-subtle',
            text: model.roleLabel,
          }),
          originBadges.length > 0
            ? el('div', { className: 'badge-group-responsive' }, originBadges)
            : null,
        ]);
      })
    );

    const hasExplanation =
      typeof outfit.explanation === 'string' && outfit.explanation.trim().length > 0;

    const favBtn = el(
      'button',
      {
        type: 'button',
        className: `btn btn-sm ${outfit.isFavorite ? 'btn-primary' : 'btn-outline'}`,
        'aria-label': outfit.isFavorite ? 'Quitar de favoritos' : 'Marcar como favorito',
        'aria-pressed': String(Boolean(outfit.isFavorite)),
        onClick: async () => {
          favBtn.disabled = true;
          try {
            const nextVal = !outfit.isFavorite;
            const updated = await toggleOutfitFavorite(outfit.id, nextVal);
            outfit.isFavorite = updated.isFavorite;
            favBtn.className = `btn btn-sm ${outfit.isFavorite ? 'btn-primary' : 'btn-outline'}`;
            favBtn.setAttribute('aria-pressed', String(outfit.isFavorite));
            clear(favBtn);
            favBtn.appendChild(
              icon(outfit.isFavorite ? 'favorite' : 'favorite_border', { filled: outfit.isFavorite })
            );
            showToast(
              outfit.isFavorite
                ? 'Outfit guardado en favoritos.'
                : 'Outfit quitado de favoritos (se conserva en tu historial).',
              { type: 'success' }
            );
          } catch (err) {
            showFormAlert(formAlert, err.message || 'No se pudo actualizar favoritos.', 'error');
          } finally {
            favBtn.disabled = false;
          }
        },
      },
      [icon(outfit.isFavorite ? 'favorite' : 'favorite_border', { filled: outfit.isFavorite })]
    );

    return el('article', { className: 'card span-4 stack-md' }, [
      el('div', { className: 'stack-sm', style: 'gap: 0.35rem;' }, [
        el('div', { className: 'card-top-row' }, [
          el('div', { className: 'badge-group-responsive' }, [
            el('span', { className: 'badge badge-primary', text: `Versión ${outfit.versionNumber}` }),
            el('span', {
              className: 'font-mono text-xs text-subtle',
              text: summary.countLabel,
            }),
          ]),
          favBtn,
        ]),
        el('div', { className: 'badge-group-responsive' }, [
          createCompatibilityBadge(outfit.compatibilityScore),
          summary.hasExternal
            ? el('span', {
                className: 'badge badge-external',
                text:
                  summary.externalCount === 1
                    ? 'Incluye sugerencia externa'
                    : `Incluye ${summary.externalCount} sugerencias externas`,
              })
            : null,
          summary.hasDemo
            ? el('span', {
                className: 'badge badge-demo',
                text: 'Catálogo de demostración',
              })
            : null,
        ]),
        el('h3', { style: 'font-size: 1.15rem;', text: outfit.name }),
      ]),
      hasExplanation
        ? el('p', {
            className: 'text-sm text-muted',
            style: 'margin: 0; line-height: 1.5;',
            text: outfit.explanation,
          })
        : el('p', {
            className: 'text-xs text-subtle',
            style: 'margin: 0;',
            text: 'Sin explicación disponible para esta versión del outfit.',
          }),
      thumbs,
      el('div', { className: 'row-wrap', style: 'gap: 0.45rem; margin-top: auto;' }, [
        el(
          'a',
          {
            className: 'btn btn-secondary btn-sm',
            style: 'flex: 1;',
            href: `${ROUTES.OUTFIT_DETAIL}?id=${encodeURIComponent(outfit.id)}&from=stylist`,
          },
          [icon('visibility'), el('span', { text: 'Ver detalle' })]
        ),
        el(
          'a',
          {
            className: 'btn btn-outline btn-sm',
            href: `${ROUTES.OUTFIT_EDIT}?id=${encodeURIComponent(outfit.id)}`,
          },
          [icon('edit'), el('span', { text: 'Editar' })]
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            onClick: () =>
              openRatingModal({
                outfit,
                onSaved: (savedRating) => {
                  outfit.currentRating = savedRating;
                },
              }),
          },
          [icon('star'), el('span', { text: 'Calificar' })]
        ),
      ]),
    ]);
  }

  function showResults(
    { request, outfits, externalSuggestions = null },
    headingLabel = 'Outfits recomendados'
  ) {
    clear(resultsGrid);
    resultsTitle.textContent = headingLabel;

    const parts = [getOccasionLabel(request.occasion)];
    if (request.desiredStyle) parts.push(`Estilo ${getStyleLabel(request.desiredStyle)}`);
    if (request.weather?.condition) parts.push(getWeatherConditionLabel(request.weather.condition));
    if (typeof request.weather?.temperature === 'number') {
      parts.push(`${request.weather.temperature} °C`);
    }
    resultsSubtitle.textContent = parts.join(' · ');

    const count = Array.isArray(outfits) ? outfits.length : 0;
    resultsCount.textContent = count === 1 ? '1 opción' : `${count} opciones`;

    renderExternalSuggestionsBanner(externalSuggestions, outfits);

    for (const outfit of outfits || []) {
      resultsGrid.appendChild(renderOutfitResultCard(outfit));
    }

    resultsSection.hidden = count === 0;
    if (count > 0) {
      resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  async function loadRecentRequests() {
    clear(requestsListEl);
    try {
      const { items, pagination } = await listStylistRequests({ page: 1, limit: 8 });
      requestsTotalBadge.textContent = String(pagination.total);

      if (items.length === 0) {
        requestsListEl.appendChild(
          el('p', {
            className: 'text-sm text-subtle',
            text: 'Aún no has realizado solicitudes al estilista.',
          })
        );
        return;
      }

      for (const reqItem of items) {
        const isCompleted = reqItem.status === 'completed';
        const statusClass = isCompleted
          ? 'badge-success'
          : reqItem.status === 'failed'
            ? 'badge-warning'
            : 'badge-neutral';

        const metaParts = [getOccasionLabel(reqItem.occasion)];
        if (reqItem.desiredStyle) metaParts.push(getStyleLabel(reqItem.desiredStyle));

        const row = el('div', { className: 'card stack-sm', style: 'padding: var(--space-4);' }, [
          el('div', { className: 'row-between' }, [
            el('strong', { className: 'text-sm', text: metaParts.join(' · ') }),
            el('span', {
              className: `badge ${statusClass}`,
              text: getStylistRequestStatusLabel(reqItem.status),
            }),
          ]),
          el('div', { className: 'row-between' }, [
            el('span', {
              className: 'text-xs text-subtle',
              text: formatDateEs(reqItem.requestedAt),
            }),
            isCompleted
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-sm',
                    text: `Ver resultados (${reqItem.outfitsCount ?? 0})`,
                    onClick: async (e) => {
                      const btn = e.currentTarget;
                      setButtonLoading(btn, true, 'Abriendo...');
                      try {
                        const detail = await getStylistRequestById(reqItem.id);
                        insufficientCard.hidden = true;
                        externalUnavailableCard.hidden = true;
                        showResults(detail, `Resultados de solicitud #${reqItem.id}`);
                      } catch (err) {
                        showToast(err.message || 'No se pudo cargar la solicitud.', { type: 'error' });
                      } finally {
                        setButtonLoading(btn, false);
                      }
                    },
                  }
                )
              : null,
          ]),
        ]);

        requestsListEl.appendChild(row);
      }
    } catch (err) {
      requestsListEl.appendChild(
        el('p', { className: 'text-sm text-muted', text: err.message || 'Error al cargar historial.' })
      );
    }
  }

  notesInput.addEventListener('input', () => {
    notesCount.textContent = `${notesInput.value.length} / 300`;
  });

  document.getElementById('stylist-reset-btn').addEventListener('click', () => {
    form.reset();
    state.preferredColors = [];
    state.avoidColors = [];
    state.includedGarmentIds = [];
    state.excludedGarmentIds = [];
    notesCount.textContent = '0 / 300';
    clearFieldErrors(form);
    clearFormAlert(formAlert);
    insufficientCard.hidden = true;
    externalUnavailableCard.hidden = true;
    if (includeExternalCheckbox) {
      includeExternalCheckbox.checked = false;
    }
    renderColorChips();
    renderGarmentPickers();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(form);
    clearFormAlert(formAlert);
    insufficientCard.hidden = true;
    externalUnavailableCard.hidden = true;

    const occasion = occasionSelect.value;
    const desiredStyle = styleSelect.value || null;
    const rawTemp = tempInput.value.trim();
    const condition = conditionSelect.value || null;
    const notes = notesInput.value.trim();

    let hasErr = false;
    if (!occasion) {
      setFieldError(form, 'occasion', 'Selecciona una ocasión para generar recomendaciones.');
      hasErr = true;
    }

    let temperature = null;
    if (rawTemp !== '') {
      const parsed = Number(rawTemp);
      if (!Number.isFinite(parsed) || parsed < -20 || parsed > 55) {
        setFieldError(form, 'weather.temperature', 'La temperatura debe estar entre -20 y 55 °C.');
        hasErr = true;
      } else {
        temperature = parsed;
      }
    }

    if (hasErr) return;

    const weather = {};
    if (temperature !== null) weather.temperature = temperature;
    if (condition !== null) weather.condition = condition;

    const payload = {
      occasion,
      desiredStyle,
      weather,
      includeExternalSuggestions: Boolean(includeExternalCheckbox?.checked),
      additionalPreferences: {
        preferredColors: state.preferredColors,
        avoidColors: state.avoidColors,
        includedGarmentIds: state.includedGarmentIds,
        excludedGarmentIds: state.excludedGarmentIds,
        notes: notes.length > 0 ? notes : null,
      },
    };

    setButtonLoading(submitBtn, true, 'Generando combinaciones...');
    try {
      const result = await createStylistRequest(payload);
      showResults(result, 'Outfits recomendados');
      await loadRecentRequests();
      showToast('Combinaciones generadas correctamente.', { type: 'success' });
    } catch (err) {
      if (err.code === 'INSUFFICIENT_WARDROBE') {
        resultsSection.hidden = true;
        renderInsufficientWardrobe(err);
        await loadRecentRequests();
      } else if (err.code === 'EXTERNAL_PROVIDER_UNAVAILABLE') {
        resultsSection.hidden = true;
        renderExternalProviderUnavailable(err);
        await loadRecentRequests();
      } else if (err.status === 429) {
        showFormAlert(
          formAlert,
          err.message || 'Has realizado demasiadas solicitudes seguidas. Espera unos minutos.',
          'warning'
        );
      } else {
        const unmatched = applyApiValidationErrors(form, err.details);
        if (unmatched.length || !err.details?.length) {
          showFormAlert(formAlert, unmatched[0] || err.message, 'error');
        }
        await loadRecentRequests();
      }
    } finally {
      setButtonLoading(submitBtn, false);
    }
  });

  renderColorChips();

  // Carga inicial paralela: perfil (aviso cuestionario omitido), prendas disponibles y solicitudes previas
  try {
    const [profile, garmentsRes] = await Promise.all([
      getProfile(),
      listGarments({ status: 'available', page: 1, limit: 100 }),
    ]);

    skippedBanner.hidden = profile?.questionnaireStatus !== 'skipped';
    availableGarments = garmentsRes.items || [];
    renderGarmentPickers();
    await loadRecentRequests();
  } catch (err) {
    showFormAlert(formAlert, err.message || 'No se pudo inicializar el estilista.', 'error');
  }
}

init();
