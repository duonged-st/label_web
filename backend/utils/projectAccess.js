const normalizeRole = (role) => String(role || 'user').toLowerCase();

const OBJECT_ID_HEX_REGEX = /^[a-f0-9]{24}$/i;

const normalizeId = (value) => {
  if (!value) return '';
  const raw = typeof value === 'object' && value._id !== undefined ? value._id : value;
  const text = String(raw || '').trim();
  if (!text) return '';
  return OBJECT_ID_HEX_REGEX.test(text) ? text.toLowerCase() : text;
};

const normalizePartIds = (partIds) => Array.from(new Set(
  (Array.isArray(partIds) ? partIds : [])
    .map((partId) => String(partId ?? '').trim())
    .filter(Boolean)
));

const getProjectPermissionEntry = (user, projectId) => {
  const normalizedProjectId = normalizeId(projectId);
  if (!user || !normalizedProjectId) return null;
  const projectPermissions = Array.isArray(user.projectPermissions) ? user.projectPermissions : [];
  return projectPermissions.find((entry) => normalizeId(entry?.projectId) === normalizedProjectId) || null;
};

const getAccessibleProjectIds = (user) => {
  const allowedProjects = Array.isArray(user?.allowedProjects) ? user.allowedProjects : [];
  const projectPermissions = Array.isArray(user?.projectPermissions) ? user.projectPermissions : [];
  const ids = new Set();

  allowedProjects.forEach((projectId) => {
    const id = normalizeId(projectId);
    if (id) ids.add(id);
  });
  projectPermissions.forEach((entry) => {
    if (entry?.projectId) {
      const id = normalizeId(entry.projectId);
      if (!id) return;
      if (normalizePartIds(entry.partIds).length > 0) ids.add(id);
      else ids.delete(id);
    }
  });

  return Array.from(ids).filter(Boolean);
};

const SPLIT_PENDING_MESSAGE = 'Dự án đang chia lại dữ liệu, tạm thời không thể truy cập. Vui lòng chờ Admin hoàn tất.';

const isProjectObject = (value) => Boolean(
  value && typeof value === 'object' && value._id !== undefined &&
  (
    'splitRatios' in value ||
    'splitPercent' in value ||
    'imagesPerPart' in value ||
    'evenPartCount' in value ||
    'partSequence' in value ||
    'splitPending' in value
  )
);

const isSinglePartProject = (project) => {
  if (!project || project.splitPending) return false;
  const imagesPerPart = Number(project.imagesPerPart);
  if (Number.isInteger(imagesPerPart) && imagesPerPart > 0) return false;
  const evenPartCount = Number(project.evenPartCount);
  if (Number.isInteger(evenPartCount) && evenPartCount > 1) return false;
  if (Number.isInteger(evenPartCount) && evenPartCount === 1) {
    return Number(project.partSequence || 0) <= 1;
  }
  const ratios = normalizeSplitRatios(project.splitRatios, project.splitPercent);
  return ratios.length === 1 && ratios[0] === 100 && Number(project.partSequence || 0) <= 1;
};

const getEffectiveProjectAccess = (user, projectOrId) => {
  const project = projectOrId && typeof projectOrId === 'object' && projectOrId._id !== undefined
    ? projectOrId
    : null;
  const projectId = normalizeId(projectOrId);

  if (!user || !projectId) {
    return { hasAccess: false, allParts: false, partIds: [], source: 'none' };
  }

  if (normalizeRole(user.role) === 'admin') {
    return { hasAccess: true, allParts: true, partIds: [], source: 'admin' };
  }

  if (project && project.splitPending) {
    return { hasAccess: false, allParts: false, partIds: [], source: 'split_pending' };
  }

  const permissionEntry = getProjectPermissionEntry(user, projectId);
  if (permissionEntry) {
    const partIds = normalizePartIds(permissionEntry.partIds);
    return {
      hasAccess: partIds.length > 0,
      allParts: false,
      partIds,
      source: partIds.length > 0 ? 'projectPermissions' : 'empty_permission'
    };
  }

  const allowedProjects = Array.isArray(user.allowedProjects) ? user.allowedProjects : [];
  if (allowedProjects.some((allowedProjectId) => normalizeId(allowedProjectId) === projectId)) {
    if (project && isSinglePartProject(project)) {
      return { hasAccess: true, allParts: false, partIds: ['1'], source: 'legacy_single_part' };
    }
    return { hasAccess: false, allParts: false, partIds: [], source: 'legacy_unscoped_denied' };
  }

  return { hasAccess: false, allParts: false, partIds: [], source: 'none' };
};

