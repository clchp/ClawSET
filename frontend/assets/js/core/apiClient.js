/**
 * Cliente HTTP centralizado para ClawSET.
 * - Siempre envía cookies de sesión con `credentials: 'include'`.
 * - Mantiene el token CSRF exclusivamente en memoria JS (nunca en localStorage/sessionStorage).
 * - Soporta JSON, FormData (sin Content-Type manual) y respuestas 204 No Content.
 */

import { API_BASE_URL, ROUTES } from '../config.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let csrfTokenMemory = null;
let csrfInFlightPromise = null;

export class ApiError extends Error {
  constructor({ status, code, message, details = [] }) {
    super(message || 'Ocurrió un error al comunicarse con ClawSET.');
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'UNKNOWN_ERROR';
    this.details = Array.isArray(details) ? details : [];
  }
}

export function clearCsrfToken() {
  csrfTokenMemory = null;
}

export async function fetchCsrfToken({ force = false } = {}) {
  if (!force && csrfTokenMemory) {
    return csrfTokenMemory;
  }

  if (csrfInFlightPromise && !force) {
    return csrfInFlightPromise;
  }

  csrfInFlightPromise = (async () => {
    const response = await fetch(`${API_BASE_URL}/api/v1/auth/csrf-token`, {
      method: 'GET',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      throw new ApiError({
        status: response.status,
        code: 'CSRF_FETCH_FAILED',
        message: 'No se pudo obtener el token de seguridad de la sesión.',
      });
    }

    const payload = await response.json();
    const token = payload?.data?.csrfToken;
    if (!token || typeof token !== 'string') {
      throw new ApiError({
        status: 500,
        code: 'CSRF_TOKEN_MISSING',
        message: 'La respuesta del servidor no incluyó un token de seguridad válido.',
      });
    }

    csrfTokenMemory = token;
    return token;
  })();

  try {
    return await csrfInFlightPromise;
  } finally {
    csrfInFlightPromise = null;
  }
}

export async function refreshCsrfToken() {
  clearCsrfToken();
  return fetchCsrfToken({ force: true });
}

function buildQueryString(query) {
  if (!query || typeof query !== 'object') {
    return '';
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value));
    }
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

async function parseErrorResponse(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  const apiErr = payload?.error || {};
  let fallbackMessage = 'Ocurrió un error inesperado. Intenta nuevamente.';
  if (response.status === 401) {
    fallbackMessage = 'Tu sesión ha expirado o no es válida. Inicia sesión nuevamente.';
  } else if (response.status === 403) {
    fallbackMessage = 'No tienes permiso para realizar esta acción.';
  } else if (response.status === 404) {
    fallbackMessage = 'El recurso solicitado no existe o no está disponible.';
  } else if (response.status === 429) {
    fallbackMessage = 'Realizaste demasiados intentos en poco tiempo. Espera unos minutos e intenta de nuevo.';
  } else if (response.status >= 500) {
    fallbackMessage = 'El servidor no pudo completar la solicitud en este momento.';
  }

  return new ApiError({
    status: response.status,
    code: apiErr.code || `HTTP_${response.status}`,
    message: apiErr.message || fallbackMessage,
    details: Array.isArray(apiErr.details) ? apiErr.details : [],
  });
}

/**
 * Ejecuta una solicitud contra la API de ClawSET.
 *
 * @param {string} path Ruta relativa (ej. '/api/v1/users/me')
 * @param {object} [options]
 * @param {string} [options.method='GET']
 * @param {object|FormData} [options.body]
 * @param {object} [options.query]
 * @param {boolean} [options.redirectOnUnauthorized=true]
 * @param {boolean} [options.retryOnCsrf=true]
 */
export async function apiRequest(
  path,
  {
    method = 'GET',
    body = undefined,
    query = undefined,
    redirectOnUnauthorized = true,
    retryOnCsrf = true,
  } = {}
) {
  const upperMethod = method.toUpperCase();
  const isMutating = MUTATING_METHODS.has(upperMethod);
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;

  const headers = {
    Accept: 'application/json',
  };

  let serializedBody;
  if (body !== undefined) {
    if (isFormData) {
      serializedBody = body;
      // Nunca establecer Content-Type manualmente con FormData para preservar el boundary.
    } else {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(body);
    }
  }

  if (isMutating) {
    const token = await fetchCsrfToken();
    headers['X-CSRF-Token'] = token;
  }

  const url = `${API_BASE_URL}${path}${buildQueryString(query)}`;

  let response;
  try {
    response = await fetch(url, {
      method: upperMethod,
      credentials: 'include',
      headers,
      body: serializedBody,
    });
  } catch {
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'No se pudo conectar con ClawSET. Verifica tu conexión e inténtalo de nuevo.',
    });
  }

  if (response.status === 204) {
    return null;
  }

  if (!response.ok) {
    const error = await parseErrorResponse(response);

    // Si falló únicamente por token CSRF obsoleto, refrescar una sola vez y reintentar.
    if (
      isMutating &&
      retryOnCsrf &&
      error.status === 403 &&
      error.code === 'CSRF_TOKEN_INVALID'
    ) {
      await refreshCsrfToken();
      return apiRequest(path, {
        method: upperMethod,
        body,
        query,
        redirectOnUnauthorized,
        retryOnCsrf: false,
      });
    }

    if (error.status === 401 && redirectOnUnauthorized) {
      clearCsrfToken();
      const currentPath = window.location.pathname;
      const isPublicPage =
        currentPath === '/' ||
        currentPath === ROUTES.WELCOME ||
        currentPath === ROUTES.LOGIN ||
        currentPath === ROUTES.REGISTER;

      if (!isPublicPage) {
        window.location.replace(ROUTES.LOGIN);
      }
    }

    throw error;
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return response.json();
  }

  return response;
}
