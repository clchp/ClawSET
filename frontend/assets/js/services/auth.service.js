/**
 * Servicio de autenticación y cuenta de usuario (M1).
 */

import { apiRequest, clearCsrfToken, refreshCsrfToken } from '../core/apiClient.js';

export async function registerUser({ name, lastName, email, password }) {
  const response = await apiRequest('/api/v1/auth/register', {
    method: 'POST',
    body: { name, lastName, email, password },
    redirectOnUnauthorized: false,
  });
  // La sesión fue regenerada en el backend: renovar el token CSRF para la nueva sesión.
  await refreshCsrfToken();
  return response?.data?.user || null;
}

export async function loginUser({ email, password }) {
  const response = await apiRequest('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password },
    redirectOnUnauthorized: false,
  });
  // La sesión fue regenerada en el backend: renovar el token CSRF para la nueva sesión.
  await refreshCsrfToken();
  return response?.data?.user || null;
}

export async function logoutUser() {
  await apiRequest('/api/v1/auth/logout', {
    method: 'POST',
    redirectOnUnauthorized: false,
  });
  clearCsrfToken();
}

export async function getCurrentUser({ redirectOnUnauthorized = true } = {}) {
  const response = await apiRequest('/api/v1/users/me', {
    method: 'GET',
    redirectOnUnauthorized,
  });
  return response?.data || null;
}

export async function updateCurrentUser({ name, lastName }) {
  const payload = {};
  if (name !== undefined) payload.name = name;
  if (lastName !== undefined) payload.lastName = lastName;

  const response = await apiRequest('/api/v1/users/me', {
    method: 'PATCH',
    body: payload,
  });
  return response?.data || null;
}

export async function deactivateCurrentUser({ currentPassword }) {
  await apiRequest('/api/v1/users/me', {
    method: 'DELETE',
    body: { currentPassword },
    redirectOnUnauthorized: false,
  });
  clearCsrfToken();
}