const hasProjectAccess = (user, projectOrId) => {
  if (!user || !projectOrId) return false;
  if (normalizeRole(user.role) === 'admin') return true;

  if (isProjectObject(projectOrId)) {
    return getEffectiveProjectAccess(user, projectOrId).hasAccess;
  }

  const projectId = normalizeId(projectOrId);
  if (!projectId) return false;

  const permissionEntry = getProjectPermissionEntry(user, projectId);
  if (permissionEntry) return normalizePartIds(permissionEntry.partIds).length > 0;

  const allowedProjects = Array.isArray(user.allowedProjects) ? user.allowedProjects : [];
  if (allowedProjects.some((allowedProjectId) => normalizeId(allowedProjectId) === projectId)) {
    return true;
  }

  return false;
};

const normalizeSplitRatios = (splitRatios, splitPercent = 100) => {
  const ratios = Array.isArray(splitRatios)
    ? splitRatios.map((ratio) => Number(ratio)).filter((ratio) => Number.isInteger(ratio) && ratio >= 10 && ratio <= 100 && ratio % 10 === 0)
    : [];

  const ratioSum = ratios.reduce((sum, ratio) => sum + ratio, 0);
  if (ratios.length > 0 && ratioSum === 100) {
    return ratios;
  }

  const rawPercent = Number(splitPercent);
  const percentage = Number.isInteger(rawPercent) && rawPercent >= 10 && rawPercent <= 100 && rawPercent % 10 === 0
    ? rawPercent
    : 100;

  if (percentage >= 100) return [100];
  
  const rest = 100 - percentage;
  return rest > 0 && rest % 10 === 0 ? [percentage, rest] : [100];
};

const buildProjectParts = (totalImages, splitRatios = [], splitPercent = 100, imagesPerPart = null, evenPartCount = null) => {
  if (totalImages <= 0) {
    return [];
  }

  const parts = [];
  let startIndex = 0;

  // If imagesPerPart is specified, divide by image count instead of percentage
  if (imagesPerPart && imagesPerPart > 0) {
    const numParts = Math.ceil(totalImages / imagesPerPart);
    for (let index = 0; index < numParts; index++) {
      const endIndex = index === numParts - 1
        ? totalImages
        : Math.min(totalImages, startIndex + imagesPerPart);
      
      parts.push({
        partId: String(index + 1),
        name: `Phần ${index + 1}`,
        startIndex,
        endIndex,
        percentage: Math.round((endIndex - startIndex) / totalImages * 100),
        order: index
      });

      startIndex = endIndex;
    }
    return parts;
  }

  // If evenPartCount is specified, distribute evenly with at most 1 image difference.
  const parsedEvenParts = Number(evenPartCount);
  if (Number.isInteger(parsedEvenParts) && parsedEvenParts > 0) {
    const numParts = Math.min(totalImages, parsedEvenParts);
    const baseSize = Math.floor(totalImages / numParts);
    const remainder = totalImages % numParts;
    for (let index = 0; index < numParts; index++) {
      const size = baseSize + (index < remainder ? 1 : 0);
      const endIndex = startIndex + size;
      parts.push({
        partId: String(index + 1),
        name: `Phần ${index + 1}`,
        startIndex,
        endIndex,
        percentage: Math.round((size / totalImages) * 100),
        order: index
      });
      startIndex = endIndex;
    }
    return parts;
  }

  // Otherwise, use percentage-based splitting (original logic)
  const ratios = normalizeSplitRatios(splitRatios, splitPercent);
  let cumulativeRatio = 0;

  ratios.forEach((ratio, index) => {
    cumulativeRatio += ratio;
    const rawEnd = index === ratios.length - 1
      ? totalImages
      : Math.round((totalImages * cumulativeRatio) / 100);
    const endIndex = Math.max(startIndex, Math.min(totalImages, rawEnd));
    parts.push({
      partId: String(index + 1),
      name: `Phần ${index + 1}`,
      startIndex,
      endIndex,
      percentage: ratio,
      order: index
    });

    startIndex = endIndex;
  });

  return parts;
};

