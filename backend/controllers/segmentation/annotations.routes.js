const express = require('express');
const {
  getProjectSegmentationSummary,
  predictImageSam,
  getImageSegmentation,
  saveImageSegmentation
} = require('../../services/segmentation/annotation');
const { sendError, trackActivity } = require('./shared');

const router = express.Router();

// Personal status is independent of Classification evaluations.
router.get('/segmentation/projects/:projectId', async (req, res) => {
  try {
    const result = await getProjectSegmentationSummary(req.user, req.params.projectId);
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/segmentation/images/:imageId/sam', async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const result = await predictImageSam(req.user, req.params.imageId, req.body, controller.signal, {
      onActivityImage: trackActivity(req),
      isAborted: () => res.destroyed
    });
    if (res.destroyed) return;
    req.audit?.('sam', {
      projectId: req.activityImage.projectId,
      imageId: req.activityImage.imageId
    });
    res.set('Cache-Control', 'no-store');
    res.json(result);
  } catch (error) {
    if (!res.destroyed) sendError(res, error);
  }
});

router.get('/segmentation/images/:imageId', async (req, res) => {
  try {
    const result = await getImageSegmentation(req.user, req.params.imageId, {
      onActivityImage: trackActivity(req)
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

router.put('/segmentation/images/:imageId', async (req, res) => {
  try {
    const result = await saveImageSegmentation(req.user, req.params.imageId, req.body, {
      onActivityImage: trackActivity(req)
    });
    if (!result.unchanged) {
      req.audit?.(result.revision > 1 ? 'mask_edit' : 'mask_create', {
        imageId: result.imageId,
        projectId: result.projectId,
        revision: result.revision,
        state: result.annotationState,
        count: result.regions.length
      });
    }
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

module.exports = router;
