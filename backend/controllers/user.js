const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const mongoose = require('mongoose');
const User = require('../models/User');
const Project = require('../models/Project');
const Image = require('../models/Image');
const { getProjectPartIds } = require('../utils/projectAccess');
const { ensureProjectImageParts } = require('../utils/imageParts');
const { validateAccountCredentials, normalizeManagedRole, validateNewPassword } = require('../utils/accountSecurity');
const { verifyAdmin } = require('../middleware/authmiddleware');
const router = express.Router();

const normalizeProjectIdList = (projectIds) => Array.from(new Set(
  (Array.isArray(projectIds) ? projectIds : [])
    .map((projectId) => String(projectId || '').trim())
    .filter(Boolean)
));

const validateAllowedProjects = async (projectIds) => {
  const normalizedProjectIds = normalizeProjectIdList(projectIds);
  const invalidId = normalizedProjectIds.find((projectId) => !mongoose.isValidObjectId(projectId));

  if (invalidId) {
    return { error: 'Danh sách dự án chứa mã không hợp lệ.' };
  }

  if (normalizedProjectIds.length === 0) {
    return { projectIds: [], error: null };
  }

  const projects = await Project.find({ _id: { $in: normalizedProjectIds } })
    .select('_id splitPending').lean();

  if (projects.length !== normalizedProjectIds.length) {
    return { error: 'Một hoặc nhiều dự án được cấp quyền không tồn tại.' };
  }
  if (projects.some(project => project.splitPending)) {
    return { error: 'Cần lưu lại cấu hình chia phần trước khi cấp quyền.' };
  }

  return { projectIds: normalizedProjectIds, error: null };
};

const buildSyncedProjectPermissions = async (allowedProjectIds, existingPermissions = []) => {
  const normalizedAllowedProjectIds = normalizeProjectIdList(allowedProjectIds);
  if (normalizedAllowedProjectIds.length === 0) {
    return [];
  }

  const projects = await Project.find({ _id: { $in: normalizedAllowedProjectIds } })
    .select('_id splitRatios splitPercent imagesPerPart');

  const existingPermissionMap = new Map(
    (Array.isArray(existingPermissions) ? existingPermissions : []).map((entry) => [
      String(entry.projectId),
      Array.from(new Set((Array.isArray(entry.partIds) ? entry.partIds : []).map((partId) => String(partId))))
    ])
  );

  const nextProjectPermissions = [];

  for (const project of projects) {
    await ensureProjectImageParts(project);
    const images = await Image.find({ projectId: project._id }).select('_id partId').lean();
    const validPartIds = getProjectPartIds(images, project.splitRatios, project.splitPercent, project.imagesPerPart);
    if (validPartIds.length === 0) validPartIds.push('1');

    const currentPartIds = existingPermissionMap.get(String(project._id)) || [];
    const filteredCurrentPartIds = currentPartIds.filter((partId) => validPartIds.includes(partId));

    nextProjectPermissions.push({
      projectId: project._id,
      partIds: existingPermissionMap.has(String(project._id)) ? filteredCurrentPartIds : validPartIds
    });
  }

  return nextProjectPermissions;
};

router.get('/users', verifyAdmin, async (req, res) => {
  try {
    const users = await User.find()
      .select('-password')  
      .populate('allowedProjects', 'name')
      .populate('projectPermissions.projectId', 'name splitPercent splitRatios');   
    res.status(200).json(users);
  } catch (error) {
    console.error("Lỗi lấy danh sách user:", error);
    res.status(500).json({ message: 'Lỗi server' });
  }
});

router.post('/users', verifyAdmin, async (req, res) => {
  const { username, password, error } = validateAccountCredentials(req.body);
  if (error) {
    return res.status(400).json({ message: error });
  }

  const normalizedRole = normalizeManagedRole(req.body?.role);
  if (!normalizedRole) {
    return res.status(400).json({ message: 'Vai trò phải là user, reviewer hoặc admin.' });
  }

  try {
    const projectValidation = await validateAllowedProjects(req.body?.allowedProjects);
    if (projectValidation.error) {
      return res.status(400).json({ message: projectValidation.error });
    }

    const existingUser = await User.findOne({ username }).select('_id');
    if (existingUser) {
      return res.status(400).json({ message: 'Tên đăng nhập đã tồn tại!' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    const projectPermissions = await buildSyncedProjectPermissions(projectValidation.projectIds, []);

    const createdUser = await User.create({
      username,
      password: hashedPassword,
      role: normalizedRole,
      allowedProjects: projectValidation.projectIds,
      projectPermissions
    });

    const user = await User.findById(createdUser._id)
      .select('-password')
      .populate('allowedProjects', 'name')
      .populate('projectPermissions.projectId', 'name splitPercent splitRatios');

    req.audit?.('user_create', { targetUserId: user._id, after: [user.role] });
    return res.status(201).json({ message: 'Tạo tài khoản thành công!', user });
  } catch (createError) {
    if (createError?.code === 11000) {
      return res.status(400).json({ message: 'Tên đăng nhập đã tồn tại!' });
    }
    console.error('Lỗi khi admin tạo user:', createError);
    return res.status(500).json({ message: 'Lỗi server khi tạo người dùng' });
  }
});

router.get('/users/me/shuffle-seed', async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select('labelingShuffleSeed');

    if (!user) {
      return res.status(404).json({ message: 'Không tìm thấy người dùng này!' });
    }

    if (!user.labelingShuffleSeed) {
      user.labelingShuffleSeed = crypto.randomBytes(16).toString('hex');
      await user.save();
    }

    return res.status(200).json({ shuffleSeed: user.labelingShuffleSeed });
  } catch (error) {
    console.error('Lỗi lấy seed trộn ảnh:', error);
    return res.status(500).json({ message: 'Lỗi server khi lấy seed trộn ảnh' });
  }
});

const passwordChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyGenerator: req => String(req.user.userId),
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Quá nhiều lần đổi mật khẩu thất bại. Vui lòng thử lại sau 15 phút.' }
});

