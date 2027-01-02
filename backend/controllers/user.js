const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const mongoose = require('mongoose');
const User = require('../models/User');
const Project = require('../models/Project');
const Image = require('../models/Image');
const { normalizeId, isSinglePartProject } = require('../utils/projectAccess');
const { getProjectValidPartIds } = require('../utils/imageParts');
const { withProjectWriteLocks } = require('../utils/projectWriteLock');
const { validateAccountCredentials, normalizeManagedRole, validateNewPassword } = require('../utils/accountSecurity');
const { verifyAdmin } = require('../middleware/authmiddleware');
const { z } = require('zod');
const { invalidateAll } = require('../utils/sessions');
const { loadFreshUser } = require('../utils/freshUser');
const router = express.Router();

// Serialize admin changes alongside project grants. An active admin must always
// authorize a change to someone else, including simultaneous cross-demotions.
const ADMIN_LOCK = '!account-admin';
const activeAdmin = async user => (await loadFreshUser(user))?.role === 'admin';

const POPULATE_PROJECT_PERM_FIELDS = 'name splitPercent splitRatios imagesPerPart evenPartCount';

const collectUserProjectIds = (userDoc) => {
  const ids = [];
  if (Array.isArray(userDoc?.allowedProjects)) {
    userDoc.allowedProjects.forEach((p) => { const id = normalizeId(p); if (id) ids.push(id); });
  }
  if (Array.isArray(userDoc?.projectPermissions)) {
    userDoc.projectPermissions.forEach((entry) => {
      const id = normalizeId(entry?.projectId);
      if (id) ids.push(id);
    });
  }
  return normalizeProjectIdList(ids);
};

const extractPermissionPartsMap = (userDoc) => new Map(
  (Array.isArray(userDoc?.projectPermissions) ? userDoc.projectPermissions : [])
    .map((entry) => [
      normalizeId(entry?.projectId),
      Array.from(new Set(
        (Array.isArray(entry?.partIds) ? entry.partIds : [])
          .map((partId) => String(partId ?? '').trim())
          .filter(Boolean)
      )).sort()
    ])
    .filter(([id]) => Boolean(id))
);

const haveUserProjectPermissionsChanged = (beforeUser, afterUser) => {
  const beforeAllowed = new Set(normalizeProjectIdList(beforeUser?.allowedProjects));
  const afterAllowed = new Set(normalizeProjectIdList(afterUser?.allowedProjects));
  const beforePerms = extractPermissionPartsMap(beforeUser);
  const afterPerms = extractPermissionPartsMap(afterUser);
  const allProjectIds = new Set([...beforeAllowed, ...afterAllowed, ...beforePerms.keys(), ...afterPerms.keys()]);
  for (const pid of allProjectIds) {
    if (beforeAllowed.has(pid) !== afterAllowed.has(pid)) return true;
    const prevKey = beforePerms.has(pid) ? beforePerms.get(pid).join(',') : null;
    const nextKey = afterPerms.has(pid) ? afterPerms.get(pid).join(',') : null;
    if (prevKey !== nextKey) return true;
  }
  return false;
};

const normalizeProjectIdList = (projectIds) => Array.from(new Set(
  (Array.isArray(projectIds) ? projectIds : [])
    .map((projectId) => normalizeId(projectId))
    .filter(Boolean)
));

const parseExplicitProjectPermissions = (rawPermissions, allowedProjectIds) => {
  if (rawPermissions === undefined) {
    return { map: null, error: null };
  }
  if (!Array.isArray(rawPermissions)) {
    return { map: null, error: 'Danh sách projectPermissions phải là một mảng.' };
  }

  const allowedSet = new Set(normalizeProjectIdList(allowedProjectIds));
  const map = new Map();

  for (const entry of rawPermissions) {
    if (!entry || typeof entry !== 'object') {
      return { map: null, error: 'Cấu trúc phân quyền dự án không hợp lệ.' };
    }
    const projectId = normalizeId(entry.projectId);
    if (!projectId || !mongoose.isValidObjectId(projectId)) {
      return { map: null, error: 'Danh sách phân quyền chứa mã dự án không hợp lệ.' };
    }
    if (!allowedSet.has(projectId)) {
      return { map: null, error: 'projectPermissions chỉ được phép chứa các dự án nằm trong allowedProjects.' };
    }
    if (map.has(projectId)) {
      return { map: null, error: 'Danh sách projectPermissions bị trùng lặp dự án.' };
    }
    if (!Array.isArray(entry.partIds)) {
      return { map: null, error: 'Danh sách phần (partIds) phải là một mảng.' };
    }
    if (entry.partIds.some((partId) => !(typeof partId === 'string' || typeof partId === 'number') || !String(partId).trim())) {
      return { map: null, error: 'Mã phần (partId) không hợp lệ.' };
    }
    const normalizedPartIds = Array.from(new Set(
      entry.partIds.map((partId) => String(partId).trim()).filter(Boolean)
    ));
    if (normalizedPartIds.length === 0) {
      return { map: null, error: 'Vui lòng chọn ít nhất một phần hợp lệ cho dự án.' };
    }
    map.set(projectId, normalizedPartIds);
  }

  return { map, error: null };
};

