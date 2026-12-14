export const SPLIT_OPTIONS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

export const isValidRatios = (ratios) => {
  if (!Array.isArray(ratios) || ratios.length === 0) return false;
  const validSteps = ratios.every(
    (ratio) => Number.isInteger(Number(ratio)) && Number(ratio) >= 10 && Number(ratio) <= 100 && Number(ratio) % 10 === 0
  );
  if (!validSteps) return false;
  return ratios.reduce((sum, ratio) => sum + Number(ratio), 0) === 100;
};

export const normalizeRatiosFromProject = (project) => {
  const splitRatios = Array.isArray(project?.splitRatios) ? project.splitRatios.map(Number) : [];
  if (isValidRatios(splitRatios)) {
    return splitRatios;
  }

  const legacyPercent = Number(project?.splitPercent || 100);
  if (legacyPercent >= 100) return [100];
  const remain = 100 - legacyPercent;
  if (remain > 0 && remain % 10 === 0 && legacyPercent % 10 === 0) {
    return [legacyPercent, remain];
  }
  return [100];
};

export const buildParts = (project, ratios, splitMode = 'percentage', imagesPerPart = 100) => {
  const totalImages = Number(project?.imageCount || 0);
  if (!totalImages) return [];

  if (splitMode === 'imageCount') {
    const ipp = Math.max(1, Number(imagesPerPart) || 100);
    const parts = [];
    let start = 1;

    while (start <= totalImages) {
      const end = Math.min(totalImages, start + ipp - 1);
      const count = end - start + 1;
      parts.push({
        partId: String(parts.length + 1),
        label: `Phần ${parts.length + 1}`,
        start,
        end,
        ratio: Math.round((count / totalImages) * 100),
        count
      });
      start = end + 1;
    }

    return parts;
  }

  const validRatios = Array.isArray(ratios) && ratios.length > 0
    && ratios.every((r) => Number.isInteger(Number(r)) && Number(r) >= 1 && Number(r) <= 100)
    && ratios.reduce((s, r) => s + Number(r), 0) === 100;

  if (!validRatios) return [];

  const parts = [];
  let start = 1;
  let cumulative = 0;

  ratios.forEach((ratio, index) => {
    cumulative += ratio;
    const end = index === ratios.length - 1
      ? totalImages
      : Math.max(start - 1, Math.min(totalImages, Math.round((totalImages * cumulative) / 100)));

    parts.push({
      partId: String(index + 1),
      label: `Phần ${index + 1}`,
      start,
      end,
      ratio
    });

    start = end + 1;
  });

  return parts.filter((part) => part.start <= part.end);
};

export const computeEvenSplit = (n) => {
  const count = Math.max(1, Math.min(10, Number(n) || 1));
  const base = Math.floor((100 / count) / 10) * 10 || 10;
  const arr = Array(count).fill(base);
  let remaining = 100 - arr.reduce((s, v) => s + v, 0);
  let i = 0;
  while (remaining > 0) {
    arr[i % count] += 10;
    remaining -= 10;
    i += 1;
  }
  return arr;
};

export const getUserProjectPermission = (user, projectId) => {
  const permissions = Array.isArray(user?.projectPermissions) ? user.projectPermissions : [];
  return permissions.find((entry) => String(entry.projectId?._id || entry.projectId) === String(projectId)) || null;
};

export const buildSavedParts = (selectedProject) => {
  if (!selectedProject?.imageCount) return [];
  const counts = selectedProject.partCounts || {};
  const ids = new Set(Object.keys(counts));
  if (!selectedProject.imagesPerPart) {
    normalizeRatiosFromProject(selectedProject).forEach((_, index) => ids.add(String(index + 1)));
  }
  return [...ids].sort((a, b) => Number(a) - Number(b)).map((partId) => ({
    partId,
    label: `Phần ${partId}`,
    count: counts[partId] || 0
  }));
};

export const formatPermissionSummary = (user, selectedProject, savedParts) => {
  if (!user || !selectedProject) return 'Chưa chọn';
  const permission = getUserProjectPermission(user, selectedProject._id);
  if (!permission || !Array.isArray(permission.partIds) || permission.partIds.length === 0) {
    return 'Chưa được cấp phần';
  }

  const assigned = new Set(permission.partIds.map(String));
  const labels = savedParts
    .filter((part) => assigned.has(part.partId))
    .map((part) => `${part.label} (${part.count} ảnh)`);

  return labels.length > 0 ? labels.join(', ') : 'Chưa được cấp phần';
};
