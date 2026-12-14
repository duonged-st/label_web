const ANNOTATION_STATES = Object.freeze({
  UNANNOTATED: 'unannotated',
  ANNOTATED: 'annotated',
  NEGATIVE: 'negative'
});

const SEGMENTATION_METADATA_VERSION = 2;

const isMaskRegion = (region) => Boolean(region && (region.type === 'polygon' || region.type === 'brush'));

const hasMaskRegions = (regions) => Array.isArray(regions) && regions.some(isMaskRegion);

function withoutEmptyMasks(regions, emptyRegionIds) {
  if (!emptyRegionIds?.length) return regions;
  const empty = new Set(emptyRegionIds);
  return regions.filter(region => !isMaskRegion(region) || !empty.has(region.id));
}

const extractStaticMaskClassIds = (regions) => {
  if (!Array.isArray(regions)) return [];
  const ids = new Set();
  for (const region of regions) {
    if (isMaskRegion(region) && Number.isInteger(region.classId) && region.classId > 0) {
      ids.add(region.classId);
    }
  }
  return Array.from(ids).sort((a, b) => a - b);
};

const regionMayProduceZeroPixels = (region) => {
  if (!isMaskRegion(region)) return false;
  if (region.type === 'polygon') return true;
  if (Array.isArray(region.strokes) && region.strokes.some((stroke) => stroke?.mode === 'erase')) {
    return true;
  }
  const baseShape = region.baseShape;
  if (!baseShape) return true;
  if (baseShape.type === 'rle') {
    return !Array.isArray(baseShape.runs) || baseShape.runs.length === 0;
  }
  const box = baseShape.box;
  return !box || box.width < 2 || box.height < 2;
};

const resolveAnnotationState = (doc) => {
  if (!doc) return ANNOTATION_STATES.UNANNOTATED;

  if (doc.metadataVersion === SEGMENTATION_METADATA_VERSION) {
    if (doc.annotationState === ANNOTATION_STATES.NEGATIVE) {
      return Number(doc.maskPixelCount) > 0
        ? ANNOTATION_STATES.ANNOTATED
        : ANNOTATION_STATES.NEGATIVE;
    }
    if (doc.annotationState === ANNOTATION_STATES.ANNOTATED) {
      return Number(doc.maskPixelCount) > 0
        ? ANNOTATION_STATES.ANNOTATED
        : ANNOTATION_STATES.UNANNOTATED;
    }
    return ANNOTATION_STATES.UNANNOTATED;
  }

  if (doc.annotationState === ANNOTATION_STATES.NEGATIVE) {
    return hasMaskRegions(doc.regions)
      ? ANNOTATION_STATES.ANNOTATED
      : ANNOTATION_STATES.NEGATIVE;
  }

  if (doc.annotationState === ANNOTATION_STATES.UNANNOTATED) {
    return ANNOTATION_STATES.UNANNOTATED;
  }

  if (typeof doc.maskPixelCount === 'number') {
    return doc.maskPixelCount > 0 ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.UNANNOTATED;
  }

  return hasMaskRegions(doc.regions) ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.UNANNOTATED;
};

const isCompletedAnnotation = (doc) => {
  const state = resolveAnnotationState(doc);
  return state === ANNOTATION_STATES.ANNOTATED || state === ANNOTATION_STATES.NEGATIVE;
};

const filterCompletedAnnotations = (docs) => (Array.isArray(docs) ? docs.filter(isCompletedAnnotation) : []);

const escapeRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = {
  withoutEmptyMasks,
  ANNOTATION_STATES,
  SEGMENTATION_METADATA_VERSION,
  isMaskRegion,
  hasMaskRegions,
  extractStaticMaskClassIds,
  regionMayProduceZeroPixels,
  resolveAnnotationState,
  isCompletedAnnotation,
  filterCompletedAnnotations,
  escapeRegex
};
