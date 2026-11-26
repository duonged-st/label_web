const express = require('express');
const mongoose = require('mongoose');
const Image = require('../models/Image');
const Project = require('../models/Project');
const Segmentation = require('../models/Segmentation');
const User = require('../models/User');
const { canUserAccessImage } = require('../utils/imageParts');
const { withProjectWriteLock } = require('../utils/projectWriteLock');
const { buildClassCatalog, validateAnnotation } = require('../utils/segmentationValidation');
const { predictMedSAM } = require('../utils/medsam');
const { reviewFor } = require('../utils/segmentationReview');
const { hasProjectAccess, normalizeRole } = require('../middleware/authmiddleware');
const router = express.Router();
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

const requireAdmin = (req) => {
  if (!req.user) fail(401, 'Vui lòng đăng nhập.');
  if (normalizeRole(req.user.role) !== 'admin') fail(403, 'Chỉ Admin mới có quyền duyệt Segmentation.');
};

const projectAccess = async (req, projectId) => {
  if (!req.user) fail(401, 'Vui lòng đăng nhập.');
  if (normalizeRole(req.user.role) !== 'admin' && !hasProjectAccess(req.user, projectId)) fail(403, 'Bạn không có quyền truy cập dataset này.');
  const project = await Project.findById(projectId);
  if (!project) fail(404, 'Không tìm thấy dataset.');
  return project;
};
const catalogFor = async (project) => {
  const catalog = buildClassCatalog(project.segmentationClasses || [], project.labels || []);
  if (JSON.stringify(catalog) !== JSON.stringify((project.segmentationClasses || []).map((item) => ({ id: item.id, name: item.name, color: item.color, active: item.active })))) {
    await Project.updateOne({ _id: project._id }, { $set: { segmentationClasses: catalog } });
  }
  return catalog;
};
const sendError = (res, error) => {
  const status = error.status || (error.name === 'CastError' ? 400 : error.code === 11000 ? 409 : 500);
  if (status === 500) console.error('Lỗi segmentation:', error);
  res.status(status).json({ message: error.status ? error.message : status === 409 ? 'Annotation đã thay đổi. Tải lại trước khi lưu.' : status === 400 ? 'ID không hợp lệ.' : 'Không thể xử lý annotation.' });
};

async function reviewImage(imageId) {
  if (!mongoose.isValidObjectId(imageId)) fail(400, 'ID ảnh không hợp lệ.');
  const image = await Image.findOne({ _id: imageId, deletionPending: { $ne: true } })
    .select('+segmentationReview').lean();
  if (!image) fail(404, 'Ảnh không tồn tại hoặc đang được xóa.');
  return image;
}

// Personal status is independent of Classification evaluations.
router.get('/segmentation/projects/:projectId', async (req, res) => {
  try {
    const result = await withProjectWriteLock(req.params.projectId, async () => {
      const project = await projectAccess(req, req.params.projectId);
      const classes = await catalogFor(project);
      const images = await Image.find({ projectId: project._id, deletionPending: { $ne: true } }).select('_id projectId partId').lean();
      const access = await Promise.all(images.map((image) => canUserAccessImage(req.user, project, image)));
      const ids = images.filter((_, index) => access[index]).map((image) => image._id);
      const annotations = await Segmentation.aggregate([
        { $match: { projectId: project._id, userId: new mongoose.Types.ObjectId(req.user.userId), imageId: { $in: ids } } },
        { $project: {
          _id: 0, imageId: 1, revision: 1, updatedAt: 1,
          regionCount: { $size: '$regions' },
          maskCount: { $size: { $filter: { input: '$regions', as: 'region', cond: { $in: ['$$region.type', ['polygon', 'brush']] } } } }
        } }
      ]);
      return { classes, annotations };
    });
    res.json(result);
  } catch (error) { sendError(res, error); }
});