const parseObjectIdListField = (raw, fieldName) => {
  if (raw === undefined) {
    return { projectIds: [], error: null };
  }
  if (!Array.isArray(raw)) {
    return { projectIds: [], error: `Danh sách ${fieldName} không hợp lệ.` };
  }
  const normalized = normalizeProjectIdList(raw);
  if (normalized.some((projectId) => !mongoose.isValidObjectId(projectId))) {
    return { projectIds: [], error: `Danh sách ${fieldName} chứa mã không hợp lệ.` };
  }
  return { projectIds: normalized, error: null };
};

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
    .select('_id +splitPending').lean();

  if (projects.length !== normalizedProjectIds.length) {
    return { error: 'Một hoặc nhiều dự án được cấp quyền không tồn tại.' };
  }
  if (projects.some(project => project.splitPending)) {
    return { error: 'Cần lưu lại cấu hình chia phần trước khi cấp quyền.' };
  }

  return { projectIds: normalizedProjectIds, error: null };
};

const buildSyncedProjectPermissions = async (allowedProjectIds, existingPermissions = [], options = {}) => {
  const {
    existingAllowedProjects = [],
    explicitPermissions = null,
    confirmedProjectIds = [],
    confirmAllPartsProjectIds = [],
    isCreate = false
  } = options;

  const normalizedAllowedProjectIds = normalizeProjectIdList(allowedProjectIds);
  if (normalizedAllowedProjectIds.length === 0) {
    return { allowedProjectIds: [], projectPermissions: [], error: null };
  }

  const projects = await Project.find({ _id: { $in: normalizedAllowedProjectIds } })
    .select('_id name splitRatios splitPercent imagesPerPart evenPartCount partSequence +splitPending');
  const projectMap = new Map(projects.map((project) => [normalizeId(project._id), project]));

  const existingAllowedSet = new Set(normalizeProjectIdList(existingAllowedProjects));
  const confirmedSet = new Set(normalizeProjectIdList(confirmedProjectIds));
  const confirmAllPartsSet = new Set(normalizeProjectIdList(confirmAllPartsProjectIds));
  const existingPermissionMap = new Map(
    (Array.isArray(existingPermissions) ? existingPermissions : []).map((entry) => [
      normalizeId(entry?.projectId),
      Array.from(new Set((Array.isArray(entry?.partIds) ? entry.partIds : []).map((partId) => String(partId ?? '').trim()).filter(Boolean)))
    ])
  );

  const effectiveAllowedProjectIds = [];
  const nextProjectPermissions = [];

  for (const projectId of normalizedAllowedProjectIds) {
    const project = projectMap.get(projectId);
    if (!project) continue;

    // Compute valid part IDs purely in memory without mutating legacy Image documents.
    const images = await Image.find({ projectId: project._id }).select('_id partId uploadDate createdAt').lean();
    const validPartIds = getProjectValidPartIds(project, images);

    // Case 1: Explicit projectPermissions provided for this project.
    if (explicitPermissions instanceof Map && explicitPermissions.has(projectId)) {
      const requestedPartIds = explicitPermissions.get(projectId);
      const invalidPartId = requestedPartIds.find((partId) => !validPartIds.includes(partId));
      if (invalidPartId) {
        return {
          allowedProjectIds: [],
          projectPermissions: [],
          error: 'Phần được chọn không hợp lệ với cấu hình dự án hiện tại.'
        };
      }
      effectiveAllowedProjectIds.push(projectId);
      nextProjectPermissions.push({
        projectId: project._id,
        partIds: requestedPartIds
      });
      continue;
    }

    // Case 1b: Admin explicitly confirmed granting all parts (works for both new/revoked and expanding existing partial grants).
    if (confirmAllPartsSet.has(projectId)) {
      effectiveAllowedProjectIds.push(projectId);
      nextProjectPermissions.push({
        projectId: project._id,
        partIds: validPartIds
      });
      continue;
    }

    // Case 2: Preserve existing valid partial/full grants without widening.
    const currentPartIds = existingPermissionMap.get(projectId) || [];
    const filteredCurrentPartIds = currentPartIds.filter((partId) => validPartIds.includes(partId));

    if (filteredCurrentPartIds.length > 0) {
      effectiveAllowedProjectIds.push(projectId);
      nextProjectPermissions.push({
        projectId: project._id,
        partIds: filteredCurrentPartIds
      });
      continue;
    }

    // Case 3: Genuine legacy single-part account (no projectPermissions entry, present in allowedProjects).
    // Preserve its single-part access when Admin only edits role; never widen split projects.
    if (!existingPermissionMap.has(projectId) && existingAllowedSet.has(projectId) && isSinglePartProject(project)) {
      effectiveAllowedProjectIds.push(projectId);
      nextProjectPermissions.push({
        projectId: project._id,
        partIds: ['1']
      });
      continue;
    }

    // Case 4: No valid existing partIds (new grant, revoked empty, stale invalid, or unscoped legacy on split project).
    // On PUT /users/:id (!isCreate), do NOT infer an active grant from !existingAllowedSet.has(projectId),
    // otherwise a concurrent/recent re-split revocation on a single-part project would be resurrected.
    const adminActivelyRequested = isCreate
      || confirmedSet.has(projectId)
      || confirmAllPartsSet.has(projectId);

    if (validPartIds.length === 1) {
      if (adminActivelyRequested) {
        effectiveAllowedProjectIds.push(projectId);
        nextProjectPermissions.push({
          projectId: project._id,
          partIds: validPartIds
        });
      }
      continue;
    }

    // Multi-part project: require explicit part selection or explicit confirmAllPartsProjectIds.
    if (confirmAllPartsSet.has(projectId)) {
      effectiveAllowedProjectIds.push(projectId);
      nextProjectPermissions.push({
        projectId: project._id,
        partIds: validPartIds
      });
      continue;
    }

    if (adminActivelyRequested) {
      return {
        allowedProjectIds: [],
        projectPermissions: [],
        error: `Dự án "${project.name || projectId}" có nhiều phần (${validPartIds.join(', ')}). Vui lòng chọn cụ thể phần được cấp hoặc xác nhận cấp toàn bộ các phần.`
      };
    }
    // Untouched revoked/empty/stale or unscoped legacy split project during role edit: keep revoked/excluded.
  }

  return {
    allowedProjectIds: effectiveAllowedProjectIds,
    projectPermissions: nextProjectPermissions,
    error: null
  };
};

