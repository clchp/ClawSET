'use strict';

function createAvatarController(avatarService) {
  return {
    async getAvatar(req, res) {
      const avatar = await avatarService.getAvatar(req.auth.userId);
      return res.status(200).json({ data: avatar });
    },

    async updateAvatar(req, res) {
      const avatar = await avatarService.updateAvatar(req.auth.userId, req.body);
      return res.status(200).json({ data: avatar });
    },

    async deleteAvatar(req, res) {
      await avatarService.deleteAvatar(req.auth.userId);
      return res.status(204).send();
    },

    async getMeasurements(req, res) {
      const measurements = await avatarService.getMeasurements(req.auth.userId);
      return res.status(200).json({ data: measurements });
    },

    async updateMeasurements(req, res) {
      const measurements = await avatarService.updateMeasurements(req.auth.userId, req.body);
      return res.status(200).json({ data: measurements });
    },

    async deleteMeasurements(req, res) {
      await avatarService.deleteMeasurements(req.auth.userId);
      return res.status(204).send();
    },
  };
}

module.exports = {
  createAvatarController,
};