router.get('/segmentation/review/projects/:projectId', async (req, res) => {
  try {
    requireAdmin(req);
    const result = await withProjectWriteLock(req.params.projectId, async () => {
      const project = await projectAccess(req, req.params.projectId);
      const classes = await catalogFor(project);
      const [images, groups] = await Promise.all([
        Image.find({ projectId: project._id, deletionPending: { $ne: true } })
          .select('_id filename path partId uploadDate +segmentationReview').sort({ uploadDate: 1, _id: 1 }).lean(),
        Segmentation.aggregate([
          { $match: { projectId: project._id } },
          { $group: {
            _id: '$imageId',
            annotations: { $push: { _id: '$_id', userId: '$userId', revision: '$revision' } },
            lastUpdatedAt: { $max: '$updatedAt' }
          } }
        ])
      ]);
      const byImage = new Map(groups.map((group) => [String(group._id), group]));
      const userIds = [...new Set(groups.flatMap((group) => group.annotations.map((item) => String(item.userId))))];
      const users = await User.find({ _id: { $in: userIds } }).select('_id username').lean();
      return {
        classes,
        users: users.map((user) => ({ userId: user._id, username: user.username })),
        images: images.map(({ segmentationReview, ...image }) => {
          const group = byImage.get(String(image._id));
          const annotations = group?.annotations || [];
          const { status, snapshot } = reviewFor(segmentationReview, annotations);
          return { ...image, reviewStatus: status, snapshot,
            raterIds: annotations.map((item) => item.userId), lastUpdatedAt: group?.lastUpdatedAt || null };
        })
      };
    });
    res.json(result);
  } catch (error) { sendError(res, error); }
});

router.get('/segmentation/review/images/:imageId', async (req, res) => {
  try {
    requireAdmin(req);
    const initial = await reviewImage(req.params.imageId);
    const result = await withProjectWriteLock(initial.projectId, async () => {
      const image = await reviewImage(initial._id);
      const project = await projectAccess(req, image.projectId);
      const classes = await catalogFor(project);
      const annotations = await Segmentation.find({ imageId: image._id })
        .select('userId width height revision updatedAt regions').lean();
      const users = await User.find({ _id: { $in: annotations.map((item) => item.userId) } }).select('username').lean();
      const names = new Map(users.map((user) => [String(user._id), user.username]));
      return {
        schemaVersion: 1, imageId: image._id, filename: image.filename, path: image.path,
        projectId: project._id, projectName: project.name, classes,
        review: reviewFor(image.segmentationReview, annotations),
        annotations: annotations
          .map((item) => ({ ...item, username: names.get(String(item.userId)) || '(đã xóa)' }))
          .sort((a, b) => a.username.localeCompare(b.username))
      };
    });
    res.json(result);
  } catch (error) { sendError(res, error); }
});

router.put('/segmentation/review/images/:imageId', async (req, res) => {
  try {
    requireAdmin(req);
    const { status, note = '', snapshot, version, raterIds } = req.body || {};
    if (!['approved', 'changes_requested'].includes(status) || typeof note !== 'string' ||
        note.length > 1000 || (status === 'changes_requested' && !note.trim()) ||
        typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot) ||
        !Number.isSafeInteger(version) || version < 0 || !Array.isArray(raterIds) ||
        !raterIds.length || !raterIds.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) ||
        new Set(raterIds).size !== raterIds.length) fail(400, 'Thông tin duyệt không hợp lệ. Yêu cầu sửa cần có ghi chú.');
    const initial = await reviewImage(req.params.imageId);
    const result = await withProjectWriteLock(initial.projectId, async () => {
      const image = await reviewImage(initial._id);
      const annotations = await Segmentation.find({ imageId: image._id }).select('userId revision').lean();
      const current = reviewFor(image.segmentationReview, annotations);
      if (current.snapshot !== snapshot || current.version !== version) {
        fail(409, 'Bản gán nhãn hoặc quyết định đã thay đổi. Hãy tải lại trước khi duyệt.');
      }
      const available = new Map(annotations.map((item) => [String(item.userId), item.revision]));
      if (!raterIds.every((id) => available.has(id))) fail(400, 'Người gán đã chọn không thuộc ảnh này.');
      const raters = raterIds.map((userId) => ({ userId, revision: available.get(userId) }));
      const decision = { status, note: note.trim(), snapshot, raters, reviewerId: req.user.userId,
        reviewerName: req.user.username, reviewedAt: new Date(), version: version + 1 };
      const saved = await Image.updateOne({
        _id: image._id, deletionPending: { $ne: true },
        'segmentationReview.version': version || { $exists: false }
      }, { $set: { segmentationReview: decision } }, { runValidators: true });
      if (!saved.matchedCount) fail(409, 'Quyết định đã thay đổi. Hãy tải lại trước khi duyệt.');
      return reviewFor(decision, annotations);
    });
    res.json(result);
  } catch (error) { sendError(res, error); }
});

