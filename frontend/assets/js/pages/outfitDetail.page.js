import {
  createElementMediaNode,
  createOriginBadges,
  getElementDisplayModel,
  getElementDisplayName,
  summarizeOutfitElements,
} from '../components/outfitElementView.js';
import { openRatingModal } from '../components/ratingModal.js';
import {
  ROUTES,
  getColorLabel,
  getOccasionLabel,
  getOutfitRoleLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  clear,
  clearFormAlert,
  createColorDot,
  el,
  formatDateEs,
  icon,
  renderAppShell,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import {
  getOutfitById,
  listOutfits,
  toggleOutfitFavorite,
} from '../services/outfits.service.js';

function renderElementCard(element) {
  const model = getElementDisplayModel(element);
  const positionBadge = el('span', {
    className: 'badge badge-primary garment-media-status',
    text: `${model.position ?? element.position}. ${model.roleLabel || getOutfitRoleLabel(element.role)}`,
  });

  const mediaNode = createElementMediaNode(model, {
    variant: 'card',
    overlayNodes: [positionBadge],
  });

  if (model.isExternal) {
    const externalDetails = [];
    if (model.brand) {
      externalDetails.push(el('span', { text: `Marca: ${model.brand}` }));
    }
    if (model.store) {
      externalDetails.push(el('span', { text: `Tienda: ${model.store}` }));
    }
    if (model.formattedPrice) {
      externalDetails.push(el('span', { text: `Precio referencial: ${model.formattedPrice}` }));
    }
    const availabilityText = /^disponibilidad\b/i.test(model.availabilityLabel || '')
      ? model.availabilityLabel
      : `Disponibilidad: ${model.availabilityLabel}`;
    externalDetails.push(el('span', { text: availabilityText }));

    return el('article', { className: 'garment-card' }, [
      mediaNode,
      el('div', { className: 'garment-body' }, [
        el(
          'div',
          { className: 'badge-group-responsive' },
          createOriginBadges(model, { compact: false, includeOwnBadge: false })
        ),
        el('div', { className: 'garment-title', text: model.name, title: model.name }),
        el('div', { className: 'garment-meta' }, [
          el('span', { text: model.roleLabel || getOutfitRoleLabel(element.role) }),
          model.mainColor
            ? el('span', { className: 'row-wrap', style: 'gap: 0.3rem;' }, [
                createColorDot(model.mainColor),
                el('span', { text: getColorLabel(model.mainColor) }),
              ])
            : null,
        ]),
        el('div', { className: 'element-card-external-details' }, externalDetails),
        model.externalUrl
          ? el(
              'a',
              {
                className: 'btn btn-outline btn-sm btn-block',
                style: 'margin-top: 0.35rem;',
                href: model.externalUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              [icon('open_in_new'), el('span', { text: 'Ver enlace informativo' })]
            )
          : null,
      ]),
    ]);
  }

  let warningBanner = null;
  if (model.isDeleted) {
    warningBanner = el('div', { className: 'alert alert-warning text-xs', style: 'padding: 0.55rem 0.7rem;' }, [
      icon('warning'),
      el('span', { text: 'Esta prenda fue eliminada de tu armario activo; se conserva por historial.' }),
    ]);
  } else if (model.isUnavailable) {
    warningBanner = el('div', { className: 'alert alert-warning text-xs', style: 'padding: 0.55rem 0.7rem;' }, [
      icon('info'),
      el('span', { text: 'Esta prenda figura actualmente como No disponible en tu armario.' }),
    ]);
  }

  return el('article', { className: 'garment-card' }, [
    mediaNode,
    el('div', { className: 'garment-body' }, [
      el(
        'div',
        { className: 'badge-group-responsive' },
        createOriginBadges(model, { compact: false, includeOwnBadge: true })
      ),
      el('div', { className: 'garment-title', text: model.name, title: model.name }),
      el('div', { className: 'garment-meta' }, [
        el('span', { text: model.categoryName || 'Armario propio' }),
        model.mainColor
          ? el('span', { className: 'row-wrap', style: 'gap: 0.3rem;' }, [
              createColorDot(model.mainColor),
              el('span', { text: getColorLabel(model.mainColor) }),
            ])
          : null,
      ]),
      warningBanner,
      !model.isDeleted && model.garmentId
        ? el(
            'a',
            {
              className: 'btn btn-outline btn-sm btn-block',
              style: 'margin-top: 0.35rem;',
              href: `${ROUTES.GARMENT_DETAIL}?id=${encodeURIComponent(model.garmentId)}`,
            },
            [el('span', { text: 'Ver prenda en armario' })]
          )
        : null,
    ]),
  ]);
}

function renderRatingSummary(container, rating, elementsById) {
  clear(container);

  if (!rating) {
    container.appendChild(
      el('p', {
        className: 'text-sm text-muted',
        style: 'margin: 0;',
        text: 'Todavía no has calificado esta versión del outfit. Tu valoración ayuda a ajustar gradualmente tus preferencias inferidas.',
      })
    );
    return;
  }

  container.appendChild(
    el('div', { className: 'row-wrap', style: 'gap: 0.5rem; align-items: center;' }, [
      el('span', {
        className: 'badge badge-primary font-mono',
        text: `${rating.score} / 5 estrellas`,
      }),
      el('span', {
        className: `badge ${rating.liked ? 'badge-success' : 'badge-warning'}`,
        text: rating.liked ? 'Me gusta' : 'No me gusta',
      }),
      el('span', {
        className: 'text-xs text-subtle',
        text: `Actualizada el ${formatDateEs(rating.updatedAt || rating.ratedAt)}`,
      }),
    ])
  );

  if (Array.isArray(rating.reasons) && rating.reasons.length > 0) {
    container.appendChild(
      el(
        'div',
        { className: 'chip-group' },
        rating.reasons.map((r) => {
          let label = r.name || r.code;
          if (r.outfitElementId && elementsById.has(String(r.outfitElementId))) {
            const elem = elementsById.get(String(r.outfitElementId));
            label = `${label}: ${getElementDisplayName(elem, { includeExternalTag: true })}`;
          }
          return el('span', { className: 'chip chip-readonly text-xs', text: label });
        })
      )
    );
  }

  if (rating.comment) {
    container.appendChild(
      el('p', {
        className: 'text-sm text-muted',
        style: 'margin: 0; line-height: 1.5;',
        text: `"${rating.comment}"`,
      })
    );
  }
}

function renderVersionChain(container, versions, currentViewingId, fromParam) {
  clear(container);

  if (!Array.isArray(versions) || versions.length === 0) {
    container.appendChild(
      el('p', { className: 'text-sm text-muted', text: 'Solo existe esta versión en la cadena.' })
    );
    return;
  }

  const versionNumberById = new Map(versions.map((v) => [String(v.id), v.versionNumber]));

  for (const ver of versions) {
    const isViewing = String(ver.id) === String(currentViewingId);
    const parentVersionNum = ver.parentOutfitId ? versionNumberById.get(String(ver.parentOutfitId)) : null;

    const subtitleParts = [formatDateEs(ver.generatedAt)];
    if (parentVersionNum) {
      subtitleParts.push(`Editada desde V${parentVersionNum}`);
    } else {
      subtitleParts.push('Versión original');
    }

    const row = el(
      'a',
      {
        className: 'subcategory-row',
        style: isViewing
          ? 'border: 1.5px solid var(--color-primary); background: var(--color-surface-card);'
          : '',
        href: `${ROUTES.OUTFIT_DETAIL}?id=${encodeURIComponent(ver.id)}${
          fromParam ? `&from=${encodeURIComponent(fromParam)}` : ''
        }`,
      },
      [
        el('div', { className: 'stack-sm', style: 'gap: 0.2rem;' }, [
          el('div', { className: 'row-wrap', style: 'gap: 0.4rem; align-items: center;' }, [
            el('strong', { className: 'text-sm', text: `Versión ${ver.versionNumber}` }),
            el('span', {
              className: `badge ${ver.isCurrentVersion ? 'badge-primary' : 'badge-neutral'}`,
              text: ver.isCurrentVersion ? 'Vigente' : 'Histórica',
            }),
            ver.isFavorite
              ? icon('favorite', { filled: true })
              : null,
            isViewing
              ? el('span', { className: 'text-xs text-muted', text: '(Viendo ahora)' })
              : null,
          ]),
          el('span', { className: 'text-xs text-subtle', text: subtitleParts.join(' · ') }),
        ]),
        icon('chevron_right'),
      ]
    );

    container.appendChild(row);
  }
}

async function init() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  const params = new URLSearchParams(window.location.search);
  const outfitId = params.get('id');
  const fromParam = params.get('from') || '';

  renderAppShell({ activeNav: fromParam === 'stylist' ? 'stylist' : 'outfits', user });

  const backLink = document.getElementById('outfit-back-link');
  const backLabel = document.getElementById('outfit-back-label');
  if (fromParam === 'stylist') {
    backLink.href = ROUTES.STYLIST;
    backLabel.textContent = 'Volver al Estilista';
  } else if (fromParam === 'historial') {
    backLink.href = `${ROUTES.OUTFITS}#historial`;
    backLabel.textContent = 'Volver al Historial';
  } else {
    backLink.href = ROUTES.OUTFITS;
    backLabel.textContent = 'Volver a Mis outfits';
  }

  const actionAlert = document.getElementById('outfit-action-alert');
  const errorState = document.getElementById('outfit-error-state');
  const errorTitle = document.getElementById('outfit-error-title');
  const errorMessage = document.getElementById('outfit-error-message');
  const contentEl = document.getElementById('outfit-detail-content');
  const favBtn = document.getElementById('btn-toggle-favorite');
  const editLink = document.getElementById('btn-edit-outfit');
  const rateBtn = document.getElementById('btn-rate-outfit');
  const rateInlineBtn = document.getElementById('btn-rate-outfit-inline');
  const ratingSummaryEl = document.getElementById('outfit-rating-summary');
  const versionsCountEl = document.getElementById('outfit-versions-count');
  const versionsListEl = document.getElementById('outfit-versions-list');

  if (!outfitId || !/^\d+$/.test(outfitId)) {
    errorTitle.textContent = 'Identificador de outfit inválido';
    errorMessage.textContent = 'No se proporcionó un identificador de outfit válido.';
    errorState.hidden = false;
    return;
  }

  let currentOutfit = null;
  let elementsById = new Map();

  function syncFavoriteButton() {
    clear(favBtn);
    const isFav = Boolean(currentOutfit?.isFavorite);
    favBtn.className = `btn ${isFav ? 'btn-primary' : 'btn-outline'}`;
    favBtn.setAttribute('aria-pressed', String(isFav));
    favBtn.appendChild(icon(isFav ? 'favorite' : 'favorite_border', { filled: isFav }));
    favBtn.appendChild(el('span', { text: isFav ? 'En favoritos' : 'Guardar favorito' }));
  }

  function syncRatingUi() {
    const hasRating = Boolean(currentOutfit?.currentRating);
    rateInlineBtn.textContent = hasRating ? 'Editar calificación' : 'Calificar';
    renderRatingSummary(ratingSummaryEl, currentOutfit?.currentRating || null, elementsById);
  }

  async function loadVersionChain() {
    if (!currentOutfit) return;
    try {
      const { items } = await listOutfits({
        rootOutfitId: currentOutfit.rootOutfitId,
        currentVersionOnly: false,
        page: 1,
        limit: 50,
      });
      versionsCountEl.textContent =
        items.length === 1 ? '1 versión' : `${items.length} versiones`;
      renderVersionChain(versionsListEl, items, currentOutfit.id, fromParam);
    } catch {
      versionsCountEl.textContent = `Versión ${currentOutfit.versionNumber}`;
    }
  }

  async function openRatingFlow() {
    if (!currentOutfit) return;
    await openRatingModal({
      outfit: currentOutfit,
      onSaved: async (savedRating) => {
        currentOutfit.currentRating = savedRating;
        syncRatingUi();
      },
    });
  }

  try {
    const outfit = await getOutfitById(outfitId);
    currentOutfit = outfit;
    const elements = Array.isArray(outfit.elements) ? outfit.elements : [];
    elementsById = new Map(elements.map((e) => [String(e.id), e]));

    document.title = `${outfit.name} — ClawSET`;

    const versionBadge = document.getElementById('outfit-version-badge');
    versionBadge.textContent = outfit.isCurrentVersion
      ? `Versión ${outfit.versionNumber} · Vigente`
      : `Versión ${outfit.versionNumber} · Histórica`;
    versionBadge.className = `badge ${outfit.isCurrentVersion ? 'badge-primary' : 'badge-neutral'}`;

    const occBadge = document.getElementById('outfit-occasion-badge');
    if (outfit.occasion) {
      occBadge.textContent = getOccasionLabel(outfit.occasion);
      occBadge.hidden = false;
    } else {
      occBadge.hidden = true;
    }

    document.getElementById('outfit-name').textContent = outfit.name;
    document.getElementById('outfit-generated-at').textContent = `Creado el ${formatDateEs(outfit.generatedAt)}`;

    editLink.href = `${ROUTES.OUTFIT_EDIT}?id=${encodeURIComponent(outfit.id)}`;

    const scoreBadge = document.getElementById('outfit-compatibility-badge');
    if (
      typeof outfit.compatibilityScore === 'number' &&
      Number.isFinite(outfit.compatibilityScore)
    ) {
      const formatted = Number.isInteger(outfit.compatibilityScore)
        ? String(outfit.compatibilityScore)
        : outfit.compatibilityScore.toFixed(1);
      scoreBadge.textContent = `Compatibilidad ${formatted} / 100`;
      scoreBadge.className = `badge font-mono ${
        outfit.compatibilityScore >= 70
          ? 'badge-success'
          : outfit.compatibilityScore >= 45
            ? 'badge-primary'
            : 'badge-warning'
      }`;
    } else {
      scoreBadge.textContent = 'Compatibilidad no disponible';
      scoreBadge.className = 'badge badge-neutral';
    }

    const explanationBox = document.getElementById('outfit-explanation-box');
    const explanationText = document.getElementById('outfit-explanation-text');
    if (typeof outfit.explanation === 'string' && outfit.explanation.trim().length > 0) {
      explanationText.textContent = outfit.explanation;
      explanationBox.hidden = false;
    } else {
      explanationBox.hidden = true;
    }

    const elementsSummary = summarizeOutfitElements(elements);
    document.getElementById('outfit-elements-count').textContent = elementsSummary.countLabel;

    const grid = document.getElementById('outfit-elements-grid');
    clear(grid);
    for (const elem of elements) {
      grid.appendChild(renderElementCard(elem));
    }

    syncFavoriteButton();
    syncRatingUi();

    favBtn.addEventListener('click', async () => {
      clearFormAlert(actionAlert);
      favBtn.disabled = true;
      try {
        const nextVal = !currentOutfit.isFavorite;
        const updated = await toggleOutfitFavorite(currentOutfit.id, nextVal);
        currentOutfit.isFavorite = updated.isFavorite;
        syncFavoriteButton();
        showToast(
          nextVal
            ? 'Outfit añadido a tus favoritos.'
            : 'Outfit quitado de favoritos (se conserva en tu historial).',
          { type: 'success' }
        );
        await loadVersionChain();
      } catch (err) {
        showFormAlert(actionAlert, err.message || 'No se pudo actualizar el estado de favorito.', 'error');
      } finally {
        favBtn.disabled = false;
      }
    });

    rateBtn.addEventListener('click', openRatingFlow);
    rateInlineBtn.addEventListener('click', openRatingFlow);

    await loadVersionChain();
    contentEl.hidden = false;
  } catch (err) {
    errorTitle.textContent = err.status === 404 ? 'Outfit no encontrado' : 'No se pudo cargar el outfit';
    errorMessage.textContent = err.message || 'Verifica que el outfit exista y pertenezca a tu cuenta.';
    errorState.hidden = false;
  }
}

init();
