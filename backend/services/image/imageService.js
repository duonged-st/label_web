const mongoose = require('mongoose');
const { minioClient, BUCKET_NAME, isMinioNotFoundError } = require('../../config/minio');
const Segmentation = require('../../models/Segmentation');
const { normalizeRole } = require('../../middleware/authmiddleware');
const {
  SPLIT_PENDING_MESSAGE,
  normalizeId,
  getAccessibleProjectIds,
  getEffectiveProjectAccess
} = require('../../utils/projectAccess');
const { getImageDisplayName, getImageObjectName, getSafeImageContentType } = require('../../utils/imageFile');
const { getThumbnail, isThumbnailVariant } = require('../../utils/imageThumbnail');
const {
  ensureProjectImageParts,
  resolveProjectImagePartIds,
  canUserAccessImage
} = require('../../utils/imageParts');
const { deleteImageWithStorage, deleteProjectImagesInBatches } = require('../../utils/imageDeletion');
const { withProjectWriteLock } = require('../../utils/projectWriteLock');
const { reviewFor } = require('../../utils/segmentationReview');
const {
  ANNOTATION_STATES,
  resolveAnnotationState,
  filterCompletedAnnotations
} = require('../../utils/segmentationState');
const { resolveSegmentationSummaries } = require('../../utils/legacySegmentationCache');
const {
  toObjectId,
  buildUserImageAccessClauses,
  matchesStatusFilter,
  parseImageListQuery,
  matchesSearchAndLabel
} = require('./imageFilters');
const imageRepository = require('./imageRepository');

const createHttpError = (status, message) => Object.assign(new Error(message), { status });

