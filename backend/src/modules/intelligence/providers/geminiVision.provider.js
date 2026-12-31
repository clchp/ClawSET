'use strict';

/**
 * Adaptador REST oficial de Google Gemini API (`generateContent`) usando fetch nativo de Node.js.
 * - Autenticación exclusiva mediante cabecera `x-goog-api-key` (nunca en query string).
 * - Salida JSON estructurada mediante `generationConfig.responseMimeType` + `responseSchema`.
 * - Sin parámetros ajenos a `generateContent` (no envía `store: false`).
 * - Sin reintentos automáticos ciegos ni exposición de claves, base64, prompts o respuestas crudas.
 */

const { VISION_ERROR_CODES, VisionProviderError } = require('./visionProvider.contract');
const {
  ALLOWED_COLORS,
  ALLOWED_STYLES,
  ALLOWED_SEASONS,
  normalizeVisionAttributes,
} = require('../vision/visionResponseNormalizer');

const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

function buildResponseSchema(categories = []) {
  const categoryCodes = categories.map((c) => c.code).filter(Boolean);

  return {
    type: 'OBJECT',
    properties: {
      categoryCode: {
        type: 'STRING',
        nullable: true,
        enum: categoryCodes.length > 0 ? categoryCodes : undefined,
        description: 'Código exacto de una de las siete categorías principales fijas, o null si es incierto.',
      },
      subcategory: {
        type: 'STRING',
        nullable: true,
        description: 'Tipo descriptivo breve de la prenda en español (ej. Blazer, Zapatillas urbanas) o null.',
      },
      mainColor: {
        type: 'STRING',
        nullable: true,
        enum: Array.from(ALLOWED_COLORS),
        description: 'Color predominante de la prenda usando exactamente el catálogo permitido, o null si es incierto.',
      },
      secondaryColors: {
        type: 'ARRAY',
        items: {
          type: 'STRING',
          enum: Array.from(ALLOWED_COLORS),
        },
        description: 'Colores secundarios visibles distintos a mainColor (lista vacía si no aplica).',
      },
      pattern: {
        type: 'STRING',
        nullable: true,
        description: 'Estampado visible en español breve (ej. Liso, Rayas, Cuadros, Floral) o null.',
      },
      estimatedMaterial: {
        type: 'STRING',
        nullable: true,
        description: 'Estimación visual prudente del material en español (ej. Algodón, Denim, Cuero) o null si no se distingue.',
      },
      associatedStyles: {
        type: 'ARRAY',
        items: {
          type: 'STRING',
          enum: Array.from(ALLOWED_STYLES),
        },
        description: 'Estilos visuales compatibles del catálogo permitido (usar streetwear para urbano).',
      },
      seasons: {
        type: 'ARRAY',
        items: {
          type: 'STRING',
          enum: Array.from(ALLOWED_SEASONS),
        },
        description: 'Temporadas adecuadas para la prenda del catálogo permitido.',
      },
    },
    required: [
      'categoryCode',
      'subcategory',
      'mainColor',
      'secondaryColors',
      'pattern',
      'estimatedMaterial',
      'associatedStyles',
      'seasons',
    ],
  };
}

function buildInstructionPrompt(categories = []) {
  const categoryList = categories
    .map((c) => `- ${c.code}: ${c.name}`)
    .join('\n');

  return [
    'Analiza únicamente la prenda principal visible en esta fotografía individual para catalogarla en un armario digital.',
    'Devuelve exclusivamente JSON conforme al esquema indicado.',
    'Reglas estrictas:',
    '- Usa solo los códigos exactos permitidos para categoryCode, mainColor, secondaryColors, associatedStyles y seasons.',
    '- Si algún atributo no se distingue con claridad, devuelve null (o lista vacía en arreglos) en lugar de adivinar.',
    '- estimatedMaterial es solo una estimación visual; si no se aprecia la textura con claridad, devuelve null.',
    '- pattern, subcategory y estimatedMaterial deben redactarse en español breve (máximo 100 caracteres).',
    '- No inventes prendas adicionales ni evalúes outfits completos.',
    'Categorías principales válidas:',
    categoryList,
  ].join('\n');
}

function extractTextFromGenerateContentResponse(payload) {
  const candidates = payload?.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }

  const parts = candidates[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    return null;
  }

  const textParts = parts
    .filter((part) => part && typeof part.text === 'string')
    .map((part) => part.text);

  if (textParts.length === 0) {
    return null;
  }

  return textParts.join('').trim();
}

