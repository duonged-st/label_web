const express = require('express');
const {
  getFinalMaskEditableState,
  getFinalMaskRawPng,
  saveFinalMaskDraft
} = require('../../services/segmentation/finalMask');
const {
  exportApprovedFinalMaskPng,
  exportApprovedFinalMaskJson
} = require('../../services/segmentation/export');
const { sendError, trackActivity, setHeaders } = require('./shared');

const router = express.Router();

// [GET] /api/segmentation/review/images/:imageId/final-mask - Load Final Mask & editable state
router.get('/segmentation/review/images/:imageId/final-mask', async (req, res) => {
  try {
    const result = await getFinalMaskEditableState(req.user, req.params.imageId, req.query, {
      onActivityImage: trackActivity(req)
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

// [GET] /api/segmentation/review/images/:imageId/final-mask/raw - Stream 16-bit PNG for preview/base raster
router.get('/segmentation/review/images/:imageId/final-mask/raw', async (req, res) => {
  try {
    const { pngBuffer, headers } = await getFinalMaskRawPng(req.user, req.params.imageId, req.query, {
      onActivityImage: trackActivity(req)
    });
    setHeaders(res, headers);
    res.send(pngBuffer);
  } catch (error) {
    sendError(res, error);
  }
});

// [PUT] /api/segmentation/review/images/:imageId/final-mask/draft - Save edited Final Mask draft (MongoDB + MinIO)
router.put('/segmentation/review/images/:imageId/final-mask/draft', async (req, res) => {
  try {
    const result = await saveFinalMaskDraft(req.user, req.params.imageId, req.body, {
      onActivityImage: trackActivity(req)
    });
    req.audit?.('final_draft', {
      imageId: req.activityImage.imageId,
      projectId: req.activityImage.projectId,
      revision: result.draftFinalMask.version
    });
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

// [GET] /api/segmentation/review/images/:imageId/final-mask/export/png - Official approved 16-bit PNG
router.get('/segmentation/review/images/:imageId/final-mask/export/png', async (req, res) => {
  try {
    const { pngBuffer, headers, image, finalMask } = await exportApprovedFinalMaskPng(
      req.user,
      req.params.imageId,
      req.query.version,
      { onActivityImage: trackActivity(req) }
    );
    setHeaders(res, headers);
    req.audit?.('final_png', {
      imageId: image._id,
      projectId: image.projectId,
      revision: finalMask.version
    });
    res.send(pngBuffer);
  } catch (error) {
    sendError(res, error);
  }
});

// [GET] /api/segmentation/review/images/:imageId/final-mask/export/json - Official approved metadata JSON
router.get('/segmentation/review/images/:imageId/final-mask/export/json', async (req, res) => {
  try {
    const { jsonText, headers, image, project, finalMask } = await exportApprovedFinalMaskJson(
      req.user,
      req.params.imageId,
      req.query.version,
      { onActivityImage: trackActivity(req) }
    );
    setHeaders(res, headers);
    req.audit?.('final_json', {
      imageId: image._id,
      projectId: project._id,
      revision: finalMask.version
    });
    res.send(jsonText);
  } catch (error) {
    sendError(res, error);
  }
});

module.exports = router;
