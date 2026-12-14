const express = require('express');
const {
  getProjectReviewQueue,
  getImageReviewDetail,
  submitReviewDecision
} = require('../../services/segmentation/review');
const { sendError, trackActivity } = require('./shared');

const router = express.Router();

router.get('/segmentation/review/projects/:projectId', async (req, res) => {
  try {
    const result = await getProjectReviewQueue(req.user, req.params.projectId);
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/segmentation/review/images/:imageId', async (req, res) => {
  try {
    const result = await getImageReviewDetail(req.user, req.params.imageId, {
      onActivityImage: trackActivity(req)
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

router.put('/segmentation/review/images/:imageId', async (req, res) => {
  try {
    const result = await submitReviewDecision(req.user, req.params.imageId, req.body, {
      onActivityImage: trackActivity(req)
    });
    req.audit?.(req.body?.status === 'approved' ? 'final_approve' : 'final_return', {
      imageId: req.activityImage.imageId,
      projectId: req.activityImage.projectId,
      revision: result.finalMask?.version || result.version
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

module.exports = router;
