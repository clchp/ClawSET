'use strict';

/**
 * Motor productivo de inferencia difusa Mamdani v1.1 para ClawSET (M5/fuzzy — Etapa 8B.3).
 *
 * - Lee exclusivamente `fuzzyConfig.v1.json` como fuente única de parámetros compartida con Python.
 * - Operadores: AND=min, OR=max, NOT=1-μ, implicación min, agregación `algebraic_sum`
 *   (soportando también `max` y `bounded_sum` para pruebas), desdifusificación por centroide
 *   discreto en [0..100] redondeado a 2 decimales.
 * - Política estricta de datos ausentes: nunca asigna 0.5 a dimensiones omitidas;
 *   renormaliza pesos sobre dimensiones evaluables y devuelve `compatibilityScore: null`
 *   si ninguna dimensión puede evaluarse.
 * - 100 % puro y determinista; sin Express, PostgreSQL ni llamadas externas.
 */

const fs = require('node:fs');
const path = require('node:path');
const { clamp, evaluateMf, validateFiniteNumber } = require('./membershipFunctions');
const { extractAllDimensions } = require('./featureExtractors');

const DEFAULT_CONFIG_PATH = path.join(__dirname, 'fuzzyConfig.v1.json');
const SUPPORTED_AGGREGATORS = Object.freeze(['max', 'bounded_sum', 'algebraic_sum']);

let cachedDefaultConfig = null;

