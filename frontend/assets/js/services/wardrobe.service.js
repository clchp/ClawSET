/**
 * Servicio del armario digital, categorías, subcategorías e imágenes privadas (M3).
 */

import { apiRequest } from '../core/apiClient.js';

export async function listCategories() {
  const response = await apiRequest('/api/v1/categories', { method: 'GET' });
  return response?.data || [];
}

export async function listSubcategories(categoryId) {
  const response = await apiRequest(`/api/v1/categories/${encodeURIComponent(categoryId)}/subcategories`, {
    method: 'GET',
  });
  return response?.data || [];
}

export async function createSubcategory({ categoryId, name }) {
  const response = await apiRequest('/api/v1/subcategories', {
    method: 'POST',
    body: { categoryId: String(categoryId), name },
  });
  return response?.data || null;
}

export async function updateSubcategory(subcategoryId, { name }) {
  const response = await apiRequest(`/api/v1/subcategories/${encodeURIComponent(subcategoryId)}`, {
    method: 'PUT',
    body: { name },
  });
  return response?.data || null;
}

export async function deleteSubcategory(subcategoryId) {
  await apiRequest(`/api/v1/subcategories/${encodeURIComponent(subcategoryId)}`, {
    method: 'DELETE',
  });
}

export async function uploadTemporaryGarmentImage(file) {
  const formData = new FormData();
  formData.append('image', file);

  const response = await apiRequest('/api/v1/uploads/garments', {
    method: 'POST',
    body: formData,
  });
  return response?.data || null;
}

export async function analyzeGarmentImage(uploadId) {
  const response = await apiRequest('/api/v1/garments/analyze-image', {
    method: 'POST',
    body: { uploadId: String(uploadId) },
  });
  return response?.data || null;
}

export async function listGarments(filters = {}) {
  const query = {};
  if (filters.page) query.page = filters.page;
  if (filters.limit) query.limit = filters.limit;
  if (filters.categoryId) query.categoryId = filters.categoryId;
  if (filters.subcategoryId) query.subcategoryId = filters.subcategoryId;
  if (filters.status) query.status = filters.status;
  if (filters.color) query.color = filters.color;
  if (filters.search && filters.search.trim()) query.search = filters.search.trim();

  const response = await apiRequest('/api/v1/garments', {
    method: 'GET',
    query,
  });

  return {
    items: Array.isArray(response?.data) ? response.data : [],
    pagination: response?.pagination || { page: 1, limit: 20, total: 0, totalPages: 0 },
  };
}

export async function getGarmentById(garmentId) {
  const response = await apiRequest(`/api/v1/garments/${encodeURIComponent(garmentId)}`, {
    method: 'GET',
  });
  return response?.data || null;
}

export async function createGarment(payload) {
  const response = await apiRequest('/api/v1/garments', {
    method: 'POST',
    body: payload,
  });
  return response?.data || null;
}

export async function updateGarment(garmentId, payload) {
  // Nunca incluir uploadId en la actualización de prenda (M3)
  const { uploadId: _ignored, ...cleanPayload } = payload;
  const response = await apiRequest(`/api/v1/garments/${encodeURIComponent(garmentId)}`, {
    method: 'PUT',
    body: cleanPayload,
  });
  return response?.data || null;
}

export async function updateGarmentStatus(garmentId, status) {
  const response = await apiRequest(`/api/v1/garments/${encodeURIComponent(garmentId)}/status`, {
    method: 'PATCH',
    body: { status },
  });
  return response?.data || null;
}

export async function deleteGarment(garmentId) {
  await apiRequest(`/api/v1/garments/${encodeURIComponent(garmentId)}`, {
    method: 'DELETE',
  });
}
