import { createQuestionnaireState } from '../components/questionnaireWizard.js';
import {
  COLOR_CATALOG,
  COMFORT_LEVEL_CATALOG,
  COMFORT_LEVEL_LABELS,
  DESIRED_FEELINGS_CATALOG,
  DESIRED_FEELINGS_LABELS,
  FREQUENT_OCCASIONS_CATALOG,
  FREQUENT_OCCASIONS_LABELS,
  PREFERRED_FITS_CATALOG,
  PREFERRED_FITS_LABELS,
  PROFILE_LIMITS,
  ROUTES,
  STYLE_CATALOG,
  getColorLabel,
  getQuestionnaireStatusLabel,
  getStyleLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  applyApiValidationErrors,
  bindPasswordToggles,
  clear,
  clearFieldErrors,
  clearFormAlert,
  createColorDot,
  el,
  formatDateEs,
  getInitials,
  openModal,
  renderAppShell,
  setButtonLoading,
  setFieldError,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import {
  deactivateCurrentUser,
  logoutUser,
  updateCurrentUser,
} from '../services/auth.service.js';
import {
  getProfile,
  getQuestionnaire,
  getQuestionnaireResponses,
  submitQuestionnaireResponses,
  updateProfile,
} from '../services/profile.service.js';

const TAB_NAMES = ['cuenta', 'estilo', 'preferencias', 'cuestionario'];

async function init() {
  let currentUser = await requireAuthenticatedPage();
  if (!currentUser) return;

  renderAppShell({ activeNav: 'profile', user: currentUser });
  bindPasswordToggles();

  const globalAlert = document.getElementById('profile-global-alert');

  // Referencias de pestañas
  const tabButtons = Array.from(document.querySelectorAll('[data-tab]'));
  const panels = {
    cuenta: document.getElementById('panel-cuenta'),
    estilo: document.getElementById('panel-estilo'),
    preferencias: document.getElementById('panel-preferencias'),
    cuestionario: document.getElementById('panel-cuestionario'),
  };

  function activateTab(tabName) {
    const target = TAB_NAMES.includes(tabName) ? tabName : 'cuenta';
    for (const btn of tabButtons) {
      const isActive = btn.dataset.tab === target;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    }
    for (const [name, panel] of Object.entries(panels)) {
      panel.hidden = name !== target;
    }
    if (window.location.hash !== `#${target}`) {
      history.replaceState(null, '', `#${target}`);
    }
  }

  for (const btn of tabButtons) {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  }

  document.getElementById('btn-go-edit-prefs').addEventListener('click', () => activateTab('preferencias'));
  document.getElementById('btn-go-quiz').addEventListener('click', () => activateTab('cuestionario'));

  const initialHash = window.location.hash.replace('#', '');
  if (TAB_NAMES.includes(initialHash)) {
    activateTab(initialHash);
  }

  // Estado compartido de la página
  let currentProfile = null;
  let currentHistoryData = { currentSubmission: null, history: [] };

  // ── 1. MI CUENTA ──────────────────────────────────────────────────────────
  const avatarEl = document.getElementById('account-avatar-initials');
  const fullNameEl = document.getElementById('account-full-name');
  const emailDisplayEl = document.getElementById('account-email-display');
  const emailReadonlyEl = document.getElementById('account-email-readonly');
  const qBadgeEl = document.getElementById('account-questionnaire-badge');
  const accountForm = document.getElementById('account-form');
  const accountAlert = document.getElementById('account-alert');
  const accountSaveBtn = document.getElementById('account-save-btn');

  function renderAccountSection() {
    avatarEl.textContent = getInitials(currentUser.name, currentUser.lastName);
    fullNameEl.textContent = `${currentUser.name} ${currentUser.lastName}`;
    emailDisplayEl.textContent = currentUser.email;
    emailReadonlyEl.value = currentUser.email;
    accountForm.name.value = currentUser.name;
    accountForm.lastName.value = currentUser.lastName;

    const status = currentProfile?.questionnaireStatus || currentUser.questionnaireStatus || 'pending';
    qBadgeEl.textContent = `Cuestionario: ${getQuestionnaireStatusLabel(status)}`;
    qBadgeEl.className = `badge ${
      status === 'completed' ? 'badge-success' : status === 'skipped' ? 'badge-warning' : 'badge-neutral'
    }`;
  }

  accountForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(accountForm);
    clearFormAlert(accountAlert);

    const name = accountForm.name.value.trim();
    const lastName = accountForm.lastName.value.trim();

    let hasErr = false;
    if (!name) {
      setFieldError(accountForm, 'name', 'El nombre es obligatorio.');
      hasErr = true;
    }
    if (!lastName) {
      setFieldError(accountForm, 'lastName', 'El apellido es obligatorio.');
      hasErr = true;
    }
    if (hasErr) return;

    setButtonLoading(accountSaveBtn, true, 'Guardando...');
    try {
      currentUser = await updateCurrentUser({ name, lastName });
      renderAccountSection();
      renderAppShell({ activeNav: 'profile', user: currentUser });
      showToast('Datos personales actualizados correctamente.', { type: 'success' });
    } catch (err) {
      const unmatched = applyApiValidationErrors(accountForm, err.details);
      if (unmatched.length || !err.details?.length) {
        showFormAlert(accountAlert, unmatched[0] || err.message, 'error');
      }
    } finally {
      setButtonLoading(accountSaveBtn, false);
    }
  });

  async function handleLogout(btn) {
    setButtonLoading(btn, true, 'Cerrando sesión...');
    try {
      await logoutUser();
      window.location.replace(ROUTES.LOGIN);
    } catch (err) {
      showFormAlert(globalAlert, err.message, 'error');
      setButtonLoading(btn, false);
    }
  }

  document.getElementById('btn-logout').addEventListener('click', (e) => handleLogout(e.currentTarget));
  document
    .getElementById('btn-logout-secondary')
    .addEventListener('click', (e) => handleLogout(e.currentTarget));

  // Modal de desactivación lógica
  const deactivateModal = document.getElementById('deactivate-modal');
  const deactivateForm = document.getElementById('deactivate-form');
  const deactivateAlert = document.getElementById('deactivate-alert');
  const deactivateConfirmBtn = document.getElementById('deactivate-confirm-btn');

  document.getElementById('btn-open-deactivate-modal').addEventListener('click', () => {
    deactivateForm.reset();
    clearFieldErrors(deactivateForm);
    clearFormAlert(deactivateAlert);
    openModal(deactivateModal);
  });

  deactivateForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(deactivateForm);
    clearFormAlert(deactivateAlert);

    const currentPassword = deactivateForm.currentPassword.value;
    if (!currentPassword) {
      setFieldError(deactivateForm, 'currentPassword', 'Ingresa tu contraseña actual.');
      return;
    }

    setButtonLoading(deactivateConfirmBtn, true, 'Desactivando...');
    try {
      await deactivateCurrentUser({ currentPassword });
      window.location.replace(ROUTES.WELCOME);
    } catch (err) {
      const unmatched = applyApiValidationErrors(deactivateForm, err.details);
      if (unmatched.length || !err.details?.length) {
        showFormAlert(deactivateAlert, unmatched[0] || err.message, 'error');
      }
      setButtonLoading(deactivateConfirmBtn, false);
    }
  });

  // ── 2. MI ESTILO (LECTURA: DECLARADAS VS INFERIDAS) ───────────────────────
  const declaredViewEl = document.getElementById('style-declared-view');
  const inferredViewEl = document.getElementById('style-inferred-view');

  function renderChipSection(label, items, { isColor = false, labelLookup = (v) => v } = {}) {
    const content =
      Array.isArray(items) && items.length > 0
        ? el(
            'div',
            { className: 'chip-group' },
            items.map((val) => {
              const children = isColor
                ? [createColorDot(val), el('span', { text: labelLookup(val) })]
                : [el('span', { text: labelLookup(val) })];
              return el('span', { className: 'chip chip-readonly text-sm' }, children);
            })
          )
        : el('p', { className: 'text-sm text-subtle', text: 'Sin especificar' });

    return el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
      el('span', { className: 'text-xs eyebrow', text: label }),
      content,
    ]);
  }

  function renderStyleReadonlySection() {
    clear(declaredViewEl);
    clear(inferredViewEl);

    const prefs = currentProfile?.declaredPreferences || {};

    declaredViewEl.appendChild(
      el('div', { className: 'card-lavender stack-sm', style: 'padding: var(--space-5);' }, [
        el('div', { className: 'row-between' }, [
          el('span', { className: 'eyebrow', text: 'Estilo principal' }),
          el('span', {
            className: 'font-mono text-xs text-muted',
            text: `Versión de perfil #${currentProfile?.version ?? 1}`,
          }),
        ]),
        el('h3', {
          style: 'font-size: 1.55rem; color: var(--color-primary);',
          text: getStyleLabel(currentProfile?.mainStyle),
        }),
      ])
    );

    declaredViewEl.appendChild(
      renderChipSection('Estilos secundarios', currentProfile?.secondaryStyles, {
        labelLookup: getStyleLabel,
      })
    );
    declaredViewEl.appendChild(
      renderChipSection('Sensaciones deseadas', prefs.desiredFeelings, {
        labelLookup: (v) => DESIRED_FEELINGS_LABELS[v] || v,
      })
    );
    declaredViewEl.appendChild(
      renderChipSection('Colores favoritos', prefs.preferredColors, {
        isColor: true,
        labelLookup: getColorLabel,
      })
    );
    declaredViewEl.appendChild(
      renderChipSection('Colores evitados', prefs.avoidedColors, {
        isColor: true,
        labelLookup: getColorLabel,
      })
    );
    declaredViewEl.appendChild(
      renderChipSection('Estilos evitados', prefs.avoidedStyles, {
        labelLookup: getStyleLabel,
      })
    );
    declaredViewEl.appendChild(
      el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
        el('span', { className: 'text-xs eyebrow', text: 'Importancia de la comodidad' }),
        el('p', {
          className: 'text-sm text-muted',
          text: prefs.comfortLevel
            ? COMFORT_LEVEL_LABELS[prefs.comfortLevel] || prefs.comfortLevel
            : 'Sin especificar',
        }),
      ])
    );
    declaredViewEl.appendChild(
      renderChipSection('Preferencias de ajuste y corte', prefs.preferredFits, {
        labelLookup: (v) => PREFERRED_FITS_LABELS[v] || v,
      })
    );
    declaredViewEl.appendChild(
      renderChipSection('Ocasiones frecuentes', prefs.frequentOccasions, {
        labelLookup: (v) => FREQUENT_OCCASIONS_LABELS[v] || v,
      })
    );
    declaredViewEl.appendChild(
      el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
        el('span', { className: 'text-xs eyebrow', text: 'Prendas o detalles a evitar' }),
        el('p', {
          className: 'text-sm text-muted',
          text: prefs.avoidedDetails || 'Sin especificar',
        }),
      ])
    );
    declaredViewEl.appendChild(
      el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
        el('span', { className: 'text-xs eyebrow', text: 'Objetivo principal de estilo' }),
        el('p', {
          className: 'text-sm text-muted',
          text: prefs.styleGoal || 'Sin especificar',
        }),
      ])
    );

    // Preferencias inferidas (estrictamente de solo lectura, calculadas desde valoraciones)
    const inferred = currentProfile?.inferredPreferences || {};
    const colorAffEntries =
      inferred.colorAffinities && typeof inferred.colorAffinities === 'object'
        ? Object.entries(inferred.colorAffinities)
            .filter(([, score]) => typeof score === 'number' && Number.isFinite(score))
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        : [];
    const styleAffEntries =
      inferred.styleAffinities && typeof inferred.styleAffinities === 'object'
        ? Object.entries(inferred.styleAffinities)
            .filter(([, score]) => typeof score === 'number' && Number.isFinite(score))
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        : [];
    const ratingsCount =
      typeof inferred.updatedFromRatingsCount === 'number' ? inferred.updatedFromRatingsCount : 0;

    if (colorAffEntries.length === 0 && styleAffEntries.length === 0 && ratingsCount === 0) {
      inferredViewEl.appendChild(
        el('div', { className: 'card stack-sm', style: 'padding: var(--space-4);' }, [
          el('p', {
            className: 'text-sm text-muted',
            style: 'margin: 0;',
            text: 'Aún no hay preferencias inferidas registradas. Cuando califiques tus outfits en Estilista o Mis outfits, ClawSET calculará afinidades graduales de colores y estilos sin sobrescribir tus preferencias declaradas.',
          }),
        ])
      );
    } else {
      inferredViewEl.appendChild(
        el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
          el('div', { className: 'row-between' }, [
            el('span', { className: 'text-xs eyebrow', text: 'Resumen de aprendizaje gradual' }),
            el('span', {
              className: 'badge badge-primary font-mono',
              text:
                ratingsCount === 1
                  ? 'Basado en 1 valoración'
                  : `Basado en ${ratingsCount} valoraciones`,
            }),
          ]),
          inferred.lastUpdatedAt
            ? el('span', {
                className: 'text-xs text-subtle',
                text: `Última actualización: ${formatDateEs(inferred.lastUpdatedAt)}`,
              })
            : null,
          el('p', {
            className: 'text-xs text-muted',
            style: 'margin: 0;',
            text: 'Estas afinidades se recalculan solo a partir de tus valoraciones explícitas y nunca modifican tus preferencias declaradas.',
          }),
        ])
      );

      if (colorAffEntries.length > 0) {
        inferredViewEl.appendChild(
          el('div', { className: 'card stack-sm', style: 'padding: var(--space-4);' }, [
            el('span', { className: 'text-xs eyebrow', text: 'Afinidades de colores inferidas' }),
            el(
              'div',
              { className: 'chip-group' },
              colorAffEntries.map(([colorCode, score]) =>
                el('span', { className: 'chip chip-readonly text-xs' }, [
                  createColorDot(colorCode),
                  el('span', { text: `${getColorLabel(colorCode)} · ${Math.round(score * 100)} %` }),
                ])
              )
            ),
          ])
        );
      }

      if (styleAffEntries.length > 0) {
        inferredViewEl.appendChild(
          el('div', { className: 'card stack-sm', style: 'padding: var(--space-4);' }, [
            el('span', { className: 'text-xs eyebrow', text: 'Afinidades de estilos inferidas' }),
            el(
              'div',
              { className: 'chip-group' },
              styleAffEntries.map(([styleCode, score]) =>
                el('span', {
                  className: 'chip chip-readonly text-xs',
                  text: `${getStyleLabel(styleCode)} · ${Math.round(score * 100)} %`,
                })
              )
            ),
          ])
        );
      }

      if (colorAffEntries.length === 0 && styleAffEntries.length === 0 && ratingsCount > 0) {
        inferredViewEl.appendChild(
          el('div', { className: 'card stack-sm', style: 'padding: var(--space-4);' }, [
            el('p', {
              className: 'text-sm text-muted',
              style: 'margin: 0;',
              text: 'Tus valoraciones registradas hasta ahora fueron contextuales (por clima u ocasión) o sin motivos de color/estilo, por lo que todavía no hay ajustes de afinidad personal.',
            }),
          ])
        );
      }
    }
  }

  // ── 3. EDITAR PREFERENCIAS DECLARADAS ─────────────────────────────────────
  const prefsForm = document.getElementById('prefs-form');
  const prefsAlert = document.getElementById('prefs-alert');
  const prefsSaveBtn = document.getElementById('prefs-save-btn');
  const mainStyleSelect = document.getElementById('pref-main-style');
  const comfortSelect = document.getElementById('pref-comfort-level');
  const avoidedDetailsInput = document.getElementById('pref-avoided-details');
  const styleGoalInput = document.getElementById('pref-style-goal');
  const avoidedDetailsCount = document.getElementById('pref-avoided-details-count');
  const styleGoalCount = document.getElementById('pref-style-goal-count');

  // Poblar selects estáticos de catálogos oficiales
  function populateSelect(selectEl, catalog, emptyLabel) {
    clear(selectEl);
    selectEl.appendChild(el('option', { value: '', text: emptyLabel }));
    for (const item of catalog) {
      selectEl.appendChild(el('option', { value: item.value, text: item.label }));
    }
  }

  populateSelect(mainStyleSelect, STYLE_CATALOG, 'Sin definir');
  populateSelect(comfortSelect, COMFORT_LEVEL_CATALOG, 'Sin definir');

  const editState = {
    mainStyle: null,
    secondaryStyles: [],
    desiredFeelings: [],
    preferredColors: [],
    avoidedColors: [],
    avoidedStyles: [],
    comfortLevel: null,
    preferredFits: [],
    frequentOccasions: [],
    avoidedDetails: '',
    styleGoal: '',
  };

  function syncEditStateFromProfile() {
    const prefs = currentProfile?.declaredPreferences || {};
    editState.mainStyle = currentProfile?.mainStyle || null;
    editState.secondaryStyles = [...(currentProfile?.secondaryStyles || [])];
    editState.desiredFeelings = [...(prefs.desiredFeelings || [])];
    editState.preferredColors = [...(prefs.preferredColors || [])];
    editState.avoidedColors = [...(prefs.avoidedColors || [])];
    editState.avoidedStyles = [...(prefs.avoidedStyles || [])];
    editState.comfortLevel = prefs.comfortLevel || null;
    editState.preferredFits = [...(prefs.preferredFits || [])];
    editState.frequentOccasions = [...(prefs.frequentOccasions || [])];
    editState.avoidedDetails = prefs.avoidedDetails || '';
    editState.styleGoal = prefs.styleGoal || '';

    mainStyleSelect.value = editState.mainStyle || '';
    comfortSelect.value = editState.comfortLevel || '';
    avoidedDetailsInput.value = editState.avoidedDetails;
    styleGoalInput.value = editState.styleGoal;
    avoidedDetailsCount.textContent = `${editState.avoidedDetails.length} / ${PROFILE_LIMITS.MAX_FREE_TEXT_LENGTH}`;
    styleGoalCount.textContent = `${editState.styleGoal.length} / ${PROFILE_LIMITS.MAX_FREE_TEXT_LENGTH}`;

    renderPreferenceChipGroups();
  }

  function renderChipSelector(containerId, catalog, selectedList, { max = null, isColor = false, blockedSet = new Set(), onToggle }) {
    const container = document.getElementById(containerId);
    clear(container);

    for (const item of catalog) {
      const isSelected = selectedList.includes(item.value);
      const isBlocked = blockedSet.has(item.value);
      const isMaxReached = !isSelected && max !== null && selectedList.length >= max;

      const children = isColor
        ? [createColorDot(item.value), el('span', { text: item.label })]
        : [el('span', { text: item.label })];

      container.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
            disabled: isBlocked || isMaxReached,
            'aria-pressed': String(isSelected),
            onClick: () => onToggle(item.value),
          },
          children
        )
      );
    }
  }

  function renderPreferenceChipGroups() {
    document.getElementById('pref-secondary-count').textContent = `${editState.secondaryStyles.length} / ${PROFILE_LIMITS.MAX_SECONDARY_STYLES}`;
    document.getElementById('pref-fits-count').textContent = `${editState.preferredFits.length} / ${PROFILE_LIMITS.MAX_PREFERRED_FITS}`;

    renderChipSelector('pref-secondary-styles', STYLE_CATALOG, editState.secondaryStyles, {
      max: PROFILE_LIMITS.MAX_SECONDARY_STYLES,
      blockedSet: new Set(editState.mainStyle ? [editState.mainStyle] : []),
      onToggle: (val) => {
        if (editState.secondaryStyles.includes(val)) {
          editState.secondaryStyles = editState.secondaryStyles.filter((v) => v !== val);
        } else if (editState.secondaryStyles.length < PROFILE_LIMITS.MAX_SECONDARY_STYLES) {
          editState.secondaryStyles = [...editState.secondaryStyles, val];
          editState.avoidedStyles = editState.avoidedStyles.filter((v) => v !== val);
        }
        renderPreferenceChipGroups();
      },
    });

    renderChipSelector('pref-desired-feelings', DESIRED_FEELINGS_CATALOG, editState.desiredFeelings, {
      onToggle: (val) => {
        editState.desiredFeelings = editState.desiredFeelings.includes(val)
          ? editState.desiredFeelings.filter((v) => v !== val)
          : [...editState.desiredFeelings, val];
        renderPreferenceChipGroups();
      },
    });

    renderChipSelector('pref-preferred-colors', COLOR_CATALOG, editState.preferredColors, {
      isColor: true,
      onToggle: (val) => {
        if (editState.preferredColors.includes(val)) {
          editState.preferredColors = editState.preferredColors.filter((v) => v !== val);
        } else {
          editState.preferredColors = [...editState.preferredColors, val];
          editState.avoidedColors = editState.avoidedColors.filter((v) => v !== val);
        }
        renderPreferenceChipGroups();
      },
    });

    renderChipSelector('pref-avoided-colors', COLOR_CATALOG, editState.avoidedColors, {
      isColor: true,
      blockedSet: new Set(editState.preferredColors),
      onToggle: (val) => {
        editState.avoidedColors = editState.avoidedColors.includes(val)
          ? editState.avoidedColors.filter((v) => v !== val)
          : [...editState.avoidedColors, val];
        renderPreferenceChipGroups();
      },
    });

    renderChipSelector('pref-avoided-styles', STYLE_CATALOG, editState.avoidedStyles, {
      blockedSet: new Set([
        ...(editState.mainStyle ? [editState.mainStyle] : []),
        ...editState.secondaryStyles,
      ]),
      onToggle: (val) => {
        editState.avoidedStyles = editState.avoidedStyles.includes(val)
          ? editState.avoidedStyles.filter((v) => v !== val)
          : [...editState.avoidedStyles, val];
        renderPreferenceChipGroups();
      },
    });

    renderChipSelector('pref-preferred-fits', PREFERRED_FITS_CATALOG, editState.preferredFits, {
      max: PROFILE_LIMITS.MAX_PREFERRED_FITS,
      onToggle: (val) => {
        if (editState.preferredFits.includes(val)) {
          editState.preferredFits = editState.preferredFits.filter((v) => v !== val);
        } else if (editState.preferredFits.length < PROFILE_LIMITS.MAX_PREFERRED_FITS) {
          editState.preferredFits = [...editState.preferredFits, val];
        }
        renderPreferenceChipGroups();
      },
    });

    renderChipSelector('pref-frequent-occasions', FREQUENT_OCCASIONS_CATALOG, editState.frequentOccasions, {
      onToggle: (val) => {
        editState.frequentOccasions = editState.frequentOccasions.includes(val)
          ? editState.frequentOccasions.filter((v) => v !== val)
          : [...editState.frequentOccasions, val];
        renderPreferenceChipGroups();
      },
    });
  }

  mainStyleSelect.addEventListener('change', () => {
    editState.mainStyle = mainStyleSelect.value || null;
    if (editState.mainStyle) {
      editState.secondaryStyles = editState.secondaryStyles.filter((s) => s !== editState.mainStyle);
      editState.avoidedStyles = editState.avoidedStyles.filter((s) => s !== editState.mainStyle);
    }
    renderPreferenceChipGroups();
  });

  comfortSelect.addEventListener('change', () => {
    editState.comfortLevel = comfortSelect.value || null;
  });

  avoidedDetailsInput.addEventListener('input', () => {
    editState.avoidedDetails = avoidedDetailsInput.value;
    avoidedDetailsCount.textContent = `${editState.avoidedDetails.length} / ${PROFILE_LIMITS.MAX_FREE_TEXT_LENGTH}`;
  });

  styleGoalInput.addEventListener('input', () => {
    editState.styleGoal = styleGoalInput.value;
    styleGoalCount.textContent = `${editState.styleGoal.length} / ${PROFILE_LIMITS.MAX_FREE_TEXT_LENGTH}`;
  });

  document.getElementById('prefs-reset-btn').addEventListener('click', () => {
    clearFieldErrors(prefsForm);
    clearFormAlert(prefsAlert);
    syncEditStateFromProfile();
    showToast('Se restablecieron los valores guardados.');
  });

  prefsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(prefsForm);
    clearFormAlert(prefsAlert);

    const trimmedDetails = editState.avoidedDetails.trim();
    const trimmedGoal = editState.styleGoal.trim();

    const payload = {
      mainStyle: editState.mainStyle,
      secondaryStyles: editState.secondaryStyles,
      declaredPreferences: {
        desiredFeelings: editState.desiredFeelings,
        preferredColors: editState.preferredColors,
        avoidedColors: editState.avoidedColors,
        avoidedStyles: editState.avoidedStyles,
        comfortLevel: editState.comfortLevel,
        preferredFits: editState.preferredFits,
        avoidedDetails: trimmedDetails.length > 0 ? trimmedDetails : null,
        frequentOccasions: editState.frequentOccasions,
        styleGoal: trimmedGoal.length > 0 ? trimmedGoal : null,
      },
    };

    setButtonLoading(prefsSaveBtn, true, 'Guardando...');
    try {
      currentProfile = await updateProfile(payload);
      renderStyleReadonlySection();
      syncEditStateFromProfile();
      showToast('Preferencias declaradas actualizadas correctamente.', { type: 'success' });
    } catch (err) {
      const unmatched = applyApiValidationErrors(prefsForm, err.details);
      if (unmatched.length || !err.details?.length) {
        showFormAlert(prefsAlert, unmatched[0] || err.message, 'error');
      }
    } finally {
      setButtonLoading(prefsSaveBtn, false);
    }
  });

  // ── 4. CUESTIONARIO E HISTORIAL DE ENVÍOS ─────────────────────────────────
  const historyListEl = document.getElementById('questionnaire-history-list');
  const btnToggleRetake = document.getElementById('btn-toggle-retake');
  const btnCancelRetake = document.getElementById('btn-cancel-retake');
  const retakeBox = document.getElementById('retake-wizard-box');
  const retakeCounter = document.getElementById('retake-counter');
  const retakeProgressFill = document.getElementById('retake-progress-fill');
  const retakeQuestionContainer = document.getElementById('retake-question-container');
  const retakeError = document.getElementById('retake-error');
  const btnRetakePrev = document.getElementById('btn-retake-prev');
  const btnRetakeNext = document.getElementById('btn-retake-next');
  const btnRetakeSubmit = document.getElementById('btn-retake-submit');

  let retakeWizard = null;
  let retakeIndex = 0;

  function renderSubmissionCard(submission) {
    const isCurrent = Boolean(submission.isCurrent);
    const items = (submission.responses || []).map((resp) => {
      const answerText =
        resp.text !== null && resp.text !== undefined
          ? resp.text
          : (resp.options || []).map((o) => o.label || o.value).join(', ');

      return el('div', { className: 'stack-sm', style: 'gap: 0.15rem;' }, [
        el('span', { className: 'text-xs text-subtle', text: resp.questionStatement || resp.questionCode }),
        el('span', { className: 'text-sm', text: answerText || '—' }),
      ]);
    });

    return el('article', { className: `history-card${isCurrent ? ' is-current' : ''}` }, [
      el('div', { className: 'row-between' }, [
        el('div', { className: 'row-wrap', style: 'gap: 0.5rem;' }, [
          el('span', {
            className: `badge ${isCurrent ? 'badge-primary' : 'badge-neutral'}`,
            text: isCurrent ? 'Vigente' : 'Histórico (solo lectura)',
          }),
          el('span', {
            className: 'font-mono text-xs text-subtle',
            text: `Envío #${submission.submissionId} · v${submission.version}`,
          }),
        ]),
        el('span', {
          className: 'text-xs text-muted',
          text: formatDateEs(submission.submittedAt),
        }),
      ]),
      el('div', { className: 'form-grid-2', style: 'gap: var(--space-3);' }, items),
    ]);
  }

  function renderHistorySection() {
    clear(historyListEl);
    const { currentSubmission, history } = currentHistoryData;
    const all = [
      ...(currentSubmission ? [currentSubmission] : []),
      ...(Array.isArray(history) ? history : []),
    ];

    if (all.length === 0) {
      historyListEl.appendChild(
        el('div', { className: 'empty-state' }, [
          el('p', {
            className: 'text-muted',
            text: 'Todavía no has enviado ningún cuestionario de estilo. Puedes responderlo ahora usando el botón superior.',
          }),
        ])
      );
      return;
    }

    for (const sub of all) {
      historyListEl.appendChild(renderSubmissionCard(sub));
    }
  }

  function renderRetakeQuestion() {
    if (!retakeWizard) return;
    const total = retakeWizard.questions.length;
    const q = retakeWizard.questions[retakeIndex];
    const pct = Math.round(((retakeIndex + 1) / total) * 100);

    retakeCounter.textContent = `Pregunta ${retakeIndex + 1} de ${total}`;
    retakeProgressFill.style.width = `${pct}%`;
    clearFormAlert(retakeError);

    retakeWizard.renderQuestion(retakeQuestionContainer, q, {
      onChange: () => clearFormAlert(retakeError),
    });

    btnRetakePrev.disabled = retakeIndex === 0;
    const isLast = retakeIndex === total - 1;
    btnRetakeNext.hidden = isLast;
    btnRetakeSubmit.hidden = !isLast;
  }

  btnToggleRetake.addEventListener('click', async () => {
    clearFormAlert(globalAlert);
    setButtonLoading(btnToggleRetake, true, 'Cargando...');
    try {
      const qDto = await getQuestionnaire();
      retakeWizard = createQuestionnaireState(qDto);
      retakeIndex = 0;
      retakeBox.hidden = false;
      renderRetakeQuestion();
    } catch (err) {
      showFormAlert(globalAlert, err.message, 'error');
    } finally {
      setButtonLoading(btnToggleRetake, false);
    }
  });

  btnCancelRetake.addEventListener('click', () => {
    retakeBox.hidden = true;
    clearFormAlert(retakeError);
  });

  btnRetakePrev.addEventListener('click', () => {
    if (retakeIndex > 0) {
      retakeIndex -= 1;
      renderRetakeQuestion();
    }
  });

  btnRetakeNext.addEventListener('click', () => {
    if (!retakeWizard) return;
    const errMsg = retakeWizard.validateQuestion(retakeWizard.questions[retakeIndex]);
    if (errMsg) {
      showFormAlert(retakeError, errMsg, 'error');
      return;
    }
    if (retakeIndex < retakeWizard.questions.length - 1) {
      retakeIndex += 1;
      renderRetakeQuestion();
    }
  });

  btnRetakeSubmit.addEventListener('click', async () => {
    if (!retakeWizard) return;
    clearFormAlert(retakeError);

    const issue = retakeWizard.validateAll();
    if (issue) {
      retakeIndex = issue.index;
      renderRetakeQuestion();
      showFormAlert(retakeError, issue.message, 'error');
      return;
    }

    setButtonLoading(btnRetakeSubmit, true, 'Guardando envío...');
    try {
      await submitQuestionnaireResponses(retakeWizard.buildSubmissionPayload());
      const [freshProfile, freshHistory] = await Promise.all([
        getProfile(),
        getQuestionnaireResponses({ includeHistory: true }),
      ]);
      currentProfile = freshProfile;
      currentHistoryData = freshHistory;
      currentUser.questionnaireStatus = freshProfile.questionnaireStatus;
      currentUser.onboardingCompleted = freshProfile.onboardingCompleted;

      retakeBox.hidden = true;
      renderAccountSection();
      renderStyleReadonlySection();
      syncEditStateFromProfile();
      renderHistorySection();
      showToast('Nuevo envío del cuestionario guardado correctamente.', { type: 'success' });
    } catch (err) {
      showFormAlert(retakeError, err.details?.[0]?.message || err.message, 'error');
    } finally {
      setButtonLoading(btnRetakeSubmit, false);
    }
  });

  // Carga inicial paralela
  try {
    const [profile, historyData] = await Promise.all([
      getProfile(),
      getQuestionnaireResponses({ includeHistory: true }),
    ]);
    currentProfile = profile;
    currentHistoryData = historyData;

    renderAccountSection();
    renderStyleReadonlySection();
    syncEditStateFromProfile();
    renderHistorySection();
  } catch (err) {
    showFormAlert(globalAlert, err.message || 'No se pudo cargar tu perfil.', 'error');
  }
}

init();
