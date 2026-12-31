'use strict';

function createStylistController(stylistService) {
  return {
    async createRequest(req, res) {
      const result = await stylistService.createStylistRequest(req.auth.userId, req.body);
      return res.status(201).json({ data: result });
    },

    async listRequests(req, res) {
      const result = await stylistService.listStylistRequests(req.auth.userId, req.query);
      return res.status(200).json(result);
    },

    async getRequestById(req, res) {
      const result = await stylistService.getStylistRequestById(req.auth.userId, req.params.id);
      return res.status(200).json({ data: result });
    },
  };
}

module.exports = {
  createStylistController,
};
