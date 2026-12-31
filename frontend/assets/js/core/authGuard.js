/**
 * Protección de vistas privadas y redirección de vistas públicas de ClawSET.
 * Valida la sesión real mediante GET /api/v1/users/me (nunca confía en estado local).
 */

import { ROUTES } from '../config.js';
import { getCurrentUser } from '../services/auth.service.js';

function revealPage() {
  document.body.classList.remove('auth-checking');
  document.body.classList.add('auth-ready');
}

export function resolvePostAuthRoute(user) {
  if (!user) {
    return ROUTES.LOGIN;
  }
  if (user.questionnaireStatus === 'pending') {
    return ROUTES.ONBOARDING;
  }
  return ROUTES.DASHBOARD;
}

/**
 * Protege una vista privada.
 * - Si no hay sesión válida (401), redirige inmediatamente a login.html.
 * - Si el usuario tiene cuestionario 'pending' y la vista no permite onboarding pendiente,
 *   redirige a onboarding.html.
 * - Devuelve el usuario autenticado y revela la interfaz.
 */
export async function requireAuthenticatedPage({ allowPendingOnboarding = false } = {}) {
  try {
    const user = await getCurrentUser({ redirectOnUnauthorized: false });
    if (!user) {
      window.location.replace(ROUTES.LOGIN);
      return null;
    }

    if (!allowPendingOnboarding && user.questionnaireStatus === 'pending') {
      window.location.replace(ROUTES.ONBOARDING);
      return null;
    }

    revealPage();
    return user;
  } catch (err) {
    if (err && err.status === 401) {
      window.location.replace(ROUTES.LOGIN);
      return null;
    }
    revealPage();
    throw err;
  }
}

/**
 * Para vistas públicas (Bienvenida, Registro, Login):
 * si ya existe una sesión activa, redirige al destino correspondiente (onboarding o dashboard).
 */
export async function redirectIfAuthenticated() {
  try {
    const user = await getCurrentUser({ redirectOnUnauthorized: false });
    if (user) {
      window.location.replace(resolvePostAuthRoute(user));
      return true;
    }
  } catch {
    // 401 esperado para visitantes anónimos
  }
  revealPage();
  return false;
}