const getImagePartMap = (images, splitRatios = [], splitPercent = 100, imagesPerPart = null, evenPartCount = null) => {
  const sortedImages = [...images].sort((left, right) => {
    const leftDate = new Date(left.uploadDate || left.createdAt || 0).getTime();
    const rightDate = new Date(right.uploadDate || right.createdAt || 0).getTime();
    if (leftDate !== rightDate) return rightDate - leftDate;
    return String(left._id).localeCompare(String(right._id));
  });

  const spans = buildProjectParts(sortedImages.length, splitRatios, splitPercent, imagesPerPart, evenPartCount);
  const map = new Map();

  spans.forEach((span) => {
    sortedImages.slice(span.startIndex, span.endIndex).forEach((imageDoc) => {
      const savedPartId = imageDoc.partId ? String(imageDoc.partId) : null;
      map.set(String(imageDoc._id), savedPartId ? { ...span, partId: savedPartId, name: `Phần ${savedPartId}` } : span);
    });
  });

  return { sortedImages, spans, map };
};

const getProjectPartIds = (images, splitRatios = [], splitPercent = 100, imagesPerPart = null, evenPartCount = null) => {
  const hasSavedParts = images.some((image) => image.partId);
  const ids = new Set((imagesPerPart || evenPartCount) && hasSavedParts
    ? []
    : buildProjectParts(images.length, splitRatios, splitPercent, imagesPerPart, evenPartCount).map((part) => part.partId));
  images.forEach((image) => {
    if (image.partId) ids.add(String(image.partId));
  });
  return [...ids].sort((a, b) => Number(a) - Number(b));
};

const assignNewImagePartIds = (project, images, count) => {
  const counts = new Map();
  images.forEach((image) => {
    if (image.partId) {
      const id = String(image.partId);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  });

  const assigned = [];
  const imagesPerPart = Number(project.imagesPerPart);
  const evenPartCount = Number(project.evenPartCount);
  let lastPartNumber = Math.max(
    Number(project.partSequence) || 0,
    ...[...counts.keys()].map(Number),
    0
  );

  for (let index = 0; index < count; index++) {
    let partId;
    if (Number.isInteger(imagesPerPart) && imagesPerPart > 0) {
      // An emptied part is never reused: its old user permissions may still exist.
      if (lastPartNumber === 0 || (counts.get(String(lastPartNumber)) || 0) >= imagesPerPart ||
          ((counts.get(String(lastPartNumber)) || 0) === 0 && Number(project.partSequence) >= lastPartNumber)) {
        lastPartNumber += 1;
      }
      partId = String(lastPartNumber);
    } else if (Number.isInteger(evenPartCount) && evenPartCount > 0) {
      // Keep existing image partIds intact; place new images into the least-populated part.
      let bestCount = Infinity;
      let bestPart = 1;
      for (let p = 1; p <= evenPartCount; p++) {
        const currentCount = counts.get(String(p)) || 0;
        if (currentCount < bestCount) {
          bestCount = currentCount;
          bestPart = p;
        }
      }
      partId = String(bestPart);
      lastPartNumber = Math.max(lastPartNumber, bestPart);
    } else {
      const ratios = normalizeSplitRatios(project.splitRatios, project.splitPercent);
      const nextTotal = images.length + index + 1;
      let bestDeficit = -Infinity;
      let bestIndex = 0;
      ratios.forEach((ratio, ratioIndex) => {
        const deficit = (nextTotal * ratio / 100) - (counts.get(String(ratioIndex + 1)) || 0);
        if (deficit > bestDeficit) {
          bestDeficit = deficit;
          bestIndex = ratioIndex;
        }
      });
      partId = String(bestIndex + 1);
      lastPartNumber = Math.max(lastPartNumber, bestIndex + 1);
    }
    counts.set(partId, (counts.get(partId) || 0) + 1);
    assigned.push(partId);
  }

  return { partIds: assigned, lastPartNumber };
};

module.exports = {
  SPLIT_PENDING_MESSAGE,
  normalizeRole,
  normalizeId,
  isSinglePartProject,
  getEffectiveProjectAccess,
  hasProjectAccess,
  getProjectPermissionEntry,
  getAccessibleProjectIds,
  normalizeSplitRatios,
  buildProjectParts,
  getImagePartMap,
  getProjectPartIds,
  assignNewImagePartIds
};