function createGeminiVisionProvider({
  apiKey,
  model = 'gemini-3.8-flash',
  timeoutMs = 15000,
  fetchImpl = globalThis.fetch,
  logger = console,
}) {
  if (!apiKey || typeof apiKey !== 'string') {
    throw new Error('createGeminiVisionProvider requiere una apiKey válida.');
  }

  const endpointUrl = `${GEMINI_API_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`;

  return {
    name: 'gemini',
    isEnabled: true,
    model,

    async analyzeGarmentImage({ buffer, mimeType, categories = [] }) {
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new VisionProviderError(
          VISION_ERROR_CODES.INVALID_RESPONSE,
          'Imagen inválida recibida para análisis.',
          { provider: 'gemini' }
        );
      }

      const requestBody = {
        contents: [
          {
            role: 'user',
            parts: [
              { text: buildInstructionPrompt(categories) },
              {
                inlineData: {
                  mimeType,
                  data: buffer.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: buildResponseSchema(categories),
          temperature: 0.1,
          maxOutputTokens: 512,
        },
      };

      let response;
      try {
        response = await fetchImpl(endpointUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout =
          err?.name === 'TimeoutError' ||
          err?.name === 'AbortError' ||
          err?.code === 'ABORT_ERR';

        const code = isTimeout
          ? VISION_ERROR_CODES.TIMEOUT
          : VISION_ERROR_CODES.PROVIDER_UNAVAILABLE;

        logger.error('[VisionProvider:gemini] Fallo de red o timeout al invocar generateContent:', {
          provider: 'gemini',
          code,
          errorName: err?.name || 'Error',
        });

        throw new VisionProviderError(
          code,
          isTimeout
            ? 'El análisis visual excedió el tiempo máximo de espera.'
            : 'No fue posible conectar con el proveedor de visión.',
          { provider: 'gemini' }
        );
      }

      if (!response.ok) {
        let code = VISION_ERROR_CODES.PROVIDER_UNAVAILABLE;
        if (response.status === 401 || response.status === 403) {
          code = VISION_ERROR_CODES.AUTH_ERROR;
        } else if (response.status === 429) {
          code = VISION_ERROR_CODES.QUOTA_EXCEEDED;
        } else if (response.status >= 400 && response.status < 500) {
          code = VISION_ERROR_CODES.INVALID_RESPONSE;
        }

        logger.error('[VisionProvider:gemini] Respuesta HTTP no exitosa:', {
          provider: 'gemini',
          code,
          status: response.status,
        });

        throw new VisionProviderError(
          code,
          'El proveedor de visión rechazó o no pudo completar la solicitud.',
          { provider: 'gemini', httpStatus: response.status }
        );
      }

      let responseJson;
      try {
        responseJson = await response.json();
      } catch {
        logger.error('[VisionProvider:gemini] Cuerpo JSON no parseable del proveedor.', {
          provider: 'gemini',
          code: VISION_ERROR_CODES.INVALID_RESPONSE,
        });
        throw new VisionProviderError(
          VISION_ERROR_CODES.INVALID_RESPONSE,
          'El proveedor de visión devolvió una respuesta mal formada.',
          { provider: 'gemini', httpStatus: response.status }
        );
      }

      const rawText = extractTextFromGenerateContentResponse(responseJson);
      if (!rawText) {
        logger.error('[VisionProvider:gemini] Respuesta sin contenido de texto utilizable.', {
          provider: 'gemini',
          code: VISION_ERROR_CODES.INVALID_RESPONSE,
        });
        throw new VisionProviderError(
          VISION_ERROR_CODES.INVALID_RESPONSE,
          'El proveedor de visión no devolvió atributos utilizables.',
          { provider: 'gemini', httpStatus: response.status }
        );
      }

      let parsedAttributes;
      try {
        parsedAttributes = JSON.parse(rawText);
      } catch {
        logger.error('[VisionProvider:gemini] El texto estructurado del proveedor no es JSON válido.', {
          provider: 'gemini',
          code: VISION_ERROR_CODES.INVALID_RESPONSE,
        });
        throw new VisionProviderError(
          VISION_ERROR_CODES.INVALID_RESPONSE,
          'El proveedor de visión devolvió atributos en formato inválido.',
          { provider: 'gemini', httpStatus: response.status }
        );
      }

      if (!parsedAttributes || typeof parsedAttributes !== 'object' || Array.isArray(parsedAttributes)) {
        throw new VisionProviderError(
          VISION_ERROR_CODES.INVALID_RESPONSE,
          'El proveedor de visión devolvió una estructura de atributos inválida.',
          { provider: 'gemini', httpStatus: response.status }
        );
      }

      // Gemini generateContent no provee probabilidades calibradas por atributo -> confidence: null
      return normalizeVisionAttributes(parsedAttributes, {
        categories,
        calibratedConfidence: false,
      });
    },
  };
}

module.exports = {
  GEMINI_API_BASE_URL,
  buildResponseSchema,
  createGeminiVisionProvider,
};
