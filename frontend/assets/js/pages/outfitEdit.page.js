import {
  buildOutfitEditOperations,
  createElementMediaNode,
  createOriginBadges,
  getElementDisplayModel,
  summarizeOutfitElements,
} from '../components/outfitElementView.js';
import {
  ROUTES,
  getColorLabel,
  getOutfitRoleLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  clear,
  clearFormAlert,
  createColorDot,
  el,
  icon,
  renderAppShell,
  setButtonLoading,
  showFormAlert,
  showToast,
} from '../core/ui.js';
import { editOutfitElements, getOutfitById } from '../services/outfits.service.js';
import { listCategories, listGarments } from '../services/wardrobe.service.js';

function checkAdvisoryStructure(items) {
  const counts = {
    upper_body: 0,
    lower_body: 0,
    full_body: 0,
    outerwear: 0,
    footwear: 0,
    accessory: 0,
  };

  for (const item of items) {
    if (item.role && counts[item.role] !== undefined) {
      counts[item.role] += 1;
    }
  }

  if (counts.footwear !== 1) {
    return 'Orientación: el outfit debe incluir exactamente 1 calzado.';
  }
  if (counts.outerwear > 1) {
    return 'Orientación: el outfit admite como máximo 1 chaqueta o abrigo.';
  }
  if (counts.accessory > 2) {
    return 'Orientación: el outfit admite como máximo 2 accesorios.';
  }
  const templateA = counts.upper_body === 1 && counts.lower_body === 1 && counts.full_body === 0;
  const templateB = counts.full_body === 1 && counts.upper_body === 0 && counts.lower_body === 0;
  if (!templateA && !templateB) {
    return 'Orientación: debe cumplir parte superior + parte inferior + calzado, o vestido/enterizo + calzado (sin mezclar ambas plantillas).';
  }
  return null;
}

