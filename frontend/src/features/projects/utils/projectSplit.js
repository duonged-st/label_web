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

export const isValidEvenPartCount = (value) => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 && value <= 100;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return false;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 100;
  }
  return false;
};

export const buildParts = (project, ratios, splitMode = 'percentage', imagesPerPart = 100, evenPartCount = 2) => {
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

  if (splitMode === 'evenParts') {
    if (!isValidEvenPartCount(evenPartCount)) return [];
    const requestedParts = Number(evenPartCount);
    const numParts = Math.min(totalImages, requestedParts);
    const baseSize = Math.floor(totalImages / numParts);
    const remainder = totalImages % numParts;
    const parts = [];
    let start = 1;

    for (let index = 0; index < numParts; index += 1) {
      const count = baseSize + (index < remainder ? 1 : 0);
      const end = start + count - 1;
      parts.push({
        partId: String(index + 1),
        label: `Phần ${index + 1}`,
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
      ratio,
      count: end - start + 1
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
  const hasCountMode = Number.isInteger(Number(selectedProject.imagesPerPart)) && Number(selectedProject.imagesPerPart) > 0;
  const hasEvenMode = isValidEvenPartCount(selectedProject.evenPartCount);
  if (!hasCountMode && !hasEvenMode) {
    normalizeRatiosFromProject(selectedProject).forEach((_, index) => ids.add(String(index + 1)));
  } else if (hasEvenMode && ids.size === 0) {
    const evenCount = Number(selectedProject.evenPartCount);
    for (let i = 1; i <= evenCount; i += 1) ids.add(String(i));
  }
  return [...ids].sort((a, b) => Number(a) - Number(b)).map((partId) => ({
    partId,
    label: `Phần ${partId}`,
    count: counts[partId] || 0
  }));
};

export const getProjectSplitConfig = (project) => {
  const ipp = Number(project?.imagesPerPart);
  if (Number.isInteger(ipp) && ipp > 0) {
    return { mode: 'imageCount', imagesPerPart: ipp, evenPartCount: 2, ratios: normalizeRatiosFromProject(project) };
  }
  if (isValidEvenPartCount(project?.evenPartCount)) {
    return { mode: 'evenParts', imagesPerPart: 100, evenPartCount: Number(project.evenPartCount), ratios: normalizeRatiosFromProject(project) };
  }
  return { mode: 'percentage', imagesPerPart: 100, evenPartCount: 2, ratios: normalizeRatiosFromProject(project) };
};

export const isSplitConfigChanged = (project, splitMode, splitRatiosDraft, imagesPerPart, evenPartCount) => {
  if (!project) return false;
  const saved = getProjectSplitConfig(project);
  if (saved.mode !== splitMode) return true;
  if (splitMode === 'imageCount') return Number(imagesPerPart) !== saved.imagesPerPart;
  if (splitMode === 'evenParts') return Number(evenPartCount) !== saved.evenPartCount;
  const draft = Array.isArray(splitRatiosDraft) ? splitRatiosDraft.map(Number) : [];
  return draft.length !== saved.ratios.length || draft.some((ratio, idx) => ratio !== saved.ratios[idx]);
};

export const doesSavedDifferFromPreview = (savedParts = [], previewParts = []) => {
  if (!savedParts.length || !previewParts.length) return false;
  if (savedParts.length !== previewParts.length) return true;
  const savedMap = new Map(savedParts.map((part) => [String(part.partId), Number(part.count || 0)]));
  return previewParts.some((part) => savedMap.get(String(part.partId)) !== Number(part.count || 0));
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

export const normalizeProjectId = (value) => {
  const raw = value && typeof value === 'object' && value._id !== undefined ? value._id : value;
  const text = String(raw || '').trim();
  return /^[a-f0-9]{24}$/i.test(text) ? text.toLowerCase() : text;
};

export const sortPartIds = (partIds = []) => (
  Array.from(new Set(partIds.map(String))).sort((a, b) => Number(a) - Number(b))
);

export const isSinglePartProject = (project) => {
  if (!project || project.splitPending) return false;
  const imagesPerPart = Number(project.imagesPerPart);
  if (Number.isInteger(imagesPerPart) && imagesPerPart > 0) return false;
  const evenPartCount = Number(project.evenPartCount);
  if (Number.isInteger(evenPartCount) && evenPartCount > 1) return false;
  if (Number.isInteger(evenPartCount) && evenPartCount === 1) {
    return Number(project.partSequence || 0) <= 1;
  }
  const effectiveRatios = normalizeRatiosFromProject(project);
  return effectiveRatios.length === 1 && effectiveRatios[0] === 100 && Number(project.partSequence || 0) <= 1;
};

export const getProjectPartIds = (project) => {
  const partCounts = project?.partCounts;
  if (partCounts && typeof partCounts === 'object') {
    const validKeys = Object.keys(partCounts)
      .filter((key) => key && key !== 'null' && key !== 'undefined')
      .sort((a, b) => Number(a) - Number(b));
    if (validKeys.length > 0) return validKeys;
  }

  const imagesPerPart = Number(project?.imagesPerPart);
  if (Number.isInteger(imagesPerPart) && imagesPerPart > 0) {
    const count = Math.max(1, Number(project?.partSequence || 1));
    return Array.from({ length: count }, (_, idx) => String(idx + 1));
  }

  if (isValidEvenPartCount(project?.evenPartCount)) {
    const count = Math.max(1, Number(project?.partSequence || project.evenPartCount || 1));
    return Array.from({ length: count }, (_, idx) => String(idx + 1));
  }

  const effectiveRatios = normalizeRatiosFromProject(project);
  return effectiveRatios.length <= 1
    ? ['1']
    : Array.from({ length: effectiveRatios.length }, (_, idx) => String(idx + 1));
};

export const getUserValidPartsByProject = (user, projects = []) => {
  const projectMap = new Map(projects.map((project) => [normalizeProjectId(project), project]));
  const permissionMap = new Map(
    (Array.isArray(user?.projectPermissions) ? user.projectPermissions : [])
      .map((entry) => [
        normalizeProjectId(entry?.projectId),
        Array.isArray(entry?.partIds) ? entry.partIds.map((partId) => String(partId ?? '').trim()).filter(Boolean) : []
      ])
      .filter(([id]) => Boolean(id))
  );

  const allowedIds = Array.from(new Set(
    (Array.isArray(user?.allowedProjects) ? user.allowedProjects : [])
      .map(normalizeProjectId)
      .filter(Boolean)
  ));

  const result = {};
  for (const projectId of allowedIds) {
    const project = projectMap.get(projectId);
    if (permissionMap.has(projectId)) {
      const partIds = Array.from(new Set(permissionMap.get(projectId)));
      if (partIds.length === 0) continue;
      const partCounts = project?.partCounts;
      const validPartIds = partCounts && typeof partCounts === 'object' && Object.keys(partCounts).length > 0
        ? partIds.filter((partId) => Object.prototype.hasOwnProperty.call(partCounts, partId))
        : partIds;
      if (validPartIds.length > 0) {
        result[projectId] = validPartIds.sort((a, b) => Number(a) - Number(b));
      }
      continue;
    }
    if (project && isSinglePartProject(project)) {
      result[projectId] = ['1'];
    }
  }
  return result;
};

export const getEffectiveUserProjectIds = (user, projects = []) => (
  Object.keys(getUserValidPartsByProject(user, projects))
);
