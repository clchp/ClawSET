import {
  COLOR_CATALOG,
  ROUTES,
  SEASON_CATALOG,
  STYLE_CATALOG,
  UPLOAD_RULES,
  getColorLabel,
  getSeasonLabel,
  getStyleLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  applyApiValidationErrors,
  clear,
  clearFieldErrors,
  clearFormAlert,
  createColorDot,
  el,
  formatBytes,
  renderAppShell,
  setButtonLoading,
  setFieldError,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import {
  analyzeGarmentImage,
  createGarment,
  listCategories,
  listSubcategories,
  uploadTemporaryGarmentImage,
} from '../services/wardrobe.service.js';

function validateSelectedFile(file) {
  if (!file) {
    return 'Selecciona una fotografía para continuar.';
  }

  const lowerName = (file.name || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();

  if (mime === 'image/svg+xml' || lowerName.endsWith('.svg')) {
    return 'No se admiten archivos SVG. Usa una fotografía en formato JPEG, PNG o WebP.';
  }

  const hasAllowedMime = UPLOAD_RULES.ALLOWED_MIME_TYPES.includes(mime);
  const hasAllowedExt = UPLOAD_RULES.ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  if (!hasAllowedMime && !hasAllowedExt) {
    return 'Formato no permitido. Solo se admiten imágenes JPEG, PNG o WebP.';
  }

  if (file.size === 0) {
    return 'El archivo seleccionado está vacío.';
  }

  if (file.size > UPLOAD_RULES.MAX_BYTES) {
    return `La fotografía supera el tamaño máximo permitido de 5 MB (tamaño actual: ${formatBytes(file.size)}).`;
  }

  return null;
}

async function init() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  renderAppShell({ activeNav: 'wardrobe', user });

  const globalAlert = document.getElementById('garment-form-alert');
  const uploadAlert = document.getElementById('upload-alert');
  const dropzone = document.getElementById('upload-dropzone');
  const dropzoneTitle = document.getElementById('upload-dropzone-title');
  const fileInput = document.getElementById('garment-file-input');
  const previewPanel = document.getElementById('upload-preview-panel');
  const previewImg = document.getElementById('upload-preview-img');
  const uploadMetaText = document.getElementById('upload-meta-text');
  const btnReplacePhoto = document.getElementById('btn-replace-photo');
  const btnAnalyzeAi = document.getElementById('btn-analyze-ai');
  const aiAnalysisAlert = document.getElementById('ai-analysis-alert');
  const aiSuggestionsPanel = document.getElementById('ai-suggestions-panel');

  const form = document.getElementById('create-garment-form');
  const categorySelect = document.getElementById('garment-category');
  const subcategorySelect = document.getElementById('garment-subcategory');
  const descInput = document.getElementById('garment-description');
  const descCount = document.getElementById('garment-desc-count');
  const submitBtn = document.getElementById('garment-submit-btn');

  // Estado local del formulario
  const state = {
    upload: null, // { uploadId, mimeType, sizeBytes, expiresAt, imageUrl }
    uploading: false,
    analyzing: false,
    aiSuggestions: null,
    mainColor: '',
    secondaryColors: [],
    associatedStyles: [],
    seasons: [],
  };

  function resetAiState() {
    state.aiSuggestions = null;
    clearFormAlert(aiAnalysisAlert);
    clear(aiSuggestionsPanel);
    aiSuggestionsPanel.hidden = true;
    btnAnalyzeAi.disabled = false;
  }

  function resetUploadState() {
    state.upload = null;
    fileInput.value = '';
    previewImg.removeAttribute('src');
    previewPanel.hidden = true;
    dropzone.hidden = false;
    dropzoneTitle.textContent = 'Haz clic o arrastra una fotografía aquí';
    resetAiState();
  }

  async function processFileSelection(file) {
    clearFormAlert(uploadAlert);
    clearFormAlert(globalAlert);

    const validationError = validateSelectedFile(file);
    if (validationError) {
      fileInput.value = '';
      showFormAlert(uploadAlert, validationError, 'error');
      return;
    }

    state.uploading = true;
    dropzoneTitle.textContent = 'Subiendo y procesando imagen privada...';
    submitBtn.disabled = true;

    try {
      const uploaded = await uploadTemporaryGarmentImage(file);
      state.upload = uploaded;
      // Cargar la previsualización desde el endpoint privado real (con cookies same-origin)
      previewImg.src = `${uploaded.imageUrl}?t=${Date.now()}`;
      uploadMetaText.textContent = `${uploaded.mimeType.replace('image/', '').toUpperCase()} · ${formatBytes(uploaded.sizeBytes)}`;
      dropzone.hidden = true;
      previewPanel.hidden = false;
      showToast('Fotografía procesada y lista en almacenamiento privado.', { type: 'success' });
    } catch (err) {
      resetUploadState();
      showFormAlert(uploadAlert, err.message || 'No se pudo procesar la fotografía.', 'error');
    } finally {
      state.uploading = false;
      submitBtn.disabled = false;
    }
  }

  dropzone.addEventListener('click', () => {
    if (!state.uploading) fileInput.click();
  });

  dropzone.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && !state.uploading) {
      event.preventDefault();
      fileInput.click();
    }
  });

  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('is-dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('is-dragover');
  });

  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragover');
    if (state.uploading) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      processFileSelection(file);
    }
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) {
      processFileSelection(file);
    }
  });

  btnReplacePhoto.addEventListener('click', () => {
    resetUploadState();
    fileInput.click();
  });

  function renderAiSuggestionsSummary(suggested) {
    clear(aiSuggestionsPanel);

    aiSuggestionsPanel.appendChild(
      el('div', { className: 'row-between' }, [
        el('span', { className: 'badge badge-primary', text: 'Sugerencias aplicadas al formulario' }),
        el('span', { className: 'text-xs text-subtle', text: 'Confirmación requerida' }),
      ])
    );

    const rows = [];
    if (suggested.category) {
      rows.push({ label: 'Categoría sugerida', value: suggested.category });
    }
    if (suggested.subcategory) {
      rows.push({
        label: 'Tipo orientativo (no crea subcategorías)',
        value: suggested.subcategory,
      });
    }
    if (suggested.mainColor) {
      rows.push({ label: 'Color principal', value: getColorLabel(suggested.mainColor) });
    }
    if (Array.isArray(suggested.secondaryColors) && suggested.secondaryColors.length > 0) {
      rows.push({
        label: 'Colores secundarios',
        value: suggested.secondaryColors.map(getColorLabel).join(', '),
      });
    }
    if (suggested.pattern) {
      rows.push({ label: 'Estampado', value: suggested.pattern });
    }
    if (suggested.estimatedMaterial) {
      rows.push({
        label: 'Material (estimación visual — verifica)',
        value: suggested.estimatedMaterial,
      });
    }
    if (Array.isArray(suggested.associatedStyles) && suggested.associatedStyles.length > 0) {
      rows.push({
        label: 'Estilos sugeridos',
        value: suggested.associatedStyles.map(getStyleLabel).join(', '),
      });
    }
    if (Array.isArray(suggested.seasons) && suggested.seasons.length > 0) {
      rows.push({
        label: 'Temporadas sugeridas',
        value: suggested.seasons.map(getSeasonLabel).join(', '),
      });
    }

    if (rows.length === 0) {
      aiSuggestionsPanel.appendChild(
        el('p', {
          className: 'text-xs text-muted',
          text: 'No se pudieron estimar atributos con claridad. Puedes completar el formulario manualmente.',
        })
      );
    } else {
      const list = el('div', { className: 'stack-sm', style: 'gap: 0.35rem;' });
      for (const r of rows) {
        list.appendChild(
          el('div', { className: 'text-xs' }, [
            el('strong', { text: `${r.label}: ` }),
            el('span', { className: 'text-muted', text: r.value }),
          ])
        );
      }
      aiSuggestionsPanel.appendChild(list);
    }

    // Mostrar confianza solo si el proveedor entregó probabilidades calibradas numéricas
    if (suggested.confidence && typeof suggested.confidence === 'object') {
      const confItems = Object.entries(suggested.confidence)
        .filter(([, val]) => typeof val === 'number' && Number.isFinite(val))
        .map(([k, val]) => `${k}: ${Math.round(val * 100)}%`);
      if (confItems.length > 0) {
        aiSuggestionsPanel.appendChild(
          el('p', {
            className: 'text-xs font-mono text-subtle',
            text: `Confianza calibrada: ${confItems.join(' · ')}`,
          })
        );
      }
    }

    aiSuggestionsPanel.appendChild(
      el('p', {
        className: 'text-xs text-subtle',
        text: 'Puedes corregir cualquier campo del formulario antes de guardar tu prenda.',
      })
    );

    aiSuggestionsPanel.hidden = false;
  }

  async function applyAiSuggestionsToForm(suggested) {
    if (!suggested || typeof suggested !== 'object') return;

    if (suggested.suggestedCategoryId) {
      categorySelect.value = String(suggested.suggestedCategoryId);
      // Carga subcategorías existentes sin seleccionar ni crear ninguna automáticamente
      await loadSubcategoriesFor(categorySelect.value);
    }

    if (suggested.mainColor) {
      state.mainColor = suggested.mainColor;
    }

    if (Array.isArray(suggested.secondaryColors)) {
      state.secondaryColors = suggested.secondaryColors.filter((c) => c !== state.mainColor);
    }

    if (Array.isArray(suggested.associatedStyles)) {
      state.associatedStyles = [...suggested.associatedStyles];
    }

    if (Array.isArray(suggested.seasons)) {
      state.seasons = [...suggested.seasons];
    }

    if (suggested.estimatedMaterial) {
      form.material.value = suggested.estimatedMaterial;
    }

    if (suggested.pattern) {
      form.pattern.value = suggested.pattern;
    }

    // Sugerir un nombre inicial editable solo si el campo nombre aún está vacío
    if (!form.name.value.trim() && suggested.subcategory) {
      const colorText = suggested.mainColor ? ` ${getColorLabel(suggested.mainColor).toLowerCase()}` : '';
      form.name.value = `${suggested.subcategory}${colorText}`.slice(0, 150);
    }

    renderAttributeChips();
  }

  btnAnalyzeAi.addEventListener('click', async () => {
    if (!state.upload?.uploadId || state.analyzing || state.uploading) return;

    clearFormAlert(aiAnalysisAlert);
    clearFormAlert(uploadAlert);
    clearFormAlert(globalAlert);

    state.analyzing = true;
    setButtonLoading(btnAnalyzeAi, true, 'Analizando fotografía...');

    try {
      const result = await analyzeGarmentImage(state.upload.uploadId);
      const suggested = result?.suggestedAttributes || null;
      state.aiSuggestions = suggested;
      await applyAiSuggestionsToForm(suggested);
      renderAiSuggestionsSummary(suggested || {});
      showToast('Sugerencias listas. Revisa y confirma los campos antes de guardar.', {
        type: 'success',
      });
    } catch (err) {
      if (err.code === 'UPLOAD_NOT_AVAILABLE') {
        resetUploadState();
        showFormAlert(
          uploadAlert,
          'La fotografía temporal expiró o ya fue utilizada. Vuelve a subir la imagen para continuar.',
          'warning'
        );
      } else if (err.status === 429) {
        showFormAlert(
          aiAnalysisAlert,
          err.message || 'Has alcanzado el límite de análisis con IA. Puedes completar los atributos manualmente.',
          'warning'
        );
      } else {
        showFormAlert(
          aiAnalysisAlert,
          err.message ||
            'No se pudo analizar la fotografía con IA en este momento. Tu imagen sigue cargada y puedes completar los datos manualmente.',
          'warning'
        );
      }
    } finally {
      state.analyzing = false;
      setButtonLoading(btnAnalyzeAi, false);
    }
  });

  // Renderizado de chips de atributos cerrados
  function renderAttributeChips() {
    // Color principal (single choice)
    const mainColorBox = document.getElementById('garment-main-color-chips');
    clear(mainColorBox);
    for (const color of COLOR_CATALOG) {
      const isSelected = state.mainColor === color.value;
      mainColorBox.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
            'aria-pressed': String(isSelected),
            onClick: () => {
              state.mainColor = color.value;
              state.secondaryColors = state.secondaryColors.filter((c) => c !== color.value);
              renderAttributeChips();
            },
          },
          [createColorDot(color.value), el('span', { text: color.label })]
        )
      );
    }

    // Colores secundarios (multi choice, excluye mainColor)
    const secColorBox = document.getElementById('garment-secondary-color-chips');
    clear(secColorBox);
    for (const color of COLOR_CATALOG) {
      const isSelected = state.secondaryColors.includes(color.value);
      const isMain = state.mainColor === color.value;
      secColorBox.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
            disabled: isMain,
            'aria-pressed': String(isSelected),
            onClick: () => {
              state.secondaryColors = isSelected
                ? state.secondaryColors.filter((c) => c !== color.value)
                : [...state.secondaryColors, color.value];
              renderAttributeChips();
            },
          },
          [createColorDot(color.value), el('span', { text: color.label })]
        )
      );
    }

    // Estilos asociados (10 oficiales, incluyendo streetwear -> Urbano)
    const stylesBox = document.getElementById('garment-styles-chips');
    clear(stylesBox);
    for (const style of STYLE_CATALOG) {
      const isSelected = state.associatedStyles.includes(style.value);
      stylesBox.appendChild(
        el('button', {
          type: 'button',
          className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
          'aria-pressed': String(isSelected),
          text: style.label,
          onClick: () => {
            state.associatedStyles = isSelected
              ? state.associatedStyles.filter((s) => s !== style.value)
              : [...state.associatedStyles, style.value];
            renderAttributeChips();
          },
        })
      );
    }

    // Temporadas (5 oficiales)
    const seasonsBox = document.getElementById('garment-seasons-chips');
    clear(seasonsBox);
    for (const season of SEASON_CATALOG) {
      const isSelected = state.seasons.includes(season.value);
      seasonsBox.appendChild(
        el('button', {
          type: 'button',
          className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
          'aria-pressed': String(isSelected),
          text: season.label,
          onClick: () => {
            state.seasons = isSelected
              ? state.seasons.filter((s) => s !== season.value)
              : [...state.seasons, season.value];
            renderAttributeChips();
          },
        })
      );
    }
  }

  renderAttributeChips();

  descInput.addEventListener('input', () => {
    descCount.textContent = `${descInput.value.length} / 1000`;
  });

  async function loadSubcategoriesFor(categoryId) {
    clear(subcategorySelect);
    if (!categoryId) {
      subcategorySelect.disabled = true;
      subcategorySelect.appendChild(el('option', { value: '', text: 'Ninguna' }));
      return;
    }

    subcategorySelect.disabled = true;
    subcategorySelect.appendChild(el('option', { value: '', text: 'Cargando...' }));
    try {
      const list = await listSubcategories(categoryId);
      clear(subcategorySelect);
      subcategorySelect.appendChild(
        el('option', {
          value: '',
          text: list.length > 0 ? 'Sin subcategoría' : 'Sin subcategorías disponibles',
        })
      );
      for (const sc of list) {
        subcategorySelect.appendChild(el('option', { value: String(sc.id), text: sc.name }));
      }
      subcategorySelect.disabled = list.length === 0;
    } catch {
      clear(subcategorySelect);
      subcategorySelect.appendChild(el('option', { value: '', text: 'Sin subcategoría' }));
      subcategorySelect.disabled = true;
    }
  }

  categorySelect.addEventListener('change', () => {
    loadSubcategoriesFor(categorySelect.value);
  });

  // Cargar las 7 categorías fijas
  try {
    const categories = await listCategories();
    for (const cat of categories) {
      categorySelect.appendChild(el('option', { value: String(cat.id), text: cat.name }));
    }
  } catch (err) {
    showFormAlert(globalAlert, err.message || 'No se pudieron cargar las categorías.', 'error');
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(form);
    clearFormAlert(globalAlert);
    clearFormAlert(uploadAlert);

    const name = form.name.value.trim();
    const categoryId = form.categoryId.value;
    const subcategoryId = form.subcategoryId.value || null;
    const material = form.material.value.trim();
    const pattern = form.pattern.value.trim();
    const description = form.description.value.trim();

    let hasErr = false;
    if (!state.upload?.uploadId) {
      showFormAlert(uploadAlert, 'Debes subir primero una fotografía válida de la prenda.', 'error');
      hasErr = true;
    }
    if (!name) {
      setFieldError(form, 'name', 'El nombre de la prenda es obligatorio.');
      hasErr = true;
    }
    if (!categoryId) {
      setFieldError(form, 'categoryId', 'Selecciona una de las siete categorías principales.');
      hasErr = true;
    }
    if (!state.mainColor) {
      setFieldError(form, 'mainColor', 'Selecciona el color principal de la prenda.');
      hasErr = true;
    }

    if (hasErr) return;

    const payload = {
      uploadId: String(state.upload.uploadId),
      name,
      categoryId: String(categoryId),
      subcategoryId: subcategoryId ? String(subcategoryId) : null,
      mainColor: state.mainColor,
      secondaryColors: state.secondaryColors,
      associatedStyles: state.associatedStyles,
      seasons: state.seasons,
      material: material.length > 0 ? material : null,
      pattern: pattern.length > 0 ? pattern : null,
      description: description.length > 0 ? description : null,
    };

    setButtonLoading(submitBtn, true, 'Guardando prenda...');
    try {
      const created = await createGarment(payload);
      window.location.replace(`${ROUTES.GARMENT_DETAIL}?id=${encodeURIComponent(created.id)}`);
    } catch (err) {
      if (err.code === 'UPLOAD_NOT_AVAILABLE') {
        resetUploadState();
        showFormAlert(
          uploadAlert,
          'La fotografía temporal expiró o ya fue utilizada. Vuelve a subir la imagen; tus datos escritos se conservan.',
          'warning'
        );
      } else {
        const unmatched = applyApiValidationErrors(form, err.details);
        if (unmatched.length || !err.details?.length) {
          showFormAlert(globalAlert, unmatched[0] || err.message, 'error');
        }
      }
      setButtonLoading(submitBtn, false);
    }
  });
}

init();
