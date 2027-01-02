const { createHash } = require('node:crypto');
const Project = require('../../models/Project');
const Segmentation = require('../../models/Segmentation');
const FinalMask = require('../../models/FinalMask');
const { withProjectWriteLock } = require('../../utils/projectWriteLock');
const { reviewFor } = require('../../utils/segmentationReview');
const { filterCompletedAnnotations } = require('../../utils/segmentationState');
const { resolveSegmentationSummaries } = require('../../utils/legacySegmentationCache');
const { hasPendingRecovery, reconcileInterruptedApprovals } = require('../../utils/finalMaskRecovery');
const { fail, requireFreshUser, requireReviewer, reviewImage } = require('./access');
const { getBufferFromFinalMaskBucket, cleanupUploadedKeys } = require('./storage');

function safeBaseFilename(filename) {
  const stem = String(filename || 'image').replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '_');
  return stem || 'image';
}

function buildExportHeaders(contentType, filename, finalMask) {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'private, no-store',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'X-Final-Mask-Version': String(finalMask.version),
    'X-Final-Mask-Snapshot': finalMask.annotationSnapshot,
    'X-Final-Mask-Sha256': finalMask.maskSha256,
    'Access-Control-Expose-Headers': 'Content-Disposition, X-Final-Mask-Version, X-Final-Mask-Snapshot, X-Final-Mask-Sha256'
  };
}

async function resolveApprovedFinalMaskForExport(user, imageId, requestedVersionRaw, options = {}) {
  const initial = await reviewImage(user, imageId, options.onActivityImage);
  return withProjectWriteLock(initial.projectId, async () => {
    if (hasPendingRecovery(initial._id)) {
      await reconcileInterruptedApprovals({ imageId: initial._id, minAgeMs: 0, cleanupKeysFn: cleanupUploadedKeys });
    }

    const freshUser = await requireFreshUser(user);
    requireReviewer(freshUser);
    const image = await reviewImage(freshUser, initial._id, options.onActivityImage);
    const project = await Project.findById(image.projectId).select('_id name labels segmentationClasses +splitPending').lean();
    if (!project) fail(404, 'Không tìm thấy dataset.');

    const summaries = await resolveSegmentationSummaries(Segmentation, { imageId: image._id });
    const completed = filterCompletedAnnotations(summaries);
    const current = reviewFor(image.segmentationReview, completed);

    if (current.status !== 'approved') {
      fail(
        409,
        'Ảnh chưa được duyệt hoặc annotation nguồn đã thay đổi sau lần duyệt gần nhất. Không thể xuất bản đã duyệt.',
        { code: 'NOT_CURRENTLY_APPROVED' }
      );
    }

    const activeVersion = image.segmentationReview?.finalMaskVersion;
    const activeFinalMaskId = image.segmentationReview?.finalMaskId;
    if (!activeVersion && !activeFinalMaskId) {
      fail(
        409,
        'Ảnh được duyệt trước khi hệ thống lưu Final Mask độc lập. Vui lòng duyệt lại (hoặc chỉnh sửa và duyệt) để tạo Final Mask chính thức.',
        { code: 'LEGACY_APPROVAL_NO_FINAL_MASK' }
      );
    }

    let requestedVersion = null;
    if (requestedVersionRaw !== undefined && requestedVersionRaw !== '') {
      requestedVersion = Number(requestedVersionRaw);
      if (!Number.isInteger(requestedVersion) || requestedVersion < 1) {
        fail(400, 'Tham số version không hợp lệ.');
      }
    }

    let finalMask = activeFinalMaskId
      ? await FinalMask.findOne({ _id: activeFinalMaskId, imageId: image._id }).lean()
      : await FinalMask.findOne({ imageId: image._id, version: activeVersion }).lean();

    if (finalMask && finalMask.status === 'staging') {
      const prevId = finalMask.commitMeta?.previousApprovedId;
      if (prevId && (!requestedVersion || requestedVersion !== finalMask.version)) {
        const prevApproved = await FinalMask.findOne({
          _id: prevId,
          imageId: image._id,
          status: 'approved',
          annotationSnapshot: current.snapshot
        }).lean();
        if (prevApproved) {
          finalMask = prevApproved;
        }
      }
    }

    if (!finalMask || finalMask.status !== 'approved' || finalMask.annotationSnapshot !== current.snapshot) {
      if (finalMask && finalMask.status === 'staging') {
        fail(409, 'Thao tác duyệt mới đang được cập nhật. Vui lòng thử xuất lại sau giây lát.', {
          code: 'FINAL_MASK_IN_TRANSITION'
        });
      }
      fail(409, 'Không tìm thấy Final Mask khớp với phiên bản duyệt hiện hành. Hãy tải lại và duyệt lại.', {
        code: 'FINAL_MASK_MISMATCH'
      });
    }

    if (requestedVersion !== null && requestedVersion !== finalMask.version) {
      fail(
        409,
        `Phiên bản Final Mask v${requestedVersion} đã bị thay thế bởi phiên bản v${finalMask.version}. Hãy tải lại dữ liệu trước khi xuất đồng bộ PNG và JSON.`,
        {
          code: 'VERSION_SUPERSEDED',
          requestedVersion,
          currentVersion: finalMask.version
        }
      );
    }

    return { image, project, finalMask, current };
  });
}

