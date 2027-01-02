const mongoose = require('mongoose');
const { normalizeRole } = require('../../middleware/authmiddleware');
const {
  normalizeId,
  getAccessibleProjectIds,
  getEffectiveProjectAccess,
  getProjectPartIds
} = require('../../utils/projectAccess');
const {
  ensureProjectImageParts,
  planProjectImageParts,
  reassignProjectImageParts,
  computeProjectPartCounts
} = require('../../utils/imageParts');
const { deleteProjectImagesInBatches } = require('../../utils/imageDeletion');
const { withProjectWriteLock } = require('../../utils/projectWriteLock');
const { buildClassCatalog } = require('../../utils/segmentationValidation');
const { resolveTaskTypesForProjects } = require('../../utils/projectTaskTypes');
const {
  DEFAULT_NEW_PROJECT_TASK_TYPES,
  validateTaskTypes,
  createHttpError,
  validateLabels,
  planLabelUpdate,
  normalizeMinSegmentationRaters,
  validateMinSegmentationRaters,
  normalizeCreateSplitConfig,
  parseUpdateSplitConfig,
  getEffectiveSplitConfig,
  areEffectiveSplitConfigsEqual,
  resolveUpdateSplitConfig,
  assertSplitFeasible
} = require('./projectValidation');
const projectRepository = require('./projectRepository');

async function createProject({ name, description, labels, taskTypes, splitRatios, splitPercent, aiModelId, minSegmentationRaters }) {
  const projectLabels = labels === undefined ? [] : validateLabels(labels);
  const resolvedTaskTypes = taskTypes === undefined
    ? [...DEFAULT_NEW_PROJECT_TASK_TYPES]
    : validateTaskTypes(taskTypes);
  const resolvedMinSegmentationRaters = minSegmentationRaters === undefined
    ? 1
    : validateMinSegmentationRaters(minSegmentationRaters);
  const existingProject = await projectRepository.findProjectByName(name);
  if (existingProject) {
    throw createHttpError(400, 'Tên bộ dữ liệu này đã tồn tại!');
  }

  if (aiModelId) {
    const aiModel = await projectRepository.findAiModelById(aiModelId);
    if (!aiModel) {
      throw createHttpError(404, 'Không tìm thấy AI model được chọn!');
    }
  }

  const { splitPercent: finalSplitPercent, splitRatios: finalSplitRatios } = normalizeCreateSplitConfig(
    splitRatios,
    splitPercent
  );

  return projectRepository.createProjectDoc({
    name,
    description,
    labels: projectLabels,
    taskTypes: resolvedTaskTypes,
    aiModelId: aiModelId || null,
    splitPercent: finalSplitPercent,
    splitRatios: finalSplitRatios,
    minSegmentationRaters: resolvedMinSegmentationRaters
  });
}

async function listProjects(user) {
  const role = normalizeRole(user?.role);
  const query = role === 'admin'
    ? {}
    : { _id: { $in: getAccessibleProjectIds(user) } };

  const projects = await projectRepository.listProjectsByQuery(query, '+splitPending');
  const taskTypesMap = await resolveTaskTypesForProjects(projects);
  if (role === 'admin') {
    const projectIds = projects.map((project) => project._id);
    const partCounts = projectIds.length > 0
      ? await projectRepository.getProjectImagePartCounts(projectIds)
      : [];
    const countsByProject = new Map();
    const legacyProjectIds = new Set();

    partCounts.forEach(({ _id, count }) => {
      const id = normalizeId(_id.projectId);
      if (_id.partId == null || _id.partId === '') {
        legacyProjectIds.add(id);
        return;
      }
      if (!countsByProject.has(id)) countsByProject.set(id, {});
      countsByProject.get(id)[String(_id.partId)] = count;
    });

    if (legacyProjectIds.size > 0) {
      // Single batched read for all legacy projects — no N+1 queries and zero DB writes.
      const legacyImages = await projectRepository.findProjectImagesForPartComputation(
        Array.from(legacyProjectIds)
      );
      const groupedImages = new Map();
      for (const image of legacyImages) {
        const pid = normalizeId(image.projectId);
        if (!groupedImages.has(pid)) groupedImages.set(pid, []);
        groupedImages.get(pid).push(image);
      }
      for (const project of projects) {
        const pid = normalizeId(project._id);
        if (!legacyProjectIds.has(pid)) continue;
        countsByProject.set(pid, computeProjectPartCounts(project, groupedImages.get(pid) || []));
      }
    }

    return projects.map((project) => {
      const pid = normalizeId(project._id);
      const counts = countsByProject.get(pid) || {};
      return {
        ...project.toObject(),
        splitPending: Boolean(project.splitPending),
        taskTypes: taskTypesMap.get(pid) || ['classification'],
        minSegmentationRaters: normalizeMinSegmentationRaters(project.minSegmentationRaters),
        imageCount: Object.values(counts).reduce((total, count) => total + count, 0),
        partCounts: counts
      };
    });
  }

  return projects
    .map((project) => ({ project, access: getEffectiveProjectAccess(user, project) }))
    .filter(({ access }) => access.hasAccess)
    .map(({ project, access }) => {
      const plain = project.toObject();
      delete plain.splitPending;
      return {
        ...plain,
        taskTypes: taskTypesMap.get(normalizeId(project._id)) || ['classification'],
        minSegmentationRaters: normalizeMinSegmentationRaters(project.minSegmentationRaters),
        accessiblePartIds: [...access.partIds].sort((a, b) => Number(a) - Number(b))
      };
    });
}

