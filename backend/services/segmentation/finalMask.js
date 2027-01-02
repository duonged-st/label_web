const { createHash } = require('node:crypto');
const Image = require('../../models/Image');
const FinalMask = require('../../models/FinalMask');
const { FINAL_MASK_BUCKET } = require('../../config/minio');
const { withProjectWriteLock } = require('../../utils/projectWriteLock');
const { withoutEmptyMasks } = require('../../utils/segmentationState');
const { reviewFor } = require('../../utils/segmentationReview');
const { decodePngToRegionsOffThread } = require('../../workers/maskWorkerPool');
const {
  hasPendingRecovery,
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
  getBufferFromFinalMaskBucket,
  cleanupUploadedKeys,
  buildFinalMaskArtifactKeys,
  uploadFinalMaskArtifacts
} = require('./storage');
const {
  loadSelectedCompletedAnnotations,
  renderFinalMaskCandidate
} = require('./consensus');

const FINAL_MASK_SOURCE_TYPES = new Set([
  'consensus',
  'single_rater',
  'edited_consensus',
  'edited_single_rater',
  'edited_final'
]);

function serializeFinalMaskSummary(fm) {
  if (!fm) return null;
  return {
    finalMaskId: fm._id,
    imageId: fm.imageId,
    projectId: fm.projectId,
    reviewerId: fm.reviewerId,
    reviewerName: fm.reviewerName,
    status: fm.status,
    sourceType: fm.sourceType,
    sourceRaterIds: (fm.sourceRaterIds || []).map(String),
    sourceAnnotationRevisions: (fm.sourceAnnotationRevisions || []).map((item) => ({
      userId: String(item.userId),
      username: item.username || '',
      revision: item.revision,
      annotationState: item.annotationState || 'annotated'
    })),
    annotationSnapshot: fm.annotationSnapshot,
    reviewVersion: fm.reviewVersion,
    basedOnFinalMaskVersion: fm.basedOnFinalMaskVersion ?? null,
    classCatalog: fm.classCatalog || [],
    classCatalogHash: fm.classCatalogHash,
    width: fm.width,
    height: fm.height,
    version: fm.version,
    isEmpty: Boolean(fm.isEmpty),
    nonZeroPixelCount: fm.nonZeroPixelCount || 0,
    presentClassIds: fm.presentClassIds || [],
    maskSha256: fm.maskSha256,
    maskSizeBytes: fm.maskSizeBytes,
    hasEditableState: Boolean(fm.editableStateKey),
    hasBaseRaster: Boolean(fm.baseMaskKey),
    note: fm.note || '',
    approvedAt: fm.approvedAt || null,
    createdAt: fm.createdAt || null,
    updatedAt: fm.updatedAt || null
  };
}

async function getFinalMaskEditableState(user, imageId, query = {}, options = {}) {
  requireReviewer(user);
  const initial = await reviewImage(user, imageId, options.onActivityImage);
  if (hasPendingRecovery(initial._id)) {
    await withProjectWriteLock(initial.projectId, async () => {
      await reconcileInterruptedApprovals({ imageId: initial._id });
      const freshUser = await requireFreshUser(user);
      await reviewImage(freshUser, initial._id, options.onActivityImage);
    });
  }
  const mode = String(query.mode || 'latest').toLowerCase();
  const versionParam = query.version !== undefined ? Number(query.version) : null;
  if (query.version !== undefined && (!Number.isInteger(versionParam) || versionParam < 1)) {
    fail(400, 'Tham số version không hợp lệ.');
  }

  let fm = null;
  if (versionParam) {
    fm = await FinalMask.findOne({ imageId: initial._id, version: versionParam, status: { $ne: 'staging' } }).lean();
  } else if (mode === 'active') {
    fm = await FinalMask.findOne({ imageId: initial._id, status: 'approved' }).sort({ version: -1 }).lean();
  } else if (mode === 'draft') {
    fm = await FinalMask.findOne({ imageId: initial._id, status: 'draft' }).sort({ version: -1 }).lean();
  } else {
    fm = await FinalMask.findOne({ imageId: initial._id, status: { $in: ['draft', 'approved'] } })
      .sort({ status: -1, version: -1 })
      .lean();
    if (!fm) {
      fm = await FinalMask.findOne({ imageId: initial._id, status: { $ne: 'staging' } }).sort({ version: -1 }).lean();
    }
  }

  if (!fm) fail(404, 'Ảnh chưa có Final Mask đã lưu.');

  if (fm.editableStateKey) {
    const stateBuf = await getBufferFromFinalMaskBucket(fm.maskBucket, fm.editableStateKey);
    const parsed = JSON.parse(stateBuf.toString('utf8'));
    return {
      finalMask: serializeFinalMaskSummary(fm),
      regions: Array.isArray(parsed.regions) ? parsed.regions : [],
      baseEraseStrokes: Array.isArray(parsed.baseEraseStrokes) ? parsed.baseEraseStrokes : [],
      usesBaseRaster: Boolean(fm.baseMaskKey),
      baseMaskVersion: fm.baseMaskKey ? fm.version : null,
      baseMaskKind: fm.baseMaskKey ? 'base' : null
    };
  }

  if (fm.isEmpty) {
    return {
      finalMask: serializeFinalMaskSummary(fm),
      regions: [],
      baseEraseStrokes: [],
      usesBaseRaster: false,
      baseMaskVersion: null,
      baseMaskKind: null
    };
  }

  const pngBuf = await getBufferFromFinalMaskBucket(fm.maskBucket, fm.maskStorageKey);
  const decoded = await decodePngToRegionsOffThread(pngBuf, 60000);
  if (!decoded.exceededRunLimit) {
    return {
      finalMask: serializeFinalMaskSummary(fm),
      regions: decoded.regions || [],
      baseEraseStrokes: [],
      usesBaseRaster: false,
      baseMaskVersion: null,
      baseMaskKind: null
    };
  }

  return {
    finalMask: serializeFinalMaskSummary(fm),
    regions: [],
    baseEraseStrokes: [],
    usesBaseRaster: true,
    baseMaskVersion: fm.version,
    baseMaskKind: 'mask'
  };
}

