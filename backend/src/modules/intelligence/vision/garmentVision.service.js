'use strict';

/**
 * Servicio de visión artificial de prendas (M5/vision — Etapa 8A).
 * - Coordina normalización, caché lógica y deduplicación concurrente (single-flight).
 * - Sin dependencias de Express ni consultas SQL directas.
 */

const { assertValidVisionProvider } = require('../providers/visionProvider.contract');
const { createDisabledVisionProvider } = require('../providers/disabledVision.provider');
const { createGeminiVisionProvider } = require('../providers/geminiVision.provider');
const { normalizeVisionAttributes } = require('./visionResponseNormalizer');

function createVisionProviderFromConfig(visionConfig = {}, { fetchImpl, logger } = {}) {
  if (visionConfig.provider === 'gemini' && visionConfig.enabled && visionConfig.apiKey) {
    return createGeminiVisionProvider({
      apiKey: visionConfig.apiKey,
      model: visionConfig.model,
      timeoutMs: visionConfig.timeoutMs,
      fetchImpl,
      logger,
    });
  }
  return createDisabledVisionProvider();
}

function isUsableCachedAnalysis(cached) {
  return Boolean(
    cached &&
      typeof cached === 'object' &&
      !Array.isArray(cached) &&
      cached.requiresUserConfirmation === true
  );
}

function createGarmentVisionService({ visionProvider }) {
  assertValidVisionProvider(visionProvider);

  // Deduplicación de concurrencia en vuelo por clave `${userId}:${uploadId}`
  const inFlightAnalyses = new Map();

  return {
    providerName: visionProvider.name || 'custom',
    isEnabled: Boolean(visionProvider.isEnabled),

    /**
     * Analiza una prenda reutilizando caché previa si existe y evitando llamadas
     * duplicadas simultáneas al proveedor para el mismo archivo temporal.
     *
     * @param {object} params
     * @param {string} params.cacheKey Clave única `${userId}:${uploadId}`
     * @param {function(): Promise<object|null>} params.readCached Callback de M3 para leer caché actual
     * @param {function(): Promise<{ buffer: Buffer, mimeType: string, categories: Array }>} params.loadInput
     * @param {function(object): Promise<void>} params.saveCached Callback de M3 para persistir resultado exitoso
     */
    async analyzeGarmentWithCache({ cacheKey, readCached, loadInput, saveCached }) {
      const existing = await readCached();
      if (isUsableCachedAnalysis(existing)) {
        return {
          suggestedAttributes: existing,
          requiresUserConfirmation: true,
          cached: true,
        };
      }

      if (inFlightAnalyses.has(cacheKey)) {
        return inFlightAnalyses.get(cacheKey);
      }

      const workPromise = (async () => {
        // Doble comprobación antes de invocar al proveedor
        const rechecked = await readCached();
        if (isUsableCachedAnalysis(rechecked)) {
          return {
            suggestedAttributes: rechecked,
            requiresUserConfirmation: true,
            cached: true,
          };
        }

        const { buffer, mimeType, categories } = await loadInput();

        const providerResult = await visionProvider.analyzeGarmentImage({
          buffer,
          mimeType,
          categories,
        });

        // Re-normalización defensiva (soporta tanto Gemini como proveedores calibrados/simulados)
        const hasCalibrated =
          providerResult &&
          providerResult.confidence !== null &&
          providerResult.confidence !== undefined;

        const normalized = normalizeVisionAttributes(providerResult, {
          categories,
          calibratedConfidence: hasCalibrated,
        });

        // Solo persistir resultados exitosos; nunca guardar fallos en caché
        await saveCached(normalized);

        return {
          suggestedAttributes: normalized,
          requiresUserConfirmation: true,
          cached: false,
        };
      })();

      inFlightAnalyses.set(cacheKey, workPromise);
      try {
        return await workPromise;
      } finally {
        if (inFlightAnalyses.get(cacheKey) === workPromise) {
          inFlightAnalyses.delete(cacheKey);
        }
      }
    },
  };
}

module.exports = {
  createVisionProviderFromConfig,
  createGarmentVisionService,
  isUsableCachedAnalysis,
};