const buildProjectRollbackPatch = (currentDoc, nextBody) => {
  const plain = typeof currentDoc?.toObject === 'function' ? currentDoc.toObject() : (currentDoc || {});
  const keys = new Set([
    'splitPercent',
    'splitRatios',
    'imagesPerPart',
    'evenPartCount',
    'partSequence',
    ...Object.keys(nextBody || {})
  ]);
  const setFields = {};
  const unsetFields = {};
  for (const key of keys) {
    if (key === '_id') continue;
    if (plain[key] === undefined) {
      unsetFields[key] = 1;
    } else if (Array.isArray(plain[key])) {
      setFields[key] = [...plain[key]];
    } else {
      setFields[key] = plain[key];
    }
  }
  return { setFields, unsetFields };
};

async function updateProject(projectId, body) {
  const nextBody = { ...body };
  delete nextBody.segmentationClasses;
  delete nextBody.splitPending;
  delete nextBody.partSequence;
  const labelChange = nextBody.labelChange;
  delete nextBody.labelChange;
  if (labelChange !== undefined && nextBody.labels === undefined) {
    throw createHttpError(400, 'Thiếu danh sách nhãn cho thao tác cập nhật.');
  }

  if (nextBody.minSegmentationRaters !== undefined) {
    nextBody.minSegmentationRaters = validateMinSegmentationRaters(nextBody.minSegmentationRaters);
  }

  if (nextBody.taskTypes !== undefined) {
    nextBody.taskTypes = validateTaskTypes(nextBody.taskTypes);
  }

  if (nextBody.aiModelId !== undefined && nextBody.aiModelId) {
    const aiModel = await projectRepository.findAiModelById(nextBody.aiModelId);
    if (!aiModel) {
      throw createHttpError(404, 'Không tìm thấy AI model được chọn!');
    }
  }

  const splitConfigChanged = parseUpdateSplitConfig(nextBody);

  return withProjectWriteLock(projectId, async () => {
    const currentProject = await projectRepository.findProjectById(projectId, '+splitPending');
    if (!currentProject) {
      throw createHttpError(404, 'Không tìm thấy dự án!');
    }

    let splitPlan;
    if (splitConfigChanged) {
      const currentEffectiveSplit = getEffectiveSplitConfig(currentProject);
      const { effective: nextEffectiveSplit, persistFields } = resolveUpdateSplitConfig(
        nextBody,
        currentProject
      );
      Object.assign(nextBody, persistFields);

      const imagesCount = await projectRepository.countProjectImages(projectId);
      assertSplitFeasible(imagesCount, nextBody, currentProject);
      const expectedParts = nextEffectiveSplit.mode === 'imageCount'
        ? Math.ceil(imagesCount / nextEffectiveSplit.imagesPerPart)
        : nextEffectiveSplit.mode === 'evenParts'
          ? nextEffectiveSplit.evenPartCount
          : nextEffectiveSplit.splitRatios.length;
      // Incremental uploads keep their existing parts. Only recompute on a new
      // split, an interrupted write, or a legacy split that never created all parts.
      if (currentProject.splitPending || (currentProject.partSequence ?? 0) < expectedParts ||
          !areEffectiveSplitConfigsEqual(currentEffectiveSplit, nextEffectiveSplit)) {
        const images = await projectRepository.findProjectImagePartsLean(projectId);
        if (images.length !== imagesCount) {
          throw createHttpError(409, 'Danh sách ảnh đã thay đổi. Vui lòng thử chia lại.');
        }
        splitPlan = planProjectImageParts(images, nextEffectiveSplit);
        if (!splitPlan.changed.length) {
          nextBody.splitPending = false;
          nextBody.partSequence = Math.max(currentProject.partSequence || 0, expectedParts);
        }
      }
    }

    let migration = null;
    if (nextBody.labels !== undefined) {
      const plan = planLabelUpdate(currentProject.labels, nextBody.labels, labelChange);
      nextBody.labels = plan.nextLabels;
      migration = plan.migration;
      nextBody.segmentationClasses = buildClassCatalog(
        currentProject.segmentationClasses || [],
        plan.nextLabels,
        migration
      );
    }
    const needsReassignment = Boolean(splitPlan?.changed.length);
    if (migration && needsReassignment) {
      throw createHttpError(400, 'Vui lòng cập nhật nhãn và cách chia dự án trong hai lần riêng biệt.');
    }

    if (!needsReassignment) {
      const updated = migration
        ? await projectRepository.updateProjectAndEvaluations(projectId, nextBody, migration)
        : await projectRepository.updateProjectById(projectId, nextBody);
      if (!updated) {
        throw createHttpError(404, 'Không tìm thấy dự án!');
      }
      return {
        project: updated,
        permissionsRevoked: false
      };
    }

    const projectIdStr = String(currentProject._id);
    // Save the marker atomically with the new config, including when the write
    // succeeds but its acknowledgement is lost. Clear it only after image writes.
    nextBody.splitPending = true;
    const previousProjectPatch = buildProjectRollbackPatch(currentProject, nextBody);
    const previousUserDocs = await projectRepository.findNonAdminUsersWithProjectAccess(currentProject._id);
    const previousUserSnapshots = previousUserDocs.map((userDoc) => ({
      _id: userDoc._id,
      hadAllowedProject: Array.isArray(userDoc.allowedProjects) &&
        userDoc.allowedProjects.some((id) => String(id) === projectIdStr),
      permissionEntry: Array.isArray(userDoc.projectPermissions)
        ? (userDoc.projectPermissions.find((entry) => String(entry.projectId) === projectIdStr) || null)
        : null
    }));

    let attemptedAccessRevoke = false;
    let accessRevokeConfirmed = false;
    let attemptedProjectUpdate = false;
    let attemptedImageReassign = false;

    try {
      // Repartitioning changes the images behind each part number. Revoke old
      // grants before the reassignment; rollback compensates on failure.
      attemptedAccessRevoke = true;
      const revokeResult = await projectRepository.revokeNonAdminProjectAccess(currentProject._id);
      if (revokeResult && revokeResult.acknowledged === false) {
        throw new Error('Không xác nhận được việc thu hồi quyền dự án.');
      }
      accessRevokeConfirmed = true;

      attemptedProjectUpdate = true;
      const updated = await projectRepository.updateProjectById(projectId, nextBody);
      if (!updated) {
        throw createHttpError(404, 'Không tìm thấy dự án!');
      }

      attemptedImageReassign = true;
      await reassignProjectImageParts(updated, splitPlan);

      return {
        project: updated,
        permissionsRevoked: true
      };
    } catch (error) {
      let imageRollbackConfirmed = !attemptedImageReassign;
      if (attemptedImageReassign) {
        try {
          const restoreImgResult = await projectRepository.restoreProjectImageParts(splitPlan.changed);
          imageRollbackConfirmed = Boolean(restoreImgResult && restoreImgResult.confirmed === true);
          if (!imageRollbackConfirmed) {
            console.error('Không xác nhận được khôi phục partId ảnh sau lỗi chia lại dự án:', restoreImgResult);
          }
        } catch (restoreImgErr) {
          imageRollbackConfirmed = false;
          console.error('Không khôi phục được partId ảnh sau lỗi chia lại dự án:', restoreImgErr);
        }
      }

      let projectRollbackConfirmed = !attemptedProjectUpdate;
      if (attemptedProjectUpdate) {
        if (!imageRollbackConfirmed) {
          previousProjectPatch.setFields.splitPending = true;
          delete previousProjectPatch.unsetFields.splitPending;
        }
        try {
          const restoreProjResult = await projectRepository.restoreProjectSnapshot(projectId, previousProjectPatch);
          projectRollbackConfirmed = Boolean(restoreProjResult && restoreProjResult.confirmed === true);
          if (!projectRollbackConfirmed) {
            console.error('Không xác nhận được khôi phục cấu hình dự án sau lỗi chia lại:', restoreProjResult);
          }
        } catch (restoreProjErr) {
          projectRollbackConfirmed = false;
          console.error('Không khôi phục được cấu hình dự án sau lỗi chia lại:', restoreProjErr);
        }
      }

      const partitionRollbackConfirmed = imageRollbackConfirmed && projectRollbackConfirmed;
      if (attemptedAccessRevoke && partitionRollbackConfirmed) {
        try {
          const restoreUserResult = await projectRepository.restoreNonAdminProjectAccess(
            currentProject._id,
            previousUserSnapshots
          );
          if (!restoreUserResult || restoreUserResult.confirmed !== true) {
            console.error('Không xác nhận được khôi phục quyền user sau lỗi chia lại dự án:', restoreUserResult);
          }
        } catch (restoreUserErr) {
          console.error('Không khôi phục được quyền user sau lỗi chia lại dự án:', restoreUserErr);
        }
      } else if (attemptedAccessRevoke && !partitionRollbackConfirmed) {
        // Fail-closed: never restore old user permissions while project/image partition state is uncertain.
        if (!accessRevokeConfirmed) {
          try {
            await projectRepository.revokeNonAdminProjectAccess(currentProject._id);
          } catch (failClosedErr) {
            console.error('Không thể thu hồi lại quyền user trong trạng thái fail-closed:', failClosedErr);
          }
        }
      }
      throw error;
    }
  });
}

