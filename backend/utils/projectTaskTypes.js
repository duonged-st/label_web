const ALLOWED_PROJECT_TASK_TYPES = Object.freeze(['classification', 'segmentation']);
const DEFAULT_NEW_PROJECT_TASK_TYPES = Object.freeze(['classification']);
const ALLOWED_SET = new Set(ALLOWED_PROJECT_TASK_TYPES);

const createValidationError = (status, message) => Object.assign(new Error(message), { status });

const toNormalizedId = (value) => {
  if (!value) return '';
  if (typeof value === 'object' && value._id !== undefined) {
    return String(value._id).trim().toLowerCase();
  }
  return String(value).trim().toLowerCase();
};

const normalizeStoredTaskTypes = (value) => {
  if (!Array.isArray(value) || value.length === 0) return null;
  const matched = new Set();
  for (const item of value) {
    if (typeof item !== 'string') return null;
    const normalized = item.trim().toLowerCase();
    if (!ALLOWED_SET.has(normalized)) return null;
    matched.add(normalized);
  }
  if (matched.size === 0) return null;
  return ALLOWED_PROJECT_TASK_TYPES.filter((type) => matched.has(type));
};

const validateTaskTypes = (value) => {
  if (!Array.isArray(value) || value.length === 0) {
    throw createValidationError(400, 'Loại dự án (taskTypes) phải là mảng không rỗng gồm classification hoặc segmentation.');
  }
  const matched = new Set();
  for (const item of value) {
    if (typeof item !== 'string') {
      throw createValidationError(400, 'Mỗi loại dự án phải là chuỗi hợp lệ (classification hoặc segmentation).');
    }
    const normalized = item.trim().toLowerCase();
    if (!ALLOWED_SET.has(normalized)) {
      throw createValidationError(400, `Loại dự án không hợp lệ: "${item}". Chỉ hỗ trợ classification hoặc segmentation.`);
    }
    matched.add(normalized);
  }
  return ALLOWED_PROJECT_TASK_TYPES.filter((type) => matched.has(type));
};

const resolveProjectTaskTypes = (project, { hasSegmentationData = false } = {}) => {
  const stored = normalizeStoredTaskTypes(project?.taskTypes);
  if (stored) return stored;
  // Legacy projects without stored taskTypes must never infer from segmentationClasses.
  return hasSegmentationData ? ['classification', 'segmentation'] : ['classification'];
};

async function resolveTaskTypesForProjects(projects = [], models = null) {
  const result = new Map();
  if (!Array.isArray(projects) || projects.length === 0) return result;

  const legacyProjects = [];
  for (const project of projects) {
    const pid = toNormalizedId(project?._id);
    if (!pid) continue;
    const stored = normalizeStoredTaskTypes(project?.taskTypes);
    if (stored) {
      result.set(pid, stored);
    } else {
      legacyProjects.push(project);
    }
  }

  if (legacyProjects.length === 0) return result;

  const legacyIds = legacyProjects.map((project) => project._id);
  const Segmentation = models?.Segmentation || require('../models/Segmentation');
  const FinalMask = models?.FinalMask || require('../models/FinalMask');
  const AnnotationJob = models?.AnnotationJob || require('../models/AnnotationJob');

  const [segProjectIds, finalMaskProjectIds, segJobProjectIds] = await Promise.all([
    Segmentation.distinct('projectId', { projectId: { $in: legacyIds } }),
    FinalMask.distinct('projectId', { projectId: { $in: legacyIds } }),
    AnnotationJob.distinct('projectId', { projectId: { $in: legacyIds }, mode: 'segmentation' })
  ]);

  const withSegmentation = new Set();
  for (const list of [segProjectIds, finalMaskProjectIds, segJobProjectIds]) {
    if (!Array.isArray(list)) continue;
    for (const id of list) {
      const normalized = toNormalizedId(id);
      if (normalized) withSegmentation.add(normalized);
    }
  }

  for (const project of legacyProjects) {
    const pid = toNormalizedId(project._id);
    result.set(pid, resolveProjectTaskTypes(project, { hasSegmentationData: withSegmentation.has(pid) }));
  }

  return result;
}

module.exports = {
  ALLOWED_PROJECT_TASK_TYPES,
  DEFAULT_NEW_PROJECT_TASK_TYPES,
  normalizeStoredTaskTypes,
  validateTaskTypes,
  resolveProjectTaskTypes,
  resolveTaskTypesForProjects
};
