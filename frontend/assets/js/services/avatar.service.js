/**
 * Servicio de Avatar y Medidas Corporales Opcionales (M7 — Etapa 11.2).
 *
 * - Utiliza exclusivamente `apiClient.js` (cookies same-origin + CSRF en memoria).
 * - Nunca persiste datos corporales ni configuración del avatar en localStorage o sessionStorage.
 */

import { apiRequest } from '../core/apiClient.js';

export async function getAvatar() {
  const response = await apiRequest('/api/v1/avatar', {
    method: 'GET',
  });
  return response?.data || {
    type: 'generic',
    configuration: {},
    isDefault: true,
    updatedAt: null,
  };
}

export async function updateAvatar(payload) {
  const response = await apiRequest('/api/v1/avatar', {
    method: 'PUT',
    body: payload,
  });
  return response?.data || null;
}

export async function deleteAvatar() {
  await apiRequest('/api/v1/avatar', {
    method: 'DELETE',
  });
  return null;
}

export async function getMeasurements() {
  const response = await apiRequest('/api/v1/profile/measurements', {
    method: 'GET',
  });
  return response?.data || {
    height: null,
    otherMeasurements: {},
    updatedAt: null,
  };
}

export async function updateMeasurements(payload) {
  const response = await apiRequest('/api/v1/profile/measurements', {
    method: 'PUT',
    body: payload,
  });
  return response?.data || null;
}

export async function deleteMeasurements() {
  await apiRequest('/api/v1/profile/measurements', {
    method: 'DELETE',
  });
  return null;
}
