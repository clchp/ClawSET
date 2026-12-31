'use strict';

function sendPrivateImageStream(res, next, { stream, mimeType }) {
  res.setHeader('Content-Type', mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', 'inline');

  const onClose = () => {
    if (!res.writableEnded && typeof stream.destroy === 'function' && !stream.destroyed) {
      stream.destroy();
    }
  };

  const cleanupCloseListener = () => {
    if (typeof res.off === 'function') {
      res.off('close', onClose);
    } else if (typeof res.removeListener === 'function') {
      res.removeListener('close', onClose);
    }
  };

  res.once('close', onClose);

  stream.once('end', cleanupCloseListener);

  stream.on('error', (err) => {
    cleanupCloseListener();
    if (!res.headersSent) {
      return next(err);
    }
    if (!res.destroyed) {
      res.destroy(err);
    }
  });

  stream.pipe(res);
}

function createWardrobeController(wardrobeService) {
  return {
    async listCategories(req, res) {
      const categories = await wardrobeService.listCategories();
      return res.status(200).json({ data: categories });
    },

    async listSubcategories(req, res) {
      const subcategories = await wardrobeService.listSubcategoriesByCategory(
        req.params.categoryId,
        req.auth.userId
      );
      return res.status(200).json({ data: subcategories });
    },

    async createSubcategory(req, res) {
      const created = await wardrobeService.createSubcategory(req.auth.userId, req.body);
      return res.status(201).json({ data: created });
    },

    async updateSubcategory(req, res) {
      const updated = await wardrobeService.updateSubcategory(
        req.auth.userId,
        req.params.id,
        req.body
      );
      return res.status(200).json({ data: updated });
    },

    async deleteSubcategory(req, res) {
      await wardrobeService.deleteSubcategory(req.auth.userId, req.params.id);
      return res.status(204).end();
    },

    async uploadGarmentImage(req, res) {
      const result = await wardrobeService.uploadTemporaryGarmentImage(
        req.auth.userId,
        req.file.buffer
      );
      return res.status(201).json({ data: result });
    },

    async getTemporaryUploadImage(req, res, next) {
      const image = await wardrobeService.getTemporaryUploadImageStream(
        req.auth.userId,
        req.params.uploadId
      );
      return sendPrivateImageStream(res, next, image);
    },

    async analyzeGarmentImage(req, res) {
      const result = await wardrobeService.analyzeTemporaryGarmentImage(
        req.auth.userId,
        req.body.uploadId
      );
      return res.status(200).json({ data: result });
    },

    async createGarment(req, res) {
      const created = await wardrobeService.createGarment(req.auth.userId, req.body);
      return res.status(201).json({ data: created });
    },

    async listGarments(req, res) {
      const result = await wardrobeService.listGarments(req.auth.userId, req.query);
      return res.status(200).json(result);
    },

    async getGarmentById(req, res) {
      const garment = await wardrobeService.getGarmentById(req.auth.userId, req.params.id);
      return res.status(200).json({ data: garment });
    },

    async getGarmentImage(req, res, next) {
      const image = await wardrobeService.getGarmentImageStream(req.auth.userId, req.params.id);
      return sendPrivateImageStream(res, next, image);
    },

    async updateGarment(req, res) {
      const updated = await wardrobeService.updateGarment(
        req.auth.userId,
        req.params.id,
        req.body
      );
      return res.status(200).json({ data: updated });
    },

    async updateGarmentStatus(req, res) {
      const result = await wardrobeService.updateGarmentStatus(
        req.auth.userId,
        req.params.id,
        req.body
      );
      return res.status(200).json({ data: result });
    },

    async deleteGarment(req, res) {
      await wardrobeService.deleteGarment(req.auth.userId, req.params.id);
      return res.status(204).end();
    },
  };
}

module.exports = {
  createWardrobeController,
  sendPrivateImageStream,
};
