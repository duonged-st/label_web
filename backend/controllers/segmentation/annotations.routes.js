const express = require('express');
const {
  getProjectSegmentationSummary,
  predictImageSam,
  precomputeImageSam,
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

router.post('/segmentation/images/:imageId/sam/precompute', async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const result = await precomputeImageSam(req.user, req.params.imageId, controller.signal, {
      onActivityImage: trackActivity(req)
    });
    if (res.destroyed || res.writableEnded || controller.signal.aborted) return;
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    if (res.destroyed || res.writableEnded || controller.signal.aborted) return;
    if (error?.name === 'AbortError' && !error.status) {
      return res.status(409).set('Cache-Control', 'no-store').json({
        message: error.message || 'Yêu cầu chuẩn bị SAM đã bị hủy.',
        cancelled: true
      });
    }
    sendError(res, error);
  }
});

router.post('/segmentation/images/:imageId/sam', async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const streaming = req.get('Accept') === 'application/x-ndjson';
  let heartbeat;
  const publish = event => {
    if (res.destroyed || res.writableEnded) return;
    if (!res.headersSent) {
      res.set({
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no'
      });
      heartbeat = setInterval(() => {
        if (!res.destroyed && !res.writableNeedDrain) res.write('\n');
      }, 15000);
    }
    res.write(JSON.stringify(event) + '\n');
  };
  try {
    const result = await predictImageSam(req.user, req.params.imageId, req.body, controller.signal, {
      onActivityImage: trackActivity(req),
      progress: streaming ? publish : undefined
    });
    if (res.destroyed) return;
    req.audit?.('sam', {
      projectId: req.activityImage.projectId,
      imageId: req.activityImage.imageId
    });
    if (streaming) {
      publish({ state: 'done', result });
      res.end();
    } else {
      res.set('Cache-Control', 'no-store').json(result);
    }
  } catch (error) {
    if (res.destroyed) return;
    if (!res.headersSent) return sendError(res, error);
    // After the first progress event the HTTP status is already 200.
    req.audit?.('api_error', {
      route: req.route.path, method: req.method, status: error.status || 500, ...req.activityImage
    });
    publish({
      state: 'error', status: error.status || 500,
      message: error.status ? error.message : 'Không thể xử lý yêu cầu MedSAM.'
    });
    res.end();
  } finally {
    clearInterval(heartbeat);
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
