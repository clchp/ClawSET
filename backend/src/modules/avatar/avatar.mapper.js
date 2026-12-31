'use strict';

const {
  AVATAR_CONFIGURATION_KEYS,
  OTHER_MEASUREMENT_KEYS,
} = require('./avatar.catalogs');

const ALLOWED_AVATAR_CONFIG_KEY_SET = new Set(AVATAR_CONFIGURATION_KEYS);
const ALLOWED_OTHER_MEASUREMENT_KEY_SET = new Set(OTHER_MEASUREMENT_KEYS);

function toIsoUtc(value) {
  if (!value) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function sanitizeAvatarConfiguration(rawConfiguration) {
  if (!rawConfiguration || typeof rawConfiguration !== 'object' || Array.isArray(rawConfiguration)) {
    return {};
  }

  const clean = {};
  for (const key of AVATAR_CONFIGURATION_KEYS) {
    if (!ALLOWED_AVATAR_CONFIG_KEY_SET.has(key)) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(rawConfiguration, key)) {
      continue;
    }
    const value = rawConfiguration[key];
    if (value === undefined) {
      continue;
    }
    clean[key] = Array.isArray(value) ? [...value] : value;
  }

  return clean;
}

function sanitizeOtherMeasurements(rawOtherMeasurements) {
  if (
    !rawOtherMeasurements ||
    typeof rawOtherMeasurements !== 'object' ||
    Array.isArray(rawOtherMeasurements)
  ) {
    return {};
  }

  const clean = {};
  for (const key of OTHER_MEASUREMENT_KEYS) {
    if (!ALLOWED_OTHER_MEASUREMENT_KEY_SET.has(key)) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(rawOtherMeasurements, key)) {
      continue;
    }
    const value = rawOtherMeasurements[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      clean[key] = value;
    }
  }

  return clean;
}

function toDefaultAvatarDto() {
  return {
    type: 'generic',
    configuration: {},
    isDefault: true,
    updatedAt: null,
  };
}

function toAvatarDto(row) {
  if (!row) {
    return toDefaultAvatarDto();
  }

  const type = row.tipo === 'custom' ? 'custom' : 'generic';
  return {
    type,
    configuration: type === 'generic' ? {} : sanitizeAvatarConfiguration(row.configuracion),
    isDefault: false,
    updatedAt: toIsoUtc(row.fecha_actualizacion),
  };
}

function toDefaultMeasurementsDto() {
  return {
    height: null,
    otherMeasurements: {},
    updatedAt: null,
  };
}

function toMeasurementsDto(row) {
  if (!row) {
    return toDefaultMeasurementsDto();
  }

  const height =
    row.altura === null || row.altura === undefined ? null : Number(row.altura);

  return {
    height: Number.isFinite(height) ? height : null,
    otherMeasurements: sanitizeOtherMeasurements(row.otras_medidas),
    updatedAt: toIsoUtc(row.fecha_actualizacion),
  };
}

module.exports = {
  sanitizeAvatarConfiguration,
  sanitizeOtherMeasurements,
  toDefaultAvatarDto,
  toAvatarDto,
  toDefaultMeasurementsDto,
  toMeasurementsDto,
};
