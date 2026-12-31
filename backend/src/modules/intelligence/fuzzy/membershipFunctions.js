'use strict';

/**
 * Funciones de pertenencia difusa (trimf / trapmf) con validación estricta (M5/fuzzy — Etapa 8B.3).
 * Implementación 100 % pura, determinista y alineada con `python/experiments/membership.py`.
 */

function validateFiniteNumber(value, name = 'value') {
  if (typeof value !== 'number' || Number.isNaN(value) || !Number.isFinite(value)) {
    throw new TypeError(`${name} debe ser un número finito válido.`);
  }
  return value;
}

function clamp(value, low, high) {
  const x = validateFiniteNumber(value, 'value');
  const lo = validateFiniteNumber(low, 'low');
  const hi = validateFiniteNumber(high, 'high');
  if (lo > hi) {
    throw new RangeError(`Dominio inválido: low (${lo}) > high (${hi}).`);
  }
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}

function validateTrimfParams(params) {
  if (!Array.isArray(params) || params.length !== 3) {
    throw new RangeError('trimf requiere exactamente 3 parámetros [a, b, c].');
  }
  const [a, b, c] = params.map((p, idx) => validateFiniteNumber(p, `trimf[${idx}]`));
  if (!(a <= b && b <= c)) {
    throw new RangeError(`Parámetros trimf inválidos (deben cumplir a <= b <= c): [${a}, ${b}, ${c}].`);
  }
  return [a, b, c];
}

function validateTrapmfParams(params) {
  if (!Array.isArray(params) || params.length !== 4) {
    throw new RangeError('trapmf requiere exactamente 4 parámetros [a, b, c, d].');
  }
  const [a, b, c, d] = params.map((p, idx) => validateFiniteNumber(p, `trapmf[${idx}]`));
  if (!(a <= b && b <= c && c <= d)) {
    throw new RangeError(
      `Parámetros trapmf inválidos (deben cumplir a <= b <= c <= d): [${a}, ${b}, ${c}, ${d}].`
    );
  }
  return [a, b, c, d];
}

function trimf(x, a, b, c, { domain = null } = {}) {
  const [va, vb, vc] = validateTrimfParams([a, b, c]);
  let val = validateFiniteNumber(x, 'x');
  if (domain !== null) {
    val = clamp(val, domain[0], domain[1]);
  }

  if (val === vb) return 1.0;
  if (val <= va || val >= vc) return 0.0;
  if (val < vb) {
    return vb === va ? 1.0 : (val - va) / (vb - va);
  }
  return vc === vb ? 1.0 : (vc - val) / (vc - vb);
}

function trapmf(x, a, b, c, d, { domain = null } = {}) {
  const [va, vb, vc, vd] = validateTrapmfParams([a, b, c, d]);
  let val = validateFiniteNumber(x, 'x');
  if (domain !== null) {
    val = clamp(val, domain[0], domain[1]);
  }

  if (vb <= val && val <= vc) return 1.0;
  if (val <= va || val >= vd) return 0.0;
  if (val < vb) {
    return vb === va ? 1.0 : (val - va) / (vb - va);
  }
  return vd === vc ? 1.0 : (vd - val) / (vd - vc);
}

function evaluateMf(x, mfSpec, { domain = null } = {}) {
  if (!mfSpec || typeof mfSpec !== 'object') {
    throw new TypeError('mfSpec debe ser un objeto válido.');
  }
  if (mfSpec.type === 'trimf') {
    const [a, b, c] = validateTrimfParams(mfSpec.params);
    return trimf(x, a, b, c, { domain });
  }
  if (mfSpec.type === 'trapmf') {
    const [a, b, c, d] = validateTrapmfParams(mfSpec.params);
    return trapmf(x, a, b, c, d, { domain });
  }
  throw new Error(`Tipo de función de pertenencia no soportado: ${String(mfSpec.type)}`);
}

module.exports = {
  validateFiniteNumber,
  clamp,
  validateTrimfParams,
  validateTrapmfParams,
  trimf,
  trapmf,
  evaluateMf,
};
