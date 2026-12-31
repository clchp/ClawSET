import {
  COLOR_CATALOG,
  ROUTES,
  getColorLabel,
  getGarmentStatusLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  applyApiValidationErrors,
  clear,
  clearFieldErrors,
  clearFormAlert,
  createColorDot,
  el,
  icon,
  openModal,
  renderAppShell,
  setButtonLoading,
  setFieldError,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import {
  createSubcategory,
  deleteSubcategory,
  listCategories,
  listGarments,
  listSubcategories,
  updateSubcategory,
} from '../services/wardrobe.service.js';

const PAGE_LIMIT = 12;

async function init() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  renderAppShell({ activeNav: 'wardrobe', user });

  const alertEl = document.getElementById('wardrobe-alert');
  const categoryChipsEl = document.getElementById('category-chips');
  const filtersForm = document.getElementById('wardrobe-filters-form');
  const searchInput = document.getElementById('filter-search');
  const subcategorySelect = document.getElementById('filter-subcategory');
  const statusSelect = document.getElementById('filter-status');
  const colorSelect = document.getElementById('filter-color');
  const countLabel = document.getElementById('wardrobe-count-label');

  const emptyInitialEl = document.getElementById('wardrobe-empty-initial');
  const emptyFilteredEl = document.getElementById('wardrobe-empty-filtered');
  const gridEl = document.getElementById('wardrobe-grid');
  const paginationBar = document.getElementById('wardrobe-pagination');
  const paginationInfo = document.getElementById('pagination-info');
  const btnPrev = document.getElementById('btn-page-prev');
  const btnNext = document.getElementById('btn-page-next');

  // Modal subcategorías
  const subcatModal = document.getElementById('subcategories-modal');
  const subcatAlert = document.getElementById('subcat-alert');
  const subcatCategorySelect = document.getElementById('subcat-category-select');
  const subcatCreateForm = document.getElementById('subcat-create-form');
  const subcatCreateBtn = document.getElementById('subcat-create-btn');
  const subcatListEl = document.getElementById('subcat-list');

  // Poblar filtro de colores (12 oficiales)
  for (const color of COLOR_CATALOG) {
    colorSelect.appendChild(el('option', { value: color.value, text: color.label }));
  }

  let categories = [];
  let categoryNameById = new Map();

  const state = {
    categoryId: '',
    subcategoryId: '',
    status: '',
    color: '',
    search: '',
    page: 1,
    totalPages: 0,
  };

  function hasActiveFilters() {
    return Boolean(
      state.categoryId ||
        state.subcategoryId ||
        state.status ||
        state.color ||
        state.search.trim()
    );
  }

  function renderCategoryChips() {
    clear(categoryChipsEl);

    const allBtn = el('button', {
      type: 'button',
      className: `chip chip-selectable${state.categoryId === '' ? ' is-selected' : ''}`,
      'aria-pressed': String(state.categoryId === ''),
      text: 'Todas',
      onClick: async () => {
        if (state.categoryId === '') return;
        state.categoryId = '';
        state.subcategoryId = '';
        state.page = 1;
        renderCategoryChips();
        await syncFilterSubcategories();
        await loadGarments();
      },
    });
    categoryChipsEl.appendChild(allBtn);

    for (const cat of categories) {
      const isSelected = state.categoryId === String(cat.id);
      categoryChipsEl.appendChild(
        el('button', {
          type: 'button',
          className: `chip chip-selectable${isSelected ? ' is-selected' : ''}`,
          'aria-pressed': String(isSelected),
          text: cat.name,
          onClick: async () => {
            state.categoryId = String(cat.id);
            state.subcategoryId = '';
            state.page = 1;
            renderCategoryChips();
            await syncFilterSubcategories();
            await loadGarments();
          },
        })
      );
    }
  }

  async function syncFilterSubcategories() {
    clear(subcategorySelect);
    if (!state.categoryId) {
      subcategorySelect.disabled = true;
      subcategorySelect.appendChild(el('option', { value: '', text: 'Selecciona una categoría' }));
      return;
    }

    subcategorySelect.disabled = true;
    subcategorySelect.appendChild(el('option', { value: '', text: 'Cargando...' }));

    try {
      const subcats = await listSubcategories(state.categoryId);
      clear(subcategorySelect);
      subcategorySelect.appendChild(
        el('option', {
          value: '',
          text: subcats.length > 0 ? 'Todas las subcategorías' : 'Sin subcategorías',
        })
      );
      for (const sc of subcats) {
        subcategorySelect.appendChild(el('option', { value: String(sc.id), text: sc.name }));
      }
      subcategorySelect.disabled = subcats.length === 0;
      subcategorySelect.value = state.subcategoryId || '';
    } catch {
      clear(subcategorySelect);
      subcategorySelect.appendChild(el('option', { value: '', text: 'No disponible' }));
      subcategorySelect.disabled = true;
    }
  }

  function renderGarmentCard(garment) {
    const isAvailable = garment.status === 'available';

    const img = el('img', {
      src: garment.imageUrl,
      alt: `Fotografía de ${garment.name}`,
      loading: 'lazy',
    });
    img.addEventListener('error', () => {
      img.alt = 'Imagen no disponible';
    });

    return el(
      'a',
      {
        className: 'garment-card',
        href: `${ROUTES.GARMENT_DETAIL}?id=${encodeURIComponent(garment.id)}`,
      },
      [
        el('div', { className: 'garment-media' }, [
          img,
          el('span', {
            className: `badge garment-media-status ${isAvailable ? 'badge-success' : 'badge-neutral'}`,
            text: getGarmentStatusLabel(garment.status),
          }),
        ]),
        el('div', { className: 'garment-body' }, [
          el('div', { className: 'garment-title', text: garment.name }),
          el('div', { className: 'garment-meta' }, [
            el('span', { text: categoryNameById.get(String(garment.categoryId)) || 'Prenda' }),
            el('span', { className: 'row-wrap', style: 'gap: 0.3rem;' }, [
              createColorDot(garment.mainColor),
              el('span', { text: getColorLabel(garment.mainColor) }),
            ]),
          ]),
        ]),
      ]
    );
  }

  async function loadGarments() {
    clearFormAlert(alertEl);
    countLabel.textContent = 'Cargando prendas...';

    try {
      const { items, pagination } = await listGarments({
        page: state.page,
        limit: PAGE_LIMIT,
        categoryId: state.categoryId || undefined,
        subcategoryId: state.subcategoryId || undefined,
        status: state.status || undefined,
        color: state.color || undefined,
        search: state.search || undefined,
      });

      state.totalPages = pagination.totalPages;
      clear(gridEl);

      const total = pagination.total;
      countLabel.textContent =
        total === 1 ? '1 prenda encontrada' : `${total} prendas encontradas`;

      if (total === 0) {
        paginationBar.hidden = true;
        if (hasActiveFilters()) {
          emptyInitialEl.hidden = true;
          emptyFilteredEl.hidden = false;
        } else {
          emptyInitialEl.hidden = false;
          emptyFilteredEl.hidden = true;
        }
        return;
      }

      emptyInitialEl.hidden = true;
      emptyFilteredEl.hidden = true;

      for (const garment of items) {
        gridEl.appendChild(renderGarmentCard(garment));
      }

      if (pagination.totalPages > 1) {
        paginationBar.hidden = false;
        paginationInfo.textContent = `Página ${pagination.page} de ${pagination.totalPages}`;
        btnPrev.disabled = pagination.page <= 1;
        btnNext.disabled = pagination.page >= pagination.totalPages;
      } else {
        paginationBar.hidden = true;
      }
    } catch (err) {
      showFormAlert(alertEl, err.message || 'No se pudo cargar tu armario.', 'error');
      countLabel.textContent = 'Error al cargar prendas';
    }
  }

  function resetAllFilters() {
    state.categoryId = '';
    state.subcategoryId = '';
    state.status = '';
    state.color = '';
    state.search = '';
    state.page = 1;

    searchInput.value = '';
    statusSelect.value = '';
    colorSelect.value = '';
    renderCategoryChips();
    syncFilterSubcategories().then(loadGarments);
  }

  filtersForm.addEventListener('submit', (event) => {
    event.preventDefault();
    state.search = searchInput.value.trim();
    state.subcategoryId = subcategorySelect.value;
    state.status = statusSelect.value;
    state.color = colorSelect.value;
    state.page = 1;
    loadGarments();
  });

  subcategorySelect.addEventListener('change', () => {
    state.subcategoryId = subcategorySelect.value;
    state.page = 1;
    loadGarments();
  });

  statusSelect.addEventListener('change', () => {
    state.status = statusSelect.value;
    state.page = 1;
    loadGarments();
  });

  colorSelect.addEventListener('change', () => {
    state.color = colorSelect.value;
    state.page = 1;
    loadGarments();
  });

  document.getElementById('btn-clear-filters').addEventListener('click', resetAllFilters);
  document.getElementById('btn-reset-empty-filters').addEventListener('click', resetAllFilters);

  btnPrev.addEventListener('click', () => {
    if (state.page > 1) {
      state.page -= 1;
      loadGarments();
    }
  });

  btnNext.addEventListener('click', () => {
    if (state.page < state.totalPages) {
      state.page += 1;
      loadGarments();
    }
  });

  // ── GESTIÓN DE SUBCATEGORÍAS (MODAL) ──────────────────────────────────────
  let editingSubcatId = null;

  async function refreshModalSubcategories() {
    const catId = subcatCategorySelect.value;
    clear(subcatListEl);
    clearFormAlert(subcatAlert);

    if (!catId) return;

    subcatListEl.appendChild(el('p', { className: 'text-sm text-muted', text: 'Cargando...' }));

    try {
      const list = await listSubcategories(catId);
      clear(subcatListEl);

      if (list.length === 0) {
        subcatListEl.appendChild(
          el('p', {
            className: 'text-sm text-muted',
            text: 'Aún no has creado subcategorías en esta categoría. Puedes agregar la primera arriba.',
          })
        );
        return;
      }

      for (const sc of list) {
        if (editingSubcatId === String(sc.id)) {
          const renameInput = el('input', {
            type: 'text',
            className: 'field-input',
            maxlength: 100,
            style: 'min-height: 36px; flex: 1;',
            'aria-label': 'Nuevo nombre de subcategoría',
          });
          renameInput.value = sc.name;

          const saveBtn = el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: 'Guardar',
            onClick: async () => {
              const nextName = renameInput.value.trim();
              if (!nextName) {
                showFormAlert(subcatAlert, 'El nombre de la subcategoría es obligatorio.', 'error');
                return;
              }
              setButtonLoading(saveBtn, true, '...');
              try {
                await updateSubcategory(sc.id, { name: nextName });
                editingSubcatId = null;
                showToast('Subcategoría renombrada.', { type: 'success' });
                await refreshModalSubcategories();
                if (state.categoryId === catId) {
                  await syncFilterSubcategories();
                }
              } catch (err) {
                showFormAlert(subcatAlert, err.message, 'error');
                setButtonLoading(saveBtn, false);
              }
            },
          });

          const cancelBtn = el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Cancelar',
            onClick: () => {
              editingSubcatId = null;
              refreshModalSubcategories();
            },
          });

          subcatListEl.appendChild(
            el('div', { className: 'subcategory-row' }, [renameInput, saveBtn, cancelBtn])
          );
          continue;
        }

        const actions = sc.isDefault
          ? [el('span', { className: 'badge badge-neutral', text: 'Predeterminada' })]
          : [
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost btn-sm',
                  'aria-label': `Renombrar ${sc.name}`,
                  onClick: () => {
                    editingSubcatId = String(sc.id);
                    refreshModalSubcategories();
                  },
                },
                [icon('edit'), el('span', { text: 'Renombrar' })]
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-danger-tonal btn-sm',
                  'aria-label': `Desactivar ${sc.name}`,
                  onClick: async (e) => {
                    const btn = e.currentTarget;
                    setButtonLoading(btn, true, '...');
                    try {
                      await deleteSubcategory(sc.id);
                      if (state.subcategoryId === String(sc.id)) {
                        state.subcategoryId = '';
                      }
                      showToast('Subcategoría desactivada.', { type: 'success' });
                      await refreshModalSubcategories();
                      if (state.categoryId === catId) {
                        await syncFilterSubcategories();
                        await loadGarments();
                      }
                    } catch (err) {
                      showFormAlert(subcatAlert, err.message, 'error');
                      setButtonLoading(btn, false);
                    }
                  },
                },
                [icon('delete'), el('span', { text: 'Desactivar' })]
              ),
            ];

        subcatListEl.appendChild(
          el('div', { className: 'subcategory-row' }, [
            el('span', { className: 'text-sm', text: sc.name }),
            el('div', { className: 'row-wrap', style: 'gap: 0.35rem;' }, actions),
          ])
        );
      }
    } catch (err) {
      clear(subcatListEl);
      showFormAlert(subcatAlert, err.message, 'error');
    }
  }

  document.getElementById('btn-open-subcategories-modal').addEventListener('click', () => {
    editingSubcatId = null;
    subcatCreateForm.reset();
    clearFieldErrors(subcatCreateForm);
    clearFormAlert(subcatAlert);

    if (state.categoryId) {
      subcatCategorySelect.value = state.categoryId;
    }
    openModal(subcatModal);
    refreshModalSubcategories();
  });

  subcatCategorySelect.addEventListener('change', () => {
    editingSubcatId = null;
    clearFormAlert(subcatAlert);
    refreshModalSubcategories();
  });

  subcatCreateForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(subcatCreateForm);
    clearFormAlert(subcatAlert);

    const categoryId = subcatCategorySelect.value;
    const name = subcatCreateForm.name.value.trim();

    if (!name) {
      setFieldError(subcatCreateForm, 'name', 'Ingresa un nombre para la subcategoría.');
      return;
    }

    setButtonLoading(subcatCreateBtn, true, 'Agregando...');
    try {
      await createSubcategory({ categoryId, name });
      subcatCreateForm.reset();
      showToast('Subcategoría creada correctamente.', { type: 'success' });
      await refreshModalSubcategories();
      if (state.categoryId === categoryId) {
        await syncFilterSubcategories();
      }
    } catch (err) {
      const unmatched = applyApiValidationErrors(subcatCreateForm, err.details);
      if (err.code === 'SUBCATEGORY_ALREADY_EXISTS') {
        setFieldError(subcatCreateForm, 'name', err.message);
      } else if (unmatched.length || !err.details?.length) {
        showFormAlert(subcatAlert, unmatched[0] || err.message, 'error');
      }
    } finally {
      setButtonLoading(subcatCreateBtn, false);
    }
  });

  // Carga inicial
  try {
    categories = await listCategories();
    categoryNameById = new Map(categories.map((c) => [String(c.id), c.name]));

    clear(subcatCategorySelect);
    for (const cat of categories) {
      subcatCategorySelect.appendChild(el('option', { value: String(cat.id), text: cat.name }));
    }

    renderCategoryChips();
    await loadGarments();
  } catch (err) {
    showFormAlert(alertEl, err.message || 'No se pudieron cargar las categorías del armario.', 'error');
  }
}

init();