router.get('/users', verifyAdmin, async (req, res) => {
  try {
    const users = await User.find()
      .select('-password')
      .populate('allowedProjects', 'name')
      .populate('projectPermissions.projectId', POPULATE_PROJECT_PERM_FIELDS);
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
    const requestedIds = normalizeProjectIdList(req.body?.allowedProjects);
    const initialProjectValidation = await validateAllowedProjects(requestedIds);
    if (initialProjectValidation.error) {
      return res.status(400).json({ message: initialProjectValidation.error });
    }

    const explicitPermValidation = parseExplicitProjectPermissions(
      req.body?.projectPermissions,
      initialProjectValidation.projectIds
    );
    if (explicitPermValidation.error) {
      return res.status(400).json({ message: explicitPermValidation.error });
    }

    const confirmAllValidation = parseObjectIdListField(req.body?.confirmAllPartsProjectIds, 'confirmAllPartsProjectIds');
    if (confirmAllValidation.error) {
      return res.status(400).json({ message: confirmAllValidation.error });
    }

    const existingUser = await User.findOne({ username }).select('_id');
    if (existingUser) {
      return res.status(400).json({ message: 'Tên đăng nhập đã tồn tại!' });
    }

    // Hash password before acquiring project locks so bcrypt never stalls split/access operations.
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const createOutcome = await withProjectWriteLocks([ADMIN_LOCK, ...requestedIds], async () => {
      if (!(await activeAdmin(req.user))) return { status: 403, message: 'Quyền quản trị đã thay đổi.' };
      const projectValidation = await validateAllowedProjects(requestedIds);
      if (projectValidation.error) {
        return { status: 400, message: projectValidation.error };
      }

      const duplicateCheck = await User.findOne({ username }).select('_id');
      if (duplicateCheck) {
        return { status: 400, message: 'Tên đăng nhập đã tồn tại!' };
      }

      const syncResult = await buildSyncedProjectPermissions(projectValidation.projectIds, [], {
        explicitPermissions: explicitPermValidation.map,
        confirmAllPartsProjectIds: confirmAllValidation.projectIds,
        isCreate: true
      });
      if (syncResult.error) {
        return { status: 400, message: syncResult.error };
      }

      const createdUser = await User.create({
        username,
        password: hashedPassword,
        role: normalizedRole,
        allowedProjects: syncResult.allowedProjectIds,
        projectPermissions: syncResult.projectPermissions
      });
      return { status: 201, createdUserId: createdUser._id };
    });

    if (createOutcome.status !== 201) {
      return res.status(createOutcome.status).json({ message: createOutcome.message });
    }

    const user = await User.findById(createOutcome.createdUserId)
      .select('-password')
      .populate('allowedProjects', 'name')
      .populate('projectPermissions.projectId', POPULATE_PROJECT_PERM_FIELDS);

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
    const admin = await User.findById(req.user.userId).select('password role locked');
    if (admin?.role !== 'admin' || admin.locked || !(await bcrypt.compare(currentPassword, admin.password))) {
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
    const result = await withProjectWriteLocks([ADMIN_LOCK], async () => {
      if (!(await activeAdmin(req.user))) return null;
      return User.updateOne(
        { _id: target._id, password: target.password },
        { $set: { password }, ...invalidateAll }
      );
    });
    if (!result) return res.sendStatus(403);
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
  const {
    role,
    allowedProjects,
    projectPermissions,
    confirmedProjectIds,
    confirmAllPartsProjectIds
  } = req.body || {};
  try {
    const normalizedRole = normalizeManagedRole(role);
    if (!normalizedRole) {
      return res.status(400).json({ message: 'Vai trò phải là user, reviewer hoặc admin.' });
    }

    const requestedIds = normalizeProjectIdList(allowedProjects);
    const invalidRequestedId = requestedIds.find((projectId) => !mongoose.isValidObjectId(projectId));
    if (invalidRequestedId) {
      return res.status(400).json({ message: 'Danh sách dự án chứa mã không hợp lệ.' });
    }

    const explicitPermValidation = parseExplicitProjectPermissions(
      projectPermissions,
      requestedIds
    );
    if (explicitPermValidation.error) {
      return res.status(400).json({ message: explicitPermValidation.error });
    }

    const confirmedValidation = parseObjectIdListField(confirmedProjectIds, 'confirmedProjectIds');
    if (confirmedValidation.error) {
      return res.status(400).json({ message: confirmedValidation.error });
    }

    const confirmAllValidation = parseObjectIdListField(confirmAllPartsProjectIds, 'confirmAllPartsProjectIds');
    if (confirmAllValidation.error) {
      return res.status(400).json({ message: confirmAllValidation.error });
    }

    const preLockUser = await User.findById(userId).select('projectPermissions role allowedProjects');
    if (!preLockUser) {
      return res.status(404).json({ message: 'Không tìm thấy người dùng này!' });
    }

    let lockIds = normalizeProjectIdList([...requestedIds, ...collectUserProjectIds(preLockUser)]);
    let updateOutcome = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const lockIdSet = new Set(lockIds);
      const attemptResult = await withProjectWriteLocks([ADMIN_LOCK, ...lockIds], async () => {
        const existingUser = await User.findById(userId).select('projectPermissions role allowedProjects');
        if (!existingUser) {
          return { status: 404, message: 'Không tìm thấy người dùng này!' };
        }

        if (!(await activeAdmin(req.user))) {
          return { status: 403, message: 'Quyền quản trị đã thay đổi.' };
        }
        if (existingUser.role !== normalizedRole && normalizeId(req.user.userId) === normalizeId(userId)) {
          return { status: 409, message: 'Không thể tự thay đổi vai trò quản trị.' };
        }

        const freshUserProjectIds = collectUserProjectIds(existingUser);
        const missingLockIds = freshUserProjectIds.filter((pid) => !lockIdSet.has(pid));
        if (missingLockIds.length > 0) {
          return { retryWith: normalizeProjectIdList([...lockIds, ...missingLockIds]) };
        }

        if (haveUserProjectPermissionsChanged(preLockUser, existingUser)) {
          return {
            status: 409,
            message: 'Quyền dự án của người dùng vừa thay đổi (có thể do chia lại dự án). Vui lòng tải lại trước khi cập nhật.'
          };
        }

        const projectValidation = await validateAllowedProjects(requestedIds);
        if (projectValidation.error) {
          return { status: 400, message: projectValidation.error };
        }

        const syncResult = await buildSyncedProjectPermissions(
          projectValidation.projectIds,
          existingUser.projectPermissions,
          {
            existingAllowedProjects: existingUser.allowedProjects,
            explicitPermissions: explicitPermValidation.map,
            confirmedProjectIds: confirmedValidation.projectIds,
            confirmAllPartsProjectIds: confirmAllValidation.projectIds
          }
        );
        if (syncResult.error) {
          return { status: 400, message: syncResult.error };
        }

        const updatedUser = await User.findByIdAndUpdate(
          userId,
          {
            role: normalizedRole,
            ...(existingUser.role !== normalizedRole ? invalidateAll : {}),
            allowedProjects: syncResult.allowedProjectIds,
            projectPermissions: syncResult.projectPermissions
          },
          { new: true }
        )
          .select('-password')
          .populate('allowedProjects', 'name')
          .populate('projectPermissions.projectId', POPULATE_PROJECT_PERM_FIELDS);

        if (!updatedUser) {
          return { status: 404, message: 'Không tìm thấy người dùng này!' };
        }

        return {
          status: 200,
          updatedUser,
          existingUser,
          nextAllowedProjectIds: syncResult.allowedProjectIds
        };
      });

      if (attemptResult?.retryWith) {
        lockIds = attemptResult.retryWith;
        continue;
      }
      updateOutcome = attemptResult;
      break;
    }

    if (!updateOutcome) {
      return res.status(409).json({
        message: 'Quyền dự án của người dùng thay đổi liên tục. Vui lòng thử lại.'
      });
    }
    if (updateOutcome.status !== 200) {
      return res.status(updateOutcome.status).json({ message: updateOutcome.message });
    }

    const { updatedUser, existingUser, nextAllowedProjectIds } = updateOutcome;
    req.audit?.('user_edit', {
      targetUserId: updatedUser._id,
      before: [existingUser.role, ...existingUser.allowedProjects.map(String)],
      after: [updatedUser.role, ...nextAllowedProjectIds.map(String)]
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

const lockRequest = z.object({ locked: z.boolean() }).strict();

async function changeAccount(req, res) {
  const id = normalizeId(req.params.id);
  if (!mongoose.isObjectIdOrHexString(id)) return res.sendStatus(400);
  const revoke = req.method === 'POST';
  const parsed = lockRequest.safeParse(req.method === 'DELETE' ? { locked: true } : req.body);
  if (!revoke && !parsed.success) return res.status(400).json({ message: 'Trạng thái không hợp lệ.' });
  if (id === normalizeId(req.user.userId)) {
    return res.status(409).json({ message: 'Không thể thực hiện thao tác này với tài khoản đang đăng nhập.' });
  }

  return withProjectWriteLocks([ADMIN_LOCK], async () => {
    if (!(await activeAdmin(req.user))) return res.sendStatus(403);
    const locked = parsed.data?.locked;
    const change = revoke ? invalidateAll : { $set: { locked }, ...(locked ? invalidateAll : {}) };
    const previous = await User.findByIdAndUpdate(id, change, { returnDocument: 'before' }).select('locked');
    if (!previous) return res.status(404).json({ message: 'Không tìm thấy người dùng.' });
    const action = revoke ? 'session_revoke' : locked ? 'user_lock' : 'user_unlock';
    await req.audit?.(action, { targetUserId: previous._id });
    return res.json({ locked: revoke ? Boolean(previous.locked) : locked,
      message: revoke ? 'Đã thu hồi toàn bộ phiên đăng nhập.' : locked ? 'Đã khóa tài khoản.' : 'Đã mở khóa tài khoản.' });
  });
}

router.patch('/users/:id/lock', verifyAdmin, changeAccount);
router.post('/users/:id/revoke-sessions', verifyAdmin, changeAccount);
// Older clients must never hard-delete an annotator.
router.delete('/users/:id', verifyAdmin, changeAccount);

module.exports = router;
