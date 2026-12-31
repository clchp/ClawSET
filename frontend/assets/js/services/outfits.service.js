/**
 * Servicio de Gestión de Outfits, Historial Versionado, Favoritos y Valoraciones (M6 — Etapa 9).
 */

import { apiRequest } from '../core/apiClient.js';

export async function listOutfits({
  page = 1,
  limit = 12,
  favorite,
  occasion,
  currentVersionOnly,
  rootOutfitId,
} = {}) {
  const query = { page, limit };
  if (favorite !== undefined) query.favorite = String(Boolean(favorite));
  if (occasion) query.occasion = occasion;
  if (currentVersionOnly !== undefined) query.currentVersionOnly = String(Boolean(currentVersionOnly));
  if (rootOutfitId) query.rootOutfitId = String(rootOutfitId);

  const response = await apiRequest('/api/v1/outfits', {
    method: 'GET',
    query,
  });

  return {
    items: Array.isArray(response?.data) ? response.data : [],
    pagination: response?.pagination || { page: 1, limit, total: 0, totalPages: 0 },
  };
}

export async function getOutfitById(outfitId) {
  const response = await apiRequest(`/api/v1/outfits/${encodeURIComponent(outfitId)}`, {
    method: 'GET',
  });
  return response?.data || null;
}

export async function toggleOutfitFavorite(outfitId, isFavorite) {
  const response = await apiRequest(`/api/v1/outfits/${encodeURIComponent(outfitId)}/favorite`, {
    method: 'PATCH',
    body: { isFavorite: Boolean(isFavorite) },
  });
  return response?.data || null;
}

export async function editOutfitElements(outfitId, payload) {
  const response = await apiRequest(`/api/v1/outfits/${encodeURIComponent(outfitId)}/elements`, {
    method: 'PATCH',
    body: payload,
  });
  return response?.data || null;
}

export async function listRatingReasons() {
  const response = await apiRequest('/api/v1/rating-reasons', {
    method: 'GET',
  });
  return Array.isArray(response?.data) ? response.data : [];
}

export async function getOutfitRating(outfitId) {
  const response = await apiRequest(`/api/v1/outfits/${encodeURIComponent(outfitId)}/ratings`, {
    method: 'GET',
  });
  return response?.data ?? null;
}

export async function saveOutfitRating(outfitId, payload) {
  const response = await apiRequest(`/api/v1/outfits/${encodeURIComponent(outfitId)}/ratings`, {
    method: 'PUT',
    body: payload,
  });
  return response?.data || null;
}
