const mongoose = require('mongoose');
const Image = require('../../models/Image');
const Segmentation = require('../../models/Segmentation');
const FinalMask = require('../../models/FinalMask');
const { filterAccessibleImagesForProject } = require('../../utils/imageParts');
const { withProjectWriteLock } = require('../../utils/projectWriteLock');
const { validateAnnotation, areRegionsEqual } = require('../../utils/segmentationValidation');
const { predictMedSAM, precomputeMedSAM, validateSamInput } = require('../../utils/medsam');
const { getImageObjectName } = require('../../utils/imageFile');
const { enqueueMedSam, enqueueMedSamPrecompute } = require('./medsamQueue');
const { reviewFor } = require('../../utils/segmentationReview');
const {
  ANNOTATION_STATES,
  SEGMENTATION_METADATA_VERSION,
  withoutEmptyMasks,
  resolveAnnotationState,
  filterCompletedAnnotations
} = require('../../utils/segmentationState');
const { evaluateRegionsOffThread } = require('../../workers/maskWorkerPool');
const { resolveSegmentationSummaries, resolveLegacyAnnotationDoc } = require('../../utils/legacySegmentationCache');
const { hasPendingRecovery, reconcileInterruptedApprovals } = require('../../utils/finalMaskRecovery');
const { fail, requireFreshUser, projectAccess, accessImage, catalogFor } = require('./access');

// Personal status is independent of Classification evaluations.
async function getProjectSegmentationSummary(user, projectId) {
  return withProjectWriteLock(projectId, async () => {
    const freshUser = await requireFreshUser(user);
    const project = await projectAccess(freshUser, projectId);
    const classes = await catalogFor(project);
    const images = await Image.find({ projectId: project._id, deletionPending: { $ne: true } })
      .select('_id projectId partId uploadDate createdAt')
      .lean();
    const accessibleImages = await filterAccessibleImagesForProject(freshUser, project, images);
    const ids = accessibleImages.map((image) => image._id);
    const summaries = await resolveSegmentationSummaries(Segmentation, {
      projectId: project._id,
      userId: new mongoose.Types.ObjectId(freshUser.userId),
      imageId: { $in: ids }
    });
    const annotations = summaries.map((item) => ({
      imageId: item.imageId,
      revision: item.revision,
      updatedAt: item.updatedAt,
      annotationState: item.annotationState,
      maskClassIds: item.maskClassIds,
      maskPixelCount: item.maskPixelCount,
      regionCount: item.regionCount,
      maskCount: item.maskRegionCount,
      roiCount: item.roiCount
    }));
    return { classes, annotations };
  });
}

async function predictImageSam(user, imageId, body, signal, { onActivityImage, progress } = {}) {
  const input = validateSamInput(body);
  const { image: initialImage } = await accessImage(user, imageId, onActivityImage);
  // A project may be reassigned while this request is queued or running.
  const currentImage = async () => {
    const account = await requireFreshUser(user);
    return accessImage(account, imageId);
  };
  return enqueueMedSam({
    userId: user.userId,
    imageKey: getImageObjectName(initialImage),
    signal,
    progress,
    execute: async ({ onMeta } = {}) => {
      const { image } = await currentImage();
      signal.throwIfAborted();
      const result = await predictMedSAM(image, input, signal, { onMeta });
      signal.throwIfAborted();
      await currentImage();
      return result;
    }
  });
}

async function precomputeImageSam(user, imageId, signal, { onActivityImage } = {}) {
  const { image } = await accessImage(user, imageId, onActivityImage);
  const imageKey = getImageObjectName(image);
  const verifyAccess = async () => {
    const account = await requireFreshUser(user);
    return accessImage(account, imageId);
  };
  return enqueueMedSamPrecompute({
    userId: user.userId,
    imageKey,
    signal,
    verifyAccess,
    execute: async (execSignal, { onMeta } = {}) => {
      const result = await precomputeMedSAM(image, execSignal, { onMeta });
      return result;
    }
  });
}

