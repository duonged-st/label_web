const mongoose = require('mongoose');
const { ANNOTATION_STATES } = require('../../utils/segmentationState');
const {
  normalizeId,
  getAccessibleProjectIds,
  getEffectiveProjectAccess
} = require('../../utils/projectAccess');

const toObjectId = (value) => (
  value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(String(value))
);

const buildUserImageAccessClauses = (
  user,
  requestedProjectId = null,
  projectsById = null,
  { includeNullPart = false, requestedPartId = null } = {}
) => {
  const candidateIds = requestedProjectId
    ? [normalizeId(requestedProjectId)].filter(Boolean)
    : getAccessibleProjectIds(user);
  const clauses = [];

  for (const pid of candidateIds) {
    const project = projectsById instanceof Map ? projectsById.get(pid) : null;
    const access = getEffectiveProjectAccess(user, project || pid);
    if (!access.hasAccess) continue;
    if (requestedProjectId && requestedPartId) {
      if (!access.allParts && !access.partIds.includes(requestedPartId)) continue;
      clauses.push({
        projectId: toObjectId(pid),
        partId: includeNullPart ? { $in: [requestedPartId, null] } : requestedPartId
      });
      continue;
    }
    if (access.allParts) {
      clauses.push({ projectId: toObjectId(pid) });
      continue;
    }
    if (access.partIds.length === 0) continue;
    clauses.push({
      projectId: toObjectId(pid),
      partId: { $in: includeNullPart ? [...access.partIds, null] : access.partIds }
    });
  }

  return clauses;
};

const matchesStatusFilter = (image, annotationType, status, isPersonalView, isAdmin = false) => {
  if (!status || status === 'all') return true;
  if (status === 'Chờ xóa') return isAdmin && Boolean(image.deletionPending);
  if (image.deletionPending) return false;

  const hasClassification = image.classification.status === 'labeled';
  const hasSegmentation = (!isAdmin || isPersonalView)
    ? image.segmentation.hasPersonalAnnotation
    : image.segmentation.hasValidAnnotation;

  if (annotationType === 'classification') {
    if (status === 'Đã gán' || status === 'labeled') return hasClassification;
    if (status === 'Chưa gán' || status === 'unlabeled') return !hasClassification;
    return true;
  }

  if (annotationType === 'segmentation') {
    switch (status) {
      case 'seg_unannotated':
        return image.segmentation.personalStatus === ANNOTATION_STATES.UNANNOTATED;
      case 'seg_annotated':
        return image.segmentation.personalStatus === ANNOTATION_STATES.ANNOTATED;
      case 'seg_negative':
        return image.segmentation.personalStatus === ANNOTATION_STATES.NEGATIVE;
      case 'seg_any_negative':
        return isAdmin
          ? (image.segmentation.negativeCount || 0) > 0
          : image.segmentation.personalStatus === ANNOTATION_STATES.NEGATIVE;
      case 'seg_review_unlabeled':
        return image.segmentation.reviewStatus === 'unlabeled';
      case 'seg_review_pending':
        return image.segmentation.reviewStatus === 'pending';
      case 'seg_review_changes_requested':
        return image.segmentation.reviewStatus === 'changes_requested';
      case 'seg_review_approved':
        return image.segmentation.reviewStatus === 'approved';
      case 'Đã gán':
      case 'labeled':
        return hasSegmentation;
      case 'Chưa gán':
      case 'unlabeled':
        return !hasSegmentation;
      default:
        return true;
    }
  }

  switch (status) {
    case 'Đã gán':
    case 'labeled':
      return hasClassification || hasSegmentation;
    case 'Chưa gán':
    case 'unlabeled':
      return !hasClassification && !hasSegmentation;
    case 'both_labeled':
      return hasClassification && hasSegmentation;
    case 'classification_only':
      return hasClassification && !hasSegmentation;
    case 'segmentation_only':
      return !hasClassification && hasSegmentation;
    case 'seg_review_unlabeled':
      return image.segmentation.reviewStatus === 'unlabeled';
    case 'seg_review_pending':
      return image.segmentation.reviewStatus === 'pending';
    case 'seg_review_changes_requested':
      return image.segmentation.reviewStatus === 'changes_requested';
    case 'seg_review_approved':
      return image.segmentation.reviewStatus === 'approved';
    default:
      return true;
  }
};