async function enrichImagesWithStatuses(imageDocs, { currentUserId, isPersonalView, isAdmin = false }) {
  if (!Array.isArray(imageDocs) || imageDocs.length === 0) return [];

  const imageIds = imageDocs.map((doc) => doc._id);
  const projectIds = Array.from(new Set(imageDocs.map((doc) => String(doc.projectId?._id || doc.projectId)).filter(Boolean)));
  const currentUserIdStr = String(currentUserId || '');
  const currentUserOid = currentUserIdStr && mongoose.isValidObjectId(currentUserIdStr)
    ? toObjectId(currentUserIdStr)
    : currentUserId;

  const evalMatch = isAdmin
    ? { imageId: { $in: imageIds } }
    : { imageId: { $in: imageIds }, userId: currentUserOid };

  const [projects, evalGroups, segSummaries, activeFinalMasks] = await Promise.all([
    imageRepository.findProjectsByIds(projectIds, {
      select: '_id name labels segmentationClasses',
      lean: true
    }),
    imageRepository.findEvaluationsForImages(evalMatch),
    resolveSegmentationSummaries(Segmentation, { imageId: { $in: imageIds } }),
    isAdmin ? imageRepository.findApprovedFinalMasks(imageIds) : Promise.resolve([])
  ]);
  const finalMaskByImage = new Map(activeFinalMasks.map((fm) => [String(fm.imageId), fm]));

  const projectMap = new Map(projects.map((p) => [String(p._id), p]));
  const classNameMapByProject = new Map();
  for (const project of projects) {
    const classMap = new Map();
    for (const cls of project.segmentationClasses || []) {
      if (cls && cls.id != null) classMap.set(Number(cls.id), cls.name || `Lớp ${cls.id}`);
    }
    classNameMapByProject.set(String(project._id), classMap);
  }

  const clsByImage = new Map();
  for (const ev of evalGroups) {
    const key = String(ev.imageId);
    const entry = clsByImage.get(key) || { overallSet: new Set(), personalLabels: [], raterIds: new Set() };
    const labels = Array.isArray(ev.finalLabels) ? ev.finalLabels.filter(Boolean) : [];
    if (labels.length > 0) {
      entry.raterIds.add(String(ev.userId));
      labels.forEach((lbl) => entry.overallSet.add(lbl));
    }
    if (String(ev.userId) === currentUserIdStr) {
      entry.personalLabels = labels;
    }
    clsByImage.set(key, entry);
  }

  const segByImage = new Map();
  for (const seg of segSummaries) {
    const key = String(seg.imageId);
    if (!segByImage.has(key)) segByImage.set(key, []);
    segByImage.get(key).push(seg);
  }

  return imageDocs.map((imageDoc) => {
    const imageIdStr = String(imageDoc._id);
    const projectIdStr = String(imageDoc.projectId?._id || imageDoc.projectId || '');
    const project = projectMap.get(projectIdStr);
    const classMap = classNameMapByProject.get(projectIdStr) || new Map();

    const clsEntry = clsByImage.get(imageIdStr);
    const personalClsLabels = clsEntry ? clsEntry.personalLabels : [];
    const overallClsLabels = clsEntry ? Array.from(clsEntry.overallSet) : [];
    const activeClsLabels = isPersonalView ? personalClsLabels : overallClsLabels;

    const allSegDocs = segByImage.get(imageIdStr) || [];
    const completedSegDocs = filterCompletedAnnotations(allSegDocs);
    const review = reviewFor(imageDoc.segmentationReview, completedSegDocs);
    const personalSegDoc = allSegDocs.find((doc) => String(doc.userId) === currentUserIdStr) || null;
    const personalSegStatus = resolveAnnotationState(personalSegDoc);

    const resolveClassNames = (classIds) =>
      Array.from(new Set((classIds || []).map((cid) => classMap.get(Number(cid)) || `Lớp ${cid}`)));

    const personalSegLabels = personalSegStatus === ANNOTATION_STATES.ANNOTATED
      ? resolveClassNames(personalSegDoc?.maskClassIds)
      : [];
    const hasPersonalSegAnnotation = personalSegStatus === ANNOTATION_STATES.ANNOTATED ||
      personalSegStatus === ANNOTATION_STATES.NEGATIVE;

    // Non-admin annotators see final review outcomes or pending on their own work, never whether another rater submitted work on untouched images.
    const visibleReviewStatus = isAdmin
      ? review.status
      : (review.status === 'approved' || review.status === 'changes_requested')
        ? review.status
        : (hasPersonalSegAnnotation ? review.status : 'unlabeled');
    const reviewNote = visibleReviewStatus === 'changes_requested'
      ? (imageDoc.segmentationReview?.note || '')
      : '';

    const cleanDoc = { ...imageDoc };
    delete cleanDoc.segmentationReview;

    if (!isAdmin) {
      return {
        ...cleanDoc,
        projectId: project ? { _id: project._id, name: project.name } : imageDoc.projectId,
        filename: getImageDisplayName(imageDoc),
        path: `/api/images/${imageDoc._id}/file`,
        status: imageDoc.deletionPending ? 'Chờ xóa' : (personalClsLabels.length > 0 ? 'Đã gán' : 'Chưa gán'),
        finalLabels: personalClsLabels,
        classification: {
          status: personalClsLabels.length > 0 ? 'labeled' : 'unlabeled',
          personalStatus: personalClsLabels.length > 0 ? 'labeled' : 'unlabeled',
          labels: personalClsLabels,
          personalLabels: personalClsLabels
        },
        segmentation: {
          personalStatus: personalSegStatus,
          reviewStatus: visibleReviewStatus,
          reviewNote,
          hasPersonalAnnotation: hasPersonalSegAnnotation,
          labels: personalSegLabels,
          personalLabels: personalSegLabels,
          personalRevision: personalSegDoc?.revision || 0
        }
      };
    }

    const overallSegClassIds = new Set();
    let negativeCount = 0;
    for (const segDoc of completedSegDocs) {
      const state = resolveAnnotationState(segDoc);
      if (state === ANNOTATION_STATES.NEGATIVE) {
        negativeCount += 1;
      } else if (state === ANNOTATION_STATES.ANNOTATED) {
        (segDoc.maskClassIds || []).forEach((cid) => overallSegClassIds.add(cid));
      }
    }
    const overallSegLabels = resolveClassNames(Array.from(overallSegClassIds));
    const approvedFm = finalMaskByImage.get(imageIdStr);
    const hasCurrentFinalMask = Boolean(
      approvedFm &&
      review.status === 'approved' &&
      approvedFm.annotationSnapshot === review.snapshot &&
      (!imageDoc.segmentationReview?.finalMaskVersion || approvedFm.version === imageDoc.segmentationReview.finalMaskVersion)
    );

    return {
      ...cleanDoc,
      projectId: project ? { _id: project._id, name: project.name } : imageDoc.projectId,
      filename: getImageDisplayName(imageDoc),
      path: `/api/images/${imageDoc._id}/file`,
      status: imageDoc.deletionPending ? 'Chờ xóa' : (activeClsLabels.length > 0 ? 'Đã gán' : 'Chưa gán'),
      finalLabels: activeClsLabels,
      classification: {
        status: activeClsLabels.length > 0 ? 'labeled' : 'unlabeled',
        personalStatus: personalClsLabels.length > 0 ? 'labeled' : 'unlabeled',
        overallStatus: overallClsLabels.length > 0 ? 'labeled' : 'unlabeled',
        labels: activeClsLabels,
        personalLabels: personalClsLabels,
        overallLabels: overallClsLabels,
        raterCount: clsEntry ? clsEntry.raterIds.size : 0
      },
      segmentation: {
        personalStatus: personalSegStatus,
        reviewStatus: review.status,
        reviewNote,
        hasPersonalAnnotation: hasPersonalSegAnnotation,
        hasValidAnnotation: completedSegDocs.length > 0,
        raterCount: completedSegDocs.length,
        negativeCount,
        allNegative: completedSegDocs.length > 0 && negativeCount === completedSegDocs.length,
        labels: isPersonalView ? personalSegLabels : overallSegLabels,
        personalLabels: personalSegLabels,
        overallLabels: overallSegLabels,
        personalRevision: personalSegDoc?.revision || 0,
        hasCurrentFinalMask,
        finalMaskVersion: hasCurrentFinalMask ? approvedFm.version : null
      }
    };
  });
}

