/**
 * Servicio de Estilista Inteligente (M4) y Detalle básico de Outfit (M6 — Etapa 7).
 */

import { apiRequest } from '../core/apiClient.js';

export async function createStylistRequest(payload) {
  const response = await apiRequest('/api/v1/stylist/requests', {
    method: 'POST',
    body: payload,
  });
  return response?.data || null;
}

export async function listStylistRequests({ page = 1, limit = 10 } = {}) {
  const response = await apiRequest('/api/v1/stylist/requests', {
    method: 'GET',
    query: { page, limit },
  });

  return {
    items: Array.isArray(response?.data) ? response.data : [],
    pagination: response?.pagination || { page: 1, limit: 10, total: 0, totalPages: 0 },
  };
}

export async function getStylistRequestById(requestId) {
  const response = await apiRequest(`/api/v1/stylist/requests/${encodeURIComponent(requestId)}`, {
    method: 'GET',
  });
  return response?.data || null;
}

export async function getOutfitById(outfitId) {
  const response = await apiRequest(`/api/v1/outfits/${encodeURIComponent(outfitId)}`, {
    method: 'GET',
  });
  return response?.data || null;
}
