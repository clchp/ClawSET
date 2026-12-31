import {
  ROUTES,
  getColorLabel,
  getGarmentStatusLabel,
  getQuestionnaireStatusLabel,
  getStyleLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  clear,
  createColorDot,
  el,
  renderAppShell,
  showFormAlert,
} from '../core/ui.js';
import { listOutfits } from '../services/outfits.service.js';
import { getProfile } from '../services/profile.service.js';
import { listCategories, listGarments } from '../services/wardrobe.service.js';

function renderRecentGarmentCard(garment, categoryNameById) {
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
          el('span', { text: categoryNameById.get(garment.categoryId) || 'Prenda' }),
          el('span', { className: 'row-wrap', style: 'gap: 0.3rem;' }, [
            createColorDot(garment.mainColor),
            el('span', { text: getColorLabel(garment.mainColor) }),
          ]),
        ]),
      ]),
    ]
  );
}

function renderStyleSummary(container, profile) {
  clear(container);
  const prefs = profile?.declaredPreferences || {};

  container.appendChild(
    el('div', { className: 'stack-sm', style: 'gap: 0.25rem;' }, [
      el('span', { className: 'text-xs text-subtle', text: 'Estilo principal' }),
      el('span', {
        className: 'badge badge-primary',
        style: 'width: fit-content;',
        text: getStyleLabel(profile?.mainStyle),
      }),
    ])
  );

  if (Array.isArray(profile?.secondaryStyles) && profile.secondaryStyles.length > 0) {
    container.appendChild(
      el('div', { className: 'stack-sm', style: 'gap: 0.35rem;' }, [
        el('span', { className: 'text-xs text-subtle', text: 'Estilos secundarios' }),
        el(
          'div',
          { className: 'chip-group' },
          profile.secondaryStyles.map((s) =>
            el('span', { className: 'chip chip-readonly text-xs', text: getStyleLabel(s) })
          )
        ),
      ])
    );
  }

  if (Array.isArray(prefs.preferredColors) && prefs.preferredColors.length > 0) {
    container.appendChild(
      el('div', { className: 'stack-sm', style: 'gap: 0.35rem;' }, [
        el('span', { className: 'text-xs text-subtle', text: 'Colores favoritos' }),
        el(
          'div',
          { className: 'chip-group' },
          prefs.preferredColors.slice(0, 6).map((c) =>
            el('span', { className: 'chip chip-readonly text-xs' }, [
              createColorDot(c),
              el('span', { text: getColorLabel(c) }),
            ])
          )
        ),
      ])
    );
  }

  if (!profile?.mainStyle && (!prefs.preferredColors || prefs.preferredColors.length === 0)) {
    container.appendChild(
      el('p', {
        className: 'text-sm text-muted',
        text: 'Todavía no has configurado tus preferencias declaradas. Puedes completarlas cuando desees.',
      })
    );
  }
}

async function init() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  renderAppShell({ activeNav: 'dashboard', user });

  const alertEl = document.getElementById('dashboard-alert');
  const greetingEl = document.getElementById('dashboard-greeting');
  const skippedBanner = document.getElementById('dashboard-skipped-banner');

  const metricTotal = document.getElementById('metric-total-garments');
  const metricAvailable = document.getElementById('metric-available-garments');
  const metricUnavailableCaption = document.getElementById('metric-unavailable-caption');
  const metricMainStyle = document.getElementById('metric-main-style');
  const metricSecondaryCaption = document.getElementById('metric-secondary-styles-caption');
  const metricQuestionnaireBadge = document.getElementById('metric-questionnaire-badge');

  const emptySection = document.getElementById('dashboard-empty-wardrobe');
  const populatedSection = document.getElementById('dashboard-populated');
  const recentGrid = document.getElementById('dashboard-recent-garments');
  const styleSummaryEl = document.getElementById('dashboard-style-summary');

  greetingEl.textContent = `Hola, ${user.name}`;

  try {
    const [profile, recentRes, availableRes, unavailableRes, categories, favOutfitsRes, historyOutfitsRes] =
      await Promise.all([
        getProfile(),
        listGarments({ page: 1, limit: 6 }),
        listGarments({ status: 'available', page: 1, limit: 1 }),
        listGarments({ status: 'unavailable', page: 1, limit: 1 }),
        listCategories(),
        listOutfits({ favorite: true, currentVersionOnly: true, page: 1, limit: 1 }),
        listOutfits({ currentVersionOnly: true, page: 1, limit: 1 }),
      ]);

    const outfitsQuickLabel = document.getElementById('dashboard-outfits-quick-label');
    if (outfitsQuickLabel) {
      const favCount = favOutfitsRes.pagination.total;
      const histCount = historyOutfitsRes.pagination.total;
      outfitsQuickLabel.textContent =
        histCount > 0
          ? `Mis outfits (${favCount} favoritos · ${histCount} en historial)`
          : 'Mis outfits e historial';
    }

    const totalGarments = recentRes.pagination.total;
    const availableCount = availableRes.pagination.total;
    const unavailableCount = unavailableRes.pagination.total;

    metricTotal.textContent = String(totalGarments);
    metricAvailable.textContent = String(availableCount);
    metricUnavailableCaption.textContent = `${unavailableCount} ${unavailableCount === 1 ? 'no disponible' : 'no disponibles'}`;

    metricMainStyle.textContent = getStyleLabel(profile?.mainStyle);
    const secondaryCount = Array.isArray(profile?.secondaryStyles) ? profile.secondaryStyles.length : 0;
    metricSecondaryCaption.textContent =
      secondaryCount > 0
        ? `${secondaryCount} ${secondaryCount === 1 ? 'estilo secundario' : 'estilos secundarios'}`
        : 'Sin estilos secundarios';

    const qStatus = profile?.questionnaireStatus || user.questionnaireStatus || 'pending';
    metricQuestionnaireBadge.textContent = getQuestionnaireStatusLabel(qStatus);
    metricQuestionnaireBadge.className = `badge ${
      qStatus === 'completed'
        ? 'badge-success'
        : qStatus === 'skipped'
          ? 'badge-warning'
          : 'badge-neutral'
    }`;

    skippedBanner.hidden = qStatus !== 'skipped';

    if (totalGarments === 0) {
      emptySection.hidden = false;
      populatedSection.hidden = true;
    } else {
      emptySection.hidden = true;
      populatedSection.hidden = false;

      const categoryMap = new Map(categories.map((c) => [String(c.id), c.name]));
      clear(recentGrid);
      for (const garment of recentRes.items) {
        recentGrid.appendChild(renderRecentGarmentCard(garment, categoryMap));
      }
      renderStyleSummary(styleSummaryEl, profile);
    }
  } catch (err) {
    showFormAlert(alertEl, err.message || 'No se pudo cargar el resumen del inicio.', 'error');
  }
}

init();
