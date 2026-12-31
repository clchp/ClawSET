import {
  createElementMediaNode,
  createOriginBadges,
  getElementDisplayModel,
  summarizeOutfitElements,
} from '../components/outfitElementView.js';
import { openRatingModal } from '../components/ratingModal.js';
import {
  FREQUENT_OCCASIONS_CATALOG,
  ROUTES,
  getOccasionLabel,
  getOutfitRoleLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  clear,
  clearFormAlert,
  el,
  formatDateEs,
  icon,
  renderAppShell,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import { listOutfits, toggleOutfitFavorite } from '../services/outfits.service.js';

const PAGE_LIMIT = 9;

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

async function init() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  renderAppShell({ activeNav: 'outfits', user });

  const alertEl = document.getElementById('outfits-alert');
  const totalBadge = document.getElementById('outfits-total-badge');
  const tabButtons = Array.from(document.querySelectorAll('[data-outfits-tab]'));
  const occasionSelect = document.getElementById('filter-occasion');
  const allVersionsCheckbox = document.getElementById('filter-all-versions');

  const loadingEl = document.getElementById('outfits-loading');
  const emptyFavEl = document.getElementById('outfits-empty-favorites');
  const emptyHistEl = document.getElementById('outfits-empty-history');
  const emptyFilteredEl = document.getElementById('outfits-empty-filtered');
  const gridEl = document.getElementById('outfits-grid');
  const paginationEl = document.getElementById('outfits-pagination');
  const prevBtn = document.getElementById('btn-outfits-prev');
  const nextBtn = document.getElementById('btn-outfits-next');
  const pageIndicator = document.getElementById('outfits-page-indicator');

  for (const occ of FREQUENT_OCCASIONS_CATALOG) {
    occasionSelect.appendChild(el('option', { value: occ.value, text: occ.label }));
  }

  const initialHash = window.location.hash.replace('#', '');
  const state = {
    tab: initialHash === 'historial' ? 'historial' : 'favoritos',
    occasion: '',
    showAllVersions: false,
    page: 1,
    totalPages: 0,
  };

  function syncTabUi() {
    for (const btn of tabButtons) {
      const isActive = btn.dataset.outfitsTab === state.tab;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    }
    if (window.location.hash !== `#${state.tab}`) {
      history.replaceState(null, '', `#${state.tab}`);
    }
  }

  function renderOutfitCard(outfit) {
    const elements = Array.isArray(outfit.elements) ? outfit.elements : [];
    const summary = summarizeOutfitElements(elements);

    const thumbs = el(
      'div',
      {
        style: 'display: grid; grid-template-columns: repeat(auto-fill, minmax(76px, 1fr)); gap: 0.5rem;',
      },
      elements.slice(0, 4).map((elem) => {
        const model = getElementDisplayModel(elem);
        const originBadges = model.isExternal
          ? createOriginBadges(model, { compact: true, includeOwnBadge: false })
          : [];

        return el('div', { className: 'stack-sm', style: 'gap: 0.2rem; min-width: 0;' }, [
          createElementMediaNode(model, { variant: 'thumb' }),
          el('span', {
            className: 'text-xs text-subtle',
            style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
            text: model.roleLabel || getOutfitRoleLabel(elem.role),
            title: model.name,
          }),
          originBadges.length > 0
            ? el('div', { className: 'badge-group-responsive' }, originBadges)
            : null,
        ]);
      })
    );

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
            await toggleOutfitFavorite(outfit.id, nextVal);
            showToast(
              nextVal
                ? 'Outfit añadido a tus favoritos.'
                : 'Outfit quitado de favoritos (se conserva en tu historial).',
              { type: 'success' }
            );
            await loadOutfits();
          } catch (err) {
            showFormAlert(alertEl, err.message || 'No se pudo actualizar favoritos.', 'error');
            favBtn.disabled = false;
          }
        },
      },
      [icon(outfit.isFavorite ? 'favorite' : 'favorite_border', { filled: outfit.isFavorite })]
    );

    const badges = [
      el('span', {
        className: `badge ${outfit.isCurrentVersion ? 'badge-primary' : 'badge-neutral'}`,
        text: outfit.isCurrentVersion
          ? `Versión ${outfit.versionNumber} · Vigente`
          : `Versión ${outfit.versionNumber} · Histórica`,
      }),
    ];

    if (outfit.versionsCount > 1) {
      badges.push(
        el('span', {
          className: 'badge badge-neutral font-mono',
          text: `${outfit.versionsCount} versiones`,
        })
      );
    }

    if (outfit.occasion) {
      badges.push(
        el('span', {
          className: 'badge badge-neutral',
          text: getOccasionLabel(outfit.occasion),
        })
      );
    }

    if (summary.hasExternal) {
      badges.push(
        el('span', {
          className: 'badge badge-external',
          text:
            summary.externalCount === 1
              ? 'Incluye sugerencia externa'
              : `Incluye ${summary.externalCount} sugerencias externas`,
        })
      );
    }

    if (summary.hasDemo) {
      badges.push(
        el('span', {
          className: 'badge badge-demo',
          text: 'Catálogo de demostración',
        })
      );
    }

    return el('article', { className: 'card span-4 stack-md' }, [
      el('div', { className: 'stack-sm', style: 'gap: 0.4rem;' }, [
        el('div', { className: 'card-top-row' }, [
          el('div', { className: 'badge-group-responsive' }, badges),
          favBtn,
        ]),
        el('div', { className: 'badge-group-responsive' }, [
          createCompatibilityBadge(outfit.compatibilityScore),
        ]),
        el('h3', { style: 'font-size: 1.15rem;', text: outfit.name }),
        el('span', {
          className: 'text-xs text-subtle',
          text: `Creado el ${formatDateEs(outfit.generatedAt)}`,
        }),
      ]),
      thumbs,
      el('div', { className: 'row-wrap', style: 'gap: 0.45rem; margin-top: auto;' }, [
        el(
          'a',
          {
            className: 'btn btn-secondary btn-sm',
            style: 'flex: 1;',
            href: `${ROUTES.OUTFIT_DETAIL}?id=${encodeURIComponent(outfit.id)}&from=${encodeURIComponent(state.tab)}`,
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
                onSaved: async () => {
                  await loadOutfits();
                },
              }),
          },
          [icon('star'), el('span', { text: 'Calificar' })]
        ),
      ]),
    ]);
  }

  async function loadOutfits() {
    clearFormAlert(alertEl);
    loadingEl.hidden = false;
    emptyFavEl.hidden = true;
    emptyHistEl.hidden = true;
    emptyFilteredEl.hidden = true;
    gridEl.hidden = true;
    paginationEl.hidden = true;

    try {
      const query = {
        page: state.page,
        limit: PAGE_LIMIT,
        // Decisión 1.1: por defecto mostrar 1 tarjeta por cadena (versión vigente)
        currentVersionOnly: !state.showAllVersions,
      };
      if (state.tab === 'favoritos') {
        query.favorite = true;
      }
      if (state.occasion) {
        query.occasion = state.occasion;
      }

      const { items, pagination } = await listOutfits(query);
      state.totalPages = pagination.totalPages || 0;
      totalBadge.textContent =
        pagination.total === 1 ? '1 outfit' : `${pagination.total} outfits`;

      loadingEl.hidden = true;

      if (items.length === 0) {
        if (state.occasion || state.showAllVersions) {
          emptyFilteredEl.hidden = false;
        } else if (state.tab === 'favoritos') {
          emptyFavEl.hidden = false;
        } else {
          emptyHistEl.hidden = false;
        }
        return;
      }

      clear(gridEl);
      for (const outfit of items) {
        gridEl.appendChild(renderOutfitCard(outfit));
      }
      gridEl.hidden = false;

      if (state.totalPages > 1) {
        pageIndicator.textContent = `Página ${pagination.page} de ${state.totalPages}`;
        prevBtn.disabled = pagination.page <= 1;
        nextBtn.disabled = pagination.page >= state.totalPages;
        paginationEl.hidden = false;
      }
    } catch (err) {
      loadingEl.hidden = true;
      showFormAlert(alertEl, err.message || 'No se pudieron cargar tus outfits.', 'error');
    }
  }

  for (const btn of tabButtons) {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.outfitsTab;
      state.page = 1;
      syncTabUi();
      loadOutfits();
    });
  }

  document.getElementById('btn-empty-go-history').addEventListener('click', () => {
    state.tab = 'historial';
    state.page = 1;
    syncTabUi();
    loadOutfits();
  });

  occasionSelect.addEventListener('change', () => {
    state.occasion = occasionSelect.value;
    state.page = 1;
    loadOutfits();
  });

  allVersionsCheckbox.addEventListener('change', () => {
    state.showAllVersions = allVersionsCheckbox.checked;
    state.page = 1;
    loadOutfits();
  });

  document.getElementById('btn-reset-outfits-filters').addEventListener('click', () => {
    state.occasion = '';
    state.showAllVersions = false;
    state.page = 1;
    occasionSelect.value = '';
    allVersionsCheckbox.checked = false;
    loadOutfits();
  });

  prevBtn.addEventListener('click', () => {
    if (state.page > 1) {
      state.page -= 1;
      loadOutfits();
    }
  });

  nextBtn.addEventListener('click', () => {
    if (state.page < state.totalPages) {
      state.page += 1;
      loadOutfits();
    }
  });

  syncTabUi();
  await loadOutfits();
}

init();
