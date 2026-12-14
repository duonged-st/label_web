const Segmentation = require('../../models/Segmentation');
const FinalMask = require('../../models/FinalMask');
const User = require('../../models/User');
const { validateFinalMaskRegions } = require('../../utils/segmentationValidation');
const { resolveAnnotationState, filterCompletedAnnotations } = require('../../utils/segmentationState');
const { resolveLegacyAnnotationDoc } = require('../../utils/legacySegmentationCache');
const {
  renderConsensusFinalMaskOffThread,
  renderEditedFinalMaskOffThread
} = require('../../workers/maskWorkerPool');
const { fail } = require('./access');
const { getBufferFromFinalMaskBucket } = require('./storage');

function sanitizeRaterDimensions(selectedAnnotations, requestedWidth = null, requestedHeight = null) {
  if (!selectedAnnotations.length) {
    fail(400, 'Cần chọn ít nhất một người gán hợp lệ.');
  }
  const refWidth = requestedWidth || selectedAnnotations[0].width;
  const refHeight = requestedHeight || selectedAnnotations[0].height;
  if (!Number.isInteger(refWidth) || !Number.isInteger(refHeight) || refWidth < 1 || refHeight < 1) {
    fail(400, 'Kích thước ảnh của bản gán không hợp lệ.');
  }
  for (const ann of selectedAnnotations) {
    if (ann.width !== refWidth || ann.height !== refHeight) {
      fail(400, 'Các bản gán được chọn có kích thước không khớp nhau.');
    }
  }
  return { width: refWidth, height: refHeight };
}

async function loadSelectedCompletedAnnotations(imageId, raterIds) {
  const rawDocs = await Segmentation.find({ imageId }).lean();
  const resolvedDocs = await Promise.all(rawDocs.map((doc) => resolveLegacyAnnotationDoc(doc)));
  const completed = filterCompletedAnnotations(resolvedDocs);
  const byUserId = new Map(completed.map((doc) => [String(doc.userId), doc]));

  if (!raterIds.every((id) => byUserId.has(id))) {
    fail(400, 'Người gán đã chọn không thuộc tập bản gán hợp lệ của ảnh này.');
  }

  const userDocs = await User.find({ _id: { $in: raterIds } }).select('_id username').lean();
  const usernames = new Map(userDocs.map((u) => [String(u._id), u.username]));
  const selected = raterIds.map((id) => {
    const doc = byUserId.get(id);
    return {
      ...doc,
      username: usernames.get(id) || '(đã xóa)',
      annotationState: resolveAnnotationState(doc)
    };
  });

  return { completed, selected };
}

async function resolveBaseRasterBuffer({
  imageId,
  useBaseRasterFromVersion = null,
  useBaseRasterFromConsensus = false,
  consensusAnnotations = [],
  width,
  height,
  missingBaseMessage = 'Không tìm thấy Final Mask nền.'
}) {
  if (useBaseRasterFromVersion !== null && useBaseRasterFromVersion !== undefined) {
    const baseFm = await FinalMask.findOne({
      imageId,
      version: Number(useBaseRasterFromVersion),
      status: { $ne: 'staging' }
    }).lean();
    if (!baseFm) fail(404, missingBaseMessage);
    return getBufferFromFinalMaskBucket(baseFm.maskBucket, baseFm.baseMaskKey || baseFm.maskStorageKey);
  }
  if (useBaseRasterFromConsensus) {
    const baseConsensus = await renderConsensusFinalMaskOffThread(consensusAnnotations, width, height);
    return baseConsensus.pngBuffer;
  }
  return null;
}

async function renderFinalMaskCandidate({
  isEdited,
  imageId,
  classes,
  width,
  height,
  regions = [],
  baseEraseStrokes = [],
  useBaseRasterFromVersion = null,
  useBaseRasterFromConsensus = false,
  consensusAnnotations = [],
  missingBaseMessage = 'Không tìm thấy Final Mask nền.'
}) {
  if (!isEdited) {
    const rendered = await renderConsensusFinalMaskOffThread(consensusAnnotations, width, height);
    return { validated: null, basePngBuffer: null, rendered };
  }

  const validated = validateFinalMaskRegions(regions, width, height, classes, baseEraseStrokes);
  const basePngBuffer = await resolveBaseRasterBuffer({
    imageId,
    useBaseRasterFromVersion,
    useBaseRasterFromConsensus,
    consensusAnnotations,
    width,
    height,
    missingBaseMessage
  });
  const rendered = await renderEditedFinalMaskOffThread({
    regions: validated.regions,
    basePngBuffer,
    baseEraseStrokes: validated.baseEraseStrokes,
    width,
    height
  });
  return { validated, basePngBuffer, rendered };
}

module.exports = {
  sanitizeRaterDimensions,
  loadSelectedCompletedAnnotations,
  resolveBaseRasterBuffer,
  renderFinalMaskCandidate
};