const accessImage = async (req) => {
  if (!mongoose.isValidObjectId(req.params.imageId)) fail(400, 'ID ảnh không hợp lệ.');
  const image = await Image.findById(req.params.imageId).select('+segmentationReview');
  if (!image || image.deletionPending) fail(404, 'Ảnh không tồn tại hoặc đang được xóa.');
  const project = await projectAccess(req, image.projectId);
  if (!(await canUserAccessImage(req.user, project, image))) fail(403, 'Bạn không có quyền gán nhãn phần chứa ảnh này.');
  return { image, project };
};

router.post('/segmentation/images/:imageId/sam', async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const { image } = await accessImage(req);
    const result = await predictMedSAM(image, req.body, controller.signal);
    if (!res.destroyed) await accessImage(req);
    if (res.destroyed) return;
    res.set('Cache-Control', 'no-store');
    res.json(result);
  } catch (error) {
    if (!res.destroyed) sendError(res, error);
  }
});

for (const method of ['get', 'put']) {
  router[method]('/segmentation/images/:imageId', async (req, res) => {
    try {
      const initial = await accessImage(req);
      const result = await withProjectWriteLock(initial.image.projectId, async () => {
        const { image, project } = await accessImage(req);
        const classes = await catalogFor(project);
        const query = { imageId: image._id, userId: req.user.userId };
        let annotation = await Segmentation.findOne(query).lean();
        if (method === 'put') {
          const value = validateAnnotation(req.body, classes);
          if (value.revision !== (annotation?.revision || 0)) fail(409, 'Annotation đã được lưu ở cửa sổ khác. Tải lại để tránh ghi đè.');
          if (annotation && (annotation.width !== value.width || annotation.height !== value.height)) fail(409, 'Kích thước ảnh không khớp annotation đã lưu.');
          if (annotation) {
            annotation = await Segmentation.findOneAndUpdate({ ...query, revision: value.revision },
              { $set: { regions: value.regions }, $inc: { revision: 1 } }, { returnDocument: 'after', runValidators: true }).lean();
            if (!annotation) fail(409, 'Annotation đã thay đổi. Vui lòng tải lại.');
          } else {
            annotation = (await Segmentation.create({ ...query, projectId: project._id, width: value.width, height: value.height, regions: value.regions, revision: 1 })).toObject();
          }
        }
        const decision = image.segmentationReview;
        const feedback = decision ? reviewFor(decision, await Segmentation.find({ imageId: image._id }).select('revision').lean()) : null;
        return {
          schemaVersion: 1, imageId: image._id, filename: image.filename,
          projectId: project._id, projectName: project.name, userId: req.user.userId,
          width: annotation?.width || null, height: annotation?.height || null,
          revision: annotation?.revision || 0, updatedAt: annotation?.updatedAt || null,
          regions: annotation?.regions || [], classes,
          review: feedback ? { status: feedback.status, note: decision.note, previousStatus: decision.status } : null
        };
      });
      res.json(result);
    } catch (error) { sendError(res, error); }
  });
}

module.exports = router;
