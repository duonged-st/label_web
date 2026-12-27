const express = require('express');
const mongoose = require('mongoose');
const Evaluation = require('../models/Evaluation');
const User = require('../models/User');
const { verifyAdmin } = require('../middleware/authmiddleware');
const { classificationCsv, userClassificationCsv } = require('../utils/classificationCsv');
const { formatSafeError } = require('../utils/safeLog');
const router = express.Router();

router.get('/export/:projectId', verifyAdmin, async (req, res) => {
  try {
    const { projectId } = req.params;
    if (!mongoose.isValidObjectId(projectId)) {
      return res.status(400).json({ message: 'Mã dự án không hợp lệ!' });
    }
    const rawFormat = req.query.format == null || req.query.format === ''
      ? 'stats'
      : String(req.query.format).trim().toLowerCase();
    if (rawFormat !== 'stats' && rawFormat !== 'legacy') {
      return res.status(400).json({ message: 'Định dạng CSV không hợp lệ! Chỉ hỗ trợ "stats" hoặc "legacy".' });
    }
    const data = await Evaluation.find({ projectId })
      .populate({ path: 'imageId', select: 'filename storageKey path projectId deletionPending', match: { projectId, deletionPending: { $ne: true } } })
      .select('imageId userId projectId finalLabels evaluatedAt').lean();

    if (!data || data.length === 0) {
      return res.status(404).json({ message: 'Bộ dữ liệu này chưa có ảnh nào được gán nhãn!' });
    }

    const userIds = [...new Set(data.filter((item) => item.imageId && item.userId).map((item) => String(item.userId)))];
    const users = await User.find({ _id: { $in: userIds } }).select('_id username').lean();
    const usernames = new Map(users.map((user) => [String(user._id), user.username]));
    const { rows, csv } = classificationCsv(data, usernames, { format: rawFormat, projectId });
    if (rows.length === 0) {
      return res.status(404).json({ message: 'Không có dữ liệu ảnh hợp lệ để xuất file!' });
    }

    const safeProjectId = String(projectId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const suffix = rawFormat === 'legacy' ? '_legacy' : '';
    res.setHeader('Content-disposition', `attachment; filename=dataset_${safeProjectId}${suffix}.csv`);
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
    const user = await User.findById(userId).select('username').lean();

    if (!user) {
      return res.status(404).json({ message: 'Không tìm thấy người dùng!' });
    }

    const evaluations = await Evaluation.find({ userId })
      .populate({ path: 'imageId', select: 'filename storageKey path projectId deletionPending', match: { deletionPending: { $ne: true } } })
      .populate({ path: 'projectId', select: '_id' })
      .select('imageId userId projectId finalLabels evaluatedAt')
      .lean();

    if (!evaluations || evaluations.length === 0) {
      return res.status(404).json({ message: 'Người dùng này chưa có dữ liệu gán nhãn để xuất!' });
    }

    const { rows, csv } = userClassificationCsv(evaluations, user.username, { requireValidProject: true });
    if (rows.length === 0) {
      return res.status(404).json({ message: 'Không có dữ liệu ảnh hợp lệ để xuất file!' });
    }

    const safeUsername = String(user.username || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-disposition', `attachment; filename=user_${safeUsername}_labels.csv`);
    res.setHeader('Content-type', 'text/csv; charset=utf-8');
    res.status(200).send(csv);
  } catch (error) {
    console.error('Lỗi khi xuất CSV theo user:', formatSafeError(error));
    res.status(500).json({ message: 'Lỗi server khi xuất file CSV theo người dùng' });
  }
});

module.exports = router;
