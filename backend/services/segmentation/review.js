const Image = require('../../models/Image');
const Segmentation = require('../../models/Segmentation');
const FinalMask = require('../../models/FinalMask');
const User = require('../../models/User');
const { FINAL_MASK_BUCKET } = require('../../config/minio');
const { withProjectWriteLock } = require('../../utils/projectWriteLock');
const { reviewFor, summarizeAnnotationRaterCounts, assertMinSegmentationRatersForApproval } = require('../../utils/segmentationReview');
const { normalizeId, getEffectiveProjectAccess } = require('../../utils/projectAccess');
const { resolveProjectImagePartIds } = require('../../utils/imageParts');
const { ANNOTATION_STATES, resolveAnnotationState, filterCompletedAnnotations } = require('../../utils/segmentationState');
const { resolveSegmentationSummaries, resolveLegacyAnnotationDoc } = require('../../utils/legacySegmentationCache');
const {
  hasPendingRecovery,
  markImageNeedsRecovery,
  finishMaskInvalidation,
  reconcileInterruptedApprovals,
  recoverApprovalFailure
} = require('../../utils/finalMaskRecovery');
const {
  fail,
  requireFreshUser,
  requireReviewer,
  projectAccess,
  reviewImage,
  catalogFor,
  hashClassCatalog
} = require('./access');
const {
  cleanupUploadedKeys,
  buildFinalMaskArtifactKeys,
  uploadFinalMaskArtifacts
} = require('./storage');
const {
  sanitizeRaterDimensions,
  loadSelectedCompletedAnnotations,
  renderFinalMaskCandidate
} = require('./consensus');
const {
  FINAL_MASK_SOURCE_TYPES,
  serializeFinalMaskSummary
} = require('./finalMask');
const { normalizeMinSegmentationRaters } = require('../project/projectValidation');

