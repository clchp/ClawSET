/**
 * Utilidades seguras de construcción DOM, navegación compartida, toasts,
 * errores de formulario y modales accesibles.
 *
 * Regla de seguridad: nunca insertar datos de usuario ni respuestas de API con innerHTML.
 */

import { COLOR_HEX, ROUTES } from '../config.js';

/**
 * Crea un elemento DOM de forma segura usando textContent para cualquier nodo textual.
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) {
      continue;
    }
    if (key === 'className') {
      node.className = value;
    } else if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'dataset' && typeof value === 'object') {
      for (const [dataKey, dataVal] of Object.entries(value)) {
        if (dataVal !== undefined && dataVal !== null) {
          node.dataset[dataKey] = String(dataVal);
        }
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }

  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === undefined || child === null || child === false) {
      continue;
    }
    if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }

  return node;
}

export function clear(container) {
  if (!container) return;
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
}

export function icon(name, { filled = false, extraClass = '' } = {}) {
  const classes = ['material-symbols-outlined'];
  if (filled) classes.push('icon-filled');
  if (extraClass) classes.push(extraClass);
  return el('span', { className: classes.join(' '), 'aria-hidden': 'true', text: name });
}

export function createColorDot(colorValue) {
  const dot = el('span', { className: 'color-dot', 'aria-hidden': 'true' });
  dot.style.backgroundColor = COLOR_HEX[colorValue] || '#CCC4D1';
  return dot;
}

export function getInitials(name, lastName) {
  const a = (name || '').trim().charAt(0).toUpperCase();
  const b = (lastName || '').trim().charAt(0).toUpperCase();
  return `${a}${b}` || 'C';
}

/**
 * Renderiza la barra superior de escritorio y el dock inferior móvil
 * con los módulos operativos hasta la Etapa 7: Inicio, Mi armario, Estilista y Mi perfil.
 */
export function renderAppShell({ activeNav, user }) {
  const headerMount = document.getElementById('app-header');
  const dockMount = document.getElementById('mobile-dock');

  const navItems = [
    { id: 'dashboard', label: 'Inicio', href: ROUTES.DASHBOARD, iconName: 'home' },
    { id: 'wardrobe', label: 'Mi armario', href: ROUTES.WARDROBE, iconName: 'checkroom' },
    { id: 'stylist', label: 'Estilista', href: ROUTES.STYLIST, iconName: 'auto_awesome' },
    { id: 'outfits', label: 'Mis outfits', href: ROUTES.OUTFITS, iconName: 'favorite' },
    { id: 'profile', label: 'Mi perfil', href: ROUTES.PROFILE, iconName: 'person' },
  ];

  if (headerMount) {
    clear(headerMount);
    headerMount.className = 'app-topbar';

    const brand = el(
      'a',
      {
        className: 'brand-link',
        href: ROUTES.DASHBOARD,
        'aria-label': 'ClawSET — Ir al inicio',
      },
      [
        el('img', {
          className: 'brand-logo-symbol',
          src: '/assets/img/brand/clawset-symbol.png',
          alt: '',
          width: '36',
          height: '36',
          decoding: 'async',
          'aria-hidden': 'true',
        }),
        el('span', { className: 'brand-wordmark', text: 'ClawSET' }),
      ]
    );

    const nav = el(
      'nav',
      { className: 'topbar-nav', 'aria-label': 'Navegación principal' },
      navItems.map((item) => {
        const isActive = item.id === activeNav;
        return el(
          'a',
          {
            className: `topbar-nav-link${isActive ? ' is-active' : ''}`,
            href: item.href,
            'aria-current': isActive ? 'page' : null,
          },
          [icon(item.iconName, { filled: isActive }), el('span', { text: item.label })]
        );
      })
    );

    const actions = el('div', { className: 'topbar-actions' }, [
      el(
        'a',
        {
          className: 'btn btn-primary btn-sm topbar-desktop-only',
          href: ROUTES.GARMENT_FORM,
        },
        [icon('add'), el('span', { text: 'Agregar prenda' })]
      ),
      user
        ? el(
            'a',
            {
              className: 'user-pill',
              href: ROUTES.PROFILE,
              'aria-label': `Ir al perfil de ${user.name}`,
            },
            [
              el('span', {
                className: 'user-avatar-badge',
                'aria-hidden': 'true',
                text: getInitials(user.name, user.lastName),
              }),
              el('span', {
                className: 'topbar-desktop-only',
                text: user.name,
              }),
            ]
          )
        : null,
    ]);

    headerMount.appendChild(
      el('div', { className: 'app-topbar-inner' }, [brand, nav, actions])
    );
  }

  if (dockMount) {
    clear(dockMount);
    dockMount.className = 'mobile-bottom-dock';
    dockMount.setAttribute('aria-label', 'Navegación móvil');

    for (const item of navItems) {
      const isActive = item.id === activeNav;
      dockMount.appendChild(
        el(
          'a',
          {
            className: `dock-link${isActive ? ' is-active' : ''}`,
            href: item.href,
            'aria-current': isActive ? 'page' : null,
          },
          [icon(item.iconName, { filled: isActive }), el('span', { text: item.label })]
        )
      );
    }
  }
}

/* Toasts */
let toastRoot = null;

function ensureToastContainer() {
  if (toastRoot && document.body.contains(toastRoot)) {
    return toastRoot;
  }
  toastRoot = el('div', {
    className: 'toast-container',
    role: 'status',
    'aria-live': 'polite',
    'aria-atomic': 'true',
  });
  document.body.appendChild(toastRoot);
  return toastRoot;
}

