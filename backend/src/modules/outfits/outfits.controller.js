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

function createOutfitsController(outfitsService) {
  return {
    async listOutfits(req, res) {
      const result = await outfitsService.listOutfits(req.auth.userId, req.query);
      return res.status(200).json(result);
    },

    async getOutfitById(req, res) {
      const outfit = await outfitsService.getOutfitById(req.auth.userId, req.params.id);
      return res.status(200).json({ data: outfit });
    },

    async getOutfitElementImage(req, res, next) {
      const image = await outfitsService.getOutfitElementImageStream(
        req.auth.userId,
        req.params.id
      );
      return sendPrivateImageStream(res, next, image);
    },

    async toggleFavorite(req, res) {
      const updated = await outfitsService.toggleFavorite(
        req.auth.userId,
        req.params.id,
        req.body
      );
      return res.status(200).json({ data: updated });
    },

    async editOutfitElements(req, res) {
      const newVersion = await outfitsService.editOutfitElements(
        req.auth.userId,
        req.params.id,
        req.body
      );
      return res.status(201).json({ data: newVersion });
    },

    async listRatingReasons(req, res) {
      const reasons = await outfitsService.listRatingReasons();
      return res.status(200).json({ data: reasons });
    },

    async getOutfitRating(req, res) {
      const rating = await outfitsService.getOutfitRating(req.auth.userId, req.params.id);
      return res.status(200).json({ data: rating });
    },

    async upsertOutfitRating(req, res) {
      const rating = await outfitsService.upsertOutfitRating(
        req.auth.userId,
        req.params.id,
        req.body
      );
      return res.status(200).json({ data: rating });
    },
  };
}

module.exports = {
  createOutfitsController,
  sendPrivateImageStream,
};
