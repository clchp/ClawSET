/**
 * Componente compartido para representar elementos de outfits (Etapa 10.5):
 * - Prendas propias (`wardrobe_garment`)
 * - Sugerencias externas (`external_suggestion`)
 *
 * Reglas de seguridad:
 * - Cero `innerHTML`: todos los nodos se crean mediante `el()` / `textContent`.
 * - Cero hotlinking: solo se aceptan rutas privadas del mismo origen:
 *   `/api/v1/garments/:id/image` y `/api/v1/outfit-elements/:id/image`.
 * - Enlaces informativos externos estrictamente `https:` sin credenciales,
 *   siempre con `target="_blank"` y `rel="noopener noreferrer"`.
 */

import {
  getExternalAvailabilityLabel,
  getOutfitRoleLabel,
} from '../config.js';
import { el, icon } from '../core/ui.js';

const GARMENT_IMAGE_PATH_RE = /^\/api\/v1\/garments\/[1-9]\d*\/image$/;
const OUTFIT_ELEMENT_IMAGE_PATH_RE = /^\/api\/v1\/outfit-elements\/[1-9]\d*\/image$/;

function toNonEmptyString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Valida estrictamente que la URL de imagen corresponda a un endpoint privado
 * permitido del mismo origen según el tipo de elemento.
 */
export function getSafeSnapshotImageUrl(elem) {
  if (!elem || typeof elem !== 'object') return null;

  if (elem.type === 'external_suggestion') {
    const raw = elem.productSnapshot?.imageUrl;
    if (typeof raw !== 'string') return null;
    return OUTFIT_ELEMENT_IMAGE_PATH_RE.test(raw) ? raw : null;
  }

  if (elem.type === 'wardrobe_garment' || elem.garment) {
    const raw = elem.garment?.imageUrl;
    if (typeof raw !== 'string') return null;
    return GARMENT_IMAGE_PATH_RE.test(raw) ? raw : null;
  }

  return null;
}

/**
 * Valida estrictamente una URL externa informativa:
 * - Solo protocolo `https:`
 * - Sin credenciales incrustadas (`username` / `password`)
 * - URL estructuralmente válida mediante `new URL(...)`
 */
export function getSafeExternalProductUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s\u0000-\u001F\u007F]/.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Formatea un precio numérico y su código de moneda ISO 4217 cuando existen.
 * Devuelve `null` si el precio no está presente o no es válido.
 */