async function listImages(user, queryParams) {
  const userRole = normalizeRole(user?.role);
  const isAdmin = userRole === 'admin';
  const parsed = parseImageListQuery(queryParams, isAdmin);
  const {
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
  } = parsed;

  if (projectId && !mongoose.isValidObjectId(projectId)) {
    throw createHttpError(400, 'ID dự án không hợp lệ!');
  }
  if (invalidPartId) {
    throw createHttpError(400, 'Mã phần ảnh không hợp lệ!');
  }

  const query = { deletionPending: { $ne: true } };
  const allowedProjects = getAccessibleProjectIds(user);

  if (shouldIncludePending) {
    delete query.deletionPending;
  }
  if (isPendingFilter) {
    query.deletionPending = true;
  }

  if (projectId) query.projectId = toObjectId(projectId);

  let projectsById = null;
  if (!isAdmin) {
    const candidateProjectIds = projectId ? [normalizeId(projectId)] : allowedProjects;
    if (candidateProjectIds.length === 0) {
      return { totalImages: 0, totalPages: 0, currentPage: 1, images: [] };
    }
    const candidateProjects = await imageRepository.findProjectsByIds(candidateProjectIds, {
      select: '_id splitPercent splitRatios imagesPerPart evenPartCount partSequence +splitPending',
      lean: true
    });
    projectsById = new Map(candidateProjects.map((project) => [normalizeId(project._id), project]));

    if (projectId) {
      const targetProject = projectsById.get(normalizeId(projectId));
      const access = targetProject ? getEffectiveProjectAccess(user, targetProject) : { hasAccess: false };
      if (!access.hasAccess) {
        throw createHttpError(
          403,
          access.source === 'split_pending'
            ? SPLIT_PENDING_MESSAGE
            : 'Bạn không có quyền xem ảnh của dự án này!'
        );
      }
      if (normalizedPartId && !access.allParts && !access.partIds.includes(normalizedPartId)) {
        throw createHttpError(403, 'Bạn không có quyền xem phần ảnh này!');
      }
    }

    const accessClauses = buildUserImageAccessClauses(user, projectId || null, projectsById, {
      includeNullPart: true,
      requestedPartId: normalizedPartId || null
    });
    if (accessClauses.length === 0) {
      return { totalImages: 0, totalPages: 0, currentPage: 1, images: [] };
    }
    delete query.projectId;
    query.$or = accessClauses;
  }

  const currentUserId = user?.userId;
  const finishInMemoryList = async (docs) => {
    if (!hasPostFilters) {
      const totalCount = docs.length;
      const pageDocs = isAllLimit ? docs : docs.slice(skipCount, skipCount + parsedLimit);
      const enriched = await enrichImagesWithStatuses(pageDocs, { currentUserId, isPersonalView, isAdmin });
      return {
        totalImages: totalCount,
        totalPages: totalCount === 0 ? 0 : Math.ceil(totalCount / parsedLimit),
        currentPage: parsedPage,
        images: enriched
      };
    }

    let enriched = await enrichImagesWithStatuses(docs, { currentUserId, isPersonalView, isAdmin });
    if (status && status !== 'all') {
      enriched = enriched.filter((image) =>
        matchesStatusFilter(image, normalizedAnnotationType, status, isPersonalView, isAdmin)
      );
    }
    if ((normalizedLabelFilter && normalizedLabelFilter !== 'all') || normalizedSearch) {
      enriched = enriched.filter((image) =>
        matchesSearchAndLabel(image, {
          normalizedAnnotationType,
          normalizedLabelFilter,
          normalizedSearch
        })
      );
    }
    const totalCount = enriched.length;
    const pagedImages = isAllLimit ? enriched : enriched.slice(skipCount, skipCount + parsedLimit);
    return {
      totalImages: totalCount,
      totalPages: isAllLimit ? 1 : (totalCount === 0 ? 0 : Math.ceil(totalCount / parsedLimit)),
      currentPage: isAllLimit ? 1 : parsedPage,
      images: pagedImages
    };
  };

  if (isAdmin && projectId && normalizedPartId) {
    const adminLegacyProjectIds = await imageRepository.findLegacyProjectIds({ projectId: toObjectId(projectId) });
    if (adminLegacyProjectIds.length === 0) {
      query.partId = normalizedPartId;
    } else {
      const project = await imageRepository.findProjectById(projectId, {
        select: '_id splitPercent splitRatios imagesPerPart evenPartCount partSequence +splitPending',
        lean: true
      });
      const allDocs = await imageRepository.queryAllImages(query);
      const partMap = project ? await resolveProjectImagePartIds(project) : new Map();
      const filteredDocs = allDocs
        .map((doc) => (doc.partId ? doc : { ...doc, partId: partMap.get(normalizeId(doc._id)) || null }))
        .filter((doc) => String(doc.partId || '') === normalizedPartId);
      return finishInMemoryList(filteredDocs);
    }
  }

  const legacyProjectIds = !isAdmin ? await imageRepository.findLegacyProjectIds(query) : [];

  if (!isAdmin && legacyProjectIds.length > 0) {
    const allDocs = await imageRepository.queryAllImages(query);
    const partMaps = new Map();
    await Promise.all(
      legacyProjectIds.map(async (legacyPid) => {
        const pid = normalizeId(legacyPid);
        const project = projectsById.get(pid);
        if (project) {
          partMaps.set(pid, await resolveProjectImagePartIds(project));
        }
      })
    );

    const permittedDocs = allDocs
      .map((doc) => {
        if (doc.partId) return doc;
        const partMap = partMaps.get(normalizeId(doc.projectId));
        const resolvedPartId = partMap?.get(normalizeId(doc._id)) || null;
        return { ...doc, partId: resolvedPartId };
      })
      .filter((doc) => {
        const project = projectsById.get(normalizeId(doc.projectId));
        const access = getEffectiveProjectAccess(user, project);
        return Boolean(
          access.hasAccess &&
          doc.partId &&
          access.partIds.includes(String(doc.partId)) &&
          (!normalizedPartId || String(doc.partId) === normalizedPartId)
        );
      });

    return finishInMemoryList(permittedDocs);
  }

  if (!hasPostFilters) {
    const [totalCount, pageDocs] = await imageRepository.queryPagedImages(query, {
      skipCount,
      parsedLimit
    });

    const enriched = await enrichImagesWithStatuses(pageDocs, { currentUserId, isPersonalView, isAdmin });
    return {
      totalImages: totalCount,
      totalPages: totalCount === 0 ? 0 : Math.ceil(totalCount / parsedLimit),
      currentPage: parsedPage,
      images: enriched
    };
  }

  const allDocs = await imageRepository.queryAllImages(query);
  let enriched = await enrichImagesWithStatuses(allDocs, { currentUserId, isPersonalView, isAdmin });

  if (status && status !== 'all') {
    enriched = enriched.filter((image) =>
      matchesStatusFilter(image, normalizedAnnotationType, status, isPersonalView, isAdmin)
    );
  }

  if ((normalizedLabelFilter && normalizedLabelFilter !== 'all') || normalizedSearch) {
    enriched = enriched.filter((image) =>
      matchesSearchAndLabel(image, {
        normalizedAnnotationType,
        normalizedLabelFilter,
        normalizedSearch
      })
    );
  }

  const totalCount = enriched.length;
  const pagedImages = isAllLimit ? enriched : enriched.slice(skipCount, skipCount + parsedLimit);

  return {
    totalImages: totalCount,
    totalPages: isAllLimit ? 1 : (totalCount === 0 ? 0 : Math.ceil(totalCount / parsedLimit)),
    currentPage: isAllLimit ? 1 : parsedPage,
    images: pagedImages
  };
}