async function init() {
  const user = await requireAuthenticatedPage();
  if (!user) return;

  renderAppShell({ activeNav: 'outfits', user });

  const params = new URLSearchParams(window.location.search);
  const outfitId = params.get('id');

  const errorState = document.getElementById('edit-error-state');
  const errorTitle = document.getElementById('edit-error-title');
  const errorMessage = document.getElementById('edit-error-message');
  const workspace = document.getElementById('edit-workspace');
  const backLink = document.getElementById('edit-back-link');
  const cancelLink = document.getElementById('edit-cancel-link');
  const headingEl = document.getElementById('edit-heading');
  const baseVersionBadge = document.getElementById('edit-base-version-badge');
  const retiredWarning = document.getElementById('edit-retired-warning');
  const formAlert = document.getElementById('edit-form-alert');
  const structureHint = document.getElementById('edit-structure-hint');
  const form = document.getElementById('edit-outfit-form');
  const nameInput = document.getElementById('edit-outfit-name');
  const elementsCountEl = document.getElementById('edit-elements-count');
  const elementsListEl = document.getElementById('edit-elements-list');
  const addSelect = document.getElementById('add-garment-select');
  const addBtn = document.getElementById('btn-add-garment');
  const saveBtn = document.getElementById('edit-save-btn');

  if (!outfitId || !/^\d+$/.test(outfitId)) {
    errorTitle.textContent = 'Identificador de outfit inválido';
    errorMessage.textContent = 'No se proporcionó un identificador de outfit válido para editar.';
    errorState.hidden = false;
    return;
  }

  const detailUrl = `${ROUTES.OUTFIT_DETAIL}?id=${encodeURIComponent(outfitId)}`;
  backLink.href = detailUrl;
  cancelLink.href = detailUrl;

  try {
    const [outfit, garmentsRes, categories] = await Promise.all([
      getOutfitById(outfitId),
      listGarments({ status: 'available', page: 1, limit: 50 }),
      listCategories(),
    ]);

    const roleByCategoryId = new Map(categories.map((c) => [String(c.id), c.outfitRole]));
    const categoryNameById = new Map(categories.map((c) => [String(c.id), c.name]));

    const availableGarments = (garmentsRes.items || []).map((g) => ({
      ...g,
      outfitRole: roleByCategoryId.get(String(g.categoryId)) || null,
      categoryName: categoryNameById.get(String(g.categoryId)) || 'Prenda',
    }));
    const availableById = new Map(availableGarments.map((g) => [String(g.id), g]));

    const baseElements = Array.isArray(outfit.elements) ? outfit.elements : [];

    function buildGarmentDisplayModel(garmentObj, role, id = null) {
      return getElementDisplayModel({
        id,
        type: 'wardrobe_garment',
        role: role || garmentObj.outfitRole || null,
        garment: {
          id: garmentObj.id,
          name: garmentObj.name,
          categoryName: garmentObj.categoryName,
          mainColor: garmentObj.mainColor,
          status: 'available',
          isDeleted: false,
          imageUrl: garmentObj.imageUrl,
        },
      });
    }

    // Estado editable de la nueva versión (soporta prendas propias y sugerencias externas)
    const workingItems = baseElements.map((elem) => {
      const displayModel = getElementDisplayModel(elem);
      const isOwn = elem.type === 'wardrobe_garment';
      return {
        originKind: 'base',
        baseElementId: String(elem.id),
        originalType: elem.type,
        type: elem.type,
        role: elem.role,
        garmentId: isOwn && elem.garment ? String(elem.garment.id) : null,
        originalGarmentId: isOwn && elem.garment ? String(elem.garment.id) : null,
        replacedByGarmentId: null,
        displayModel,
        isDeleted: displayModel.isDeleted,
        isUnavailable: displayModel.isUnavailable,
      };
    });

    document.title = `Editar ${outfit.name} — ClawSET`;
    headingEl.textContent = `Editar: ${outfit.name}`;
    baseVersionBadge.textContent = `Base: Versión ${outfit.versionNumber}${
      outfit.isCurrentVersion ? ' (Vigente)' : ' (Histórica)'
    }`;
    nameInput.value = outfit.name;

    function refreshAddSelect() {
      const usedGarmentIds = new Set(workingItems.map((i) => i.garmentId).filter(Boolean));
      clear(addSelect);
      addSelect.appendChild(el('option', { value: '', text: 'Selecciona una prenda disponible...' }));
      for (const g of availableGarments) {
        if (usedGarmentIds.has(String(g.id))) continue;
        addSelect.appendChild(
          el('option', {
            value: String(g.id),
            text: `${g.name} · ${getOutfitRoleLabel(g.outfitRole)}`,
          })
        );
      }
    }

    function renderWorkingList() {
      clear(elementsListEl);
      const summary = summarizeOutfitElements(
        workingItems.map((i) => ({
          type: i.type,
          productSnapshot: i.displayModel?.isExternal
            ? { isDemo: i.displayModel.isDemo }
            : undefined,
        }))
      );
      elementsCountEl.textContent = summary.countLabel;

      const hasRetired = workingItems.some(
        (item) => item.type === 'wardrobe_garment' && (item.isDeleted || item.isUnavailable)
      );
      retiredWarning.hidden = !hasRetired;

      const hint = checkAdvisoryStructure(workingItems);
      if (hint) {
        showFormAlert(structureHint, hint, 'warning');
      } else {
        clearFormAlert(structureHint);
      }

      const usedGarmentIds = new Set(workingItems.map((i) => i.garmentId).filter(Boolean));

      workingItems.forEach((item, index) => {
        const model = item.displayModel;
        const needsReplacement =
          item.type === 'wardrobe_garment' && (item.isDeleted || item.isUnavailable);

        const replaceSelect = el('select', {
          className: 'field-select text-xs',
          'aria-label': `Reemplazar ${model.name}`,
        });
        replaceSelect.appendChild(
          el('option', {
            value: '',
            text: model.isExternal
              ? 'Cambiar por prenda propia...'
              : 'Cambiar por otra prenda...',
          })
        );
        for (const g of availableGarments) {
          const gId = String(g.id);
          if (usedGarmentIds.has(gId) && gId !== item.garmentId) continue;
          if (gId === item.garmentId) continue;
          replaceSelect.appendChild(
            el('option', {
              value: gId,
              text: `${g.name} (${getOutfitRoleLabel(g.outfitRole)})`,
            })
          );
        }

        replaceSelect.addEventListener('change', () => {
          const nextId = replaceSelect.value;
          if (!nextId) return;
          const nextGarment = availableById.get(nextId);
          if (!nextGarment) return;

          const nextGarmentId = String(nextGarment.id);
          item.type = 'wardrobe_garment';
          item.garmentId = nextGarmentId;
          item.role = nextGarment.outfitRole || item.role;
          item.isDeleted = false;
          item.isUnavailable = false;
          if (item.originKind === 'base') {
            item.replacedByGarmentId =
              item.originalType === 'wardrobe_garment' && nextGarmentId === item.originalGarmentId
                ? null
                : nextGarmentId;
          }
          item.displayModel = buildGarmentDisplayModel(nextGarment, item.role, item.baseElementId);
          renderWorkingList();
          refreshAddSelect();
        });

        const statusBadge = item.isDeleted
          ? el('span', { className: 'badge badge-warning', text: 'Eliminada · Requiere reemplazo' })
          : item.isUnavailable
            ? el('span', { className: 'badge badge-warning', text: 'No disponible · Requiere reemplazo' })
            : item.originKind === 'added'
              ? el('span', { className: 'badge badge-success', text: 'Nueva' })
              : item.replacedByGarmentId
                ? el('span', {
                    className: 'badge badge-primary',
                    text:
                      item.originalType === 'external_suggestion'
                        ? 'Reemplazada por prenda propia'
                        : 'Reemplazada',
                  })
                : el('span', { className: 'badge badge-neutral', text: 'Conservada' });

        const originBadges = createOriginBadges(model, { compact: true, includeOwnBadge: true });

        const metaParts = [el('span', { text: getOutfitRoleLabel(item.role) })];
        if (model.mainColor) {
          metaParts.push(
            el('span', { className: 'row-wrap', style: 'gap: 0.25rem;' }, [
              createColorDot(model.mainColor),
              el('span', { text: getColorLabel(model.mainColor) }),
            ])
          );
        }
        if (model.isExternal && model.brand) {
          metaParts.push(el('span', { text: model.brand }));
        }
        if (model.isExternal && model.formattedPrice) {
          metaParts.push(el('span', { text: model.formattedPrice }));
        }

        const rowCard = el(
          'div',
          {
            className: 'card stack-sm',
            style: needsReplacement
              ? 'padding: var(--space-3); border: 1.5px solid var(--color-warning);'
              : 'padding: var(--space-3);',
          },
          [
            el('div', { className: 'row-between', style: 'gap: 0.5rem; flex-wrap: wrap;' }, [
              el('div', { className: 'row-wrap', style: 'gap: 0.65rem; align-items: center;' }, [
                el('span', {
                  className: 'badge badge-primary font-mono',
                  text: `#${index + 1}`,
                }),
                createElementMediaNode(model, { variant: 'compact' }),
                el('div', { className: 'stack-sm', style: 'gap: 0.2rem; min-width: 0;' }, [
                  el('strong', { className: 'text-sm', text: model.name }),
                  el('div', { className: 'badge-group-responsive' }, originBadges),
                  el('div', { className: 'row-wrap text-xs text-muted', style: 'gap: 0.4rem;' }, metaParts),
                ]),
              ]),
              statusBadge,
            ]),
            el('div', { className: 'row-between', style: 'gap: 0.5rem; flex-wrap: wrap;' }, [
              el('div', { style: 'flex: 1; min-width: 200px;' }, [replaceSelect]),
              el('div', { className: 'row-wrap', style: 'gap: 0.35rem;' }, [
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-sm',
                    disabled: index === 0,
                    'aria-label': 'Subir posición',
                    onClick: () => {
                      const prev = workingItems[index - 1];
                      workingItems[index - 1] = workingItems[index];
                      workingItems[index] = prev;
                      renderWorkingList();
                    },
                  },
                  [icon('arrow_upward')]
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-sm',
                    disabled: index === workingItems.length - 1,
                    'aria-label': 'Bajar posición',
                    onClick: () => {
                      const next = workingItems[index + 1];
                      workingItems[index + 1] = workingItems[index];
                      workingItems[index] = next;
                      renderWorkingList();
                    },
                  },
                  [icon('arrow_downward')]
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-outline btn-sm',
                    'aria-label': `Quitar ${model.name}`,
                    onClick: () => {
                      workingItems.splice(index, 1);
                      renderWorkingList();
                      refreshAddSelect();
                    },
                  },
                  [icon('delete'), el('span', { text: 'Quitar' })]
                ),
              ]),
            ]),
          ]
        );

        elementsListEl.appendChild(rowCard);
      });
    }

    addBtn.addEventListener('click', () => {
      const selectedId = addSelect.value;
      if (!selectedId) return;
      const g = availableById.get(selectedId);
      if (!g) return;

      workingItems.push({
        originKind: 'added',
        baseElementId: null,
        originalType: 'wardrobe_garment',
        type: 'wardrobe_garment',
        role: g.outfitRole,
        garmentId: String(g.id),
        originalGarmentId: null,
        replacedByGarmentId: null,
        displayModel: buildGarmentDisplayModel(g, g.outfitRole, null),
        isDeleted: false,
        isUnavailable: false,
      });
      renderWorkingList();
      refreshAddSelect();
    });

    function buildOperationsPayload() {
      return buildOutfitEditOperations(baseElements, workingItems, {
        originalName: outfit.name,
        nextName: nameInput.value.trim(),
      });
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearFormAlert(formAlert);

      const trimmedName = nameInput.value.trim();
      if (!trimmedName) {
        showFormAlert(formAlert, 'Ingresa un nombre válido para la nueva versión.', 'error');
        return;
      }

      const operations = buildOperationsPayload();
      if (operations.length === 0) {
        showFormAlert(
          formAlert,
          'Realiza al menos un cambio en las prendas, el orden o el nombre antes de crear una nueva versión.',
          'error'
        );
        return;
      }

      setButtonLoading(saveBtn, true, 'Creando nueva versión...');
      try {
        const created = await editOutfitElements(outfit.id, {
          name: trimmedName,
          operations,
        });
        showToast(
          `Se creó la Versión ${created.versionNumber} conservando intactas las versiones anteriores.`,
          { type: 'success' }
        );
        window.location.href = `${ROUTES.OUTFIT_DETAIL}?id=${encodeURIComponent(created.id)}&from=historial`;
      } catch (err) {
        const detailMsg =
          Array.isArray(err.details) && err.details.length > 0 ? err.details[0].message : null;
        showFormAlert(
          formAlert,
          detailMsg || err.message || 'No se pudo guardar la nueva versión del outfit.',
          'error'
        );
        setButtonLoading(saveBtn, false);
      }
    });

    renderWorkingList();
    refreshAddSelect();
    workspace.hidden = false;
  } catch (err) {
    errorTitle.textContent = err.status === 404 ? 'Outfit no encontrado' : 'No se pudo cargar el editor';
    errorMessage.textContent = err.message || 'Verifica que el outfit exista y pertenezca a tu cuenta.';
    errorState.hidden = false;
  }
}

init();