async function getProjectReviewQueue(user, projectId) {
  requireReviewer(user);
  return withProjectWriteLock(projectId, async () => {
    const freshUser = await requireFreshUser(user);
    requireReviewer(freshUser);
    const project = await projectAccess(freshUser, projectId);
    const classes = await catalogFor(project);
    const access = getEffectiveProjectAccess(freshUser, project);
    const minSegmentationRaters = normalizeMinSegmentationRaters(project.minSegmentationRaters);
    if (!access.hasAccess) {
      return { minSegmentationRaters, classes, users: [], images: [] };
    }
    const scope = { projectId: project._id, deletionPending: { $ne: true } };
    if (!access.allParts) scope.partId = { $in: [...access.partIds, null] };
    const [rawImages, allSummaries, finalMasks] = await Promise.all([
      Image.find(scope)
        .select('_id filename path partId uploadDate createdAt +segmentationReview')
        .sort({ uploadDate: 1, _id: 1 })
        .lean(),
      resolveSegmentationSummaries(Segmentation, { projectId: project._id }),
      FinalMask.find({ projectId: project._id, status: { $in: ['approved', 'draft', 'stale', 'superseded'] } })
        .select('imageId status version annotationSnapshot')
        .sort({ version: -1 })
        .lean()
    ]);

    let images = rawImages;
    if (!access.allParts && rawImages.some((image) => !image.partId)) {
      const partMap = await resolveProjectImagePartIds(project, rawImages);
      const allowedParts = new Set(access.partIds);
      images = rawImages
        .map((image) => {
          const resolvedPartId = image.partId ? String(image.partId) : (partMap.get(normalizeId(image._id)) || null);
          return image.partId ? image : { ...image, partId: resolvedPartId };
        })
        .filter((image) => image.partId && allowedParts.has(String(image.partId)));
    }

    const permitted = new Set(images.map((image) => String(image._id)));
    const summaries = allSummaries.filter((item) => permitted.has(String(item.imageId)));
    const fmByImage = new Map();
    for (const fm of finalMasks) {
      const key = String(fm.imageId);
      if (!fmByImage.has(key)) fmByImage.set(key, []);
      fmByImage.get(key).push(fm);
    }

    const byImage = new Map();
    const userIdSet = new Set();
    for (const item of summaries) {
      const key = String(item.imageId);
      if (!byImage.has(key)) {
        byImage.set(key, {
          completed: [],
          incomplete: [],
          completedUserIds: new Set(),
          negativeCount: 0,
          lastUpdatedAt: null
        });
      }
      const entry = byImage.get(key);
      if (item.updatedAt && (!entry.lastUpdatedAt || new Date(item.updatedAt) > new Date(entry.lastUpdatedAt))) {
        entry.lastUpdatedAt = item.updatedAt;
      }
      const userIdKey = String(item.userId);
      const state = resolveAnnotationState(item);
      if (state === ANNOTATION_STATES.ANNOTATED || state === ANNOTATION_STATES.NEGATIVE) {
        entry.completed.push({ _id: item._id, userId: item.userId, revision: item.revision, annotationState: state });
        if (!entry.completedUserIds.has(userIdKey)) {
          entry.completedUserIds.add(userIdKey);
          if (state === ANNOTATION_STATES.NEGATIVE) entry.negativeCount += 1;
        }
        userIdSet.add(userIdKey);
      } else {
        entry.incomplete.push({ userId: item.userId });
      }
    }

    const users = await User.find({ _id: { $in: Array.from(userIdSet) } }).select('_id username').lean();
    return {
      minSegmentationRaters,
      classes,
      users: users.map((u) => ({ userId: u._id, username: u.username })),
      images: images.map(({ segmentationReview, ...image }) => {
        const group = byImage.get(String(image._id));
        const annotations = group?.completed || [];
        const { raterIds, validRaterCount, incompleteRaterCount } = summarizeAnnotationRaterCounts(
          annotations,
          group?.incomplete || []
        );
        const { status, snapshot } = reviewFor(segmentationReview, annotations);
        const fmList = fmByImage.get(String(image._id)) || [];
        const activeFm = fmList.find((fm) =>
          fm.status === 'approved' &&
          status === 'approved' &&
          fm.annotationSnapshot === snapshot &&
          (!segmentationReview?.finalMaskVersion || fm.version === segmentationReview.finalMaskVersion)
        );
        const draftFm = fmList.find((fm) => fm.status === 'draft' && fm.annotationSnapshot === snapshot);
        return {
          ...image,
          path: `/api/images/${image._id}/file`,
          reviewStatus: status,
          snapshot,
          raterIds,
          validRaterCount,
          negativeRaterCount: group?.negativeCount || 0,
          incompleteRaterCount,
          hasCurrentFinalMask: Boolean(activeFm),
          finalMaskVersion: activeFm?.version || null,
          hasDraftFinalMask: Boolean(draftFm),
          hasHistoricalFinalMask: fmList.some((fm) => fm.status !== 'draft'),
          lastUpdatedAt: group?.lastUpdatedAt || null
        };
      })
    };
  });
}