const getActiveModeLabels = (image, annotationType) => {
  if (annotationType === 'classification') return image.classification.labels;
  if (annotationType === 'segmentation') return image.segmentation.labels;
  return Array.from(new Set([...(image.classification.labels || []), ...(image.segmentation.labels || [])]));
};

const parseImageListQuery = (queryParams = {}, isAdmin = false) => {
  const {
    projectId,
    partId,
    status,
    label,
    search = '',
    annotationType = 'all',
    page = 1,
    limit = 20,
    personal = 'false',
    includePending = 'false'
  } = queryParams;

  let normalizedPartId = '';
  let invalidPartId = false;
  if (projectId && partId !== undefined && partId !== null) {
    const rawPartId = String(partId).trim();
    if (rawPartId && rawPartId.toLowerCase() !== 'all') {
      if (/^[1-9]\d*$/.test(rawPartId)) {
        normalizedPartId = rawPartId;
      } else {
        invalidPartId = true;
      }
    }
  }

  const isAllLimit = String(limit).toLowerCase() === 'all';
  // Non-admin scope is always strictly personal regardless of any `personal` query parameter.
  const isPersonalView = isAdmin ? String(personal).toLowerCase() === 'true' : true;
  const parsedPage = Number(page) > 0 ? Math.floor(Number(page)) : 1;
  const parsedLimit = Number(limit) > 0 ? Math.floor(Number(limit)) : 20;
  const normalizedAnnotationType = ['all', 'classification', 'segmentation'].includes(String(annotationType))
    ? String(annotationType)
    : 'all';
  const normalizedSearch = String(search || '').trim().slice(0, 200).toLowerCase();
  const normalizedLabelFilter = String(label || '').trim().toLowerCase();
  const isPendingFilter = isAdmin && status === 'Chờ xóa';
  const shouldIncludePending = isAdmin && String(includePending).toLowerCase() === 'true';
  const skipCount = (parsedPage - 1) * parsedLimit;
  const hasPostFilters = Boolean(
    normalizedSearch ||
    (status && status !== 'all' && !isPendingFilter) ||
    (normalizedLabelFilter && normalizedLabelFilter !== 'all') ||
    isAllLimit
  );

  return {
    projectId,
    normalizedPartId,
    invalidPartId,
    status,
    isAllLimit,
    isPersonalView,
    parsedPage,
    parsedLimit,
    normalizedAnnotationType,
    normalizedSearch,
    normalizedLabelFilter,
    isPendingFilter,
    shouldIncludePending,
    skipCount,
    hasPostFilters
  };
};

const matchesSearchAndLabel = (image, { normalizedAnnotationType, normalizedLabelFilter, normalizedSearch }) => {
  if (normalizedLabelFilter && normalizedLabelFilter !== 'all') {
    const labels = getActiveModeLabels(image, normalizedAnnotationType);
    const labelMatch = labels.some((item) => String(item).trim().toLowerCase() === normalizedLabelFilter);
    if (!labelMatch) return false;
  }

  if (normalizedSearch) {
    const filenameMatch = String(image.filename || '').toLowerCase().includes(normalizedSearch);
    if (!filenameMatch) {
      const labels = getActiveModeLabels(image, normalizedAnnotationType);
      const labelSearchMatch = labels.some((item) => String(item).toLowerCase().includes(normalizedSearch));
      if (!labelSearchMatch) return false;
    }
  }

  return true;
};

module.exports = {
  toObjectId,
  buildUserImageAccessClauses,
  matchesStatusFilter,
  getActiveModeLabels,
  parseImageListQuery,
  matchesSearchAndLabel
};