async function resolveImageFileAccess(user, imageId) {
  if (!mongoose.isValidObjectId(imageId)) {
    throw createHttpError(400, 'ID ảnh không hợp lệ!');
  }

  const image = await imageRepository.findImageForFile(imageId);
  if (!image || image.deletionPending) {
    throw createHttpError(404, 'Ảnh không tồn tại hoặc đang được xóa.');
  }

  const userRole = normalizeRole(user?.role);
  if (userRole !== 'admin') {
    const project = await imageRepository.findProjectById(image.projectId, {
      select: '_id splitPercent splitRatios imagesPerPart evenPartCount partSequence +splitPending',
      lean: true
    });
    const access = project ? getEffectiveProjectAccess(user, project) : { hasAccess: false };
    if (!project || !access.hasAccess) {
      throw createHttpError(
        403,
        access.source === 'split_pending'
          ? SPLIT_PENDING_MESSAGE
          : 'Bạn không có quyền xem ảnh của dự án này!'
      );
    }
    if (!(await canUserAccessImage(user, project, image))) {
      throw createHttpError(403, 'Bạn không có quyền truy cập phần chứa ảnh này!');
    }
  }

  return image;
}

async function loadImageAsset(image, variant) {
  const objectName = getImageObjectName(image);
  if (!objectName) {
    throw createHttpError(404, 'Không tìm thấy tệp ảnh.');
  }

  const openStream = () => minioClient.getObject(BUCKET_NAME, objectName);
  try {
    if (isThumbnailVariant(variant)) {
      const preview = await getThumbnail(objectName, variant, openStream);
      if (!preview) {
        throw createHttpError(415, 'Không tạo được ảnh thu nhỏ.');
      }
      return {
        kind: 'buffer',
        contentType: 'image/webp',
        buffer: preview
      };
    }

    const stream = await openStream();
    // MinIO GET already provides both headers, so a separate HEAD is unnecessary.
    const contentType = getSafeImageContentType(image.filename || objectName, stream.headers?.['content-type']);
    const rawLength = Number(stream.headers?.['content-length']);
    const contentLength = Number.isSafeInteger(rawLength) && rawLength >= 0 ? String(rawLength) : null;

    return {
      kind: 'stream',
      contentType,
      contentLength,
      stream
    };
  } catch (minioError) {
    if (isMinioNotFoundError(minioError)) {
      throw createHttpError(404, 'Tệp ảnh không tồn tại trên bộ lưu trữ.');
    }
    throw minioError;
  }
}