async function loadOrSaveImageSegmentation(user, imageId, { isPut = false, body = null, onActivityImage = null } = {}) {
  const initial = await accessImage(user, imageId, onActivityImage);
  return withProjectWriteLock(initial.image.projectId, async () => {
    if (hasPendingRecovery(initial.image._id)) {
      await reconcileInterruptedApprovals({ imageId: initial.image._id });
    }
    const freshUser = await requireFreshUser(user);
    const { image, project } = await accessImage(freshUser, imageId, onActivityImage);
    const classes = await catalogFor(project);
    const query = { imageId: image._id, userId: freshUser.userId };
    let annotation = await Segmentation.findOne(query).lean();
    let unchanged = false;
    let emptyEffectiveMask = false;

    if (isPut) {
      const value = validateAnnotation(body, classes);
      if (value.revision !== (annotation?.revision || 0)) {
        fail(409, 'Annotation đã được lưu ở cửa sổ khác. Tải lại để tránh ghi đè.');
      }
      if (annotation && (annotation.width !== value.width || annotation.height !== value.height)) {
        fail(409, 'Kích thước ảnh không khớp annotation đã lưu.');
      }

      const maskStats = await evaluateRegionsOffThread(value.regions, value.width, value.height);
      value.regions = withoutEmptyMasks(value.regions, maskStats.emptyRegionIds);
      let nextState = ANNOTATION_STATES.UNANNOTATED;

      if (value.requestedAnnotationState === ANNOTATION_STATES.NEGATIVE) {
        nextState = ANNOTATION_STATES.NEGATIVE;
      } else if (maskStats.maskPixelCount > 0) {
        if (value.requestedAnnotationState === ANNOTATION_STATES.UNANNOTATED) {
          fail(400, 'Ảnh đang có pixel mask hợp lệ, không thể lưu trạng thái chưa gán.');
        }
        nextState = ANNOTATION_STATES.ANNOTATED;
      } else {
        emptyEffectiveMask = maskStats.emptyRegionIds.length > 0;
      }

      // Re-verify latest DB permissions right before writing in case role/account changed during off-thread work.
      const commitUser = await requireFreshUser(freshUser);
      await accessImage(commitUser, imageId, onActivityImage);

      if (annotation) {
        if (
          annotation.metadataVersion === SEGMENTATION_METADATA_VERSION &&
          resolveAnnotationState(annotation) === nextState &&
          areRegionsEqual(annotation.regions || [], value.regions)
        ) {
          unchanged = true;
        } else {
          annotation = await Segmentation.findOneAndUpdate(
            { ...query, revision: value.revision },
            {
              $set: {
                regions: value.regions,
                annotationState: nextState,
                maskClassIds: maskStats.maskClassIds,
                maskPixelCount: maskStats.maskPixelCount,
                metadataVersion: SEGMENTATION_METADATA_VERSION
              },
              $inc: { revision: 1 }
            },
            { returnDocument: 'after', runValidators: true }
          ).lean();
          if (!annotation) fail(409, 'Annotation đã thay đổi. Vui lòng tải lại.');
        }
      } else {
        annotation = (await Segmentation.create({
          ...query,
          projectId: project._id,
          width: value.width,
          height: value.height,
          regions: value.regions,
          annotationState: nextState,
          maskClassIds: maskStats.maskClassIds,
          maskPixelCount: maskStats.maskPixelCount,
          metadataVersion: SEGMENTATION_METADATA_VERSION,
          revision: 1
        })).toObject();
      }
    } else if (annotation) {
      annotation = await resolveLegacyAnnotationDoc(annotation);
    }

    const resolvedState = resolveAnnotationState(annotation);
    const decision = image.segmentationReview;
    let feedback = null;
    if (decision || (isPut && !unchanged)) {
      const allSummaries = await resolveSegmentationSummaries(Segmentation, { imageId: image._id });
      const completedSummaries = filterCompletedAnnotations(allSummaries);
      feedback = reviewFor(decision, completedSummaries);

      if (isPut && !unchanged) {
        if (feedback.status !== 'approved') {
          await FinalMask.updateMany({ imageId: image._id, status: 'approved' }, { $set: { status: 'stale' } });
        } else {
          await FinalMask.updateMany(
            { imageId: image._id, status: 'approved', annotationSnapshot: { $ne: feedback.snapshot } },
            { $set: { status: 'stale' } }
          );
        }
      }
    }

    return {
      schemaVersion: 1,
      imageId: image._id,
      filename: image.filename,
      projectId: project._id,
      projectName: project.name,
      userId: user.userId,
      width: annotation?.width || null,
      height: annotation?.height || null,
      revision: annotation?.revision || 0,
      updatedAt: annotation?.updatedAt || null,
      regions: annotation?.regions || [],
      ...(annotation?.needsRegionCleanup && { needsRegionCleanup: true }),
      annotationState: resolvedState,
      maskClassIds: annotation?.maskClassIds || [],
      maskPixelCount: typeof annotation?.maskPixelCount === 'number' ? annotation.maskPixelCount : null,
      classes,
      ...(isPut ? { unchanged, emptyEffectiveMask } : {}),
      review: decision && feedback ? { status: feedback.status, note: decision.note, previousStatus: decision.status } : null
    };
  });
}

async function getImageSegmentation(user, imageId, options = {}) {
  return loadOrSaveImageSegmentation(user, imageId, {
    isPut: false,
    onActivityImage: options.onActivityImage
  });
}

async function saveImageSegmentation(user, imageId, body, options = {}) {
  return loadOrSaveImageSegmentation(user, imageId, {
    isPut: true,
    body,
    onActivityImage: options.onActivityImage
  });
}

module.exports = {
  getProjectSegmentationSummary,
  predictImageSam,
  precomputeImageSam,
  getImageSegmentation,
  saveImageSegmentation
};
