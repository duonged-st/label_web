const {
  ANNOTATION_STATES,
  SEGMENTATION_METADATA_VERSION,
  withoutEmptyMasks,
  extractStaticMaskClassIds,
  regionMayProduceZeroPixels
} = require('./segmentationState');
const { evaluateRegionsOffThread } = require('../workers/maskWorkerPool');

const MAX_CACHE_ENTRIES = 50000;
const legacyCache = new Map();

function getCached(cacheKey) {
  if (!legacyCache.has(cacheKey)) return null;
  const value = legacyCache.get(cacheKey);
  // Refresh LRU recency
  legacyCache.delete(cacheKey);
  legacyCache.set(cacheKey, value);
  return value;
}

function setCached(cacheKey, value) {
  if (legacyCache.has(cacheKey)) {
    legacyCache.delete(cacheKey);
  } else if (legacyCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = legacyCache.keys().next().value;
    if (oldestKey !== undefined) legacyCache.delete(oldestKey);
  }
  legacyCache.set(cacheKey, value);
}

function clearLegacySegmentationCache() {
  legacyCache.clear();
}

function buildSummaryProjectionPipeline(matchFilter) {
  return [
    { $match: matchFilter },
    {
      $project: {
        _id: 1,
        imageId: 1,
        projectId: 1,
        userId: 1,
        revision: 1,
        width: 1,
        height: 1,
        updatedAt: 1,
        annotationState: 1,
        maskClassIds: 1,
        maskPixelCount: 1,
        metadataVersion: 1,
        regionCount: { $size: { $ifNull: ['$regions', []] } },
        maskRegionCount: {
          $size: {
            $filter: {
              input: { $ifNull: ['$regions', []] },
              as: 'r',
              cond: { $in: ['$$r.type', ['polygon', 'brush']] }
            }
          }
        },
        roiCount: {
          $size: {
            $filter: {
              input: { $ifNull: ['$regions', []] },
              as: 'r',
              cond: { $in: ['$$r.type', ['box', 'ellipse']] }
            }
          }
        },
        staticMaskClassIds: {
          $cond: [
            { $eq: ['$metadataVersion', SEGMENTATION_METADATA_VERSION] },
            { $ifNull: ['$maskClassIds', []] },
            {
              $setUnion: [
                {
                  $map: {
                    input: {
                      $filter: {
                        input: { $ifNull: ['$regions', []] },
                        as: 'r',
                        cond: { $in: ['$$r.type', ['polygon', 'brush']] }
                      }
                    },
                    as: 'm',
                    in: '$$m.classId'
                  }
                },
                []
              ]
            }
          ]
        },
        hasEraseOrComplexLegacy: {
          $cond: [
            { $eq: ['$metadataVersion', SEGMENTATION_METADATA_VERSION] },
            false,
            {
              $gt: [
                {
                  $size: {
                    $filter: {
                      input: { $ifNull: ['$regions', []] },
                      as: 'r',
                      cond: {
                        $and: [
                          { $in: ['$$r.type', ['polygon', 'brush']] },
                          {
                            $or: [
                              { $eq: ['$$r.type', 'polygon'] },
                              { $eq: [{ $ifNull: ['$$r.baseShape', null] }, null] },
                              {
                                $and: [
                                  { $in: ['$$r.baseShape.type', ['box', 'ellipse']] },
                                  {
                                    $or: [
                                      { $lt: ['$$r.baseShape.box.width', 2] },
                                      { $lt: ['$$r.baseShape.box.height', 2] }
                                    ]
                                  }
                                ]
                              },
                              {
                                $gt: [
                                  {
                                    $size: {
                                      $filter: {
                                        input: { $ifNull: ['$$r.strokes', []] },
                                        as: 's',
                                        cond: { $eq: ['$$s.mode', 'erase'] }
                                      }
                                    }
                                  },
                                  0
                                ]
                              }
                            ]
                          }
                        ]
                      }
                    }
                  }
                },
                0
              ]
            }
          ]
        }
      }
    }
  ];
}

function needsCacheVerification(row) {
  if (row.metadataVersion === SEGMENTATION_METADATA_VERSION) return false;
  if (row.annotationState === ANNOTATION_STATES.NEGATIVE && row.maskRegionCount === 0) return false;
  if (row.annotationState === ANNOTATION_STATES.UNANNOTATED) return false;
  if (row.maskRegionCount === 0) return false;
  if (!row.hasEraseOrComplexLegacy && Array.isArray(row.staticMaskClassIds) && row.staticMaskClassIds.length <= 1) {
    return false;
  }
  return true;
}

function summarizeInlineDoc(doc) {
  const regions = Array.isArray(doc.regions) ? doc.regions : [];
  const maskRegions = regions.filter((r) => r && (r.type === 'polygon' || r.type === 'brush'));
  const roiCount = regions.filter((r) => r && (r.type === 'box' || r.type === 'ellipse')).length;
  const staticMaskClassIds = doc.metadataVersion === SEGMENTATION_METADATA_VERSION
    ? (Array.isArray(doc.maskClassIds) ? doc.maskClassIds : [])
    : extractStaticMaskClassIds(regions);
  const hasEraseOrComplexLegacy = doc.metadataVersion === SEGMENTATION_METADATA_VERSION
    ? false
    : maskRegions.some(regionMayProduceZeroPixels);

  return {
    _id: doc._id,
    imageId: doc.imageId,
    projectId: doc.projectId,
    userId: doc.userId,
    revision: doc.revision || 1,
    width: doc.width,
    height: doc.height,
    updatedAt: doc.updatedAt || null,
    annotationState: doc.annotationState,
    maskClassIds: doc.maskClassIds,
    maskPixelCount: doc.maskPixelCount,
    metadataVersion: doc.metadataVersion,
    regionCount: regions.length,
    maskRegionCount: maskRegions.length,
    roiCount,
    staticMaskClassIds,
    hasEraseOrComplexLegacy
  };
}

