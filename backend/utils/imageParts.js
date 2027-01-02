const Image = require('../models/Image');
const Project = require('../models/Project');
const {
  normalizeId,
  getImagePartMap,
  getProjectPartIds,
  getEffectiveProjectAccess
} = require('./projectAccess');

const imageFields = '_id partId uploadDate createdAt';

const writeAssignments = async (images, map, missingOnly) => {
  const updates = images
    .filter((image) => !missingOnly || !image.partId)
    .map((image) => ({
      updateOne: {
        filter: missingOnly ? { _id: image._id, partId: null } : { _id: image._id },
        update: { $set: { partId: String(map.get(String(image._id)).partId) } }
      }
    }));
  if (updates.length > 0) {
    const result = await Image.bulkWrite(updates, { ordered: false });
    if (!missingOnly && (result?.acknowledged === false || result?.matchedCount !== updates.length)) {
      throw new Error('Không xác nhận được việc chia phần cho tất cả ảnh.');
    }
  }
  let lastPartNumber = 0;
  for (const part of map.values()) lastPartNumber = Math.max(lastPartNumber, Number(part.partId) || 0);
  return lastPartNumber;
};

const ensureProjectImageParts = async (project) => {
  if (!project) return;
  const missing = await Image.exists({ projectId: project._id, partId: null });
  if (!missing) return;
  const images = await Image.find({ projectId: project._id }).select(imageFields).lean();
  const { map } = getImagePartMap(images, project.splitRatios, project.splitPercent, project.imagesPerPart, project.evenPartCount);
  const lastPartNumber = await writeAssignments(images, map, true);
  await Project.updateOne({ _id: project._id }, { $max: { partSequence: lastPartNumber } });
};

const planProjectImageParts = (images, project) => {
  const withoutSavedParts = images.map((image) => ({ ...image, partId: null }));
  const { map } = getImagePartMap(withoutSavedParts, project.splitRatios, project.splitPercent, project.imagesPerPart, project.evenPartCount);
  const changed = images.filter((image) => String(image.partId) !== map.get(String(image._id)).partId);
  return { map, changed };
};

const reassignProjectImageParts = async (project, plan) => {
  const lastPartNumber = await writeAssignments(plan.changed, plan.map, false);
  const result = await Project.updateOne(
    { _id: project._id, splitPending: true },
    { $set: { partSequence: lastPartNumber }, $unset: { splitPending: 1 } }
  );
  if (result?.acknowledged === false || result?.matchedCount !== 1) {
    throw new Error('Không xác nhận được việc hoàn tất chia phần dự án.');
  }
  project.partSequence = lastPartNumber;
};

// Read-only in-memory part resolution (never writes to Image or Project).
const resolveProjectImagePartIds = async (project, candidateImages = null) => {
  const result = new Map();
  if (!project?._id) return result;

  if (Array.isArray(candidateImages) && candidateImages.every((image) => Boolean(image?.partId))) {
    for (const image of candidateImages) {
      const id = normalizeId(image._id);
      if (id) result.set(id, String(image.partId));
    }
    return result;
  }

  const allProjectImages = await Image.find({ projectId: project._id }).select(imageFields).lean();
  const { map } = getImagePartMap(allProjectImages, project.splitRatios, project.splitPercent, project.imagesPerPart, project.evenPartCount);
  for (const image of allProjectImages) {
    const id = normalizeId(image._id);
    const partId = image?.partId ? String(image.partId) : String(map.get(String(image._id))?.partId || '');
    if (id && partId) result.set(id, partId);
  }
  return result;
};

// Read-only in-memory valid part ID computation for a project's current images.
const getProjectValidPartIds = (project, images) => {
  const list = Array.isArray(images) ? images : [];
  if (list.length === 0) return ['1'];

  const hasMissingPart = list.some((image) => !image?.partId);
  if (hasMissingPart) {
    const { map } = getImagePartMap(list, project?.splitRatios, project?.splitPercent, project?.imagesPerPart, project?.evenPartCount);
    const ids = new Set();
    for (const image of list) {
      const partId = image?.partId ? String(image.partId) : String(map.get(String(image._id))?.partId || '');
      if (partId) ids.add(partId);
    }
    const sorted = [...ids].sort((a, b) => Number(a) - Number(b));
    return sorted.length > 0 ? sorted : ['1'];
  }

  const partIds = getProjectPartIds(list, project?.splitRatios, project?.splitPercent, project?.imagesPerPart, project?.evenPartCount);
  return partIds.length > 0 ? partIds : ['1'];
};

const canUserAccessImage = async (user, project, image, precomputedPartMap = null) => {
  const access = getEffectiveProjectAccess(user, project);
  if (!access.hasAccess) return false;
  if (access.allParts) return true;

  let partId = image?.partId ? String(image.partId) : '';
  if (!partId) {
    if (precomputedPartMap instanceof Map) {
      partId = precomputedPartMap.get(normalizeId(image?._id)) || '';
    } else {
      const partMap = await resolveProjectImagePartIds(project, image ? [image] : []);
      partId = partMap.get(normalizeId(image?._id)) || '';
    }
  }
  return Boolean(partId) && access.partIds.includes(partId);
};

const filterAccessibleImagesForProject = async (user, project, images) => {
  const access = getEffectiveProjectAccess(user, project);
  if (!access.hasAccess || !Array.isArray(images) || images.length === 0) return [];
  if (access.allParts) return images;

  const partMap = await resolveProjectImagePartIds(project, images);
  return images.filter((image) => {
    const partId = image?.partId ? String(image.partId) : (partMap.get(normalizeId(image?._id)) || '');
    return Boolean(partId) && access.partIds.includes(partId);
  });
};

// Read-only in-memory part counts per project, reusing getImagePartMap (zero DB writes).
const computeProjectPartCounts = (project, images) => {
  const counts = {};
  if (!Array.isArray(images) || images.length === 0) return counts;

  const { map } = getImagePartMap(images, project?.splitRatios, project?.splitPercent, project?.imagesPerPart, project?.evenPartCount);
  for (const image of images) {
    const partId = image?.partId ? String(image.partId) : String(map.get(String(image._id))?.partId || '');
    if (!partId) continue;
    counts[partId] = (counts[partId] || 0) + 1;
  }
  return counts;
};

module.exports = {
  ensureProjectImageParts,
  planProjectImageParts,
  reassignProjectImageParts,
  resolveProjectImagePartIds,
  getProjectValidPartIds,
  computeProjectPartCounts,
  canUserAccessImage,
  filterAccessibleImagesForProject
};
