const mongoose = require('mongoose');
const { createHash } = require('node:crypto');
const Image = require('../../models/Image');
const Project = require('../../models/Project');
const { canUserAccessImage } = require('../../utils/imageParts');
const { buildClassCatalog } = require('../../utils/segmentationValidation');
const { SPLIT_PENDING_MESSAGE, getEffectiveProjectAccess, normalizeRole } = require('../../utils/projectAccess');
const { loadFreshUser } = require('../../utils/freshUser');
const { throwHttpError: fail } = require('../../utils/httpError');

const requireFreshUser = async (user) => {
  if (!user) fail(401, 'Vui lòng đăng nhập.');
  const freshUser = await loadFreshUser(user);
  if (!freshUser) fail(403, 'Tài khoản không còn tồn tại.');
  return freshUser;
};

const requireReviewer = (user) => {
  if (!user) fail(401, 'Vui lòng đăng nhập.');
  if (!['admin', 'reviewer'].includes(normalizeRole(user.role))) {
    fail(403, 'Bạn không có quyền duyệt Segmentation.');
  }
};

const projectAccess = async (user, projectId) => {
  if (!user) fail(401, 'Vui lòng đăng nhập.');
  const project = await Project.findById(projectId, '+splitPending');
  if (!project) fail(404, 'Không tìm thấy dataset.');
  if (normalizeRole(user.role) !== 'admin') {
    const access = getEffectiveProjectAccess(user, project);
    if (!access.hasAccess) {
      fail(403, access.source === 'split_pending' ? SPLIT_PENDING_MESSAGE : 'Bạn không có quyền truy cập dataset này.');
    }
  }
  return project;
};

const accessImage = async (user, imageId, onActivityImage = null) => {
  if (!mongoose.isValidObjectId(imageId)) fail(400, 'ID ảnh không hợp lệ.');
  const image = await Image.findById(imageId).select('+segmentationReview');
  if (!image || image.deletionPending) fail(404, 'Ảnh không tồn tại hoặc đang được xóa.');
  const project = await projectAccess(user, image.projectId);
  if (!(await canUserAccessImage(user, project, image))) {
    fail(403, 'Bạn không có quyền gán nhãn phần chứa ảnh này.');
  }
  onActivityImage?.({ projectId: image.projectId, imageId: image._id });
  return { image, project };
};

async function reviewImage(user, imageId, onActivityImage = null) {
  requireReviewer(user);
  if (!mongoose.isValidObjectId(imageId)) fail(400, 'ID ảnh không hợp lệ.');
  const image = await Image.findOne({ _id: imageId, deletionPending: { $ne: true } })
    .select('+segmentationReview')
    .lean();
  if (!image) fail(404, 'Ảnh không tồn tại hoặc đang được xóa.');
  if (normalizeRole(user.role) !== 'admin') {
    const project = await projectAccess(user, image.projectId);
    if (!(await canUserAccessImage(user, project, image))) {
      fail(403, 'Ảnh nằm ngoài phần được giao duyệt.');
    }
  }
  onActivityImage?.({ projectId: image.projectId, imageId: image._id });
  return image;
}

const catalogFor = async (project) => {
  const catalog = buildClassCatalog(project.segmentationClasses || [], project.labels || []);
  const currentSerialized = JSON.stringify(
    (project.segmentationClasses || []).map((item) => ({
      id: item.id,
      name: item.name,
      color: item.color,
      active: item.active
    }))
  );
  if (JSON.stringify(catalog) !== currentSerialized) {
    await Project.updateOne({ _id: project._id }, { $set: { segmentationClasses: catalog } });
  }
  return catalog;
};

const hashClassCatalog = (classes) => createHash('sha256')
  .update(JSON.stringify((classes || []).map((c) => ({ id: c.id, name: c.name, color: c.color, active: Boolean(c.active) }))))
  .digest('hex');

module.exports = {
  fail,
  requireFreshUser,
  requireReviewer,
  projectAccess,
  accessImage,
  reviewImage,
  catalogFor,
  hashClassCatalog
};