async function getFinalMaskRawPng(user, imageId, query = {}, options = {}) {
  requireReviewer(user);
  const image = await reviewImage(user, imageId, options.onActivityImage);
  const versionParam = query.version !== undefined ? Number(query.version) : null;
  if (query.version !== undefined && (!Number.isInteger(versionParam) || versionParam < 1)) {
    fail(400, 'Tham số version không hợp lệ.');
  }
  const kindParam = query.kind !== undefined ? String(query.kind).toLowerCase() : 'mask';
  if (!['mask', 'base'].includes(kindParam)) {
    fail(400, 'Tham số kind không hợp lệ.');
  }

  const filter = versionParam
    ? { imageId: image._id, version: versionParam, status: { $ne: 'staging' } }
    : { imageId: image._id, status: { $in: ['approved', 'draft', 'stale', 'superseded'] } };
  const fm = await FinalMask.findOne(filter).sort({ version: -1 }).lean();
  if (!fm) fail(404, 'Không tìm thấy Final Mask.');

  const useBaseKey = kindParam === 'base' && Boolean(fm.baseMaskKey);
  const storageKey = useBaseKey ? fm.baseMaskKey : fm.maskStorageKey;
  const pngBuffer = await getBufferFromFinalMaskBucket(fm.maskBucket, storageKey);
  const sha256 = useBaseKey
    ? createHash('sha256').update(pngBuffer).digest('hex')
    : fm.maskSha256;

  return {
    pngBuffer,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'private, no-store',
      'X-Final-Mask-Version': String(fm.version),
      'X-Final-Mask-Kind': useBaseKey ? 'base' : 'mask',
      'X-Final-Mask-Width': String(fm.width),
      'X-Final-Mask-Height': String(fm.height),
      'X-Final-Mask-Sha256': sha256
    }
  };
}