async function deleteSingleImage(imageId) {
  const image = await imageRepository.findImageById(imageId);
  if (!image) {
    throw createHttpError(404, 'Không tìm thấy ảnh!');
  }

  const deleted = await withProjectWriteLock(image.projectId, async () => {
    const currentImage = await imageRepository.findImageById(imageId);
    if (!currentImage) return false;
    const project = await imageRepository.findProjectById(currentImage.projectId);
    await ensureProjectImageParts(project);
    return deleteImageWithStorage(currentImage);
  });

  if (!deleted) {
    throw createHttpError(404, 'Không tìm thấy ảnh!');
  }

  return { projectId: image.projectId, imageId: image._id };
}

async function deleteProjectImages(projectId) {
  const result = await withProjectWriteLock(projectId, async () => {
    const project = await imageRepository.findProjectById(projectId);
    await ensureProjectImageParts(project);
    const imageCount = await imageRepository.countProjectImages(projectId);
    if (imageCount === 0) return { empty: true };
    return deleteProjectImagesInBatches(projectId);
  });

  if (result.empty) {
    throw createHttpError(404, 'Dự án này không có ảnh để xóa.');
  }

  return {
    deletedCount: result.deletedCount,
    failedCount: result.failedCount
  };
}

module.exports = {
  enrichImagesWithStatuses,
  listImages,
  resolveImageFileAccess,
  loadImageAsset,
  deleteSingleImage,
  deleteProjectImages
};
