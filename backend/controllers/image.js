const express = require('express');
const { verifyAdmin } = require('../middleware/authmiddleware');
const imageService = require('../services/image/imageService');
const { formatSafeError } = require('../utils/safeLog');

const router = express.Router();

// [GET] /api/images - Lấy danh sách ảnh
router.get('/images', async (req, res) => {
  try {
    const result = await imageService.listImages(req.user, req.query);
    return res.status(200).json(result);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi lấy danh sách ảnh:', error);
    return res.status(500).json({ message: 'Lỗi server' });
  }
});

// [GET] /api/images/:id/file - Originals and previews share the same access checks.
router.get('/images/:id/file', async (req, res) => {
  try {
    const image = await imageService.resolveImageFileAccess(req.user, req.params.id);
    req.activityImage = { projectId: image.projectId, imageId: image._id };

    const asset = await imageService.loadImageAsset(image, req.query.variant);

    if (asset.kind === 'buffer') {
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      return res.type(asset.contentType).send(asset.buffer);
    }

    const { stream, contentType, contentLength } = asset;
    if (res.destroyed) return stream.destroy();

    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', contentType);
    if (contentLength !== null) {
      res.setHeader('Content-Length', contentLength);
    }

    const cleanup = () => {
      if (stream && !stream.destroyed) {
        stream.destroy();
      }
    };
    res.once('close', cleanup);
    stream.on('error', (streamError) => {
      console.error('Lỗi stream ảnh từ MinIO:', formatSafeError(streamError));
      if (!res.headersSent) {
        res.status(500).json({ message: 'Không thể tải tệp ảnh.' });
      } else {
        res.destroy(streamError);
      }
    });
    stream.pipe(res);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi tải tệp ảnh:', formatSafeError(error));
    if (!res.headersSent) {
      return res.status(500).json({ message: 'Lỗi server khi tải ảnh.' });
    }
  }
});

// [DELETE] /api/images/:id - Xóa 1 bức ảnh
router.delete('/images/:id', verifyAdmin, async (req, res) => {
  try {
    const deleted = await imageService.deleteSingleImage(req.params.id);
    req.audit?.('delete_image', { projectId: deleted.projectId, imageId: deleted.imageId });
    return res.status(200).json({ message: 'Đã xóa ảnh và dọn dẹp dữ liệu thành công!' });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi xóa ảnh:', error);
    return res.status(500).json({ message: 'Lỗi server khi xóa ảnh' });
  }
});

// [DELETE] /api/images/project/:projectId - Xóa toàn bộ ảnh của một dự án
router.delete('/images/project/:projectId', verifyAdmin, async (req, res) => {
  try {
    const { projectId } = req.params;
    const { deletedCount, failedCount } = await imageService.deleteProjectImages(projectId);

    if (deletedCount) req.audit?.('delete_batch', { projectId, count: deletedCount });

    if (failedCount > 0) {
      return res.status(500).json({
        message: `Đã xóa ${deletedCount} ảnh, còn ${failedCount} ảnh chưa xóa được. Vui lòng thử lại.`,
        deletedCount,
        failedCount
      });
    }

    return res.status(200).json({
      message: `Đã xóa toàn bộ ${deletedCount} ảnh của dự án.`,
      deletedCount
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi xóa toàn bộ ảnh theo dự án:', error);
    return res.status(500).json({ message: 'Lỗi server khi xóa toàn bộ ảnh của dự án' });
  }
});

module.exports = router;
