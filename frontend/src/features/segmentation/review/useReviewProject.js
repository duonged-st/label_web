import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import useConflictFilter from './useConflictFilter';
import { requestJson as api, useSelectableList } from '../../../utils/api';
import { getDraftUserId } from '../utils/segmentationDraft';
import { findNextPendingImage, shouldAutoSelectReviewImage } from '../utils/segmentationGuards';
import { parseReviewImage, ReviewProjectSchema } from '../utils/segmentationSchemas';
import { hasTaskType } from '../../../utils/projectTaskTypes';
import { ALL_CLASSES_ID } from '../utils/consensus';
import {
  countReviewStatuses,
  getValidRaterCount,
  matchesReviewStatusFilter,
  normalizeMinRaters,
  resolveReviewDisplayStatus
} from '../utils/reviewStatus';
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
  const requestedProjectId = params.get('project') || '';
  const requested = useRef(params.get('image'));
  const [allProjects, rawSelectedProjectId, setSelectedProjectId] = useSelectableList('/projects', setError, requestedProjectId);
  const reviewProjects = useMemo(
    () => allProjects.filter((project) => hasTaskType(project, 'segmentation') || project._id === requestedProjectId),
    [allProjects, requestedProjectId]
  );
  const selectedProjectId = reviewProjects.some((project) => project._id === rawSelectedProjectId)
    ? rawSelectedProjectId
    : (reviewProjects[0]?._id || '');
  const [visibleImageIds, setVisibleImageIds] = useState([]);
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
        minSegmentationRaters: normalizeMinRaters(parsed.data.minSegmentationRaters),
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
  const minSegmentationRaters = readyData?.minSegmentationRaters ?? 1;
  const defaultClassId = ALL_CLASSES_ID;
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
  const scanAllRequested = conflictOnly || reviewFilter === 'conflict';
  const conflictScanner = useConflictFilter({
    projectId: selectedProjectId,
    reload,
    images,
    selectedImageId,
    visibleImageIds,
    threshold,
    scanAllRequested,
    loadImage: loadConflictCandidate
  });
  const { conflictByImageId, reportImageConflict, scan, scanning, candidates: conflictCandidates } = conflictScanner;

  const displayStatusById = useMemo(() => {
    const map = new Map();
    for (const image of images) {
      const hasConflict = Boolean(conflictByImageId.get(image._id));
      map.set(image._id, resolveReviewDisplayStatus(image, minSegmentationRaters, hasConflict));
    }
    return map;
  }, [images, minSegmentationRaters, conflictByImageId]);

  const statusCounts = useMemo(
    () => countReviewStatuses(images, minSegmentationRaters, conflictByImageId),
    [images, minSegmentationRaters, conflictByImageId]
  );

  const filteredImages = useMemo(() => images.filter((image) => {
    if (!image.filename.toLowerCase().includes(search.toLowerCase())) return false;
    if (filterMinTwoRaters && getValidRaterCount(image) < 2) return false;
    const ds = displayStatusById.get(image._id);
    if (conflictOnly && ds?.key !== 'conflict') return false;
    return matchesReviewStatusFilter(ds, reviewFilter);
  }), [images, search, filterMinTwoRaters, conflictOnly, reviewFilter, displayStatusById]);
  const currentIndex = filteredImages.findIndex((image) => image._id === selectedImageId);

  useEffect(() => {
    if (!shouldAutoSelectReviewImage({ loadingList, scanning, savingReview, isEditing, currentIndex })) {
      return undefined;
    }
    if (!readyData) return;
    const next = filteredImages.find((image) => image._id === requested.current) ||
      filteredImages.find((image) => {
        const ds = displayStatusById.get(image._id);
        return ds && (ds.key === 'pending' || ds.key === 'conflict') && ds.canApproveCount;
      }) ||
      filteredImages.find((image) => image.reviewStatus === 'pending') ||
      filteredImages[0];
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || useReviewStore.getState().editSession) return;
      requested.current = null;
      setSelectedImageId(next?._id || '');
    });
    return () => { cancelled = true; };
  }, [currentIndex, filteredImages, displayStatusById, loadingList, scanning, savingReview, isEditing, setSelectedImageId, readyData]);

  const nextPending = !scanning && findNextPendingImage(filteredImages, selectedImageId, currentIndex, displayStatusById);

  return {
    jobTitle: scope?.title,
    projects: reviewProjects,
    selectedProjectId,
    setSelectedProjectId,
    minSegmentationRaters,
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
    reportImageConflict,
    setVisibleImageIds,
    displayStatusById,
    statusCounts,
    filteredImages,
    currentImage,
    currentIndex,
    nextPending
  };
}