function roundDecimals(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function loadFuzzyConfig(configPath = DEFAULT_CONFIG_PATH) {
  if (configPath === DEFAULT_CONFIG_PATH && cachedDefaultConfig !== null) {
    return cachedDefaultConfig;
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(raw);

  for (const key of ['dimensions', 'operators', 'weightSchemes', 'linguisticVariables', 'rules']) {
    if (!Object.prototype.hasOwnProperty.call(config, key)) {
      throw new Error(`Configuración difusa inválida: falta la clave obligatoria "${key}".`);
    }
  }

  if (configPath === DEFAULT_CONFIG_PATH) {
    cachedDefaultConfig = config;
  }
  return config;
}

function normalizeWeights(rawWeights, evaluableDimensions) {
  if (!Array.isArray(evaluableDimensions) || evaluableDimensions.length === 0) {
    return {};
  }

  const selected = {};
  let total = 0.0;
  for (const dim of evaluableDimensions) {
    const w = validateFiniteNumber(rawWeights[dim], `weight[${dim}]`);
    if (w < 0) {
      throw new RangeError(`Peso negativo no permitido para dimensión "${dim}": ${w}.`);
    }
    selected[dim] = w;
    total += w;
  }

  if (total <= 0) {
    throw new RangeError('La suma de pesos de las dimensiones evaluables debe ser estrictamente positiva.');
  }

  const normalized = {};
  for (const dim of evaluableDimensions) {
    normalized[dim] = selected[dim] / total;
  }
  return normalized;
}

function evalAntecedent(node, memberships, evaluatedSet, config) {
  const nodeType = node.type;
  if (nodeType === 'term') {
    return memberships[node.dimension][node.set];
  }
  if (nodeType === 'and') {
    if (!Array.isArray(node.operands) || node.operands.length === 0) return 0.0;
    let m = Infinity;
    for (const op of node.operands) {
      const val = evalAntecedent(op, memberships, evaluatedSet, config);
      if (val < m) m = val;
    }
    return m;
  }
  if (nodeType === 'or') {
    if (!Array.isArray(node.operands) || node.operands.length === 0) return 0.0;
    let m = -Infinity;
    for (const op of node.operands) {
      const val = evalAntecedent(op, memberships, evaluatedSet, config);
      if (val > m) m = val;
    }
    return m;
  }
  if (nodeType === 'not') {
    return 1.0 - evalAntecedent(node.operand, memberships, evaluatedSet, config);
  }
  if (nodeType === 'guard_no_weather_conflict') {
    if (!evaluatedSet.has('weather')) return 1.0;
    return 1.0 - memberships.weather.low;
  }
  if (nodeType === 'guard_no_severe_conflict') {
    const guardCfg =
      config && config.guards && config.guards.no_severe_conflict
        ? config.guards.no_severe_conflict
        : { dimensions: ['weather', 'occasion', 'style'], blockedSet: 'low' };
    const guardDims = guardCfg.dimensions || ['weather', 'occasion', 'style'];
    const blockedSet = guardCfg.blockedSet || 'low';
    const activeGuards = [];
    for (const d of guardDims) {
      if (evaluatedSet.has(d)) {
        activeGuards.push(1.0 - memberships[d][blockedSet]);
      }
    }
    return activeGuards.length > 0 ? Math.min(...activeGuards) : 1.0;
  }
  throw new Error(`Tipo de nodo de antecedente no soportado: ${String(nodeType)}`);
}

function aggregatePoint(contributions, method) {
  if (contributions.length === 0) return 0.0;
  if (method === 'max') {
    let m = 0.0;
    for (const c of contributions) {
      if (c > m) m = c;
    }
    return m;
  }
  if (method === 'bounded_sum') {
    let s = 0.0;
    for (const c of contributions) s += c;
    return Math.min(1.0, s);
  }
  if (method === 'algebraic_sum') {
    let complementProd = 1.0;
    for (const c of contributions) {
      const cClamped = clamp(c, 0.0, 1.0);
      complementProd *= 1.0 - cClamped;
    }
    return 1.0 - complementProd;
  }
  throw new Error(`Método de agregación no soportado: ${String(method)}`);
}

function buildOutputMfCache(config) {
  const gridCfg = config.operators.outputGrid;
  const yMin = Number(gridCfg.min);
  const yMax = Number(gridCfg.max);
  const yStep = Number(gridCfg.step);
  const yPoints = [];
  for (let y = yMin; y <= yMax; y += yStep) {
    yPoints.push(y);
  }

  const outputCfg = config.linguisticVariables.output;
  const outputDomain = [Number(outputCfg.domain[0]), Number(outputCfg.domain[1])];
  const outMfCache = {};
  for (const [setName, mfSpec] of Object.entries(outputCfg.sets)) {
    outMfCache[setName] = yPoints.map((y) => evaluateMf(y, mfSpec, { domain: outputDomain }));
  }

  return { yMin, yMax, yPoints, outputDomain, outMfCache };
}

function evaluateFromCrispInputs(
  crispInputs,
  config = loadFuzzyConfig(),
  {
    aggregationMethod = null,
    weightScheme = null,
    customWeights = null,
    ruleWeightOverrides = null,
    evidenceByDim = null,
  } = {}
) {
  if (!crispInputs || typeof crispInputs !== 'object' || Array.isArray(crispInputs)) {
    throw new TypeError('crispInputs debe ser un objeto válido.');
  }

  const dimensions = config.dimensions;
  const method = aggregationMethod || config.aggregation.defaultMethod;
  if (!SUPPORTED_AGGREGATORS.includes(method)) {
    throw new Error(`Método de agregación no reconocido: ${String(method)}`);
  }

  const schemeName = weightScheme || config.weightSchemes.defaultScheme;
  let originalWeights;
  if (customWeights !== null) {
    originalWeights = {};
    for (const d of dimensions) {
      originalWeights[d] = validateFiniteNumber(customWeights[d], `customWeights[${d}]`);
    }
  } else {
    const scheme = config.weightSchemes.schemes[schemeName];
    if (!scheme) {
      throw new Error(`Esquema de pesos no reconocido: ${String(schemeName)}`);
    }
    originalWeights = { ...scheme.weights };
  }

  const evaluatedDims = [];
  const omittedDims = [];
  const sanitizedInputs = {};

  for (const dim of dimensions) {
    const rawVal = crispInputs[dim];
    if (rawVal === null || rawVal === undefined) {
      omittedDims.push(dim);
      sanitizedInputs[dim] = null;
    } else {
      const domain = config.linguisticVariables.inputs[dim].domain;
      const numVal = validateFiniteNumber(rawVal, `input[${dim}]`);
      sanitizedInputs[dim] = clamp(numVal, Number(domain[0]), Number(domain[1]));
      evaluatedDims.push(dim);
    }
  }

  const outputCfg = config.linguisticVariables.output;
  const rounding = Number(config.operators.roundingDecimals);
  const fallbackScore = config.missingDataPolicy.fallbackScoreWhenNoEvaluableDimensions ?? null;

  // Respaldo honesto cuando ninguna dimensión puede evaluarse
  if (evaluatedDims.length === 0) {
    return {
      configId: config.configId,
      schemaVersion: config.schemaVersion,
      aggregationMethod: method,
      weightScheme: customWeights !== null ? 'custom' : schemeName,
      inputs: sanitizedInputs,
      evidence: evidenceByDim || {},
      evaluatedDimensions: [],
      omittedDimensions: omittedDims,
      dimensionSeparation: {
        intrinsicEvaluated: [],
        personalEvaluated: [],
      },
      originalWeights,
      normalizedWeights: {},
      memberships: {},
      activatedRules: [],
      aggregatedOutput: {
        gridSize: 0,
        maxMembership: 0.0,
        exceedsUnitInterval: false,
        sumMembership: 0.0,
        nonZeroPoints: 0,
        gridValues: [],
      },
      centroid: null,
      compatibilityScore: fallbackScore,
      dominantOutputLevel: null,
    };
  }

  const normalizedWeights = normalizeWeights(originalWeights, evaluatedDims);
  const evaluatedSet = new Set(evaluatedDims);

  // 1. Fuzzificación de dimensiones evaluables
  const memberships = {};
  for (const dim of evaluatedDims) {
    const varSpec = config.linguisticVariables.inputs[dim];
    const domain = [Number(varSpec.domain[0]), Number(varSpec.domain[1])];
    const x = sanitizedInputs[dim];
    memberships[dim] = {};
    for (const [setName, mfSpec] of Object.entries(varSpec.sets)) {
      memberships[dim][setName] = roundDecimals(evaluateMf(x, mfSpec, { domain }), 6);
    }
  }

  // 2. Evaluación de reglas Capa A y Capa B
  const activatedRules = [];

  for (const dim of evaluatedDims) {
    const wDim = normalizedWeights[dim];
    for (const entry of config.rules.layerA.mapping) {
      const alpha = memberships[dim][entry.inputSet];
      if (alpha > 0.0) {
        activatedRules.push({
          id: `RA-${dim}-${entry.inputSet}`,
          layer: 'A',
          kind: 'dimension_base',
          dimension: dim,
          inputSet: entry.inputSet,
          firingStrength: roundDecimals(alpha, 6),
          weight: roundDecimals(wDim, 6),
          consequent: entry.outputSet,
        });
      }
    }
  }

  const overrides = ruleWeightOverrides || {};
  for (const rule of config.rules.layerB) {
    if (!rule.requiredDimensions.every((d) => evaluatedSet.has(d))) {
      continue;
    }
    const alpha = evalAntecedent(rule.antecedent, memberships, evaluatedSet, config);
    if (alpha > 0.0) {
      const wRaw = Object.prototype.hasOwnProperty.call(overrides, rule.id)
        ? overrides[rule.id]
        : rule.weight;
      const ruleWeight = validateFiniteNumber(wRaw, `ruleWeight[${rule.id}]`);
      activatedRules.push({
        id: rule.id,
        layer: 'B',
        kind: rule.kind,
        firingStrength: roundDecimals(alpha, 6),
        weight: roundDecimals(ruleWeight, 6),
        consequent: rule.consequent,
      });
    }
  }

  // 3. Implicación por recorte (min) + agregación en la malla discreta Y = [0..100]
  const { yMin, yMax, yPoints, outputDomain, outMfCache } = buildOutputMfCache(config);
  const aggregatedCurve = new Array(yPoints.length);

  let denom = 0.0;
  let numer = 0.0;
  let maxMu = 0.0;
  let nonZeroPoints = 0;

  for (let idx = 0; idx < yPoints.length; idx += 1) {
    const contributions = [];
    for (const r of activatedRules) {
      const muB = outMfCache[r.consequent][idx];
      const clipped = Math.min(r.firingStrength, muB);
      const weighted = r.weight * clipped;
      if (weighted > 0.0) {
        contributions.push(weighted);
      }
    }
    const aggVal = aggregatePoint(contributions, method);
    aggregatedCurve[idx] = aggVal;
    denom += aggVal;
    numer += yPoints[idx] * aggVal;
    if (aggVal > maxMu) maxMu = aggVal;
    if (aggVal > 0.0) nonZeroPoints += 1;
  }

  // 4. Desdifusificación por centroide discreto
  let centroid = null;
  let score = fallbackScore;
  let dominantLevel = null;

  if (denom > 0.0 && Number.isFinite(denom)) {
    centroid = numer / denom;
    score = roundDecimals(clamp(centroid, yMin, yMax), rounding);

    let bestSetName = null;
    let bestGrade = -1;
    for (const [setName, mfSpec] of Object.entries(outputCfg.sets)) {
      const grade = evaluateMf(score, mfSpec, { domain: outputDomain });
      if (grade > bestGrade) {
        bestGrade = grade;
        bestSetName = setName;
      }
    }
    dominantLevel = bestSetName ? outputCfg.sets[bestSetName].labelEs : null;
  }

  const intrinsicDims = (config.intrinsicDimensions || ['color', 'style', 'occasion', 'weather']).filter(
    (d) => evaluatedSet.has(d)
  );
  const personalDims = (config.personalDimensions || ['preferences']).filter((d) => evaluatedSet.has(d));

  const normalizedWeightsRounded = {};
  for (const [k, v] of Object.entries(normalizedWeights)) {
    normalizedWeightsRounded[k] = roundDecimals(v, 6);
  }

  return {
    configId: config.configId,
    schemaVersion: config.schemaVersion,
    aggregationMethod: method,
    weightScheme: customWeights !== null ? 'custom' : schemeName,
    inputs: sanitizedInputs,
    evidence: evidenceByDim || {},
    evaluatedDimensions: evaluatedDims,
    omittedDimensions: omittedDims,
    dimensionSeparation: {
      intrinsicEvaluated: intrinsicDims,
      personalEvaluated: personalDims,
    },
    originalWeights,
    normalizedWeights: normalizedWeightsRounded,
    memberships,
    activatedRules,
    aggregatedOutput: {
      gridSize: yPoints.length,
      maxMembership: roundDecimals(maxMu, 6),
      exceedsUnitInterval: maxMu > 1.0 + 1e-9,
      sumMembership: roundDecimals(denom, 6),
      nonZeroPoints,
      gridValues: aggregatedCurve.map((v) => roundDecimals(v, 6)),
    },
    centroid: centroid !== null ? roundDecimals(centroid, 6) : null,
    compatibilityScore: score,
    dominantOutputLevel: dominantLevel,
  };
}

function evaluateOutfit(garments, request, profile, config = loadFuzzyConfig(), options = {}) {
  const extracted = extractAllDimensions(garments, request, profile, config);
  const crispInputs = {};
  const evidenceByDim = {};
  for (const dim of config.dimensions) {
    crispInputs[dim] = extracted[dim].evaluable ? extracted[dim].value : null;
    evidenceByDim[dim] = extracted[dim].evidence;
  }
  return evaluateFromCrispInputs(crispInputs, config, {
    ...options,
    evidenceByDim,
  });
}

module.exports = {
  DEFAULT_CONFIG_PATH,
  SUPPORTED_AGGREGATORS,
  loadFuzzyConfig,
  normalizeWeights,
  evaluateFromCrispInputs,
  evaluateOutfit,
};
