const express = require('express');
const mongoose = require('mongoose');
const Evaluation = require('../models/Evaluation');
const User = require('../models/User');
const { verifyAdmin } = require('../middleware/authmiddleware');
const { getImageDisplayName } = require('../utils/imageFile');
const { classificationCsv, serializeCsv } = require('../utils/classificationCsv');
const { formatSafeError } = require('../utils/safeLog');
const router = express.Router();

router.get('/export/:projectId', verifyAdmin, async (req, res) => {
  try {
    const { projectId } = req.params;
    if (!mongoose.isValidObjectId(projectId)) {
      return res.status(400).json({ message: 'Mã dự án không hợp lệ!' });
    }
    const data = await Evaluation.find({ projectId })
      .populate({ path: 'imageId', select: 'filename storageKey path deletionPending', match: { projectId, deletionPending: { $ne: true } } })
      .select('imageId userId finalLabels evaluatedAt').lean();

    if (!data || data.length === 0) {
      return res.status(404).json({ message: 'Bộ dữ liệu này chưa có ảnh nào được gán nhãn!' });
    }

    const userIds = [...new Set(data.filter((item) => item.imageId && item.userId).map((item) => String(item.userId)))];
    const users = await User.find({ _id: { $in: userIds } }).select('_id username').lean();
    const usernames = new Map(users.map((user) => [String(user._id), user.username]));
    const { rows, csv } = classificationCsv(data, usernames);
    if (rows.length === 0) {
      return res.status(404).json({ message: 'Không có dữ liệu ảnh hợp lệ để xuất file!' });
    }

    const safeProjectId = String(projectId).replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-disposition', `attachment; filename=dataset_${safeProjectId}.csv`);
    res.setHeader('Content-type', 'text/csv; charset=utf-8');
    res.status(200).send(csv);
  } catch (error) {
    console.error('Lỗi khi xuất dữ liệu:', formatSafeError(error));
    res.status(500).json({ message: 'Lỗi server khi xuất file' });
  }
});

router.get('/export/user/:userId', verifyAdmin, async (req, res) => {
  try {
    const { userId } = req.params;
    if (!mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ message: 'Mã người dùng không hợp lệ!' });
    }
    const user = await User.findById(userId).select('username');

    if (!user) {
      return res.status(404).json({ message: 'Không tìm thấy người dùng!' });
    }

    const evaluations = await Evaluation.find({ userId })
      .populate('imageId', 'filename storageKey path')
      .populate('userId', 'username')
      .select('finalLabels evaluatedAt')
      .sort({ evaluatedAt: -1 });

    if (!evaluations || evaluations.length === 0) {
      return res.status(404).json({ message: 'Người dùng này chưa có dữ liệu gán nhãn để xuất!' });
    }

    const annotators = [user.username || 'unknown'];
    const imageLabelRowsMap = new Map();

    evaluations.forEach((item) => {
      if (!item.imageId) return;

      const imageId = String(item.imageId._id || item.imageId);
      const imageName = getImageDisplayName(item.imageId);
      const annotator = item.userId && item.userId.username;
      const labels = Array.isArray(item.finalLabels) ? item.finalLabels : [];
      const uniqueLabels = Array.from(new Set(labels.map((label) => String(label).trim()).filter(Boolean)));

      uniqueLabels.forEach((label) => {
        const rowKey = `${imageId}::${label}`;

        if (!imageLabelRowsMap.has(rowKey)) {
          imageLabelRowsMap.set(rowKey, {
            image: imageName,
            label,
            byAnnotator: {}
          });
        }

        if (annotator) {
          imageLabelRowsMap.get(rowKey).byAnnotator[annotator] = 'x';
        }
      });
    });

    const imageLabelRows = Array.from(imageLabelRowsMap.values()).sort((a, b) => {
      const imageCompare = a.image.localeCompare(b.image, 'vi', { sensitivity: 'base' });
      if (imageCompare !== 0) return imageCompare;
      return a.label.localeCompare(b.label, 'vi', { sensitivity: 'base' });
    });

    if (imageLabelRows.length === 0) {
      return res.status(404).json({ message: 'Không có dữ liệu ảnh hợp lệ để xuất file!' });
    }

    const header = ['image', 'label', ...annotators];
    const rows = imageLabelRows.map((row) => [
      row.image,
      row.label,
      ...annotators.map((annotator) => row.byAnnotator[annotator] || '')
    ]);

    const safeUsername = String(user.username || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-disposition', `attachment; filename=user_${safeUsername}_labels.csv`);
    res.setHeader('Content-type', 'text/csv; charset=utf-8');
    res.status(200).send(serializeCsv(header, rows));
  } catch (error) {
    console.error('Lỗi khi xuất CSV theo user:', formatSafeError(error));
    res.status(500).json({ message: 'Lỗi server khi xuất file CSV theo người dùng' });
  }
});

module.exports = router;
