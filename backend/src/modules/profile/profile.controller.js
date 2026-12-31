'use strict';

function createProfileController(profileService) {
  return {
    async getProfile(req, res) {
      const profile = await profileService.getProfile(req.auth.userId);
      return res.status(200).json({ data: profile });
    },

    async updateProfile(req, res) {
      const profile = await profileService.updateProfile(req.auth.userId, req.body);
      return res.status(200).json({ data: profile });
    },

    async skipOnboarding(req, res) {
      const result = await profileService.skipOnboarding(req.auth.userId);
      return res.status(200).json({ data: result });
    },

    async getQuestionnaire(req, res) {
      const questionnaire = await profileService.getQuestionnaire();
      return res.status(200).json({ data: questionnaire });
    },

    async getQuestionnaireResponses(req, res) {
      const result = await profileService.getQuestionnaireResponses(req.auth.userId, {
        includeHistory: req.query.includeHistory,
      });
      return res.status(200).json({ data: result });
    },

    async submitQuestionnaire(req, res) {
      const result = await profileService.submitQuestionnaire(req.auth.userId, req.body);
      return res.status(200).json({ data: result });
    },
  };
}

module.exports = {
  createProfileController,
};