export function showToast(message, { type = 'info', durationMs = 4200 } = {}) {
  const container = ensureToastContainer();
  const iconName =
    type === 'success' ? 'check_circle' : type === 'error' ? 'error' : 'info';

  const toast = el('div', { className: `toast toast-${type}` }, [
    icon(iconName),
    el('span', { text: message }),
  ]);

  container.appendChild(toast);

  window.setTimeout(() => {
    toast.remove();
  }, durationMs);
}

/* Inline Form Alerts & Field Errors */
export function showFormAlert(alertEl, message, type = 'error') {
  if (!alertEl) return;
  clear(alertEl);
  if (!message) {
    alertEl.hidden = true;
    return;
  }
  const iconName =
    type === 'error'
      ? 'error'
      : type === 'warning'
        ? 'warning'
        : type === 'success'
          ? 'check_circle'
          : 'info';

  alertEl.className = `alert alert-${type}`;
  alertEl.appendChild(icon(iconName));
  alertEl.appendChild(el('span', { text: message }));
  alertEl.hidden = false;
}

export function clearFormAlert(alertEl) {
  if (!alertEl) return;
  clear(alertEl);
  alertEl.hidden = true;
}

export function clearFieldErrors(formEl) {
  if (!formEl) return;
  for (const input of formEl.querySelectorAll('.is-invalid')) {
    input.classList.remove('is-invalid');
    input.removeAttribute('aria-invalid');
  }
  for (const errEl of formEl.querySelectorAll('[data-error-for]')) {
    errEl.textContent = '';
  }
}

export function setFieldError(formEl, fieldName, message) {
  if (!formEl) return false;
  const errEl = formEl.querySelector(`[data-error-for="${CSS.escape(fieldName)}"]`);
  const inputEl =
    formEl.querySelector(`[name="${CSS.escape(fieldName)}"]`) ||
    formEl.querySelector(`[data-field="${CSS.escape(fieldName)}"]`);

  if (inputEl) {
    inputEl.classList.add('is-invalid');
    inputEl.setAttribute('aria-invalid', 'true');
  }
  if (errEl) {
    errEl.textContent = message;
    return true;
  }
  return false;
}

/**
 * Mapea los detalles `{ field, message }` del backend junto a cada campo.
 * Devuelve los mensajes que no correspondieron a un campo visible.
 */
export function applyApiValidationErrors(formEl, details = []) {
  const unmatched = [];
  for (const item of details || []) {
    const field = item?.field || '';
    const message = item?.message || '';
    if (!message) continue;

    const normalizedField = field.includes('.') ? field.split('.').pop() : field;
    const matched =
      setFieldError(formEl, field, message) ||
      (normalizedField !== field && setFieldError(formEl, normalizedField, message));

    if (!matched) {
      unmatched.push(message);
    }
  }
  return unmatched;
}

const savedButtonChildren = new WeakMap();

export function setButtonLoading(button, isLoading, loadingText = 'Guardando...') {
  if (!button) return;
  if (isLoading) {
    if (!savedButtonChildren.has(button)) {
      savedButtonChildren.set(button, Array.from(button.childNodes));
    }
    button.disabled = true;
    button.textContent = loadingText;
  } else {
    button.disabled = false;
    const originalNodes = savedButtonChildren.get(button);
    if (originalNodes) {
      clear(button);
      for (const node of originalNodes) {
        button.appendChild(node);
      }
      savedButtonChildren.delete(button);
    }
  }
}

export function bindPasswordToggles(root = document) {
  for (const btn of root.querySelectorAll('[data-toggle-password]')) {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.togglePassword;
      const input = document.getElementById(targetId);
      if (!input) return;
      const isHidden = input.type === 'password';
      input.type = isHidden ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(isHidden));
      btn.setAttribute('aria-label', isHidden ? 'Ocultar contraseña' : 'Mostrar contraseña');
      const iconSpan = btn.querySelector('.material-symbols-outlined');
      if (iconSpan) {
        iconSpan.textContent = isHidden ? 'visibility_off' : 'visibility';
      }
    });
  }
}

/* Accessible Modal Controller */
export function openModal(backdropEl) {
  if (!backdropEl) return;
  const previousFocus = document.activeElement;
  backdropEl.hidden = false;
  document.body.style.overflow = 'hidden';

  const dialog = backdropEl.querySelector('.modal-dialog');
  const firstFocusable = dialog?.querySelector(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  );
  if (firstFocusable) {
    firstFocusable.focus();
  }

  function close() {
    backdropEl.hidden = true;
    document.body.style.overflow = '';
    document.removeEventListener('keydown', onKeyDown);
    backdropEl.removeEventListener('click', onBackdropClick);
    if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
    }
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  }

  function onBackdropClick(event) {
    if (event.target === backdropEl) {
      close();
    }
  }

  document.addEventListener('keydown', onKeyDown);
  backdropEl.addEventListener('click', onBackdropClick);

  for (const closeBtn of backdropEl.querySelectorAll('[data-modal-close]')) {
    closeBtn.onclick = close;
  }

  return close;
}

/* Formatters */
export function formatDateEs(isoString) {
  if (!isoString) return 'Sin fecha';
  try {
    return new Intl.DateTimeFormat('es-PE', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(isoString));
  } catch {
    return isoString;
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
