export const REVIEW_STATUS_ORDER = [
  'unlabeled',
  'in_progress',
  'pending',
  'conflict',
  'changes_requested',
  'approved'
];

export const REVIEW_FILTER_LABELS = {
  all: 'Tất cả',
  unlabeled: 'Chưa gán',
  in_progress: 'Đang gán',
  pending: 'Chờ duyệt',
  conflict: 'Có bất đồng',
  changes_requested: 'Yêu cầu sửa',
  approved: 'Đã duyệt'
};

function parseStrictMinRaters(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 && value <= 50 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 50 ? parsed : null;
  }
  return null;
}

export function normalizeMinRaters(value) {
  return parseStrictMinRaters(value) ?? 1;
}

export function getValidRaterCount(image) {
  if (!image) return 0;
  if (Number.isInteger(image.validRaterCount) && image.validRaterCount >= 0) {
    return image.validRaterCount;
  }
  return new Set((image.raterIds || []).map(String)).size;
}

export function getIncompleteRaterCount(image) {
  if (!image) return 0;
  if (Number.isInteger(image.incompleteRaterCount) && image.incompleteRaterCount >= 0) {
    return image.incompleteRaterCount;
  }
  if (Array.isArray(image.incompleteAnnotations)) {
    const completed = new Set((image.raterIds || []).map(String));
    return new Set(
      image.incompleteAnnotations
        .map((item) => (item && item.userId !== undefined && item.userId !== null ? String(item.userId) : ''))
        .filter((uid) => uid && !completed.has(uid))
    ).size;
  }
  return 0;
}

/**
 * Priority order when an image matches multiple conditions:
 * 1. approved ("Đã duyệt")
 * 2. changes_requested ("Yêu cầu sửa")
 * 3. conflict ("Có bất đồng (k/N)" when k < N, or "Có bất đồng · k người gán" when k >= N)
 * 4. pending ("Chờ duyệt · k người gán") — when k >= N
 * 5. in_progress ("Đang gán (k/N)") — when 0 < k < N or (k === 0 and incomplete > 0)
 * 6. unlabeled ("Chưa gán") — when k === 0 and incomplete === 0
 */
export function resolveReviewDisplayStatus(image, minSegmentationRaters = 1, hasConflict = false) {
  const minRaters = normalizeMinRaters(minSegmentationRaters);
  const validCount = getValidRaterCount(image);
  const incompleteCount = getIncompleteRaterCount(image);
  const canApproveCount = validCount >= minRaters;
  const rawStatus = image?.reviewStatus || 'unlabeled';
  const progress = `${validCount}/${minRaters}`;

  if (rawStatus === 'approved') {
    return { key: 'approved', label: 'Đã duyệt', validCount, minRaters, canApproveCount: true, tone: 'green' };
  }
  if (rawStatus === 'changes_requested') {
    return { key: 'changes_requested', label: 'Yêu cầu sửa', validCount, minRaters, canApproveCount, tone: 'amber' };
  }
  if (validCount >= 2 && hasConflict === true) {
    const label = canApproveCount
      ? `Có bất đồng · ${validCount} người gán`
      : `Có bất đồng (${progress})`;
    return { key: 'conflict', label, validCount, minRaters, canApproveCount, tone: 'red' };
  }
  if (validCount >= minRaters && validCount > 0) {
    return { key: 'pending', label: `Chờ duyệt · ${validCount} người gán`, validCount, minRaters, canApproveCount: true, tone: 'blue' };
  }
  if (validCount > 0 || incompleteCount > 0) {
    return { key: 'in_progress', label: `Đang gán (${progress})`, validCount, minRaters, canApproveCount: false, tone: 'slate' };
  }
  return { key: 'unlabeled', label: 'Chưa gán', validCount: 0, minRaters, canApproveCount: false, tone: 'gray' };
}

export function countReviewStatuses(images, minSegmentationRaters = 1, conflictByImageId = null) {
  const counts = {
    all: 0,
    unlabeled: 0,
    in_progress: 0,
    pending: 0,
    conflict: 0,
    changes_requested: 0,
    approved: 0
  };
  if (!Array.isArray(images)) return counts;
  for (const image of images) {
    const hasConflict = conflictByImageId ? Boolean(conflictByImageId.get(image._id)) : false;
    const status = resolveReviewDisplayStatus(image, minSegmentationRaters, hasConflict);
    counts.all += 1;
    counts[status.key] += 1;
  }
  return counts;
}

export function matchesReviewStatusFilter(displayStatus, filterKey) {
  if (!filterKey || filterKey === 'all') return true;
  return displayStatus?.key === filterKey;
}
