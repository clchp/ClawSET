'use strict';

const argon2 = require('argon2');

const ARGON2_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB (recomendación OWASP mínima para Argon2id)
  timeCost: 2,
  parallelism: 1,
});

// Hash Argon2id dummy válido (generado con los mismos parámetros) para reducir diferencias temporales en login
let dummyHashPromise = null;

function getDummyHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash('clawset-dummy-timing-guard-value', ARGON2_OPTIONS);
  }
  return dummyHashPromise;
}

async function hashPassword(plainPassword) {
  return argon2.hash(plainPassword, ARGON2_OPTIONS);
}

async function verifyPassword(storedHash, plainPassword) {
  if (typeof storedHash !== 'string' || storedHash.length === 0 || typeof plainPassword !== 'string') {
    return false;
  }

  try {
    return await argon2.verify(storedHash, plainPassword);
  } catch {
    return false;
  }
}

async function verifyDummyPassword(plainPassword) {
  const dummyHash = await getDummyHash();
  try {
    await argon2.verify(dummyHash, typeof plainPassword === 'string' ? plainPassword : '');
  } catch {
    // Ignorar siempre el resultado de la verificación dummy
  }
  return false;
}

module.exports = {
  ARGON2_OPTIONS,
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
};
