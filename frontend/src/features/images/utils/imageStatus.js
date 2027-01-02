import { getProjectPartIds, sortPartIds } from '../../projects/utils/projectSplit.js';

export const REVIEW_BADGE_MAP = {
  approved: { label: 'Đã duyệt', cls: 'bg-green-600 text-white' },
  changes_requested: { label: 'Yêu cầu sửa', cls: 'bg-amber-500 text-white' },
  pending: { label: 'Chờ duyệt', cls: 'bg-blue-600 text-white' },
  unlabeled: { label: 'Chưa gán', cls: 'bg-gray-600 text-white' }
};

export const PERSONAL_SEG_LABELS = {
  unannotated: 'Chưa gán',
  annotated: 'Đã lưu annotation',
  negative: 'Không có vùng cần gán'
};

export function readCurrentRole() {
  try {
    const userRaw = localStorage.getItem('user');
    if (userRaw) {
      const parsed = JSON.parse(userRaw);
      if (parsed?.role) return String(parsed.role).toLowerCase();
    }
  } catch (error) {
    console.error('Lỗi đọc quyền người dùng:', error);
  }

  return String(localStorage.getItem('userRole') || '').toLowerCase();
}

export function collectLabelOptions(projects, filterCategory, filterAnnotationType) {
  const sourceProjects = filterCategory !== 'all'
    ? projects.filter((project) => String(project._id) === String(filterCategory))
    : projects;

  const labels = sourceProjects.flatMap((project) => {
    const clsLabels = Array.isArray(project.labels) ? project.labels : [];
    const segLabels = Array.isArray(project.segmentationClasses)
      ? project.segmentationClasses.map((item) => item?.name).filter(Boolean)
      : [];
    if (filterAnnotationType === 'classification') return clsLabels;
    if (filterAnnotationType === 'segmentation') return segLabels.length > 0 ? segLabels : clsLabels;
    return [...clsLabels, ...segLabels];
  });
  return Array.from(new Set(labels.map((label) => String(label).trim()).filter(Boolean)));
}

export function formatUploadDate(dateString) {
  if (!dateString) return '';
  return new Date(dateString).toLocaleDateString('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function collectPartOptions(projects, filterCategory, isAdmin) {
  if (!filterCategory || filterCategory === 'all') return [];
  const project = projects.find((item) => String(item._id) === String(filterCategory));
  if (!project) return [];

  if (isAdmin) {
    const partCounts = project.partCounts;
    if (partCounts && typeof partCounts === 'object') {
      const validKeys = sortPartIds(
        Object.keys(partCounts).filter((key) => key && key !== 'null' && key !== 'undefined')
      );
      if (validKeys.length > 0) {
        return validKeys.map((key) => ({
          value: key,
          label: `Phần ${key} (${partCounts[key]} ảnh)`
        }));
      }
    }
    return getProjectPartIds(project).map((partId) => ({
      value: partId,
      label: `Phần ${partId}`
    }));
  }

  const partIds = Array.isArray(project.accessiblePartIds) && project.accessiblePartIds.length > 0
    ? sortPartIds(project.accessiblePartIds)
    : getProjectPartIds(project);
  return partIds.map((partId) => ({
    value: partId,
    label: `Phần ${partId}`
  }));
}

export function buildImagesQueryString({
  page,
  filterAnnotationType,
  filterStatus,
  filterCategory,
  filterPart = 'all',
  filterLabel,
  debouncedSearch,
  isAdmin
}) {
  const params = new URLSearchParams({
    page: String(page),
    limit: '20',
    annotationType: filterAnnotationType
  });
  if (isAdmin) {
    params.set('personal', 'false');
    params.set('includePending', 'true');
  }
  if (filterCategory !== 'all') {
    params.set('projectId', filterCategory);
    if (filterPart && filterPart !== 'all') params.set('partId', filterPart);
  }
  if (filterStatus !== 'all') params.set('status', filterStatus);
  if (filterLabel !== 'all') params.set('label', filterLabel);
  if (debouncedSearch) params.set('search', debouncedSearch);
  return params.toString();
}
