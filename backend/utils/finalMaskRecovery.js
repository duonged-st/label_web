const Image = require('../models/Image');
const FinalMask = require('../models/FinalMask');
const { minioClient, FINAL_MASK_BUCKET } = require('../config/minio');
const { withProjectWriteLock, isProjectWriteLocked } = require('./projectWriteLock');

const pendingRecoveryImageIds = new Set();

const isMissingStorageError = (err) =>
  Boolean(err && (err.code === 'NotFound' || err.code === 'NoSuchKey' || err.statusCode === 404));

async function removeStorageObjectSafe(bucket, key) {
  if (!key) return;
  try {
    await minioClient.removeObject(bucket || FINAL_MASK_BUCKET, key);
  } catch (err) {
    if (!isMissingStorageError(err)) {
      console.warn(`Không thể dọn object MinIO ${key}:`, err.message);
    }
  }
}

async function cleanupFinalMaskKeys(bucket, keys) {
  await Promise.allSettled((keys || []).filter(Boolean).map((k) => removeStorageObjectSafe(bucket, k)));
}

function markImageNeedsRecovery(imageId) {
  if (imageId) pendingRecoveryImageIds.add(String(imageId));
}

function clearImageNeedsRecovery(imageId) {
  if (imageId) pendingRecoveryImageIds.delete(String(imageId));
}

function hasPendingRecovery(imageId) {
  return Boolean(imageId && pendingRecoveryImageIds.has(String(imageId)));
}

function getPendingRecoveryImageIds() {
  return Array.from(pendingRecoveryImageIds);
}

