/**
 * Servicio de perfil de estilo y cuestionario (M2).
 */

import { apiRequest } from '../core/apiClient.js';

export async function getProfile() {
  const response = await apiRequest('/api/v1/profile', { method: 'GET' });
  return response?.data || null;
}

export async function updateProfile({ mainStyle, secondaryStyles, declaredPreferences }) {
  const body = {};
  if (mainStyle !== undefined) body.mainStyle = mainStyle;
  if (secondaryStyles !== undefined) body.secondaryStyles = secondaryStyles;
  if (declaredPreferences !== undefined) body.declaredPreferences = declaredPreferences;

  const response = await apiRequest('/api/v1/profile', {
    method: 'PUT',
    body,
  });
  return response?.data || null;
}

export async function skipOnboarding() {
  const response = await apiRequest('/api/v1/profile/onboarding/skip', {
    method: 'POST',
    body: {},
  });
  return response?.data || null;
}

export async function getQuestionnaire() {
  const response = await apiRequest('/api/v1/questionnaire', { method: 'GET' });
  return response?.data || null;
}

export async function getQuestionnaireResponses({ includeHistory = false } = {}) {
  const response = await apiRequest('/api/v1/questionnaire/responses', {
    method: 'GET',
    query: includeHistory ? { includeHistory: 'true' } : undefined,
  });
  return response?.data || { currentSubmission: null, history: [] };
}

export async function submitQuestionnaireResponses({ version, responses }) {
  const response = await apiRequest('/api/v1/questionnaire/responses', {
    method: 'PUT',
    body: { version, responses },
  });
  return response?.data || null;
}
