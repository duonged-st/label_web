import { SegmentationProjectImagesSchema, SegmentationProjectMetadataSchema } from './segmentationSchemas.js';

export const PROJECT_LOAD_STATUS = Object.freeze({
  IDLE: 'idle',
  LOADING: 'loading',
  SUCCESS: 'success',
  ERROR: 'error'
});

export function parseSegmentationProject(data, metadata) {
  const list = SegmentationProjectImagesSchema.safeParse(data);
  const project = SegmentationProjectMetadataSchema.safeParse(metadata);
  if (!list.success || !project.success) {
    throw new Error('Dữ liệu dự án Segmentation không đầy đủ hoặc sai định dạng.');
  }
  const { images } = list.data;
  const { annotations, classes } = project.data;

  return {
    images,
    summary: Object.fromEntries(annotations.map((item) => [String(item.imageId), item])),
    classes,
    activeClassId: classes.find((item) => item.active)?.id ?? null,
    selectedImageId: images[0]?._id || ''
  };
}

export function resolveSegmentationProjectState({
  active,
  selectedProjectId,
  loadedProjectId,
  loadStatus,
  loadProjectId
}) {
  if (!selectedProjectId) {
    return {
      status: PROJECT_LOAD_STATUS.IDLE,
      isProjectReady: false,
      listLoading: false,
      hasError: false
    };
  }
  const matchesSelected = loadProjectId === selectedProjectId;
  if (matchesSelected && loadStatus === PROJECT_LOAD_STATUS.SUCCESS && loadedProjectId === selectedProjectId) {
    return {
      status: PROJECT_LOAD_STATUS.SUCCESS,
      isProjectReady: true,
      listLoading: false,
      hasError: false
    };
  }
  if (matchesSelected && loadStatus === PROJECT_LOAD_STATUS.ERROR) {
    return {
      status: PROJECT_LOAD_STATUS.ERROR,
      isProjectReady: false,
      listLoading: false,
      hasError: true
    };
  }
  if (!active) {
    return {
      status: PROJECT_LOAD_STATUS.IDLE,
      isProjectReady: false,
      listLoading: false,
      hasError: false
    };
  }
  return {
    status: PROJECT_LOAD_STATUS.LOADING,
    isProjectReady: false,
    listLoading: true,
    hasError: false
  };
}

export function isSegmentationImageReadyForProject({
  active,
  selectedProjectId,
  loadedProjectId,
  listLoading,
  selectedImageId,
  currentImage
}) {
  if (!active || !selectedProjectId || listLoading) return false;
  if (loadedProjectId !== selectedProjectId) return false;
  if (!selectedImageId || !currentImage) return false;
  const imgProjectId = currentImage?.projectId?._id || currentImage?.projectId;
  if (imgProjectId && String(imgProjectId) !== String(selectedProjectId)) return false;
  return true;
}

export function shouldAutoSelectReviewImage({
  loadingList,
  scanning,
  savingReview,
  isEditing,
  currentIndex
}) {
  if (loadingList || scanning || savingReview || isEditing) return false;
  return currentIndex < 0;
}

export function findNextPendingImage(filteredImages, selectedImageId, currentIndex, displayStatusById = null) {
  if (!Array.isArray(filteredImages) || filteredImages.length === 0) return undefined;
  const ordered = currentIndex >= 0
    ? [...filteredImages.slice(currentIndex + 1), ...filteredImages.slice(0, currentIndex)]
    : filteredImages;
  return ordered.find((image) => {
    if (image._id === selectedImageId) return false;
    if (displayStatusById) {
      const ds = displayStatusById.get(image._id);
      return Boolean(ds && (ds.key === 'pending' || ds.key === 'conflict') && ds.canApproveCount);
    }
    return image.reviewStatus === 'pending';
  });
}