router.put('/users/:id/password', verifyAdmin, passwordChangeLimiter, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!mongoose.isObjectIdOrHexString(req.params.id)) {
    return res.status(400).json({ message: 'Mã tài khoản không hợp lệ.' });
  }
  if (typeof currentPassword !== 'string' || !currentPassword) {
    return res.status(400).json({ message: 'Hãy nhập mật khẩu hiện tại của bạn.' });
  }
  const error = validateNewPassword(newPassword);
  if (error) return res.status(400).json({ message: error });

  try {
    const admin = await User.findById(req.user.userId).select('password role');
    if (admin?.role !== 'admin' || !(await bcrypt.compare(currentPassword, admin.password))) {
      return res.status(403).json({ message: 'Mật khẩu hiện tại của bạn không đúng.' });
    }
    const self = admin._id.equals(req.params.id);
    const target = self ? admin : await User.findById(req.params.id).select('password');
    if (!target) return res.status(404).json({ message: 'Không tìm thấy tài khoản.' });
    if (self && await bcrypt.compare(newPassword, admin.password)) {
      return res.status(400).json({ message: 'Mật khẩu mới phải khác mật khẩu hiện tại.' });
    }

    // If another change won the race, never overwrite it with a stale request.
    const password = await bcrypt.hash(newPassword, 10);
    const result = await User.updateOne(
      { _id: target._id, password: target.password },
      { $set: { password }, $inc: { passwordVersion: 1 } }
    );
    if (!result.modifiedCount) {
      return res.status(409).json({ message: 'Tài khoản đã thay đổi. Hãy tải lại trang rồi thử lại.' });
    }
    await req.audit?.('password_change', { targetUserId: target._id });
    return res.json({ self, message: self
      ? 'Đã đổi mật khẩu. Vui lòng đăng nhập lại.'
      : 'Đã đổi mật khẩu. Người dùng cần đăng nhập lại.' });
  } catch {
    return res.status(500).json({ message: 'Không thể đổi mật khẩu. Vui lòng thử lại.' });
  }
});

router.put('/users/:id', verifyAdmin, async (req, res) => {
  const userId = req.params.id;
  const { role, allowedProjects } = req.body;
  try {
    const normalizedRole = normalizeManagedRole(role);
    if (!normalizedRole) {
      return res.status(400).json({ message: 'Vai trò phải là user, reviewer hoặc admin.' });
    }

    const projectValidation = await validateAllowedProjects(allowedProjects);
    if (projectValidation.error) {
      return res.status(400).json({ message: projectValidation.error });
    }

    const existingUser = await User.findById(userId).select('projectPermissions role allowedProjects');
    if (!existingUser) {
      return res.status(404).json({ message: 'Không tìm thấy người dùng này!' });
    }

    const syncedProjectPermissions = await buildSyncedProjectPermissions(
      projectValidation.projectIds,
      existingUser.projectPermissions
    );

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      {
        role: normalizedRole,
        allowedProjects: projectValidation.projectIds,
        projectPermissions: syncedProjectPermissions
      },
      { new: true }
    )
      .select('-password')
      .populate('allowedProjects', 'name')
      .populate('projectPermissions.projectId', 'name splitPercent splitRatios');

    if (!updatedUser) {
      return res.status(404).json({ message: 'Không tìm thấy người dùng này!' });
    }
    req.audit?.('user_edit', {
      targetUserId: updatedUser._id,
      before: [existingUser.role, ...existingUser.allowedProjects.map(String)],
      after: [updatedUser.role, ...projectValidation.projectIds.map(String)]
    });
    res.status(200).json({ 
      message: 'Cập nhật phân quyền thành công!', 
      user: updatedUser 
    });
  } catch (error) {
    console.error("Lỗi cập nhật user:", error);
    res.status(500).json({ message: 'Lỗi server khi cập nhật quyền' });
  } 
});

router.delete('/users/:id', verifyAdmin, async (req, res) => {
  const userId = req.params.id;

  try {
    if (String(req.user.userId) === String(userId)) {
      return res.status(400).json({ message: 'Không thể tự xóa tài khoản đang đăng nhập!' });
    }

    const deletedUser = await User.findByIdAndDelete(userId);
    if (!deletedUser) {
      return res.status(404).json({ message: 'Không tìm thấy người dùng này!' });
    }

    req.audit?.('user_delete', { targetUserId: deletedUser._id });
    return res.status(200).json({ message: 'Đã xóa người dùng thành công!' });
  } catch (error) {
    console.error('Lỗi xóa user:', error);
    return res.status(500).json({ message: 'Lỗi server khi xóa người dùng' });
  }
});

module.exports = router;