async function getImageReviewDetail(user, imageId, options = {}) {
  requireReviewer(user);
  const initial = await reviewImage(user, imageId, options.onActivityImage);
  return withProjectWriteLock(initial.projectId, async () => {
    if (hasPendingRecovery(initial._id)) {
      await reconcileInterruptedApprovals({ imageId: initial._id, minAgeMs: 0, cleanupKeysFn: cleanupUploadedKeys });
    }
    const freshUser = await requireFreshUser(user);
    requireReviewer(freshUser);
    const image = await reviewImage(freshUser, initial._id, options.onActivityImage);
    const project = await projectAccess(freshUser, image.projectId);
    const classes = await catalogFor(project);
    const [rawAnnotations, fmDocs] = await Promise.all([
      Segmentation.find({ imageId: image._id })
        .select('userId width height revision updatedAt regions annotationState maskClassIds maskPixelCount metadataVersion')
        .lean(),
      FinalMask.find({ imageId: image._id, status: { $ne: 'staging' } })
        .sort({ version: -1 })
        .limit(30)
        .lean()
    ]);
    const resolvedAnnotations = await Promise.all(rawAnnotations.map((item) => resolveLegacyAnnotationDoc(item)));
    const users = await User.find({ _id: { $in: resolvedAnnotations.map((item) => item.userId) } }).select('username').lean();
    const names = new Map(users.map((u) => [String(u._id), u.username]));

    const completed = [];
    const incompleteAnnotations = [];
    for (const item of resolvedAnnotations) {
      const state = resolveAnnotationState(item);
      const username = names.get(String(item.userId)) || '(đã xóa)';
      if (state === ANNOTATION_STATES.ANNOTATED || state === ANNOTATION_STATES.NEGATIVE) {
        completed.push({ ...item, annotationState: state, username });
      } else {
        const regions = Array.isArray(item.regions) ? item.regions : [];
        incompleteAnnotations.push({
          userId: item.userId,
          username,
          revision: item.revision,
          updatedAt: item.updatedAt,
          annotationState: ANNOTATION_STATES.UNANNOTATED,
          regionCount: regions.length,
          roiCount: regions.filter((r) => r && (r.type === 'box' || r.type === 'ellipse')).length
        });
      }
    }

    completed.sort((a, b) => a.username.localeCompare(b.username));
    incompleteAnnotations.sort((a, b) => a.username.localeCompare(b.username));

    const review = reviewFor(image.segmentationReview, completed);
    const normalizedFmDocs = fmDocs.map((fm) => (
      fm.status === 'approved' && (review.status !== 'approved' || fm.annotationSnapshot !== review.snapshot)
        ? { ...fm, status: 'stale' }
        : fm
    ));

    const activeFinalMask = review.status === 'approved'
      ? normalizedFmDocs.find((fm) =>
          fm.status === 'approved' &&
          fm.annotationSnapshot === review.snapshot &&
          (!image.segmentationReview?.finalMaskId || String(fm._id) === String(image.segmentationReview.finalMaskId)) &&
          (!image.segmentationReview?.finalMaskVersion || fm.version === image.segmentationReview.finalMaskVersion)
        ) || null
      : null;

    const draftFinalMask = normalizedFmDocs.find((fm) => fm.status === 'draft' && fm.annotationSnapshot === review.snapshot) || null;

    const minSegmentationRaters = normalizeMinSegmentationRaters(project.minSegmentationRaters);
    const { validRaterCount, incompleteRaterCount } = summarizeAnnotationRaterCounts(completed, incompleteAnnotations);

    return {
      schemaVersion: 1,
      imageId: image._id,
      filename: image.filename,
      path: `/api/images/${image._id}/file`,
      projectId: project._id,
      projectName: project.name,
      minSegmentationRaters,
      validRaterCount,
      incompleteRaterCount,
      classes,
      review,
      finalMask: serializeFinalMaskSummary(activeFinalMask),
      draftFinalMask: serializeFinalMaskSummary(draftFinalMask),
      finalMaskHistory: normalizedFmDocs.map(serializeFinalMaskSummary),
      annotations: completed,
      incompleteAnnotations
    };
  });
}