// Reconnect can happen while requests are running. Never scan unrelated staging records here.
async function recoverPendingImages() {
  const failures = [];
  for (const imageId of getPendingRecoveryImageIds()) {
    try {
      const image = await Image.findOne({ _id: imageId }).select('projectId').lean();
      if (!image) {
        clearImageNeedsRecovery(imageId);
        continue;
      }
      await withProjectWriteLock(image.projectId, async () => {
        if (hasPendingRecovery(imageId)) await reconcileInterruptedApprovals({ imageId });
      });
    } catch (err) {
      failures.push(err);
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Một số ảnh vẫn chờ đối soát Final Mask.');
}

// The Image decision is the commit point. Retiring the old mask is safe to repeat
// after a lost acknowledgement, even if a newer version has since been approved.
async function finishMaskInvalidation(imageId, maskId) {
  await FinalMask.updateMany(
    { _id: maskId, imageId, status: 'approved' },
    { $set: { status: 'stale' } }
  );
  await Image.updateOne(
    { _id: imageId, pendingMaskInvalidation: maskId },
    { $unset: { pendingMaskInvalidation: 1 } }
  );
}

function stagingKeys(doc) {
  if (!doc) return [];
  return [doc.maskStorageKey, doc.editableStateKey, doc.baseMaskKey].filter(Boolean);
}

/**
 * Reconciles a single FinalMask staging/in-flight record deterministically by inspecting live DB state
 * rather than relying on local boolean flags. Safe & idempotent across retries and process restarts.
 */
async function reconcileStagingRecord(docRef, { cleanupKeysFn = cleanupFinalMaskKeys } = {}) {
  if (!docRef?._id) return { action: 'noop' };

  const liveStg = await FinalMask.findOne({ _id: docRef._id }).lean();
  if (!liveStg) return { action: 'noop' };

  if (liveStg.status === 'draft') {
    // The final staging -> draft write committed but its acknowledgement was lost.
    return { action: 'finalized', finalMask: liveStg };
  }
  if (!['staging', 'approved'].includes(liveStg.status)) return { action: 'noop' };

  const liveImage = await Image.findOne({ _id: liveStg.imageId }).select('+segmentationReview').lean();

  if (liveStg.status === 'approved') {
    const meta = liveStg.commitMeta || {};
    const oldIds = [meta.previousApprovedId, ...(meta.previousDraftIds || [])]
      .filter((id) => id && String(id) !== String(liveStg._id));
    if (oldIds.length > 0) {
      await FinalMask.updateMany(
        { _id: { $in: oldIds }, status: { $in: ['approved', 'draft'] } },
        { $set: { status: 'superseded' } }
      );
    }
    if (liveStg.commitMeta !== undefined) {
      await FinalMask.updateMany({ _id: liveStg._id }, { $unset: { commitMeta: 1 } });
    }
    return { action: 'finalized', finalMask: liveStg };
  }

  const liveRev = liveImage?.segmentationReview || null;
  const isDraft = liveStg.commitMeta?.operation === 'draft';
  const anotherCommitWon = Boolean(
    liveRev &&
    (
      liveRev.version > liveStg.reviewVersion ||
      (
        !isDraft &&
        liveRev.version === liveStg.reviewVersion &&
        String(liveRev.finalMaskId) !== String(liveStg._id)
      )
    )
  );

  if (!anotherCommitWon) {
    const meta = liveStg.commitMeta || {};
    const previousApprovedId = meta.previousApprovedId || null;
    const previousDraftIds = Array.isArray(meta.previousDraftIds) ? meta.previousDraftIds.filter(Boolean) : [];
    const previousReview = meta.previousReview !== undefined ? meta.previousReview : null;

    // Step 1: Idempotently restore previous approved FinalMask if no other approved doc exists.
    if (!isDraft && previousApprovedId) {
      const conflictApproved = await FinalMask.findOne({
        imageId: liveStg.imageId,
        status: 'approved',
        _id: { $ne: previousApprovedId }
      }).select('_id').lean();
      if (!conflictApproved) {
        await FinalMask.updateMany(
          { _id: previousApprovedId, status: 'superseded' },
          { $set: { status: 'approved' } }
        );
      }
    }

    // Step 2: Idempotently restore previous drafts.
    if (previousDraftIds.length > 0) {
      const otherDraft = await FinalMask.findOne({
        imageId: liveStg.imageId, status: 'draft'
      }).select('version').lean();
      if (!otherDraft || otherDraft.version < liveStg.version) {
        await FinalMask.updateMany(
          { _id: { $in: previousDraftIds }, status: 'superseded' },
          { $set: { status: 'draft' } }
        );
      }
    }

    // Step 3: Guarded rollback of Image.segmentationReview ONLY if it still points to this failed staging record.
    if (
      !isDraft &&
      liveRev &&
      liveRev.version === liveStg.reviewVersion &&
      liveRev.finalMaskId &&
      String(liveRev.finalMaskId) === String(liveStg._id)
    ) {
      await Image.updateOne(
        {
          _id: liveStg.imageId,
          'segmentationReview.version': liveStg.reviewVersion,
          'segmentationReview.finalMaskId': liveStg._id
        },
        previousReview
          ? { $set: { segmentationReview: previousReview } }
          : { $unset: { segmentationReview: 1 } }
      );
    }
  }

  // Step 4: Delete staging doc LAST so partial DB rollback failures remain resumable.
  const deleted = await FinalMask.deleteOne({ _id: liveStg._id, status: 'staging' });

  // Step 5: Delete uploaded MinIO objects ONLY after DB confirmed staging doc is deleted.
  if (deleted?.deletedCount === 1 && cleanupKeysFn) {
    await cleanupKeysFn(liveStg.maskBucket || FINAL_MASK_BUCKET, stagingKeys(liveStg));
  }

  return { action: 'rolled_back', imageId: liveStg.imageId };
}

/**
 * Full scan only at startup, before serving requests. At runtime, callers hold
 * the project write lock and pass a single imageId.
 */
async function reconcileInterruptedApprovals({ imageId = null, minAgeMs = 0, cleanupKeysFn = cleanupFinalMaskKeys } = {}) {
  const filter = {
    $or: [
      { status: 'staging' },
      { status: 'approved', commitMeta: { $exists: true } }
    ]
  };
  if (imageId) filter.imageId = imageId;

  const invalidationFilter = { pendingMaskInvalidation: { $exists: true } };
  if (imageId) invalidationFilter._id = imageId;
  const [docs, invalidations] = await Promise.all([
    FinalMask.find(filter).sort({ updatedAt: 1 }).lean(),
    Image.find(invalidationFilter).select('_id projectId pendingMaskInvalidation').lean()
  ]);
  const now = Date.now();
  const results = [];

  const failures = [];
  const affected = new Set();
  for (const doc of invalidations) {
    if (!doc.pendingMaskInvalidation || (!imageId && isProjectWriteLocked(doc.projectId))) continue;
    affected.add(String(doc._id));
    try {
      await finishMaskInvalidation(doc._id, doc.pendingMaskInvalidation);
      results.push({ action: 'invalidated', imageId: doc._id });
    } catch (err) {
      markImageNeedsRecovery(doc._id);
      failures.push(err);
    }
  }
  for (const doc of docs) {
    if (!imageId && isProjectWriteLocked(doc.projectId)) continue;
    if (minAgeMs > 0 && doc.updatedAt) {
      const age = now - new Date(doc.updatedAt).getTime();
      if (Number.isFinite(age) && age < minAgeMs) continue;
    }
    affected.add(String(doc.imageId));
    try {
      results.push(await reconcileStagingRecord(doc, { cleanupKeysFn }));
    } catch (err) {
      markImageNeedsRecovery(doc.imageId);
      failures.push(err);
    }
  }

  if (failures.length) throw new AggregateError(failures, 'Không thể hoàn tất đối soát Final Mask.');
  if (imageId) clearImageNeedsRecovery(imageId);
  else affected.forEach(clearImageNeedsRecovery);
  return results;
}

/**
 * Handles any error thrown during the approval critical section by inspecting live DB state.
 * Never deletes MinIO files when DB state is committed or indeterminate.
 */
async function recoverApprovalFailure({
  imageId,
  stagingDoc,
  nextFinalMaskVersion,
  uploadedKeys,
  cleanupKeysFn = cleanupFinalMaskKeys
}) {
  try {
    let targetDoc = stagingDoc?._id ? stagingDoc : null;
    if (!targetDoc && nextFinalMaskVersion) {
      targetDoc = await FinalMask.findOne({ imageId, version: nextFinalMaskVersion }).lean();
    }

    if (targetDoc) {
      const outcome = await reconcileStagingRecord(targetDoc, { cleanupKeysFn });
      clearImageNeedsRecovery(imageId);
      if (outcome.action === 'finalized') {
        return { recoveredCommit: outcome.finalMask };
      }
      // reconcileStagingRecord owns cleanup after a confirmed deletion. A newer
      // review may already have retained this version as history.
      return { recoveredCommit: null };
    }

    // Confirmed no FinalMask doc was created in MongoDB -> safe to clean uploaded MinIO objects.
    clearImageNeedsRecovery(imageId);
    if (cleanupKeysFn && Array.isArray(uploadedKeys) && uploadedKeys.length > 0) {
      await cleanupKeysFn(FINAL_MASK_BUCKET, uploadedKeys);
    }
    return { recoveredCommit: null };
  } catch (recoveryErr) {
    console.error(`Lỗi khi rollback/đối soát Final Mask cho ảnh ${imageId}:`, recoveryErr);
    markImageNeedsRecovery(imageId);
    // Do NOT delete MinIO objects when DB recovery failed (commit state is uncertain).
    return { recoveredCommit: null, recoveryError: recoveryErr };
  }
}

module.exports = {
  recoverPendingImages,
  finishMaskInvalidation,
  cleanupFinalMaskKeys,
  markImageNeedsRecovery,
  clearImageNeedsRecovery,
  hasPendingRecovery,
  getPendingRecoveryImageIds,
  reconcileStagingRecord,
  reconcileInterruptedApprovals,
  recoverApprovalFailure
};