async function exportApprovedFinalMaskPng(user, imageId, requestedVersionRaw, options = {}) {
  requireReviewer(user);
  const { image, finalMask } = await resolveApprovedFinalMaskForExport(user, imageId, requestedVersionRaw, options);
  const pngBuffer = await getBufferFromFinalMaskBucket(finalMask.maskBucket, finalMask.maskStorageKey);
  const actualSha256 = createHash('sha256').update(pngBuffer).digest('hex');
  if (actualSha256 !== finalMask.maskSha256) {
    fail(500, 'Tệp Final Mask trên bộ lưu trữ không khớp mã kiểm tra SHA-256.');
  }

  const baseName = safeBaseFilename(image.filename);
  const filename = `${baseName}_approved_v${finalMask.version}_ids_16bit.png`;
  return {
    pngBuffer,
    headers: buildExportHeaders('image/png', filename, finalMask),
    image,
    finalMask
  };
}

async function exportApprovedFinalMaskJson(user, imageId, requestedVersionRaw, options = {}) {
  requireReviewer(user);
  const { image, project, finalMask, current } = await resolveApprovedFinalMaskForExport(user, imageId, requestedVersionRaw, options);
  const baseName = safeBaseFilename(image.filename);
  const payload = {
    schemaVersion: 2,
    exportType: 'approved',
    isApproved: true,
    exportedAt: new Date().toISOString(),
    image: {
      imageId: String(image._id),
      filename: image.filename,
      width: finalMask.width,
      height: finalMask.height
    },
    dataset: {
      projectId: String(project._id),
      projectName: project.name
    },
    classCatalog: finalMask.classCatalog || [],
    classCatalogHash: finalMask.classCatalogHash,
    reviewer: {
      reviewerId: String(finalMask.reviewerId),
      reviewerName: finalMask.reviewerName
    },
    finalMask: {
      finalMaskId: String(finalMask._id),
      version: finalMask.version,
      reviewVersion: current.version,
      status: finalMask.status,
      approvedAt: finalMask.approvedAt,
      sourceType: finalMask.sourceType,
      basedOnFinalMaskVersion: finalMask.basedOnFinalMaskVersion ?? null,
      isEmpty: Boolean(finalMask.isEmpty),
      nonZeroPixelCount: finalMask.nonZeroPixelCount || 0,
      presentClassIds: finalMask.presentClassIds || [],
      note: finalMask.note || '',
      maskFile: {
        filename: `${baseName}_approved_v${finalMask.version}_ids_16bit.png`,
        format: 'PNG',
        bitDepth: 16,
        colorType: 'grayscale',
        channels: 1,
        background: 0,
        pixelValue: 'classId',
        width: finalMask.width,
        height: finalMask.height,
        sha256: finalMask.maskSha256,
        sizeBytes: finalMask.maskSizeBytes
      }
    },
    annotationSnapshot: finalMask.annotationSnapshot,
    sourceRaterIds: (finalMask.sourceRaterIds || []).map(String),
    sourceAnnotationRevisions: (finalMask.sourceAnnotationRevisions || []).map((item) => ({
      userId: String(item.userId),
      username: item.username || '',
      revision: item.revision,
      annotationState: item.annotationState || 'annotated'
    }))
  };

  const filename = `${baseName}_approved_v${finalMask.version}_metadata.json`;
  return {
    payload,
    jsonText: JSON.stringify(payload, null, 2),
    headers: buildExportHeaders('application/json; charset=utf-8', filename, finalMask),
    image,
    project,
    finalMask
  };
}

module.exports = {
  safeBaseFilename,
  resolveApprovedFinalMaskForExport,
  exportApprovedFinalMaskPng,
  exportApprovedFinalMaskJson
};