async function saveFinalMaskDraft(user, imageId, body, options = {}) {
  requireReviewer(user);
  const {
    snapshot,
    reviewVersion,
    sourceType = 'edited_consensus',
    raterIds = [],
    basedOnFinalMaskVersion = null,
    useBaseRasterFromVersion = null,
    useBaseRasterFromConsensus = false,
    width,
    height,
    regions = [],
    baseEraseStrokes = []
  } = body || {};

  if (
    typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot) ||
    !Number.isSafeInteger(reviewVersion) || reviewVersion < 0 ||
    !['edited_consensus', 'edited_single_rater', 'edited_final'].includes(sourceType) ||
    !Array.isArray(raterIds) || !raterIds.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id))
  ) {
    fail(400, 'Thông tin lưu chỉnh sửa Final Mask không hợp lệ.');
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
    const { completed, selected } = await loadSelectedCompletedAnnotations(
      image._id,
      raterIds.length > 0 ? raterIds : []
    );
    if (!completed.length) fail(409, 'Ảnh chưa có bản gán hoàn thành nào.');
    const current = reviewFor(image.segmentationReview, completed);
    if (current.snapshot !== snapshot || current.version !== reviewVersion) {
      fail(409, 'Bản gán nhãn hoặc quyết định duyệt đã thay đổi. Hãy tải lại trước khi lưu chỉnh sửa.');
    }

    const targetW = Number(width || selected[0]?.width || completed[0].width);
    const targetH = Number(height || selected[0]?.height || completed[0].height);
    const revRaters = selected.length > 0 ? selected : completed;

    const { validated, basePngBuffer, rendered } = await renderFinalMaskCandidate({
      isEdited: true,
      imageId: image._id,
      classes,
      width: targetW,
      height: targetH,
      regions,
      baseEraseStrokes,
      useBaseRasterFromVersion,
      useBaseRasterFromConsensus,
      consensusAnnotations: revRaters,
      missingBaseMessage: 'Không tìm thấy Final Mask nền để tiếp tục chỉnh sửa.'
    });

    const seqImage = await Image.findOneAndUpdate(
      { _id: image._id, deletionPending: { $ne: true } },
      { $inc: { finalMaskVersionSeq: 1 } },
      { returnDocument: 'after' }
    ).lean();
    if (!seqImage) fail(404, 'Ảnh không tồn tại hoặc đang được xóa.');
    const nextVersion = seqImage.finalMaskVersionSeq;

    const uploadedKeys = [];
    const keys = buildFinalMaskArtifactKeys({
      projectId: project._id,
      imageId: image._id,
      version: nextVersion,
      hasEditableState: true,
      hasBaseRaster: Boolean(basePngBuffer)
    });
    let stagingDoc = null;

    try {
      await uploadFinalMaskArtifacts({
        keys,
        maskBuffer: rendered.pngBuffer,
        editableState: {
          schemaVersion: 1,
          width: targetW,
          height: targetH,
          regions: withoutEmptyMasks(validated.regions, rendered.emptyRegionIds),
          baseEraseStrokes: validated.baseEraseStrokes
        },
        basePngBuffer,
        uploadedKeys
      });

      // Re-verify latest DB permissions after async rendering/MinIO upload before writing draft.
      const commitUser = await requireFreshUser(freshUser);
      await reviewImage(commitUser, image._id, options.onActivityImage);

      const prevDraftDocs = await FinalMask.find({ imageId: image._id, status: 'draft' }).select('_id').lean();
      const prevDraftIds = prevDraftDocs.map((d) => d._id);

      stagingDoc = (await FinalMask.create({
        imageId: image._id,
        projectId: project._id,
        reviewerId: commitUser.userId,
        reviewerName: commitUser.username,
        status: 'staging',
        commitMeta: { operation: 'draft', previousDraftIds: prevDraftIds },
        sourceType,
        sourceRaterIds: revRaters.map((item) => item.userId),
        sourceAnnotationRevisions: revRaters.map((item) => ({
          userId: item.userId,
          username: item.username,
          revision: item.revision,
          annotationState: item.annotationState
        })),
        annotationSnapshot: current.snapshot,
        reviewVersion: current.version,
        basedOnFinalMaskVersion: basedOnFinalMaskVersion ? Number(basedOnFinalMaskVersion) : null,
        classCatalog: classes,
        classCatalogHash: hashClassCatalog(classes),
        width: targetW,
        height: targetH,
        version: nextVersion,
        isEmpty: rendered.isEmpty,
        nonZeroPixelCount: rendered.nonZeroPixelCount,
        presentClassIds: rendered.presentClassIds,
        maskBucket: FINAL_MASK_BUCKET,
        maskStorageKey: keys.maskStorageKey,
        maskSha256: rendered.sha256,
        maskSizeBytes: rendered.sizeBytes,
        editableStateKey: keys.editableStateKey,
        baseMaskKey: keys.baseMaskKey
      })).toObject();

      if (prevDraftIds.length > 0) {
        await FinalMask.updateMany(
          { _id: { $in: prevDraftIds }, status: 'draft' },
          { $set: { status: 'superseded' } }
        );
      }
      const draft = await FinalMask.findOneAndUpdate(
        { _id: stagingDoc._id, status: 'staging' },
        { $set: { status: 'draft' }, $unset: { commitMeta: 1 } },
        { returnDocument: 'after' }
      ).lean();
      if (!draft) throw new Error('Không thể kích hoạt bản nháp Final Mask.');
      return { draftFinalMask: serializeFinalMaskSummary(draft) };
    } catch (err) {
      const recovery = await recoverApprovalFailure({
        imageId: image._id,
        stagingDoc,
        nextFinalMaskVersion: nextVersion,
        uploadedKeys,
        cleanupKeysFn: cleanupUploadedKeys
      });
      if (recovery.recoveredCommit?.status === 'draft') {
        return { draftFinalMask: serializeFinalMaskSummary(recovery.recoveredCommit) };
      }
      throw err;
    }
  });
}

module.exports = {
  FINAL_MASK_SOURCE_TYPES,
  serializeFinalMaskSummary,
  getFinalMaskEditableState,
  getFinalMaskRawPng,
  saveFinalMaskDraft
};
