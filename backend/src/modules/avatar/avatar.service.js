'use strict';

const { OTHER_MEASUREMENT_KEYS } = require('./avatar.catalogs');
const {
  sanitizeAvatarConfiguration,
  toAvatarDto,
  toMeasurementsDto,
} = require('./avatar.mapper');

function buildOtherMeasurementsDelta(rawOtherMeasurements) {
  const setOtherMeasurements = {};
  const removeOtherKeys = [];

  if (!rawOtherMeasurements || typeof rawOtherMeasurements !== 'object') {
    return { setOtherMeasurements, removeOtherKeys };
  }

  for (const key of OTHER_MEASUREMENT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(rawOtherMeasurements, key)) {
      continue;
    }
    const value = rawOtherMeasurements[key];
    if (value === undefined) {
      continue;
    }
    if (value === null) {
      removeOtherKeys.push(key);
    } else {
      setOtherMeasurements[key] = value;
    }
  }

  return { setOtherMeasurements, removeOtherKeys };
}

function createAvatarService(avatarRepository) {
  return {
    async getAvatar(userId) {
      const row = await avatarRepository.findAvatarByUserId(userId);
      return toAvatarDto(row);
    },

    async updateAvatar(userId, payload) {
      const type = payload.type === 'custom' ? 'custom' : 'generic';
      const configuration =
        type === 'generic' ? {} : sanitizeAvatarConfiguration(payload.configuration);

      const savedRow = await avatarRepository.upsertAvatar(userId, {
        type,
        configuration,
      });

      return toAvatarDto(savedRow);
    },

    async deleteAvatar(userId) {
      await avatarRepository.deleteAvatarByUserId(userId);
    },

    async getMeasurements(userId) {
      const row = await avatarRepository.findMeasurementsByUserId(userId);
      return toMeasurementsDto(row);
    },

    async updateMeasurements(userId, payload) {
      const hasHeight = Object.prototype.hasOwnProperty.call(payload, 'height') && payload.height !== undefined;
      const heightValue = hasHeight ? payload.height : null;
      const { setOtherMeasurements, removeOtherKeys } = buildOtherMeasurementsDelta(
        payload.otherMeasurements
      );

      const savedRow = await avatarRepository.upsertMeasurementsPartial(userId, {
        hasHeight,
        heightValue,
        setOtherMeasurements,
        removeOtherKeys,
      });

      return toMeasurementsDto(savedRow);
    },

    async deleteMeasurements(userId) {
      await avatarRepository.deleteMeasurementsByUserId(userId);
    },
  };
}

module.exports = {
  createAvatarService,
};