async function applyChangesRequestedDecision({
  user,
  image,
  status,
  note,
  snapshot,
  version,
  raters,
  completed,
  reviewedAt,
  reviewGuard,
  onActivityImage
}) {
  const decision = {
    status,
    note: note.trim(),
    snapshot,
    raters,
    reviewerId: user.userId,
    reviewerName: user.username,
    reviewedAt,
    version: version + 1,
    finalMaskId: null,
    finalMaskVersion: null
  };
  const previousMaskId = image.segmentationReview?.finalMaskId;
  const changes = { segmentationReview: decision };
  if (previousMaskId) changes.pendingMaskInvalidation = previousMaskId;

  let saved;
  try {
    const commitUser = await requireFreshUser(user);
    await reviewImage(commitUser, image._id, onActivityImage);
    saved = await Image.updateOne(
      { _id: image._id, deletionPending: { $ne: true }, ...reviewGuard },
      { $set: changes },
      { runValidators: true }
    );
  } catch (err) {
    if (err.status === 403 || err.status === 401) throw err;
    markImageNeedsRecovery(image._id);
    const live = (await reviewImage(user, image._id, onActivityImage)).segmentationReview;
    if (
      live?.status !== status ||
      live.version !== decision.version ||
      live.snapshot !== snapshot ||
      String(live.reviewerId) !== String(decision.reviewerId) ||
      live.note !== decision.note ||
      new Date(live.reviewedAt).getTime() !== reviewedAt.getTime()
    ) {
      throw err;
    }
  }
  if (saved && !saved.matchedCount) {
    fail(409, 'Quyết định đã thay đổi. Hãy tải lại trước khi duyệt.');
  }
  if (previousMaskId) {
    try {
      await finishMaskInvalidation(image._id, previousMaskId);
    } catch (err) {
      markImageNeedsRecovery(image._id);
      console.error(`Chờ đối soát Final Mask cho ảnh ${image._id}:`, err.message);
    }
  }
  return { ...reviewFor(decision, completed), finalMask: null };
}