export function formatExternalPrice(price, currency) {
  if (price === null || price === undefined || price === '') return null;
  const numericPrice = typeof price === 'number' ? price : Number(price);
  if (!Number.isFinite(numericPrice) || numericPrice < 0) return null;

  const cleanCurrency = toNonEmptyString(currency);
  if (cleanCurrency && /^[A-Za-z]{3}$/.test(cleanCurrency)) {
    const code = cleanCurrency.toUpperCase();
    try {
      return new Intl.NumberFormat('es-PE', {
        style: 'currency',
        currency: code,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(numericPrice);
    } catch {
      return `${code} ${numericPrice.toFixed(2)}`;
    }
  }

  return numericPrice.toFixed(2);
}

/**
 * Normaliza un elemento de outfit (`wardrobe_garment` o `external_suggestion`)
 * en un modelo de presentación uniforme y seguro.
 */
export function getElementDisplayModel(elem) {
  const safeElem = elem && typeof elem === 'object' ? elem : {};
  const id = safeElem.id !== undefined && safeElem.id !== null ? String(safeElem.id) : null;
  const position = Number.isFinite(Number(safeElem.position)) ? Number(safeElem.position) : null;

  if (safeElem.type === 'external_suggestion') {
    const snapshot =
      safeElem.productSnapshot && typeof safeElem.productSnapshot === 'object'
        ? safeElem.productSnapshot
        : {};
    const role = toNonEmptyString(safeElem.role) || toNonEmptyString(snapshot.outfitRole) || null;
    const rawAvailability =
      toNonEmptyString(safeElem.availability) ||
      toNonEmptyString(snapshot.availability) ||
      'unknown';
    const price =
      snapshot.priceAtRecommendation !== undefined && snapshot.priceAtRecommendation !== null
        ? snapshot.priceAtRecommendation
        : null;
    const currency = toNonEmptyString(snapshot.currency);

    return {
      id,
      type: 'external_suggestion',
      isExternal: true,
      isDemo: snapshot.isDemo === true,
      role,
      roleLabel: getOutfitRoleLabel(role),
      position,
      name: toNonEmptyString(snapshot.name) || 'Sugerencia externa',
      mainColor: toNonEmptyString(snapshot.mainColor),
      originLabel: 'Sugerencia externa',
      categoryName: null,
      brand: toNonEmptyString(snapshot.brand),
      store: toNonEmptyString(snapshot.store),
      provider: toNonEmptyString(snapshot.provider),
      material: toNonEmptyString(snapshot.material),
      pattern: toNonEmptyString(snapshot.pattern),
      price,
      currency,
      formattedPrice: formatExternalPrice(price, currency),
      availability: rawAvailability,
      availabilityLabel: getExternalAvailabilityLabel(rawAvailability),
      imageUrl: getSafeSnapshotImageUrl(safeElem),
      externalUrl: getSafeExternalProductUrl(snapshot.originalUrl),
      garmentId: null,
      isDeleted: false,
      isUnavailable: false,
    };
  }

  const garment =
    safeElem.garment && typeof safeElem.garment === 'object' ? safeElem.garment : {};
  const role = toNonEmptyString(safeElem.role);
  const isDeleted = Boolean(garment.isDeleted);
  const status = toNonEmptyString(garment.status);
  const isUnavailable = !isDeleted && status === 'unavailable';

  return {
    id,
    type: 'wardrobe_garment',
    isExternal: false,
    isDemo: false,
    role,
    roleLabel: getOutfitRoleLabel(role),
    position,
    name: toNonEmptyString(garment.name) || 'Prenda',
    mainColor: toNonEmptyString(garment.mainColor),
    originLabel: 'Armario propio',
    categoryName: toNonEmptyString(garment.categoryName) || 'Armario propio',
    brand: null,
    store: null,
    provider: null,
    material: null,
    pattern: null,
    price: null,
    currency: null,
    formattedPrice: null,
    availability: status,
    availabilityLabel: status ? getExternalAvailabilityLabel(status) : null,
    imageUrl: getSafeSnapshotImageUrl({ ...safeElem, type: 'wardrobe_garment' }),
    externalUrl: null,
    garmentId:
      garment.id !== undefined && garment.id !== null ? String(garment.id) : null,
    isDeleted,
    isUnavailable,
  };
}

/**
 * Resuelve el nombre legible de un elemento de outfit para valoraciones y resúmenes.
 */
export function getElementDisplayName(elem, { includeExternalTag = false } = {}) {
  if (!elem || typeof elem !== 'object') return 'Elemento';

  const model = getElementDisplayModel(elem);
  if (model.isExternal) {
    const rawName = toNonEmptyString(elem.productSnapshot?.name);
    const baseName =
      rawName ||
      (model.position !== null ? `Elemento #${model.position}` : model.roleLabel || 'Sugerencia externa');
    return includeExternalTag ? `${baseName} (Sugerencia externa)` : baseName;
  }

  const rawGarmentName = toNonEmptyString(elem.garment?.name);
  return (
    rawGarmentName ||
    (model.position !== null ? `Elemento #${model.position}` : model.roleLabel || 'Prenda')
  );
}

/**
 * Resume la composición de un outfit indicando cuántas sugerencias externas y demo incluye.
 */
export function summarizeOutfitElements(elements = []) {
  const list = Array.isArray(elements) ? elements : [];
  let ownCount = 0;
  let externalCount = 0;
  let demoCount = 0;

  for (const elem of list) {
    if (elem && elem.type === 'external_suggestion') {
      externalCount += 1;
      if (elem.productSnapshot?.isDemo === true) {
        demoCount += 1;
      }
    } else {
      ownCount += 1;
    }
  }

  const total = list.length;
  let countLabel;
  if (externalCount > 0) {
    const base = total === 1 ? '1 elemento' : `${total} elementos`;
    const extPart =
      externalCount === 1
        ? '1 sugerencia externa'
        : `${externalCount} sugerencias externas`;
    countLabel = `${base} (${extPart})`;
  } else {
    countLabel = total === 1 ? '1 prenda' : `${total} prendas`;
  }

  return {
    total,
    ownCount,
    externalCount,
    demoCount,
    hasExternal: externalCount > 0,
    hasDemo: demoCount > 0,
    countLabel,
  };
}

/**
 * Describe el estado del objeto `externalSuggestions` recibido de
 * `POST /api/v1/stylist/requests` para renderizar un aviso contextual.
 * Devuelve `null` cuando no corresponde mostrar banner (`not_requested` o ausente).
 */
export function describeExternalSuggestionsStatus(externalSuggestions, outfits = []) {
  if (!externalSuggestions || typeof externalSuggestions !== 'object') {
    return null;
  }

  const status = toNonEmptyString(externalSuggestions.status);
  if (!status || status === 'not_requested') {
    return null;
  }

  const notice = toNonEmptyString(externalSuggestions.notice);
  const provider = toNonEmptyString(externalSuggestions.provider);
  const includedCount = Number.isFinite(Number(externalSuggestions.includedCount))
    ? Number(externalSuggestions.includedCount)
    : 0;

  const hasDemoItems = Array.isArray(outfits)
    ? outfits.some(
        (outfit) =>
          Array.isArray(outfit?.elements) &&
          outfit.elements.some(
            (elem) =>
              elem?.type === 'external_suggestion' && elem.productSnapshot?.isDemo === true
          )
      )
    : false;
  const isDemoCatalog = hasDemoItems || provider === 'local_catalog';

  switch (status) {
    case 'provider_disabled':
      return {
        status,
        tone: 'info',
        iconName: 'info',
        title: 'Sugerencias externas desactivadas',
        badgeText: null,
        isDemo: false,
        message:
          notice ||
          'Las sugerencias externas están desactivadas en este entorno; no se consultó ningún catálogo externo y se generaron combinaciones con tu armario.',
      };

    case 'provider_unavailable':
      return {
        status,
        tone: 'warning',
        iconName: 'cloud_off',
        title: 'Proveedor externo no disponible temporalmente',
        badgeText: null,
        isDemo: false,
        message:
          notice ||
          'El proveedor de sugerencias externas no estuvo disponible temporalmente; se generaron combinaciones utilizando únicamente tus prendas propias.',
      };

    case 'no_matches':
      return {
        status,
        tone: 'info',
        iconName: 'search_off',
        title: 'Sin sugerencias externas compatibles',
        badgeText: null,
        isDemo: isDemoCatalog,
        message:
          notice ||
          'No se encontraron sugerencias externas compatibles con los criterios actuales; se generaron combinaciones con tus prendas propias.',
      };

    case 'applied':
      if (isDemoCatalog) {
        return {
          status,
          tone: 'info',
          iconName: 'auto_awesome',
          title: 'Sugerencias del catálogo de demostración incluidas',
          badgeText: 'Catálogo de demostración',
          isDemo: true,
          message:
            notice ||
            'Se incluyeron sugerencias externas del catálogo local de demostración (sin tienda comercial ni disponibilidad en vivo).',
        };
      }
      return {
        status,
        tone: 'success',
        iconName: 'auto_awesome',
        title:
          includedCount === 1
            ? 'Se incluyó 1 sugerencia externa'
            : `Se incluyeron ${includedCount || ''} sugerencias externas`.replace(/\s+/g, ' ').trim(),
        badgeText: 'Sugerencias externas',
        isDemo: false,
        message:
          notice ||
          'Se incorporaron sugerencias externas para complementar las prendas disponibles de tu armario.',
      };

    default:
      return null;
  }
}

/**
 * Construye el payload de `operations` para `PATCH /api/v1/outfits/:id/elements`
 * preservando intactos los elementos externos no modificados y soportando
 * reemplazo de elementos externos o propios por prendas propias, retiro, alta y reorden.
 */
export function buildOutfitEditOperations(
  baseElements,
  workingItems,
  { originalName = '', nextName = '' } = {}
) {
  const operations = [];
  const baseList = Array.isArray(baseElements) ? baseElements : [];
  const itemsList = Array.isArray(workingItems) ? workingItems : [];

  const survivingBaseIds = new Set(
    itemsList.filter((i) => i.originKind === 'base').map((i) => String(i.baseElementId))
  );

  // 1. remove
  for (const baseEl of baseList) {
    const bId = String(baseEl.id);
    if (!survivingBaseIds.has(bId)) {
      operations.push({ action: 'remove', elementId: bId });
    }
  }

  // 2. replace (solo cuando el elemento base fue explícitamente reemplazado por una prenda propia)
  for (const item of itemsList) {
    if (item.originKind === 'base' && item.replacedByGarmentId) {
      operations.push({
        action: 'replace',
        elementId: String(item.baseElementId),
        newGarmentId: String(item.replacedByGarmentId),
      });
    }
  }

  // 3. add
  for (const item of itemsList) {
    if (item.originKind === 'added' && item.garmentId) {
      operations.push({
        action: 'add',
        garmentId: String(item.garmentId),
      });
    }
  }

  // 4. reorder
  const elementOrder = itemsList.map((item, idx) => {
    let ref;
    if (item.originKind === 'added') {
      ref = `added:${String(item.garmentId)}`;
    } else if (item.replacedByGarmentId) {
      ref = `replaced:${String(item.baseElementId)}`;
    } else {
      ref = String(item.baseElementId);
    }
    return { ref, position: idx + 1 };
  });

  const workingByBaseId = new Map(
    itemsList
      .filter((i) => i.originKind === 'base')
      .map((i) => [String(i.baseElementId), i])
  );

  const originalOrderRefs = baseList
    .filter((e) => survivingBaseIds.has(String(e.id)))
    .map((e) => {
      const bId = String(e.id);
      const matched = workingByBaseId.get(bId);
      return matched && matched.replacedByGarmentId ? `replaced:${bId}` : bId;
    });

  const addedOrderRefs = itemsList
    .filter((i) => i.originKind === 'added')
    .map((i) => `added:${String(i.garmentId)}`);

  const defaultOrderRefs = [...originalOrderRefs, ...addedOrderRefs];
  const currentOrderRefs = elementOrder.map((o) => o.ref);
  const orderChanged =
    defaultOrderRefs.length !== currentOrderRefs.length ||
    defaultOrderRefs.some((r, idx) => r !== currentOrderRefs[idx]);

  const trimmedNext = typeof nextName === 'string' ? nextName.trim() : '';
  const trimmedOrig = typeof originalName === 'string' ? originalName.trim() : '';

  if (orderChanged || (operations.length === 0 && trimmedNext !== '' && trimmedNext !== trimmedOrig)) {
    operations.push({ action: 'reorder', elementOrder });
  }

  return operations;
}

/**
 * Crea un nodo placeholder accesible que conserva el aspect ratio del contenedor.
 */
export function createElementMediaPlaceholder(
  model,
  { variant = 'card', failed = false } = {}
) {
  const isExternal = Boolean(model?.isExternal);
  const name = model?.name || (isExternal ? 'Sugerencia externa' : 'Prenda');
  const iconName = isExternal ? 'shopping_bag' : 'checkroom';
  const ariaLabel = failed
    ? `Imagen no disponible para ${name}`
    : isExternal
      ? `${name} sin imagen de referencia`
      : `Imagen no disponible para ${name}`;

  const showCaption = variant !== 'compact';
  const captionText = failed
    ? 'Imagen no disponible'
    : isExternal && model?.isDemo
      ? 'Referencia demo'
      : 'Sin imagen';

  return el(
    'div',
    {
      className: `element-media-placeholder element-media-placeholder--${variant}${
        isExternal ? ' is-external' : ''
      }`,
      role: 'img',
      'aria-label': ariaLabel,
    },
    [
      icon(iconName),
      showCaption
        ? el('span', { className: 'element-media-placeholder-label', text: captionText })
        : null,
    ]
  );
}

/**
 * Crea el contenedor multimedia de un elemento (imagen privada validada o placeholder)
 * con protección contra ciclos infinitos en el evento `error`.
 */
export function createElementMediaNode(
  model,
  { variant = 'card', overlayNodes = [] } = {}
) {
  const containerClass =
    variant === 'compact'
      ? 'element-media-compact'
      : variant === 'thumb'
        ? 'garment-media element-media-thumb'
        : 'garment-media';

  const container = el('div', { className: containerClass });

  if (model?.imageUrl) {
    const img = el('img', {
      src: model.imageUrl,
      alt: `${model.isExternal ? 'Sugerencia externa' : 'Prenda'}: ${model.name}`,
      loading: 'lazy',
    });

    let errorHandled = false;
    img.addEventListener(
      'error',
      () => {
        if (errorHandled) return;
        errorHandled = true;
        const placeholder = createElementMediaPlaceholder(model, {
          variant,
          failed: true,
        });
        if (img.parentNode === container) {
          container.replaceChild(placeholder, img);
        }
      },
      { once: true }
    );

    container.appendChild(img);
  } else {
    container.appendChild(
      createElementMediaPlaceholder(model, { variant, failed: false })
    );
  }

  for (const overlay of overlayNodes || []) {
    if (overlay) {
      container.appendChild(overlay);
    }
  }

  return container;
}

/**
 * Construye los badges de origen (Armario propio / Sugerencia externa / Catálogo de demostración).
 */
export function createOriginBadges(model, { compact = false, includeOwnBadge = true } = {}) {
  const badges = [];
  if (!model) return badges;

  if (model.isExternal) {
    badges.push(
      el('span', {
        className: 'badge badge-external',
        text: compact ? 'Externa' : 'Sugerencia externa',
      })
    );
    if (model.isDemo) {
      badges.push(
        el('span', {
          className: 'badge badge-demo',
          text: compact ? 'Demo' : 'Catálogo de demostración',
        })
      );
    }
  } else if (includeOwnBadge) {
    badges.push(
      el('span', {
        className: 'badge badge-own',
        text: compact ? 'Propia' : 'Armario propio',
      })
    );
  }

  return badges;
}
