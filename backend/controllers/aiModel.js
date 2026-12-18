const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { verifyAdmin } = require('../middleware/authmiddleware');
const aiModelService = require('../services/aiModel/aiModelService');
const { unlinkSafe } = require('../services/aiModel/modelStorage');
const { formatSafeError } = require('../utils/safeLog');
const { createSafeTempStorage, handleMulterUpload } = require('../utils/uploadSecurity');

const router = express.Router();

const tempDir = path.join(os.tmpdir(), 'label-web-aimodel-temp');
if (!fs.existsSync(tempDir)) {
  fs.mkdirSync(tempDir, { recursive: true });
}

const maxModelUploadMb = Number(process.env.MAX_MODEL_UPLOAD_MB) || 4096;
const storage = createSafeTempStorage(tempDir, 'model.bin');

const upload = multer({
  storage,
  limits: {
    fileSize: maxModelUploadMb * 1024 * 1024,
    files: 2
  }
});

// Upload model file lên MinIO và lưu metadata vào MongoDB.
router.post('/ai-models/upload', verifyAdmin, handleMulterUpload(upload.fields([
  { name: 'modelFile', maxCount: 1 },
  { name: 'labelFile', maxCount: 1 }
])), async (req, res) => {
  const file = req.files?.modelFile?.[0];
  const labelFile = req.files?.labelFile?.[0];
  try {
    const created = await aiModelService.uploadAiModel({
      name: req.body?.name,
      dbVersion: req.body?.dbVersion,
      description: req.body?.description,
      file,
      labelFile
    });
    return res.status(201).json({ message: 'Upload AI model thành công!', aiModel: created });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi upload ai model:', formatSafeError(error));
    return res.status(500).json({ message: 'Lỗi server khi upload ai model', error: formatSafeError(error) });
  } finally {
    await unlinkSafe(file?.path);
    await unlinkSafe(labelFile?.path);
  }
});

router.get('/ai-models', verifyAdmin, async (req, res) => {
  try {
    const aiModels = await aiModelService.listAiModels();
    return res.status(200).json(aiModels);
  } catch (error) {
    console.error('Lỗi lấy danh sách ai model:', error);
    return res.status(500).json({ message: 'Lỗi server' });
  }
});

router.get('/ai-models/:id/status', async (req, res) => {
  try {
    const result = await aiModelService.getAiModelStatus(req.params.id, req.user);
    return res.status(result.status).json(result.body);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json(error.body || { loaded: false, message: error.message });
    }
    console.error('Lỗi kiểm tra trạng thái ai model:', error);
    return res.status(500).json({ loaded: false, message: 'Lỗi server' });
  }
});

router.get('/ai-models/:id', verifyAdmin, async (req, res) => {
  try {
    const aiModel = await aiModelService.getAiModelById(req.params.id);
    return res.status(200).json(aiModel);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi lấy ai model:', error);
    return res.status(500).json({ message: 'Lỗi server' });
  }
});

router.put('/ai-models/:id', verifyAdmin, async (req, res) => {
  try {
    const updated = await aiModelService.updateAiModel(req.params.id, req.body || {});
    return res.status(200).json({ message: 'Cập nhật AI model thành công!', aiModel: updated });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi cập nhật ai model:', error);
    return res.status(500).json({ message: 'Lỗi server khi cập nhật AI model', error: error.message });
  }
});

router.delete('/ai-models/:id', verifyAdmin, async (req, res) => {
  try {
    await aiModelService.deleteAiModel(req.params.id);
    return res.status(200).json({ message: 'Đã xóa AI model thành công.' });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi xóa ai model:', error);
    return res.status(500).json({ message: 'Lỗi server' });
  }
});

// Gọi AI service Flask để load model vào RAM/VRAM.
router.post('/ai-models/:id/load', verifyAdmin, async (req, res) => {
  try {
    const result = await aiModelService.loadAiModel(req.params.id);
    return res.status(result.status).json(result.data);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi gọi load model:', error);
    return res.status(500).json({ message: 'Lỗi server khi gọi AI service', error: error.message });
  }
});

// Gọi AI service Flask để unload model khỏi RAM/VRAM.
router.post('/ai-models/:id/unload', verifyAdmin, async (req, res) => {
  try {
    const result = await aiModelService.unloadAiModel(req.params.id);
    return res.status(result.status).json(result.data);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi gọi unload model:', error);
    return res.status(500).json({ message: 'Lỗi server khi gọi AI service', error: error.message });
  }
});

// Gọi AI service Flask để predict nhãn cho ảnh.
router.post('/ai-models/:id/predict', async (req, res) => {
  try {
    const { imageId } = req.body || {};
    const result = await aiModelService.predictWithAiModel(req.params.id, imageId, req.user);
    return res.status(result.status).json(result.data);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi gọi predict model:', error);
    if (error?.name === 'CastError') {
      return res.status(400).json({ message: 'imageId hoặc model id không hợp lệ.' });
    }
    return res.status(500).json({ message: 'Lỗi server khi gọi AI service', error: error.message });
  }
});

// Gán AI model cho project.
router.put('/projects/:id/ai-model', verifyAdmin, async (req, res) => {
  try {
    const updatedProject = await aiModelService.assignProjectAiModel(req.params.id, req.body?.aiModelId);
    return res.status(200).json({ message: 'Đã gán AI model cho dự án.', project: updatedProject });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Lỗi gán ai model cho project:', error);
    return res.status(500).json({ message: 'Lỗi server' });
  }
});

module.exports = router;