function finalizeRowFromMetadata(row, verifiedEntry = null) {
  if (row.metadataVersion === SEGMENTATION_METADATA_VERSION) {
    const pixelCount = Number(row.maskPixelCount) || 0;
    const state = row.annotationState === ANNOTATION_STATES.NEGATIVE
      ? (pixelCount > 0 ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.NEGATIVE)
      : (row.annotationState === ANNOTATION_STATES.ANNOTATED && pixelCount > 0
        ? ANNOTATION_STATES.ANNOTATED
        : ANNOTATION_STATES.UNANNOTATED);
    const classIds = state === ANNOTATION_STATES.ANNOTATED
      ? (Array.isArray(row.maskClassIds) ? [...row.maskClassIds].sort((a, b) => a - b) : [])
      : [];
    return {
      ...row,
      annotationState: state,
      maskClassIds: classIds,
      maskPixelCount: pixelCount
    };
  }

  if (row.annotationState === ANNOTATION_STATES.NEGATIVE && row.maskRegionCount === 0) {
    return {
      ...row,
      annotationState: ANNOTATION_STATES.NEGATIVE,
      maskClassIds: [],
      maskPixelCount: 0
    };
  }

  if (row.annotationState === ANNOTATION_STATES.UNANNOTATED || row.maskRegionCount === 0) {
    return {
      ...row,
      annotationState: ANNOTATION_STATES.UNANNOTATED,
      maskClassIds: [],
      maskPixelCount: 0
    };
  }

  if (verifiedEntry) {
    return {
      ...row,
      annotationState: verifiedEntry.annotationState,
      maskClassIds: [...verifiedEntry.maskClassIds],
      maskPixelCount: verifiedEntry.maskPixelCount
    };
  }

  const staticIds = Array.isArray(row.staticMaskClassIds)
    ? [...row.staticMaskClassIds].filter((id) => Number.isInteger(id) && id > 0).sort((a, b) => a - b)
    : [];
  return {
    ...row,
    annotationState: ANNOTATION_STATES.ANNOTATED,
    maskClassIds: staticIds,
    maskPixelCount: null
  };
}

async function verifiedMaskStats(doc) {
  const cacheKey = `${doc._id}:${doc.revision || 1}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;
  const stats = await evaluateRegionsOffThread(doc.regions || [], doc.width, doc.height);
  const entry = {
    annotationState: stats.maskPixelCount > 0 ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.UNANNOTATED,
    maskClassIds: stats.maskClassIds,
    maskPixelCount: stats.maskPixelCount,
    emptyRegionIds: stats.emptyRegionIds
  };
  setCached(cacheKey, entry);
  return entry;
}

function resolvedSummary(row, entry) {
  const result = finalizeRowFromMetadata(row, entry);
  const removed = entry?.emptyRegionIds?.length || 0;
  if (removed) {
    result.regionCount -= removed;
    result.maskRegionCount -= removed;
  }
  return result;
}

async function resolveSegmentationSummaries(SegmentationModel, matchFilter) {
  const rows = await SegmentationModel.aggregate(buildSummaryProjectionPipeline(matchFilter));
  if (!Array.isArray(rows) || rows.length === 0) return [];

  const pendingDocs = new Map();
  for (const row of rows) {
    if (!needsCacheVerification(row)) continue;
    const cacheKey = `${row._id}:${row.revision || 1}`;
    if (!getCached(cacheKey)) {
      pendingDocs.set(String(row._id), cacheKey);
    }
  }

  if (pendingDocs.size > 0) {
    const rawDocs = await SegmentationModel.find({
      _id: { $in: Array.from(pendingDocs.keys()) }
    })
      .select('_id revision width height regions')
      .lean();

    await Promise.all(rawDocs.map(verifiedMaskStats));
  }

  return rows.map((row) => {
    const cacheKey = `${row._id}:${row.revision || 1}`;
    return resolvedSummary(row, getCached(cacheKey));
  });
}

async function resolveLegacyAnnotationDoc(doc) {
  if (!doc) return null;
  const row = summarizeInlineDoc(doc);
  // Previously saved erasures may leave empty shapes even with valid aggregate metadata.
  // Never write or advance the review revision on a read.
  const hasErasures = doc.regions?.some(region => region.strokes?.some(s => s.mode === 'erase'));
  const entry = needsCacheVerification(row) || hasErasures ? await verifiedMaskStats(doc) : null;
  const finalized = resolvedSummary(row, entry);
  return {
    ...doc,
    ...finalized,
    regions: withoutEmptyMasks(doc.regions, entry?.emptyRegionIds),
    ...(entry?.emptyRegionIds.length && { needsRegionCleanup: true })
  };
}

module.exports = {
  buildSummaryProjectionPipeline,
  resolveSegmentationSummaries,
  resolveLegacyAnnotationDoc,
  clearLegacySegmentationCache
};