async function submitReviewDecision(user, imageId, body, options = {}) {
  requireReviewer(user);
  const {
    status,
    note = '',
    snapshot,
    version,
    raterIds,
    sourceType: rawSourceType,
    regions,
    baseEraseStrokes,
    basedOnFinalMaskVersion = null,
    useBaseRasterFromVersion = null,
    useBaseRasterFromConsensus = false,
    width: reqWidth,
    height: reqHeight
  } = body || {};

  if (
    !['approved', 'changes_requested'].includes(status) || typeof note !== 'string' ||
    note.length > 1000 || (status === 'changes_requested' && !note.trim()) ||
    typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot) ||
    !Number.isSafeInteger(version) || version < 0 || !Array.isArray(raterIds) ||
    !raterIds.length || !raterIds.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) ||
    new Set(raterIds).size !== raterIds.length
  ) {
    fail(400, 'Thông tin duyệt không hợp lệ. Yêu cầu sửa cần có ghi chú.');
  }

  if (rawSourceType !== undefined && !FINAL_MASK_SOURCE_TYPES.has(rawSourceType)) {
    fail(400, 'Nguồn tạo Final Mask không hợp lệ.');
  }

  const initial = await reviewImage(user, imageId, options.onActivityImage);
  return withProjectWriteLock(initial.projectId, async () => {
    if (hasPendingRecovery(initial._id)) {
      await reconcileInterruptedApprovals({ imageId: initial._id, minAgeMs: 0, cleanupKeysFn: cleanupUploadedKeys });
    }
    const freshUser = await requireFreshUser(user);
    requireReviewer(freshUser);
    const image = await reviewImage(freshUser, initial._id, options.onActivityImage);
    const project = await projectAccess(freshUser, image.projectId);
    const classes = await catalogFor(project);
    const { completed, selected } = await loadSelectedCompletedAnnotations(image._id, raterIds);
    const current = reviewFor(image.segmentationReview, completed);
    if (current.snapshot !== snapshot || current.version !== version) {
      fail(409, 'Bản gán nhãn hoặc quyết định đã thay đổi. Hãy tải lại trước khi duyệt.');
    }

    const raters = selected.map((item) => ({ userId: item.userId, revision: item.revision }));
    const reviewedAt = new Date();
    const reviewGuard = version === 0
      ? { $or: [{ segmentationReview: { $exists: false } }, { segmentationReview: null }] }
      : { 'segmentationReview.version': version };

    if (status === 'changes_requested') {
      return applyChangesRequestedDecision({
        user: freshUser,
        image,
        status,
        note,
        snapshot,
        version,
        raters,
        completed,
        reviewedAt,
        reviewGuard,
        onActivityImage: options.onActivityImage
      });
    }

    assertMinSegmentationRatersForApproval(completed, project);

    const isEdited = Array.isArray(regions) ||
      (useBaseRasterFromVersion !== null && useBaseRasterFromVersion !== undefined) ||
      Boolean(useBaseRasterFromConsensus);
    const sourceType = rawSourceType || (
      isEdited
        ? (selected.length === 1 ? 'edited_single_rater' : 'edited_consensus')
        : (selected.length === 1 ? 'single_rater' : 'consensus')
    );

    const { width: targetW, height: targetH } = sanitizeRaterDimensions(
      selected,
      reqWidth ? Number(reqWidth) : null,
      reqHeight ? Number(reqHeight) : null
    );

    const { validated, basePngBuffer, rendered } = await renderFinalMaskCandidate({
      isEdited,
      imageId: image._id,
      classes,
      width: targetW,
      height: targetH,
      regions: regions || [],
      baseEraseStrokes: baseEraseStrokes || [],
      useBaseRasterFromVersion,
      useBaseRasterFromConsensus,
      consensusAnnotations: selected,
      missingBaseMessage: 'Không tìm thấy Final Mask nền.'
    });

    const prevActiveDocs = await FinalMask.find({
      imageId: image._id,
      status: { $in: ['approved', 'draft'] }
    }).select('_id status').lean();
    const prevApprovedIds = prevActiveDocs.filter((d) => d.status === 'approved').map((d) => d._id);
    const prevDraftIds = prevActiveDocs.filter((d) => d.status === 'draft').map((d) => d._id);
    const prevIds = prevActiveDocs.map((d) => d._id);

    const seqImage = await Image.findOneAndUpdate(
      { _id: image._id, deletionPending: { $ne: true } },
      { $inc: { finalMaskVersionSeq: 1 } },
      { returnDocument: 'after' }
    ).lean();
    if (!seqImage) fail(404, 'Ảnh không tồn tại hoặc đang được xóa.');
    const nextFinalMaskVersion = seqImage.finalMaskVersionSeq;

    const uploadedKeys = [];
    const keys = buildFinalMaskArtifactKeys({
      projectId: project._id,
      imageId: image._id,
      version: nextFinalMaskVersion,
      hasEditableState: isEdited,
      hasBaseRaster: Boolean(basePngBuffer)
    });
    let stagingDoc = null;
    const previousDecision = image.segmentationReview || null;

    try {
      await uploadFinalMaskArtifacts({
        keys,
        maskBuffer: rendered.pngBuffer,
        editableState: keys.editableStateKey && validated
          ? {
              schemaVersion: 1,
              width: targetW,
              height: targetH,
              regions: validated.regions,
              baseEraseStrokes: validated.baseEraseStrokes
            }
          : null,
        basePngBuffer,
        uploadedKeys
      });

      stagingDoc = (await FinalMask.create({
        imageId: image._id,
        projectId: project._id,
        reviewerId: freshUser.userId,
        reviewerName: freshUser.username,
        status: 'staging',
        sourceType,
        sourceRaterIds: selected.map((item) => item.userId),
        sourceAnnotationRevisions: selected.map((item) => ({
          userId: item.userId,
          username: item.username,
          revision: item.revision,
          annotationState: item.annotationState
        })),
        annotationSnapshot: snapshot,
        reviewVersion: version + 1,
        basedOnFinalMaskVersion: basedOnFinalMaskVersion ? Number(basedOnFinalMaskVersion) : null,
        classCatalog: classes,
        classCatalogHash: hashClassCatalog(classes),
        width: targetW,
        height: targetH,
        version: nextFinalMaskVersion,
        isEmpty: rendered.isEmpty,
        nonZeroPixelCount: rendered.nonZeroPixelCount,
        presentClassIds: rendered.presentClassIds,
        maskBucket: FINAL_MASK_BUCKET,
        maskStorageKey: keys.maskStorageKey,
        maskSha256: rendered.sha256,
        maskSizeBytes: rendered.sizeBytes,
        editableStateKey: keys.editableStateKey,
        baseMaskKey: keys.baseMaskKey,
        commitMeta: {
          previousApprovedId: prevApprovedIds[0] || null,
          previousDraftIds: prevDraftIds,
          previousReview: previousDecision
        },
        note: note.trim(),
        approvedAt: reviewedAt
      })).toObject();

      const latestSummaries = await resolveSegmentationSummaries(Segmentation, { imageId: image._id });
      const latestCompleted = filterCompletedAnnotations(latestSummaries);
      const latestReview = reviewFor(image.segmentationReview, latestCompleted);
      if (latestReview.snapshot !== snapshot || latestReview.version !== version) {
        fail(409, 'Bản gán nhãn hoặc quyết định đã thay đổi trong lúc xử lý. Hãy tải lại trước khi duyệt.');
      }

      // Re-verify latest DB permissions after async rendering/MinIO upload before committing approval.
      const commitUser = await requireFreshUser(freshUser);
      await reviewImage(commitUser, image._id, options.onActivityImage);

      const decision = {
        status: 'approved',
        note: note.trim(),
        snapshot,
        raters,
        reviewerId: commitUser.userId,
        reviewerName: commitUser.username,
        reviewedAt,
        version: version + 1,
        finalMaskId: stagingDoc._id,
        finalMaskVersion: nextFinalMaskVersion,
        sourceType
      };

      const committedImage = await Image.findOneAndUpdate(
        { _id: image._id, deletionPending: { $ne: true }, ...reviewGuard },
        { $set: { segmentationReview: decision } },
        { returnDocument: 'after', runValidators: true }
      ).select('+segmentationReview').lean();

      if (!committedImage) {
        fail(409, 'Quyết định duyệt đã được cập nhật bởi thao tác khác. Hãy tải lại trước khi duyệt.');
      }

      if (prevIds.length > 0) {
        await FinalMask.updateMany(
          { _id: { $in: prevIds }, status: { $in: ['approved', 'draft'] } },
          { $set: { status: 'superseded' } }
        );
      }

      const approvedDoc = await FinalMask.findOneAndUpdate(
        { _id: stagingDoc._id, status: 'staging' },
        {
          $set: { status: 'approved', approvedAt: reviewedAt },
          $unset: { commitMeta: 1 }
        },
        { returnDocument: 'after' }
      ).lean();
      if (!approvedDoc) {
        throw new Error('Không thể kích hoạt Final Mask đã tạo.');
      }

      return {
        ...reviewFor(decision, latestCompleted),
        finalMask: serializeFinalMaskSummary(approvedDoc)
      };
    } catch (err) {
      const recovery = await recoverApprovalFailure({
        imageId: image._id,
        stagingDoc,
        nextFinalMaskVersion,
        uploadedKeys,
        cleanupKeysFn: cleanupUploadedKeys
      });
      if (recovery.recoveredCommit) {
        const postSummaries = await resolveSegmentationSummaries(Segmentation, { imageId: image._id });
        const postCompleted = filterCompletedAnnotations(postSummaries);
        const liveImg = await reviewImage(freshUser, image._id, options.onActivityImage);
        return {
          ...reviewFor(liveImg.segmentationReview, postCompleted),
          finalMask: serializeFinalMaskSummary(recovery.recoveredCommit)
        };
      }
      throw err;
    }
  });
}

module.exports = {
  getProjectReviewQueue,
  getImageReviewDetail,
  submitReviewDecision,
  assertMinSegmentationRatersForApproval
};
