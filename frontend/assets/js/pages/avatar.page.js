/**
 * Controlador de la página Mi Avatar (M7 — Etapa 11.2).
 *
 * Secciones:
 * - A. Vista y previsualización editorial 2D de outfits guardados
 * - B. Personalizador paramétrico 2D en tiempo real
 * - C. Maniquí genérico neutro
 * - D. Medidas corporales privadas opcionales (actualización parcial con null + DELETE)
 *
 * Reglas de seguridad y privacidad:
 * - Cero `innerHTML`.
 * - Cero `localStorage` / `sessionStorage` para datos M7.
 * - Cero trazas de medidas corporales en consola.
 */

import {
  AVATAR_ACCESSORIES,
  AVATAR_ACCESSORY_LABELS,
  AVATAR_APPROXIMATE_HEIGHTS,
  AVATAR_APPROXIMATE_HEIGHT_LABELS,
  AVATAR_BODY_PROPORTIONS,
  AVATAR_BODY_PROPORTIONS_LABELS,
  AVATAR_FACE_SHAPES,
  AVATAR_FACE_SHAPE_LABELS,
  AVATAR_HAIR_COLORS,
  AVATAR_HAIR_COLOR_LABELS,
  AVATAR_HAIR_STYLES,
  AVATAR_HAIR_STYLE_LABELS,
  AVATAR_MAX_ACCESSORIES,
  AVATAR_SKIN_TONES,
  AVATAR_SKIN_TONE_LABELS,
  MEASUREMENT_FIELDS,
  ROUTES,
  getColorLabel,
  getOccasionLabel,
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
  openModal,
  renderAppShell,
  setButtonLoading,
  setFieldError,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import { createAvatarFigureSvg, resolveSafeColorHex } from '../components/avatarFigure.js';
import {
  createElementMediaNode,
  createOriginBadges,
  getElementDisplayModel,
  summarizeOutfitElements,
} from '../components/outfitElementView.js';
import {
  deleteAvatar,
  deleteMeasurements,
  getAvatar,
  getMeasurements,
  updateAvatar,
  updateMeasurements,
} from '../services/avatar.service.js';
import { getOutfitById, listOutfits } from '../services/outfits.service.js';

const VALID_ACCESSORY_SET = new Set(AVATAR_ACCESSORIES.map((a) => a.value));
const SCALAR_AVATAR_KEYS = [
  'skinTone',
  'hairStyle',
  'hairColor',
  'faceShape',
  'bodyProportions',
  'approximateHeight',
];

/* ==========================================================================
   Helpers puros exportados (testeables en Node.js y reutilizados en la vista)
   ========================================================================== */

/**
 * Alterna un accesorio respetando el máximo de 3 y evitando duplicados.
 */
export function toggleAccessorySelection(currentList = [], accessoryValue) {
  const clean = [];
  for (const item of Array.isArray(currentList) ? currentList : []) {
    if (VALID_ACCESSORY_SET.has(item) && !clean.includes(item) && clean.length < AVATAR_MAX_ACCESSORIES) {
      clean.push(item);
    }
  }

  if (!VALID_ACCESSORY_SET.has(accessoryValue)) {
    return { next: clean, limitReached: false };
  }

  if (clean.includes(accessoryValue)) {
    return {
      next: clean.filter((item) => item !== accessoryValue),
      limitReached: false,
    };
  }

  if (clean.length >= AVATAR_MAX_ACCESSORIES) {
    return { next: clean, limitReached: true };
  }

  return {
    next: [...clean, accessoryValue],
    limitReached: false,
  };
}

/**
 * Construye el payload exacto para `PUT /api/v1/avatar` en modo `custom`.
 * Envía únicamente los atributos seleccionados; nunca inventa valores para campos vacíos.
 */
export function buildCustomAvatarPayload(draft = {}) {
  const configuration = {};

  for (const key of SCALAR_AVATAR_KEYS) {
    const val = draft[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      configuration[key] = val.trim();
    }
  }

  const accessories = [];
  if (Array.isArray(draft.accessories)) {
    for (const item of draft.accessories) {
      if (
        VALID_ACCESSORY_SET.has(item) &&
        !accessories.includes(item) &&
        accessories.length < AVATAR_MAX_ACCESSORIES
      ) {
        accessories.push(item);
      }
    }
  }
  if (accessories.length > 0) {
    configuration.accessories = accessories;
  }

  const isEmpty = Object.keys(configuration).length === 0;
  return {
    payload: { type: 'custom', configuration },
    isEmpty,
  };
}

/**
 * Construye el payload parcial para `PUT /api/v1/profile/measurements` respetando:
 * - Campo vacío sin valor previo -> omitido (nunca se envía 0).
 * - Campo vaciado que sí tenía valor guardado -> `null` (elimina solo ese campo).
 * - Campo con valor numérico válido -> incluido solo si cambió o es nuevo.
 */
export function buildMeasurementsPatchPayload(savedState = {}, rawInputs = {}) {
  const savedHeight =
    typeof savedState?.height === 'number' && Number.isFinite(savedState.height)
      ? savedState.height
      : null;
  const savedOther =
    savedState?.otherMeasurements && typeof savedState.otherMeasurements === 'object'
      ? savedState.otherMeasurements
      : {};

  const payload = {};
  const otherPatch = {};
  const errors = [];

  for (const field of MEASUREMENT_FIELDS) {
    const rawVal = rawInputs[field.key];
    const trimmed =
      rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();

    const prevValue = field.isRoot
      ? savedHeight
      : typeof savedOther[field.key] === 'number' && Number.isFinite(savedOther[field.key])
        ? savedOther[field.key]
        : null;

    if (trimmed === '') {
      if (prevValue !== null) {
        if (field.isRoot) {
          payload.height = null;
        } else {
          otherPatch[field.key] = null;
        }
      }
      continue;
    }

    const normalized = trimmed.replace(',', '.');
    const numeric = Number(normalized);
    if (!Number.isFinite(numeric)) {
      errors.push({
        field: field.key,
        message: `Ingresa un número válido para ${field.label.toLowerCase()}.`,
      });
      continue;
    }

    if (numeric < field.min || numeric > field.max) {
      errors.push({
        field: field.key,
        message: `${field.label} debe estar entre ${field.min} y ${field.max} ${field.unit}.`,
      });
      continue;
    }

    if (prevValue === null || numeric !== prevValue) {
      if (field.isRoot) {
        payload.height = numeric;
      } else {
        otherPatch[field.key] = numeric;
      }
    }
  }

  if (Object.keys(otherPatch).length > 0) {
    payload.otherMeasurements = otherPatch;
  }

  const hasChanges = Boolean(
    Object.prototype.hasOwnProperty.call(payload, 'height') ||
      (payload.otherMeasurements && Object.keys(payload.otherMeasurements).length > 0)
  );

  return { payload, errors, hasChanges };
}

/**
 * Extrae colores representativos por rol desde un outfit (propio o mixto)
 * para los acentos referenciales 2D sobre el avatar o maniquí.
 */
export function extractOutfitAccentColors(outfit) {
  const accents = {};
  const palette = [];
  const seenPalette = new Set();

  const elements = Array.isArray(outfit?.elements) ? outfit.elements : [];
  for (const elem of elements) {
    const model = getElementDisplayModel(elem);
    const colorKey = model.mainColor;
    if (!colorKey || !resolveSafeColorHex(colorKey)) {
      continue;
    }
    if (model.role && !accents[model.role]) {
      accents[model.role] = colorKey;
    }
    if (!seenPalette.has(colorKey)) {
      seenPalette.add(colorKey);
      palette.push(colorKey);
    }
  }

  return { accents, palette };
}

/* ==========================================================================
   Controlador de página (solo se ejecuta en navegador)
   ========================================================================== */

const TABS = ['vista', 'personalizar', 'maniqui', 'medidas'];

function hasAnyMeasurement(state) {
  if (typeof state?.height === 'number' && Number.isFinite(state.height)) {
    return true;
  }
  const other = state?.otherMeasurements;
  if (!other || typeof other !== 'object') return false;
  return Object.values(other).some((v) => typeof v === 'number' && Number.isFinite(v));
}

function cloneDraftFromAvatar(avatar) {
  const cfg = avatar?.type === 'custom' && avatar.configuration ? avatar.configuration : {};
  return {
    skinTone: cfg.skinTone || null,
    hairStyle: cfg.hairStyle || null,
    hairColor: cfg.hairColor || null,
    faceShape: cfg.faceShape || null,
    bodyProportions: cfg.bodyProportions || null,
    approximateHeight: cfg.approximateHeight || null,
    accessories: Array.isArray(cfg.accessories) ? [...cfg.accessories] : [],
  };
}

function getConfiguredSummaryEntries(avatar) {
  if (!avatar || avatar.type !== 'custom' || !avatar.configuration) {
    return [];
  }
  const cfg = avatar.configuration;
  const entries = [];
  if (cfg.skinTone) entries.push(`Piel: ${AVATAR_SKIN_TONE_LABELS[cfg.skinTone] || cfg.skinTone}`);
  if (cfg.hairStyle) entries.push(`Peinado: ${AVATAR_HAIR_STYLE_LABELS[cfg.hairStyle] || cfg.hairStyle}`);
  if (cfg.hairColor) entries.push(`Cabello: ${AVATAR_HAIR_COLOR_LABELS[cfg.hairColor] || cfg.hairColor}`);
  if (cfg.faceShape) entries.push(`Rostro: ${AVATAR_FACE_SHAPE_LABELS[cfg.faceShape] || cfg.faceShape}`);
  if (cfg.bodyProportions) {
    entries.push(
      `Proporciones: ${AVATAR_BODY_PROPORTIONS_LABELS[cfg.bodyProportions] || cfg.bodyProportions}`
    );
  }
  if (cfg.approximateHeight) {
    entries.push(
      `Altura visual: ${AVATAR_APPROXIMATE_HEIGHT_LABELS[cfg.approximateHeight] || cfg.approximateHeight}`
    );
  }
  if (Array.isArray(cfg.accessories) && cfg.accessories.length > 0) {
    const names = cfg.accessories
      .map((a) => AVATAR_ACCESSORY_LABELS[a] || a)
      .join(', ');
    entries.push(`Accesorios: ${names}`);
  }
  return entries;
}

async function initAvatarPage() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  renderAppShell({ activeNav: 'profile', user });

  const state = {
    avatar: { type: 'generic', configuration: {}, isDefault: true, updatedAt: null },
    draft: cloneDraftFromAvatar(null),
    measurements: { height: null, otherMeasurements: {}, updatedAt: null },
    outfits: [],
    selectedOutfitId: null,
    selectedOutfitDetail: null,
    favoritesOnly: false,
    busy: false,
    pendingGenericMode: 'put', // 'put' | 'delete'
    closeGenericModal: null,
    closeDeleteMeasurementsModal: null,
  };

  // Referencias DOM
  const globalAlert = document.getElementById('avatar-global-alert');
  const overviewSvgStage = document.getElementById('overview-svg-stage');
  const overviewTypeBadge = document.getElementById('overview-type-badge');
  const overviewUpdatedAt = document.getElementById('overview-updated-at');
  const overviewHeading = document.getElementById('overview-heading');
  const overviewDescription = document.getElementById('overview-description');
  const overviewAttributesSummary = document.getElementById('overview-attributes-summary');
  const overviewPalette = document.getElementById('overview-outfit-palette');
  const btnGoCustomize = document.getElementById('btn-go-customize');
  const btnQuickGeneric = document.getElementById('btn-quick-generic');
  const btnScrollPreview = document.getElementById('btn-scroll-preview');
  const btnGoMeasurements = document.getElementById('btn-go-measurements');

  // Previsualización de outfits
  const outfitPreviewAlert = document.getElementById('outfit-preview-alert');
  const outfitPreviewControls = document.getElementById('outfit-preview-controls');
  const previewOutfitSelect = document.getElementById('preview-outfit-select');
  const previewFavoritesOnly = document.getElementById('preview-favorites-only');
  const btnClearPreviewOutfit = document.getElementById('btn-clear-preview-outfit');
  const outfitPreviewLoading = document.getElementById('outfit-preview-loading');
  const outfitPreviewEmpty = document.getElementById('outfit-preview-empty');
  const outfitPreviewDetail = document.getElementById('outfit-preview-detail');
  const previewOutfitName = document.getElementById('preview-outfit-name');
  const previewOutfitMeta = document.getElementById('preview-outfit-meta');
  const previewOutfitDetailLink = document.getElementById('preview-outfit-detail-link');
  const previewOutfitElements = document.getElementById('preview-outfit-elements');

  // Personalizador
  const customizerSvgStage = document.getElementById('customizer-svg-stage');
  const customizerAlert = document.getElementById('customizer-alert');
  const customizerForm = document.getElementById('avatar-customizer-form');
  const btnResetDraft = document.getElementById('btn-reset-customizer-draft');
  const btnSaveCustom = document.getElementById('btn-save-custom-avatar');

  // Maniquí genérico
  const mannequinSvgStage = document.getElementById('mannequin-svg-stage');
  const mannequinAlert = document.getElementById('mannequin-alert');
  const mannequinStatusText = document.getElementById('mannequin-status-text');
  const btnActivateGeneric = document.getElementById('btn-activate-generic');
  const btnDeleteCustomization = document.getElementById('btn-delete-avatar-customization');

  // Medidas corporales
  const measurementsAlert = document.getElementById('measurements-alert');
  const measurementsUpdatedBadge = document.getElementById('measurements-updated-badge');
  const measurementsForm = document.getElementById('measurements-form');
  const measurementsGrid = document.getElementById('measurements-fields-grid');
  const btnSaveMeasurements = document.getElementById('btn-save-measurements');
  const btnOpenDeleteMeasurements = document.getElementById('btn-open-delete-measurements');

  // Modales
  const confirmGenericModal = document.getElementById('confirm-generic-modal');
  const confirmGenericTitle = document.getElementById('confirm-generic-title');
  const confirmGenericMessage = document.getElementById('confirm-generic-message');
  const btnConfirmGenericAction = document.getElementById('btn-confirm-generic-action');
  const confirmDeleteMeasurementsModal = document.getElementById('confirm-delete-measurements-modal');
  const btnConfirmDeleteMeasurements = document.getElementById('btn-confirm-delete-measurements');

  /* ---------- Tabs ---------- */
  function activateTab(tabName) {
    const target = TABS.includes(tabName) ? tabName : 'vista';
    for (const tab of TABS) {
      const btn = document.getElementById(`tab-btn-${tab}`);
      const panel = document.getElementById(`panel-${tab}`);
      const active = tab === target;
      if (btn) {
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
      }
      if (panel) {
        panel.hidden = !active;
      }
    }
  }

  for (const tab of TABS) {
    const btn = document.getElementById(`tab-btn-${tab}`);
    if (btn) {
      btn.addEventListener('click', () => {
        activateTab(tab);
        if (window.location.hash !== `#${tab}`) {
          window.history.replaceState(null, '', `#${tab}`);
        }
      });
    }
  }

  const initialHash = (window.location.hash || '').replace(/^#/, '');
  if (TABS.includes(initialHash)) {
    activateTab(initialHash);
  }

  /* ---------- Renderizado de vistas ---------- */
  function renderOverview() {
    const isCustom = state.avatar.type === 'custom';
    const { accents, palette } = state.selectedOutfitDetail
      ? extractOutfitAccentColors(state.selectedOutfitDetail)
      : { accents: null, palette: [] };

    clear(overviewSvgStage);
    overviewSvgStage.appendChild(
      createAvatarFigureSvg({
        type: state.avatar.type,
        configuration: state.avatar.configuration,
        outfitAccents: accents,
      })
    );

    overviewTypeBadge.textContent = isCustom ? 'Avatar personalizado' : 'Maniquí genérico';
    overviewTypeBadge.className = isCustom ? 'badge badge-primary' : 'badge badge-neutral';

    overviewUpdatedAt.textContent = state.avatar.updatedAt
      ? `Actualizado: ${formatDateEs(state.avatar.updatedAt)}`
      : 'Estado inicial por defecto';

    overviewHeading.textContent = isCustom
      ? 'Avatar personalizado en 2D'
      : 'Maniquí genérico neutro';

    overviewDescription.textContent = isCustom
      ? 'Tu avatar paramétrico 2D refleja los rasgos seleccionados. Puedes ajustarlo o volver al maniquí genérico en cualquier momento.'
      : 'Estás utilizando el maniquí neutro de ClawSET. No requiere datos personales ni corporales.';

    btnQuickGeneric.hidden = !isCustom;

    clear(overviewAttributesSummary);
    const summaryEntries = getConfiguredSummaryEntries(state.avatar);
    if (summaryEntries.length > 0) {
      for (const text of summaryEntries) {
        overviewAttributesSummary.appendChild(
          el('span', { className: 'badge badge-neutral', text })
        );
      }
    } else {
      overviewAttributesSummary.appendChild(
        el('span', {
          className: 'text-xs text-subtle',
          text: 'Sin atributos personalizados guardados.',
        })
      );
    }

    clear(overviewPalette);
    if (palette.length > 0) {
      overviewPalette.hidden = false;
      overviewPalette.appendChild(
        el('span', { className: 'text-xs text-subtle', text: 'Colores del outfit:' })
      );
      for (const colorKey of palette) {
        overviewPalette.appendChild(
          el('span', { className: 'badge badge-neutral' }, [
            createColorDot(colorKey),
            el('span', { text: getColorLabel(colorKey) }),
          ])
        );
      }
    } else {
      overviewPalette.hidden = true;
    }

    // Sincronizar también el estado de la sección C (Maniquí genérico)
    clear(mannequinSvgStage);
    mannequinSvgStage.appendChild(createAvatarFigureSvg({ type: 'generic' }));

    if (isCustom) {
      mannequinStatusText.textContent =
        'Actualmente tienes un avatar personalizado activo. Puedes cambiar al maniquí genérico cuando quieras.';
      btnActivateGeneric.disabled = false;
    } else {
      mannequinStatusText.textContent = 'Actualmente estás utilizando el maniquí genérico neutro.';
      btnActivateGeneric.disabled = true;
    }
    btnDeleteCustomization.hidden = Boolean(state.avatar.isDefault);
  }

  function renderCustomizerPreview() {
    const { payload, isEmpty } = buildCustomAvatarPayload(state.draft);
    clear(customizerSvgStage);
    customizerSvgStage.appendChild(
      createAvatarFigureSvg({
        type: isEmpty ? 'generic' : 'custom',
        configuration: payload.configuration,
      })
    );

    const labelPairs = [
      ['customizer-skin-label', state.draft.skinTone, AVATAR_SKIN_TONE_LABELS],
      ['customizer-hairstyle-label', state.draft.hairStyle, AVATAR_HAIR_STYLE_LABELS],
      ['customizer-haircolor-label', state.draft.hairColor, AVATAR_HAIR_COLOR_LABELS],
      ['customizer-face-label', state.draft.faceShape, AVATAR_FACE_SHAPE_LABELS],
      ['customizer-proportions-label', state.draft.bodyProportions, AVATAR_BODY_PROPORTIONS_LABELS],
      ['customizer-height-label', state.draft.approximateHeight, AVATAR_APPROXIMATE_HEIGHT_LABELS],
    ];
    for (const [id, val, map] of labelPairs) {
      const node = document.getElementById(id);
      if (node) {
        node.textContent = val ? map[val] || val : 'Sin especificar';
      }
    }

    const accCountNode = document.getElementById('customizer-accessories-count');
    if (accCountNode) {
      accCountNode.textContent = `${state.draft.accessories.length} / ${AVATAR_MAX_ACCESSORIES}`;
    }
  }

  function renderSwatchControl(containerId, items, draftKey) {
    const container = document.getElementById(containerId);
    if (!container) return;
    clear(container);

    for (const item of items) {
      const selected = state.draft[draftKey] === item.value;
      const swatch = el('span', { className: 'avatar-swatch-circle', 'aria-hidden': 'true' });
      swatch.style.backgroundColor = item.hex;

      const btn = el(
        'button',
        {
          type: 'button',
          className: `avatar-swatch-btn${selected ? ' is-selected' : ''}`,
          'aria-pressed': String(selected),
          onClick: () => {
            state.draft[draftKey] = state.draft[draftKey] === item.value ? null : item.value;
            clearFormAlert(customizerAlert);
            renderCustomizerControls();
            renderCustomizerPreview();
          },
        },
        [swatch, el('span', { text: item.label })]
      );
      container.appendChild(btn);
    }
  }

  function renderChipControl(containerId, items, draftKey) {
    const container = document.getElementById(containerId);
    if (!container) return;
    clear(container);

    for (const item of items) {
      const selected = state.draft[draftKey] === item.value;
      const btn = el(
        'button',
        {
          type: 'button',
          className: `chip chip-selectable${selected ? ' is-selected' : ''}`,
          'aria-pressed': String(selected),
          text: item.label,
          onClick: () => {
            state.draft[draftKey] = state.draft[draftKey] === item.value ? null : item.value;
            clearFormAlert(customizerAlert);
            renderCustomizerControls();
            renderCustomizerPreview();
          },
        }
      );
      container.appendChild(btn);
    }
  }

  function renderAccessoriesControl() {
    const container = document.getElementById('ctrl-accessories');
    if (!container) return;
    clear(container);

    for (const item of AVATAR_ACCESSORIES) {
      const selected = state.draft.accessories.includes(item.value);
      const reachedLimit = !selected && state.draft.accessories.length >= AVATAR_MAX_ACCESSORIES;
      const btn = el('button', {
        type: 'button',
        className: `chip chip-selectable${selected ? ' is-selected' : ''}`,
        'aria-pressed': String(selected),
        disabled: reachedLimit,
        text: item.label,
        onClick: () => {
          const result = toggleAccessorySelection(state.draft.accessories, item.value);
          if (result.limitReached) {
            showToast(`Puedes seleccionar como máximo ${AVATAR_MAX_ACCESSORIES} accesorios.`, {
              type: 'info',
            });
            return;
          }
          state.draft.accessories = result.next;
          clearFormAlert(customizerAlert);
          renderAccessoriesControl();
          renderCustomizerPreview();
        },
      });
      container.appendChild(btn);
    }
  }

  function renderCustomizerControls() {
    renderSwatchControl('ctrl-skinTone', AVATAR_SKIN_TONES, 'skinTone');
    renderChipControl('ctrl-hairStyle', AVATAR_HAIR_STYLES, 'hairStyle');
    renderSwatchControl('ctrl-hairColor', AVATAR_HAIR_COLORS, 'hairColor');
    renderChipControl('ctrl-faceShape', AVATAR_FACE_SHAPES, 'faceShape');
    renderChipControl('ctrl-bodyProportions', AVATAR_BODY_PROPORTIONS, 'bodyProportions');
    renderChipControl('ctrl-approximateHeight', AVATAR_APPROXIMATE_HEIGHTS, 'approximateHeight');
    renderAccessoriesControl();
  }

  /* ---------- Medidas corporales ---------- */
  function renderMeasurementsForm() {
    clear(measurementsGrid);
    const hasAny = hasAnyMeasurement(state.measurements);

    measurementsUpdatedBadge.textContent = hasAny && state.measurements.updatedAt
      ? `Actualizado: ${formatDateEs(state.measurements.updatedAt)}`
      : hasAny
        ? 'Medidas guardadas'
        : 'Sin medidas guardadas';
    measurementsUpdatedBadge.className = hasAny ? 'badge badge-primary' : 'badge badge-neutral';
    btnOpenDeleteMeasurements.hidden = !hasAny;

    for (const field of MEASUREMENT_FIELDS) {
      const savedVal = field.isRoot
        ? state.measurements.height
        : state.measurements.otherMeasurements?.[field.key];
      const hasSaved = typeof savedVal === 'number' && Number.isFinite(savedVal);

      const inputId = `meas-${field.key}`;
      const inputEl = el('input', {
        id: inputId,
        name: field.key,
        type: 'number',
        className: 'field-input',
        inputmode: 'decimal',
        min: String(field.min),
        max: String(field.max),
        step: field.step,
        placeholder: field.placeholder,
        value: hasSaved ? String(savedVal) : '',
      });

      const clearBtn = hasSaved
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm measurement-clear-btn',
              'aria-label': `Quitar ${field.label.toLowerCase()}`,
              text: 'Quitar',
              onClick: () => handleRemoveSingleMeasurement(field),
            }
          )
        : null;

      const fieldWrapper = el('div', { className: 'field' }, [
        el('label', { className: 'field-label', for: inputId }, [
          el('span', { text: field.label }),
          el('span', {
            className: 'font-mono text-xs text-subtle',
            text: `${field.min}–${field.max} ${field.unit}`,
          }),
        ]),
        el('div', { className: 'measurement-input-row' }, [
          inputEl,
          el('span', { className: 'measurement-unit-tag', 'aria-hidden': 'true', text: field.unit }),
          clearBtn,
        ]),
        el('span', { className: 'field-error', dataset: { errorFor: field.key } }),
      ]);

      measurementsGrid.appendChild(fieldWrapper);
    }
  }

  async function handleRemoveSingleMeasurement(field) {
    if (state.busy) return;
    state.busy = true;
    clearFormAlert(measurementsAlert);
    clearFieldErrors(measurementsForm);

    const patch = field.isRoot
      ? { height: null }
      : { otherMeasurements: { [field.key]: null } };

    try {
      const updated = await updateMeasurements(patch);
      if (updated) {
        state.measurements = updated;
      }
      renderMeasurementsForm();
      showToast(`Se eliminó el valor de ${field.label.toLowerCase()}.`, { type: 'success' });
    } catch (err) {
      showFormAlert(
        measurementsAlert,
        err?.message || 'No se pudo eliminar esa medida. Intenta nuevamente.'
      );
    } finally {
      state.busy = false;
    }
  }

  /* ---------- Previsualización de outfits (M6 + outfitElementView.js) ---------- */
  function renderOutfitElementCard(elem) {
    const model = getElementDisplayModel(elem);
    const badges = createOriginBadges(model, { compact: true, includeOwnBadge: true });

    const metaParts = [];
    if (model.roleLabel) metaParts.push(model.roleLabel);
    if (model.mainColor) metaParts.push(getColorLabel(model.mainColor));
    if (model.isExternal && model.brand) metaParts.push(model.brand);

    return el('article', { className: 'avatar-outfit-element-card' }, [
      createElementMediaNode(model, { variant: 'thumb' }),
      el('div', { className: 'avatar-outfit-element-body' }, [
        el('div', { className: 'row-wrap', style: 'gap: 0.3rem;' }, badges),
        el('span', { className: 'avatar-outfit-element-title', text: model.name }),
        metaParts.length > 0
          ? el('span', { className: 'text-xs text-muted', text: metaParts.join(' · ') })
          : null,
        model.isExternal && model.formattedPrice
          ? el('span', { className: 'text-xs font-mono', text: model.formattedPrice })
          : null,
      ]),
    ]);
  }

  function renderSelectedOutfitDetail() {
    const outfit = state.selectedOutfitDetail;
    btnClearPreviewOutfit.hidden = !outfit;

    if (!outfit) {
      outfitPreviewDetail.hidden = true;
      renderOverview();
      return;
    }

    outfitPreviewDetail.hidden = false;
    previewOutfitName.textContent = outfit.name || `Outfit #${outfit.id}`;
    previewOutfitDetailLink.href = `${ROUTES.OUTFIT_DETAIL}?id=${encodeURIComponent(outfit.id)}`;

    clear(previewOutfitMeta);
    const summary = summarizeOutfitElements(outfit.elements);
    previewOutfitMeta.appendChild(
      el('span', { className: 'badge badge-neutral', text: summary.countLabel })
    );
    if (outfit.occasion) {
      previewOutfitMeta.appendChild(
        el('span', { className: 'badge badge-neutral', text: getOccasionLabel(outfit.occasion) })
      );
    }
    if (outfit.isFavorite) {
      previewOutfitMeta.appendChild(
        el('span', { className: 'badge badge-primary', text: 'Favorito' })
      );
    }
    if (summary.hasExternal) {
      previewOutfitMeta.appendChild(
        el('span', {
          className: 'badge badge-external',
          text: summary.hasDemo ? 'Incluye demo externa' : 'Incluye sugerencia externa',
        })
      );
    }

    clear(previewOutfitElements);
    const elements = Array.isArray(outfit.elements) ? outfit.elements : [];
    for (const elem of elements) {
      previewOutfitElements.appendChild(renderOutfitElementCard(elem));
    }

    renderOverview();
  }

  async function selectOutfitForPreview(outfitId) {
    clearFormAlert(outfitPreviewAlert);
    if (!outfitId) {
      state.selectedOutfitId = null;
      state.selectedOutfitDetail = null;
      renderSelectedOutfitDetail();
      return;
    }

    state.selectedOutfitId = String(outfitId);
    const fromList = state.outfits.find((item) => String(item.id) === String(outfitId));

    try {
      const detail = await getOutfitById(outfitId);
      state.selectedOutfitDetail = detail || fromList || null;
      renderSelectedOutfitDetail();
    } catch (err) {
      if (fromList) {
        state.selectedOutfitDetail = fromList;
        renderSelectedOutfitDetail();
      } else {
        showFormAlert(
          outfitPreviewAlert,
          err?.message || 'No se pudo cargar el detalle del outfit seleccionado.'
        );
      }
    }
  }

  function renderOutfitSelector() {
    clear(previewOutfitSelect);

    if (state.outfits.length === 0) {
      outfitPreviewControls.hidden = !state.favoritesOnly;
      outfitPreviewEmpty.hidden = false;
      outfitPreviewDetail.hidden = true;
      state.selectedOutfitId = null;
      state.selectedOutfitDetail = null;
      renderOverview();
      return;
    }

    outfitPreviewControls.hidden = false;
    outfitPreviewEmpty.hidden = true;

    previewOutfitSelect.appendChild(
      el('option', { value: '', text: '— Sin outfit seleccionado —' })
    );

    for (const outfit of state.outfits) {
      const summary = summarizeOutfitElements(outfit.elements);
      const favMark = outfit.isFavorite ? '★ ' : '';
      const label = `${favMark}${outfit.name || `Outfit #${outfit.id}`} · ${summary.countLabel}`;
      previewOutfitSelect.appendChild(
        el('option', {
          value: String(outfit.id),
          text: label,
          selected: state.selectedOutfitId === String(outfit.id),
        })
      );
    }
  }

  async function loadOutfitsForPreview() {
    clearFormAlert(outfitPreviewAlert);
    outfitPreviewLoading.hidden = false;
    outfitPreviewEmpty.hidden = true;

    try {
      const result = await listOutfits({
        page: 1,
        limit: 50,
        currentVersionOnly: true,
        favorite: state.favoritesOnly ? true : undefined,
      });
      state.outfits = result.items || [];
      renderOutfitSelector();

      if (state.selectedOutfitId) {
        const stillExists = state.outfits.some((o) => String(o.id) === String(state.selectedOutfitId));
        if (!stillExists) {
          state.selectedOutfitId = null;
          state.selectedOutfitDetail = null;
          renderSelectedOutfitDetail();
        }
      }
    } catch (err) {
      showFormAlert(
        outfitPreviewAlert,
        err?.message || 'No se pudieron cargar tus outfits guardados en este momento.'
      );
    } finally {
      outfitPreviewLoading.hidden = true;
    }
  }

  /* ---------- Acciones de usuario ---------- */
  btnGoCustomize.addEventListener('click', () => {
    state.draft = cloneDraftFromAvatar(state.avatar);
    clearFormAlert(customizerAlert);
    renderCustomizerControls();
    renderCustomizerPreview();
    activateTab('personalizar');
  });

  btnGoMeasurements.addEventListener('click', () => {
    activateTab('medidas');
  });

  btnScrollPreview.addEventListener('click', () => {
    const card = document.getElementById('outfit-preview-card');
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  previewOutfitSelect.addEventListener('change', () => {
    selectOutfitForPreview(previewOutfitSelect.value || null);
  });

  previewFavoritesOnly.addEventListener('change', () => {
    state.favoritesOnly = previewFavoritesOnly.checked;
    loadOutfitsForPreview();
  });

  btnClearPreviewOutfit.addEventListener('click', () => {
    previewOutfitSelect.value = '';
    selectOutfitForPreview(null);
  });

  btnResetDraft.addEventListener('click', () => {
    state.draft = cloneDraftFromAvatar(null);
    clearFormAlert(customizerAlert);
    renderCustomizerControls();
    renderCustomizerPreview();
  });

  customizerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.busy) return;
    clearFormAlert(customizerAlert);
    clearFieldErrors(customizerForm);

    const { payload, isEmpty } = buildCustomAvatarPayload(state.draft);
    if (isEmpty) {
      showFormAlert(
        customizerAlert,
        'Selecciona al menos un atributo para guardar tu avatar personalizado, o activa el maniquí genérico.'
      );
      return;
    }

    state.busy = true;
    setButtonLoading(btnSaveCustom, true, 'Guardando avatar...');

    try {
      const updated = await updateAvatar(payload);
      if (updated) {
        state.avatar = updated;
        state.draft = cloneDraftFromAvatar(updated);
      }
      renderCustomizerControls();
      renderCustomizerPreview();
      renderOverview();
      showToast('Tu avatar personalizado se guardó correctamente.', { type: 'success' });
      activateTab('vista');
    } catch (err) {
      const unmatched = applyApiValidationErrors(customizerForm, err?.details || []);
      showFormAlert(
        customizerAlert,
        unmatched[0] || err?.message || 'No se pudo guardar la configuración del avatar.'
      );
    } finally {
      setButtonLoading(btnSaveCustom, false);
      state.busy = false;
    }
  });

  function openGenericConfirmation(mode) {
    state.pendingGenericMode = mode;
    if (mode === 'delete') {
      confirmGenericTitle.textContent = 'Eliminar personalización guardada';
      confirmGenericMessage.textContent =
        'Se eliminará la configuración guardada de tu avatar y volverás al maniquí genérico inicial.';
      btnConfirmGenericAction.textContent = 'Eliminar y usar maniquí';
      btnConfirmGenericAction.className = 'btn btn-danger';
    } else {
      confirmGenericTitle.textContent = 'Volver al maniquí genérico';
      confirmGenericMessage.textContent =
        'Esta acción limpiará los atributos de tu avatar personalizado y activará el maniquí genérico neutro.';
      btnConfirmGenericAction.textContent = 'Activar maniquí genérico';
      btnConfirmGenericAction.className = 'btn btn-primary';
    }
    state.closeGenericModal = openModal(confirmGenericModal);
  }

  async function executeSwitchToGeneric(mode) {
    if (state.busy) return;
    state.busy = true;
    clearFormAlert(mannequinAlert);
    setButtonLoading(btnConfirmGenericAction, true, 'Aplicando...');

    try {
      if (mode === 'delete') {
        await deleteAvatar();
        state.avatar = await getAvatar();
      } else {
        const updated = await updateAvatar({ type: 'generic' });
        state.avatar = updated || {
          type: 'generic',
          configuration: {},
          isDefault: false,
          updatedAt: null,
        };
      }
      state.draft = cloneDraftFromAvatar(null);
      renderCustomizerControls();
      renderCustomizerPreview();
      renderOverview();

      if (typeof state.closeGenericModal === 'function') {
        state.closeGenericModal();
        state.closeGenericModal = null;
      }

      showToast('Se activó el maniquí genérico neutro.', { type: 'success' });
      activateTab('vista');
    } catch (err) {
      showFormAlert(
        mannequinAlert,
        err?.message || 'No se pudo cambiar al maniquí genérico. Intenta nuevamente.'
      );
    } finally {
      setButtonLoading(btnConfirmGenericAction, false);
      state.busy = false;
    }
  }

  btnQuickGeneric.addEventListener('click', () => {
    openGenericConfirmation('put');
  });

  btnActivateGeneric.addEventListener('click', () => {
    if (state.avatar.type === 'custom') {
      openGenericConfirmation('put');
    } else {
      executeSwitchToGeneric('put');
    }
  });

  btnDeleteCustomization.addEventListener('click', () => {
    openGenericConfirmation('delete');
  });

  btnConfirmGenericAction.addEventListener('click', () => {
    executeSwitchToGeneric(state.pendingGenericMode);
  });

  /* ---------- Envío y eliminación de medidas ---------- */
  measurementsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.busy) return;
    clearFormAlert(measurementsAlert);
    clearFieldErrors(measurementsForm);

    const rawInputs = {};
    for (const field of MEASUREMENT_FIELDS) {
      const input = measurementsForm.elements.namedItem(field.key);
      rawInputs[field.key] = input ? input.value : '';
    }

    const { payload, errors, hasChanges } = buildMeasurementsPatchPayload(
      state.measurements,
      rawInputs
    );

    if (errors.length > 0) {
      for (const issue of errors) {
        setFieldError(measurementsForm, issue.field, issue.message);
      }
      showFormAlert(measurementsAlert, 'Revisa los valores resaltados antes de guardar.');
      return;
    }

    if (!hasChanges) {
      showToast('No hay cambios nuevos por guardar en tus medidas.', { type: 'info' });
      return;
    }

    state.busy = true;
    setButtonLoading(btnSaveMeasurements, true, 'Guardando medidas...');

    try {
      const updated = await updateMeasurements(payload);
      if (updated) {
        state.measurements = updated;
      }
      renderMeasurementsForm();
      showToast('Tus medidas corporales privadas se actualizaron correctamente.', {
        type: 'success',
      });
    } catch (err) {
      const unmatched = applyApiValidationErrors(measurementsForm, err?.details || []);
      showFormAlert(
        measurementsAlert,
        unmatched[0] || err?.message || 'No se pudieron guardar tus medidas corporales.'
      );
    } finally {
      setButtonLoading(btnSaveMeasurements, false);
      state.busy = false;
    }
  });

  btnOpenDeleteMeasurements.addEventListener('click', () => {
    state.closeDeleteMeasurementsModal = openModal(confirmDeleteMeasurementsModal);
  });

  btnConfirmDeleteMeasurements.addEventListener('click', async () => {
    if (state.busy) return;
    state.busy = true;
    clearFormAlert(measurementsAlert);
    setButtonLoading(btnConfirmDeleteMeasurements, true, 'Eliminando...');

    try {
      await deleteMeasurements();
      state.measurements = { height: null, otherMeasurements: {}, updatedAt: null };
      renderMeasurementsForm();

      if (typeof state.closeDeleteMeasurementsModal === 'function') {
        state.closeDeleteMeasurementsModal();
        state.closeDeleteMeasurementsModal = null;
      }
      showToast('Se eliminaron todas tus medidas corporales privadas.', { type: 'success' });
    } catch (err) {
      showFormAlert(
        measurementsAlert,
        err?.message || 'No se pudieron eliminar tus medidas corporales.'
      );
    } finally {
      setButtonLoading(btnConfirmDeleteMeasurements, false);
      state.busy = false;
    }
  });

  /* ---------- Carga inicial paralela ---------- */
  try {
    const [avatarData, measurementsData] = await Promise.all([
      getAvatar(),
      getMeasurements(),
    ]);
    state.avatar = avatarData;
    state.draft = cloneDraftFromAvatar(avatarData);
    state.measurements = measurementsData;
  } catch (err) {
    showFormAlert(
      globalAlert,
      err?.message || 'No se pudo cargar la configuración de tu avatar en este momento.'
    );
  }

  renderCustomizerControls();
  renderCustomizerPreview();
  renderMeasurementsForm();
  renderOverview();

  await loadOutfitsForPreview();

  // Permitir preselección opcional de outfit mediante ?outfitId=...
  const urlParams = new URLSearchParams(window.location.search);
  const preselectedOutfitId = urlParams.get('outfitId');
  if (preselectedOutfitId && /^\d+$/.test(preselectedOutfitId)) {
    const existsInList = state.outfits.some((o) => String(o.id) === preselectedOutfitId);
    if (existsInList) {
      previewOutfitSelect.value = preselectedOutfitId;
      await selectOutfitForPreview(preselectedOutfitId);
    }
  }
}

if (typeof document !== 'undefined' && document.getElementById('avatar-page-root')) {
  initAvatarPage();
}
