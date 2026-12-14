import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import useConflictFilter from './useConflictFilter';
import { requestJson as api, useSelectableList } from '../../../utils/api';
import { getDraftUserId } from '../utils/segmentationDraft';
import { findNextPendingImage, shouldAutoSelectReviewImage } from '../utils/segmentationGuards';
import { parseReviewImage, ReviewProjectSchema } from '../utils/segmentationSchemas';
import { useReviewStore } from './useReviewStore';
import { useJobScope } from '../../../utils/useJobScope';

const fitsImage = (ann, size) => ann.width === size.width && ann.height === size.height;

async function loadConflictCandidate(image, signal) {
  const data = parseReviewImage(await api(`/segmentation/review/images/${image._id}`, { signal }), image._id);
  const size = data.annotations[0];
  if (!size || !data.annotations.every((ann) => fitsImage(ann, size))) {
    throw new Error('Các bản gán có kích thước khác nhau.');
  }
  return { annotations: data.annotations, width: size.width, height: size.height, classCount: data.classes.length };
}

export function useReviewProject() {
  const queryClient = useQueryClient();
  const selectedImageId = useReviewStore((s) => s.selectedImageId);
  const setSelectedImageId = useReviewStore((s) => s.setSelectedImageId);
  const savingReview = useReviewStore((s) => s.savingReview);
  const isEditing = useReviewStore((s) => Boolean(s.editSession));
  const reload = useReviewStore((s) => s.reload);
  const threshold = useReviewStore((s) => s.threshold);
  const setError = useReviewStore((s) => s.setError);
  const filterMinTwoRaters = useReviewStore((s) => s.filterMinTwoRaters);
  const reviewFilter = useReviewStore((s) => s.reviewFilter);
  const conflictOnly = useReviewStore((s) => s.conflictOnly);
  const search = useReviewStore((s) => s.search);

  const [params] = useSearchParams();
  const requested = useRef(params.get('image'));
  const [projects, selectedProjectId, setSelectedProjectId] = useSelectableList('/projects', setError, params.get('project') || '');
  const [activeClassByProject, setActiveClassByProject] = useState({ projectId: '', classId: undefined });

  const userId = getDraftUserId(typeof localStorage !== 'undefined' ? localStorage : null);
  const queryKey = useMemo(
    () => ['seg-review-project', userId, selectedProjectId || '', reload],
    [userId, selectedProjectId, reload]
  );

  const { data, isFetching, isError, isSuccess, error } = useQuery({
    queryKey,
    enabled: Boolean(selectedProjectId),
    queryFn: async ({ signal }) => {
      const raw = await api(`/segmentation/review/projects/${selectedProjectId}`, { signal });
      const parsed = ReviewProjectSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error('Dữ liệu duyệt Segmentation không đúng định dạng.');
      }
      return {
        projectId: selectedProjectId,
        images: parsed.data.images,
        classes: parsed.data.classes
      };
    }
  });

  useEffect(() => {
    if (!selectedProjectId) return;
    if (isError) {
      setError(error?.message || 'Không tải được dữ liệu duyệt.');
    } else if (isSuccess) {
      setError('');
    }
  }, [selectedProjectId, isError, isSuccess, error, setError]);

  const loadingList = Boolean(selectedProjectId && isFetching);
  const readyData = !isFetching && !isError && data?.projectId === selectedProjectId ? data : null;
  const scope = useJobScope(selectedProjectId);
  const images = useMemo(() => {
    if (!readyData) return [];
    return scope ? scope.filter(readyData.images) : readyData.images;
  }, [readyData, scope]);
  const classes = useMemo(() => readyData?.classes || [], [readyData]);
  const defaultClassId = classes[0]?.id ?? null;
  const activeClassId =
    activeClassByProject.projectId === selectedProjectId && activeClassByProject.classId !== undefined
      ? activeClassByProject.classId
      : defaultClassId;

  const setActiveClassId = useCallback((nextOrUpdater) => {
    setActiveClassByProject((prev) => {
      const cur = prev.projectId === selectedProjectId && prev.classId !== undefined ? prev.classId : defaultClassId;
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(cur) : nextOrUpdater;
      return { projectId: selectedProjectId || '', classId: next };
    });
  }, [selectedProjectId, defaultClassId]);

  const setImages = useCallback((updater) => {
    queryClient.setQueryData(queryKey, (old) => {
      if (!old) return old;
      const nextImages = typeof updater === 'function' ? updater(old.images) : updater;
      return { ...old, images: nextImages };
    });
  }, [queryClient, queryKey]);

  const setClasses = useCallback((updater) => {
    queryClient.setQueryData(queryKey, (old) => {
      if (!old) return old;
      const nextClasses = typeof updater === 'function' ? updater(old.classes) : updater;
      return { ...old, classes: nextClasses };
    });
  }, [queryClient, queryKey]);

  const currentImage = images.find((img) => img._id === selectedImageId);
  const matchingImages = useMemo(() => images.filter((image) =>
    image.filename.toLowerCase().includes(search.toLowerCase()) &&
    (!filterMinTwoRaters || image.raterIds.length >= 2) &&
    (reviewFilter === 'all' || image.reviewStatus === reviewFilter)
  ), [images, search, filterMinTwoRaters, reviewFilter]);

  const conflictCandidates = useMemo(
    () => matchingImages.filter((image) => image.raterIds.length >= 2),
    [matchingImages]
  );
  const scan = useConflictFilter(conflictOnly, conflictCandidates, threshold, loadConflictCandidate);
  const scanning = conflictOnly && conflictCandidates.length > (scan?.checked || 0);
  const filteredImages = useMemo(
    () => (conflictOnly ? matchingImages.filter((image) => scan?.matches.has(image._id)) : matchingImages),
    [conflictOnly, matchingImages, scan]
  );
  const currentIndex = filteredImages.findIndex((image) => image._id === selectedImageId);

  useEffect(() => {
    if (!shouldAutoSelectReviewImage({ loadingList, scanning, savingReview, isEditing, currentIndex })) {
      return undefined;
    }
    if (!readyData) return;
    const next = filteredImages.find(image => image._id === requested.current) ||
      filteredImages.find((image) => image.reviewStatus === 'pending') || filteredImages[0];
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || useReviewStore.getState().editSession) return;
      requested.current = null;
      setSelectedImageId(next?._id || '');
    });
    return () => { cancelled = true; };
  }, [currentIndex, filteredImages, loadingList, scanning, savingReview, isEditing, setSelectedImageId, readyData]);

  const nextPending = !scanning && findNextPendingImage(filteredImages, selectedImageId, currentIndex);

  return {
    jobTitle: scope?.title,
    projects,
    selectedProjectId,
    setSelectedProjectId,
    images,
    setImages,
    classes,
    setClasses,
    activeClassId,
    setActiveClassId,
    loadingList,
    conflictCandidates,
    scan,
    scanning,
    filteredImages,
    currentImage,
    currentIndex,
    nextPending
  };
}
