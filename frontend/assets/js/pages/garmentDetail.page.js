import {
  COLOR_CATALOG,
  ROUTES,
  SEASON_CATALOG,
  STYLE_CATALOG,
  getColorLabel,
  getGarmentStatusLabel,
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
  formatDateEs,
  openModal,
  renderAppShell,
  setButtonLoading,
  setFieldError,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import {
  deleteGarment,
  getGarmentById,
  listCategories,
  listSubcategories,
  updateGarment,
  updateGarmentStatus,
} from '../services/wardrobe.service.js';

async function init() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  renderAppShell({ activeNav: 'wardrobe', user });

  const params = new URLSearchParams(window.location.search);
  const garmentId = params.get('id');

  const errorStateEl = document.getElementById('detail-error-state');
  const errorTitleEl = document.getElementById('detail-error-title');
  const errorMessageEl = document.getElementById('detail-error-message');
  const detailContentEl = document.getElementById('detail-content');

  if (!garmentId || !/^\d+$/.test(garmentId)) {
    errorTitleEl.textContent = 'Identificador de prenda inválido';
    errorMessageEl.textContent = 'No se indicó una prenda válida para consultar.';
    errorStateEl.hidden = false;
    return;
  }

  const imageEl = document.getElementById('detail-image');
  const statusBadgeEl = document.getElementById('detail-status-badge');
  const createdAtEl = document.getElementById('detail-created-at');
  const categoryLabelEl = document.getElementById('detail-category-label');
  const nameEl = document.getElementById('detail-name');
  const attributesEl = document.getElementById('detail-attributes');
  const btnToggleStatus = document.getElementById('btn-toggle-status');

  const viewCard = document.getElementById('detail-view-card');
  const editCard = document.getElementById('detail-edit-card');
  const editForm = document.getElementById('edit-garment-form');
  const editAlert = document.getElementById('edit-garment-alert');
  const editCategorySelect = document.getElementById('edit-category');
  const editSubcategorySelect = document.getElementById('edit-subcategory');
  const editSaveBtn = document.getElementById('edit-save-btn');

  const deleteModal = document.getElementById('delete-garment-modal');
  const deleteNameEl = document.getElementById('delete-garment-name');
  const deleteAlertEl = document.getElementById('delete-garment-alert');
  const btnConfirmDelete = document.getElementById('btn-confirm-delete-garment');

  let garment = null;
  let categories = [];
  let categoryNameById = new Map();
  let subcategoryNameById = new Map();

  const editState = {
    mainColor: '',
    secondaryColors: [],
    associatedStyles: [],
    seasons: [],
  };

  async function loadSubcategoriesCache(categoryId) {
    subcategoryNameById = new Map();
    try {
      const list = await listSubcategories(categoryId);
      for (const sc of list) {
        subcategoryNameById.set(String(sc.id), sc.name);
      }
      return list;
    } catch {
      return [];
    }
  }

  async function populateEditSubcategories(categoryId, selectedSubcatId = '') {
    clear(editSubcategorySelect);
    const list = await loadSubcategoriesCache(categoryId);
    editSubcategorySelect.appendChild(
      el('option', {
        value: '',
        text: list.length > 0 ? 'Sin subcategoría' : 'Sin subcategorías disponibles',
      })
    );
    for (const sc of list) {
      editSubcategorySelect.appendChild(el('option', { value: String(sc.id), text: sc.name }));
    }
    editSubcategorySelect.disabled = list.length === 0;
    editSubcategorySelect.value = selectedSubcatId ? String(selectedSubcatId) : '';
  }

  function renderReadonlyDetails() {
    const isAvailable = garment.status === 'available';

    document.title = `${garment.name} — ClawSET`;
    imageEl.src = garment.imageUrl;
    imageEl.alt = `Fotografía de ${garment.name}`;

    statusBadgeEl.textContent = getGarmentStatusLabel(garment.status);
    statusBadgeEl.className = `badge ${isAvailable ? 'badge-success' : 'badge-neutral'}`;
    createdAtEl.textContent = `Registrada el ${formatDateEs(garment.createdAt)}`;

    const catName = categoryNameById.get(String(garment.categoryId)) || 'Categoría';
    const subcatName = garment.subcategoryId
      ? subcategoryNameById.get(String(garment.subcategoryId))
      : null;

    categoryLabelEl.textContent = subcatName ? `${catName} · ${subcatName}` : catName;
    nameEl.textContent = garment.name;

    btnToggleStatus.textContent = isAvailable
      ? 'Marcar como no disponible'
      : 'Marcar como disponible';

    clear(attributesEl);

    // Colores
    attributesEl.appendChild(
      el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
        el('span', { className: 'text-xs eyebrow', text: 'Colores' }),
        el('div', { className: 'chip-group' }, [
          el('span', { className: 'chip chip-readonly' }, [
            createColorDot(garment.mainColor),
            el('span', { text: `${getColorLabel(garment.mainColor)} (principal)` }),
          ]),
          ...(garment.secondaryColors || []).map((c) =>
            el('span', { className: 'chip chip-readonly' }, [
              createColorDot(c),
              el('span', { text: getColorLabel(c) }),
            ])
          ),
        ]),
      ])
    );

    // Estilos asociados
    attributesEl.appendChild(
      el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
        el('span', { className: 'text-xs eyebrow', text: 'Estilos asociados' }),
        garment.associatedStyles?.length
          ? el(
              'div',
              { className: 'chip-group' },
              garment.associatedStyles.map((s) =>
                el('span', { className: 'chip chip-readonly', text: getStyleLabel(s) })
              )
            )
          : el('p', { className: 'text-sm text-subtle', text: 'Sin estilos asignados' }),
      ])
    );

    // Temporadas
    attributesEl.appendChild(
      el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
        el('span', { className: 'text-xs eyebrow', text: 'Temporadas' }),
        garment.seasons?.length
          ? el(
              'div',
              { className: 'chip-group' },
              garment.seasons.map((s) =>
                el('span', { className: 'chip chip-readonly', text: getSeasonLabel(s) })
              )
            )
          : el('p', { className: 'text-sm text-subtle', text: 'Sin temporadas asignadas' }),
      ])
    );

    // Material y estampado
    attributesEl.appendChild(
      el('div', { className: 'form-grid-2' }, [
        el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
          el('span', { className: 'text-xs eyebrow', text: 'Material' }),
          el('p', { className: 'text-sm text-muted', text: garment.material || 'Sin especificar' }),
        ]),
        el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
          el('span', { className: 'text-xs eyebrow', text: 'Estampado' }),
          el('p', { className: 'text-sm text-muted', text: garment.pattern || 'Sin especificar' }),
        ]),
      ])
    );

    // Descripción
    attributesEl.appendChild(
      el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
        el('span', { className: 'text-xs eyebrow', text: 'Descripción' }),
        el('p', {
          className: 'text-sm text-muted',
          text: garment.description || 'Sin notas adicionales.',
        }),
      ])
    );
  }

  function renderEditChips() {
    const mainBox = document.getElementById('edit-main-color-chips');
    clear(mainBox);
    for (const color of COLOR_CATALOG) {
      const isSelected = editState.mainColor === color.value;
      mainBox.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
            'aria-pressed': String(isSelected),
            onClick: () => {
              editState.mainColor = color.value;
              editState.secondaryColors = editState.secondaryColors.filter((c) => c !== color.value);
              renderEditChips();
            },
          },
          [createColorDot(color.value), el('span', { text: color.label })]
        )
      );
    }

    const secBox = document.getElementById('edit-secondary-color-chips');
    clear(secBox);
    for (const color of COLOR_CATALOG) {
      const isSelected = editState.secondaryColors.includes(color.value);
      const isMain = editState.mainColor === color.value;
      secBox.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
            disabled: isMain,
            'aria-pressed': String(isSelected),
            onClick: () => {
              editState.secondaryColors = isSelected
                ? editState.secondaryColors.filter((c) => c !== color.value)
                : [...editState.secondaryColors, color.value];
              renderEditChips();
            },
          },
          [createColorDot(color.value), el('span', { text: color.label })]
        )
      );
    }

    const stylesBox = document.getElementById('edit-styles-chips');
    clear(stylesBox);
    for (const style of STYLE_CATALOG) {
      const isSelected = editState.associatedStyles.includes(style.value);
      stylesBox.appendChild(
        el('button', {
          type: 'button',
          className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
          'aria-pressed': String(isSelected),
          text: style.label,
          onClick: () => {
            editState.associatedStyles = isSelected
              ? editState.associatedStyles.filter((s) => s !== style.value)
              : [...editState.associatedStyles, style.value];
            renderEditChips();
          },
        })
      );
    }

    const seasonsBox = document.getElementById('edit-seasons-chips');
    clear(seasonsBox);
    for (const season of SEASON_CATALOG) {
      const isSelected = editState.seasons.includes(season.value);
      seasonsBox.appendChild(
        el('button', {
          type: 'button',
          className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
          'aria-pressed': String(isSelected),
          text: season.label,
          onClick: () => {
            editState.seasons = isSelected
              ? editState.seasons.filter((s) => s !== season.value)
              : [...editState.seasons, season.value];
            renderEditChips();
          },
        })
      );
    }
  }

  async function openEditMode() {
    clearFieldErrors(editForm);
    clearFormAlert(editAlert);

    editForm.name.value = garment.name || '';
    editCategorySelect.value = String(garment.categoryId);
    editForm.material.value = garment.material || '';
    editForm.pattern.value = garment.pattern || '';
    editForm.description.value = garment.description || '';

    editState.mainColor = garment.mainColor || '';
    editState.secondaryColors = [...(garment.secondaryColors || [])];
    editState.associatedStyles = [...(garment.associatedStyles || [])];
    editState.seasons = [...(garment.seasons || [])];

    renderEditChips();
    await populateEditSubcategories(garment.categoryId, garment.subcategoryId || '');

    viewCard.hidden = true;
    editCard.hidden = false;
  }

  function closeEditMode() {
    editCard.hidden = true;
    viewCard.hidden = false;
  }

  document.getElementById('btn-open-edit').addEventListener('click', openEditMode);
  document.getElementById('btn-cancel-edit').addEventListener('click', closeEditMode);
  document.getElementById('btn-cancel-edit-bottom').addEventListener('click', closeEditMode);

  editCategorySelect.addEventListener('change', () => {
    populateEditSubcategories(editCategorySelect.value, '');
  });

  // Cambio rápido de disponibilidad
  btnToggleStatus.addEventListener('click', async () => {
    const nextStatus = garment.status === 'available' ? 'unavailable' : 'available';
    setButtonLoading(btnToggleStatus, true, 'Actualizando...');
    try {
      const updated = await updateGarmentStatus(garment.id, nextStatus);
      garment.status = updated.status;
      renderReadonlyDetails();
      showToast(
        updated.status === 'available'
          ? 'Prenda marcada como disponible.'
          : 'Prenda marcada como no disponible.',
        { type: 'success' }
      );
    } catch (err) {
      showToast(err.message || 'No se pudo cambiar la disponibilidad.', { type: 'error' });
    } finally {
      setButtonLoading(btnToggleStatus, false);
      renderReadonlyDetails();
    }
  });

  // Guardar edición de atributos (PUT /api/v1/garments/:id — sin uploadId)
  editForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(editForm);
    clearFormAlert(editAlert);

    const name = editForm.name.value.trim();
    const categoryId = editCategorySelect.value;
    const subcategoryId = editSubcategorySelect.value || null;
    const material = editForm.material.value.trim();
    const pattern = editForm.pattern.value.trim();
    const description = editForm.description.value.trim();

    let hasErr = false;
    if (!name) {
      setFieldError(editForm, 'name', 'El nombre de la prenda es obligatorio.');
      hasErr = true;
    }
    if (!categoryId) {
      setFieldError(editForm, 'categoryId', 'Selecciona una categoría.');
      hasErr = true;
    }
    if (!editState.mainColor) {
      setFieldError(editForm, 'mainColor', 'Selecciona el color principal.');
      hasErr = true;
    }
    if (hasErr) return;

    const payload = {
      name,
      categoryId: String(categoryId),
      subcategoryId: subcategoryId ? String(subcategoryId) : null,
      mainColor: editState.mainColor,
      secondaryColors: editState.secondaryColors,
      associatedStyles: editState.associatedStyles,
      seasons: editState.seasons,
      material: material.length > 0 ? material : null,
      pattern: pattern.length > 0 ? pattern : null,
      description: description.length > 0 ? description : null,
    };

    setButtonLoading(editSaveBtn, true, 'Guardando...');
    try {
      garment = await updateGarment(garment.id, payload);
      await loadSubcategoriesCache(garment.categoryId);
      renderReadonlyDetails();
      closeEditMode();
      showToast('Atributos de la prenda actualizados.', { type: 'success' });
    } catch (err) {
      const unmatched = applyApiValidationErrors(editForm, err.details);
      if (unmatched.length || !err.details?.length) {
        showFormAlert(editAlert, unmatched[0] || err.message, 'error');
      }
    } finally {
      setButtonLoading(editSaveBtn, false);
    }
  });

  // Eliminación lógica de prenda
  document.getElementById('btn-open-delete-modal').addEventListener('click', () => {
    deleteNameEl.textContent = garment.name;
    clearFormAlert(deleteAlertEl);
    openModal(deleteModal);
  });

  btnConfirmDelete.addEventListener('click', async () => {
    clearFormAlert(deleteAlertEl);
    setButtonLoading(btnConfirmDelete, true, 'Eliminando...');
    try {
      await deleteGarment(garment.id);
      window.location.replace(ROUTES.WARDROBE);
    } catch (err) {
      showFormAlert(deleteAlertEl, err.message || 'No se pudo eliminar la prenda.', 'error');
      setButtonLoading(btnConfirmDelete, false);
    }
  });

  // Carga inicial
  try {
    const [loadedGarment, loadedCategories] = await Promise.all([
      getGarmentById(garmentId),
      listCategories(),
    ]);

    garment = loadedGarment;
    categories = loadedCategories;
    categoryNameById = new Map(categories.map((c) => [String(c.id), c.name]));

    clear(editCategorySelect);
    for (const cat of categories) {
      editCategorySelect.appendChild(el('option', { value: String(cat.id), text: cat.name }));
    }

    await loadSubcategoriesCache(garment.categoryId);
    renderReadonlyDetails();
    detailContentEl.hidden = false;
  } catch (err) {
    errorTitleEl.textContent = err.status === 404 ? 'Prenda no encontrada' : 'No se pudo cargar la prenda';
    errorMessageEl.textContent = err.message || 'Verifica que la prenda exista en tu armario.';
    errorStateEl.hidden = false;
  }
}

init();
