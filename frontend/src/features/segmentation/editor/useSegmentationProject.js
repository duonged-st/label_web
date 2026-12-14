import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { requestJson as api } from '../../../utils/api';
import { getDraftUserId } from '../utils/segmentationDraft';
import { useJobScope } from '../../../utils/useJobScope';
import { parseSegmentationProject } from '../utils/segmentationGuards';

export function useSegmentationProject({ selectedProjectId, initialImage = '', active, setError, onProjectWillChange }) {
  const queryClient = useQueryClient();
  const [selectionState, setSelectionState] = useState({ projectId: '', imageId: initialImage, activeClassId: undefined });

  const onProjectWillChangeRef = useRef(onProjectWillChange);
  const lastActiveProjectRef = useRef('');
  useEffect(() => {
    onProjectWillChangeRef.current = onProjectWillChange;
  }, [onProjectWillChange]);

  const userId = getDraftUserId(typeof localStorage !== 'undefined' ? localStorage : null);
  const queryKey = useMemo(
    () => ['seg-project', userId, selectedProjectId || ''],
    [userId, selectedProjectId]
  );

  const query = useQuery({
    queryKey,
    enabled: Boolean(active && selectedProjectId),
    queryFn: async ({ signal }) => {
      const [data, metadata] = await Promise.all([
        api(`/images?projectId=${selectedProjectId}&limit=all&personal=true`, { signal }),
        api(`/segmentation/projects/${selectedProjectId}`, { signal })
      ]);
      return {
        projectId: selectedProjectId,
        ...parseSegmentationProject(data, metadata)
      };
    }
  });

  const { isError, isSuccess, isFetching, data: queryData, error: queryError, refetch } = query;

  useEffect(() => {
    if (!active) {
      void queryClient.cancelQueries({ queryKey, exact: true });
      return;
    }

    if (lastActiveProjectRef.current !== (selectedProjectId || '')) {
      lastActiveProjectRef.current = selectedProjectId || '';
      onProjectWillChangeRef.current?.();
      setError('');
    }
  }, [active, selectedProjectId, queryClient, queryKey, setError]);

  useEffect(() => {
    if (!active || !selectedProjectId) return;
    if (isError && !isFetching) {
      setError(queryError?.message || 'Không thể tải dữ liệu dataset Segmentation.');
    } else if (isSuccess || isFetching) {
      setError('');
    }
  }, [active, selectedProjectId, isError, isSuccess, isFetching, queryError, setError]);

  const readyData = queryData?.projectId === selectedProjectId && !isError ? queryData : null;
  const isProjectReady = Boolean(selectedProjectId && readyData && !isFetching);
  const listLoading = Boolean(active && selectedProjectId && (isFetching || (!readyData && !isError)));
  const projectLoadError = Boolean(active && selectedProjectId && isError && !isFetching);

  const scope = useJobScope(selectedProjectId);
  const images = useMemo(() => {
    if (!isProjectReady) return [];
    return scope ? scope.filter(readyData.images) : readyData.images;
  }, [isProjectReady, readyData, scope]);
  const summary = useMemo(() => (isProjectReady ? readyData.summary : {}), [isProjectReady, readyData]);
  const classes = useMemo(() => (readyData ? readyData.classes : []), [readyData]);

  const selectedImageId = !isProjectReady
    ? ''
    : (!selectionState.projectId || selectionState.projectId === selectedProjectId) && images.some((item) => item._id === selectionState.imageId)
      ? selectionState.imageId
      : images[0]?._id || '';

  const activeClassId = !readyData
    ? null
    : selectionState.projectId === selectedProjectId && selectionState.activeClassId !== undefined
      ? selectionState.activeClassId
      : readyData.activeClassId;

  const setSelectedImageId = useCallback((nextOrUpdater) => {
    setSelectionState((prev) => {
      const current = prev.projectId === selectedProjectId ? prev.imageId : selectedImageId;
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(current) : nextOrUpdater;
      return {
        projectId: selectedProjectId || '',
        imageId: next || '',
        activeClassId: prev.projectId === selectedProjectId ? prev.activeClassId : undefined
      };
    });
  }, [selectedProjectId, selectedImageId]);

  const setActiveClassId = useCallback((nextOrUpdater) => {
    setSelectionState((prev) => {
      const current = prev.projectId === selectedProjectId && prev.activeClassId !== undefined
        ? prev.activeClassId
        : (readyData?.activeClassId ?? null);
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(current) : nextOrUpdater;
      return {
        projectId: selectedProjectId || '',
        imageId: prev.projectId === selectedProjectId ? prev.imageId : selectedImageId,
        activeClassId: next
      };
    });
  }, [selectedProjectId, readyData, selectedImageId]);

  const setSummary = useCallback((updater) => {
    queryClient.setQueryData(queryKey, (old) => {
      if (!old) return old;
      const nextSummary = typeof updater === 'function' ? updater(old.summary) : updater;
      return { ...old, summary: nextSummary };
    });
  }, [queryClient, queryKey]);

  const setClasses = useCallback((updater) => {
    queryClient.setQueryData(queryKey, (old) => {
      if (!old) return old;
      const nextClasses = typeof updater === 'function' ? updater(old.classes) : updater;
      return { ...old, classes: nextClasses };
    });
  }, [queryClient, queryKey]);

  const resetListState = useCallback(() => {
    queryClient.removeQueries({ queryKey, exact: true });
    setSelectionState({ projectId: '', imageId: '', activeClassId: undefined });
  }, [queryClient, queryKey]);

  const retryProjectLoad = useCallback(() => {
    if (!active || !selectedProjectId || isFetching) return;
    setError('');
    void refetch();
  }, [active, selectedProjectId, isFetching, refetch, setError]);

  return {
    images,
    summary,
    setSummary,
    selectedImageId,
    setSelectedImageId,
    classes,
    setClasses,
    activeClassId,
    setActiveClassId,
    loadedProjectId: isProjectReady ? selectedProjectId : '',
    isProjectReady,
    listLoading,
    projectLoadStatus: projectLoadError ? 'error' : listLoading ? 'loading' : isProjectReady ? 'success' : 'idle',
    projectLoadError,
    retryProjectLoad,
    resetListState
  };
}