async function updateProjectAccess(projectId, { userId, partIds }) {
  if (!userId) {
    throw createHttpError(400, 'Thiếu userId.');
  }

  return withProjectWriteLock(projectId, async () => {
    const project = await projectRepository.findProjectById(projectId, '+splitPending');
    if (!project) {
      throw createHttpError(404, 'Không tìm thấy dự án!');
    }

    if (project.splitPending) {
      throw createHttpError(409, 'Cần lưu lại cấu hình chia phần trước khi cấp quyền.');
    }
    await ensureProjectImageParts(project);
    const images = await projectRepository.findProjectImageParts(projectId);
    const validPartIds = getProjectPartIds(
      images,
      project.splitRatios || [],
      project.splitPercent || 100,
      project.imagesPerPart || null,
      project.evenPartCount || null
    );
    const normalizedPartIds = Array.isArray(partIds)
      ? Array.from(new Set(partIds.map((partId) => String(partId))))
      : [];

    if (normalizedPartIds.length === 0) {
      throw createHttpError(400, 'Vui lòng chọn ít nhất một phần của dự án.');
    }

    const invalidPartId = normalizedPartIds.find((partId) => !validPartIds.includes(partId));
    if (invalidPartId) {
      throw createHttpError(400, 'Phần được chọn không hợp lệ với cấu hình dự án hiện tại.');
    }

    // FIX #2: Gộp 2 lần ghi tách biệt thành 1 atomic aggregation pipeline update để loại trừ race condition
    const projectObjId = new mongoose.Types.ObjectId(projectId);
    const previousUser = await projectRepository.grantUserProjectAccessAtomic(
      userId,
      projectObjId,
      normalizedPartIds
    );

    if (!previousUser) {
      throw createHttpError(404, 'Không tìm thấy người dùng!');
    }

    const before = previousUser.projectPermissions.find((item) => String(item.projectId) === String(projectObjId));
    const refreshedUser = await projectRepository.findRefreshedUser(userId);

    return {
      user: refreshedUser,
      auditPayload: {
        projectId,
        targetUserId: userId,
        count: normalizedPartIds.length,
        before: before?.partIds || [],
        after: normalizedPartIds
      }
    };
  });
}

async function deleteProject(projectId) {
  const result = await withProjectWriteLock(projectId, async () => {
    const project = await projectRepository.findProjectById(projectId);
    if (!project) return { missing: true };

    const imageResult = await deleteProjectImagesInBatches(projectId);
    if (imageResult.failedCount > 0) return imageResult;

    await projectRepository.deleteProjectJobs(projectId);
    await projectRepository.removeProjectFromUsers(projectId);
    await projectRepository.deleteProjectById(projectId);
    return imageResult;
  });

  if (result.missing) {
    throw createHttpError(404, 'Không tìm thấy dự án!');
  }

  return {
    deletedCount: result.deletedCount,
    failedCount: result.failedCount
  };
}

module.exports = {
  createProject,
  listProjects,
  updateProject,
  updateProjectAccess,
  deleteProject
};
