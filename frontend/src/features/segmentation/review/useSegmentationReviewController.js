import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRegionLocks } from '../useRegionLocks';
import { ALL_CLASSES_ID } from '../utils/consensus';
import { clamp } from '../utils/segmentation';
import { useFinalMaskEditor } from './useFinalMaskEditor';
import { useReviewDecisionAndExport } from './useReviewDecisionAndExport';
import { useReviewImageSession } from './useReviewImageSession';
import { useReviewKeyboardShortcuts } from './useReviewKeyboardShortcuts';
import { useReviewProject } from './useReviewProject';
import { useReviewStore } from './useReviewStore';

export function useSegmentationReviewController() {
  const selectedImageId = useReviewStore((s) => s.selectedImageId);
  const setSelectedImageId = useReviewStore((s) => s.setSelectedImageId);
  const mode = useReviewStore((s) => s.mode);
  const setMode = useReviewStore((s) => s.setMode);
  const threshold = useReviewStore((s) => s.threshold);
  const setThreshold = useReviewStore((s) => s.setThreshold);
  const fillOpacity = useReviewStore((s) => s.fillOpacity);
  const setFillOpacity = useReviewStore((s) => s.setFillOpacity);
  const showHatching = useReviewStore((s) => s.showHatching);
  const setShowHatching = useReviewStore((s) => s.setShowHatching);
  const triggerReload = useReviewStore((s) => s.triggerReload);
  const savingReview = useReviewStore((s) => s.savingReview);
  const error = useReviewStore((s) => s.error);
  const setError = useReviewStore((s) => s.setError);
  const status = useReviewStore((s) => s.status);
  const setStatus = useReviewStore((s) => s.setStatus);
  const editSession = useReviewStore((s) => s.editSession);
  const updateEditSession = useReviewStore((s) => s.updateEditSession);
  const filterMinTwoRaters = useReviewStore((s) => s.filterMinTwoRaters);
  const setFilterMinTwoRaters = useReviewStore((s) => s.setFilterMinTwoRaters);
  const filterSmallDisagreements = useReviewStore((s) => s.filterSmallDisagreements);
  const setFilterSmallDisagreements = useReviewStore((s) => s.setFilterSmallDisagreements);
  const minDisagreementAreaPx = useReviewStore((s) => s.minDisagreementAreaPx);
  const setMinDisagreementAreaPx = useReviewStore((s) => s.setMinDisagreementAreaPx);
  const reviewFilter = useReviewStore((s) => s.reviewFilter);
  const setReviewFilter = useReviewStore((s) => s.setReviewFilter);
  const conflictOnly = useReviewStore((s) => s.conflictOnly);
  const setConflictOnly = useReviewStore((s) => s.setConflictOnly);
  const search = useReviewStore((s) => s.search);
  const setSearch = useReviewStore((s) => s.setSearch);
  const resetStore = useReviewStore((s) => s.reset);

  const { lockedIds, toggleLock, guardHistory } = useRegionLocks('final', selectedImageId, editSession?.regions);

  const [focused, setFocused] = useState(false);
  const [listOpen, setListOpen] = useState(() => window.innerWidth >= 1100);
  const [panelOpen, setPanelOpen] = useState(() => window.innerWidth >= 768);
  const viewportRef = useRef(null);
  const editCanvasRef = useRef(null);
  const decisionInFlight = useRef(false);
  const baseOverlayUrlRef = useRef(null);

  useEffect(() => () => resetStore(), [resetStore]);

  const revokeBaseOverlayUrl = useCallback(() => {
    if (baseOverlayUrlRef.current) {
      URL.revokeObjectURL(baseOverlayUrlRef.current);
      baseOverlayUrlRef.current = null;
    }
  }, []);

  const confirmLeaveDirtyEdit = useCallback(() => {
    if (!useReviewStore.getState().editSession?.dirty) return true;
    return window.confirm('Bạn có chỉnh sửa Final Mask chưa lưu. Rời khỏi ảnh hiện tại sẽ hủy các thay đổi chưa lưu?');
  }, []);

  const project = useReviewProject();
  const {
    selectedProjectId,
    setSelectedProjectId,
    minSegmentationRaters,
    setImages,
    classes,
    setClasses,
    activeClassId,
    setActiveClassId,
    reportImageConflict,
    filteredImages,
    currentImage,
    currentIndex,
    nextPending
  } = project;

  const session = useReviewImageSession({
    activeClassId,
    setActiveClassId,
    setImages,
    setClasses,
    revokeBaseOverlayUrl,
    reportImageConflict
  });

  const {
    review,
    setReview,
    finalMask,
    setFinalMask,
    draftFinalMask,
    setDraftFinalMask,
    setFinalMaskHistory,
    setPreviewSource,
    annotations,
    includedUserIds,
    selectionKey,
    imageSize,
    workerReady,
    layers,
    classStats,
    isolatedData,
    requestConsensusRegions,
    startReferencePngExport
  } = session;

  const currentReview = review?.imageId === selectedImageId ? review : null;

  const finalMaskEditor = useFinalMaskEditor({
    currentReview,
    imageSize,
    classes,
    annotations,
    includedUserIds,
    workerReady,
    requestConsensusRegions,
    editCanvasRef,
    decisionInFlight,
    setDraftFinalMask,
    setFinalMaskHistory,
    baseOverlayUrlRef,
    revokeBaseOverlayUrl,
    confirmLeaveDirtyEdit
  });

  const { startEditFinalMask, applyEditChange, handleEditUndo, handleEditRedo, handleSaveFinalMaskDraft, handleCancelEdit } = finalMaskEditor;

  const validRaterCount = useMemo(
    () => new Set(annotations.map((item) => String(item.userId))).size,
    [annotations]
  );
  const meetsMinRaters = validRaterCount >= minSegmentationRaters;
  const canUseMask = Boolean(currentReview && workerReady && includedUserIds.size);
  const previewAnnotations = useMemo(
    () => annotations.filter((item) => includedUserIds.has(item.userId)),
    [annotations, includedUserIds]
  );
  const previewImage = useMemo(
    () => currentImage && ({ ...imageSize, classes, imageId: currentImage._id, filename: currentImage.filename }),
    [currentImage, imageSize, classes]
  );

  const decisionAndExport = useReviewDecisionAndExport({
    selectedProjectId,
    currentImage,
    currentReview,
    canUseMask,
    meetsMinRaters,
    validRaterCount,
    minSegmentationRaters,
    annotations,
    includedUserIds,
    imageSize,
    layers,
    selectionKey,
    classStats,
    isolatedData,
    activeClassId,
    classes,
    finalMask,
    nextPending,
    editCanvasRef,
    decisionInFlight,
    setReview,
    setFinalMask,
    setDraftFinalMask,
    setFinalMaskHistory,
    setPreviewSource,
    setImages,
    revokeBaseOverlayUrl,
    startReferencePngExport
  });

  const safeSelectImage = useCallback((nextId) => {
    if (nextId === selectedImageId || savingReview) return;
    if (!confirmLeaveDirtyEdit()) return;
    revokeBaseOverlayUrl();
    updateEditSession(null);
    setSelectedImageId(nextId);
  }, [selectedImageId, savingReview, confirmLeaveDirtyEdit, revokeBaseOverlayUrl, updateEditSession, setSelectedImageId]);

  const selectFromList = useCallback((id) => {
    safeSelectImage(id);
    if (window.innerWidth < 1024) setListOpen(false);
  }, [safeSelectImage]);

  const handleSelectProject = useCallback((nextProjectId) => {
    if (nextProjectId === selectedProjectId) return;
    if (!confirmLeaveDirtyEdit()) return;
    revokeBaseOverlayUrl();
    updateEditSession(null);
    setSelectedImageId('');
    setSelectedProjectId(nextProjectId);
  }, [selectedProjectId, confirmLeaveDirtyEdit, revokeBaseOverlayUrl, updateEditSession, setSelectedImageId, setSelectedProjectId]);

  const handleReloadData = useCallback(() => {
    if (!confirmLeaveDirtyEdit()) return;
    triggerReload();
  }, [confirmLeaveDirtyEdit, triggerReload]);

  const handleSetMode = useCallback((nextMode) => {
    if (nextMode === 'isolated' && activeClassId === ALL_CLASSES_ID) {
      const firstMarked = classStats.find((item) => item.any > 0)?.classId;
      const fallback = firstMarked ?? classes[0]?.id ?? null;
      if (fallback !== null) setActiveClassId(fallback);
    }
    setMode(nextMode);
  }, [activeClassId, classStats, classes, setActiveClassId, setMode]);

  useReviewKeyboardShortcuts({
    currentIndex,
    filteredImages,
    safeSelectImage,
    setMode: handleSetMode,
    viewportRef,
    decisionInFlight
  });

  const analysis = currentReview && includedUserIds.size > 1 ? layers?.analysis : null;

  const saveOrOpenDraft = async () => {
    if (editSession) return handleSaveFinalMaskDraft();
    setFocused(false);
    setPanelOpen(true);
    if (draftFinalMask) return startEditFinalMask({ kind: 'final_mask', finalMaskVersion: draftFinalMask.version });
    if (await startEditFinalMask({ kind: 'consensus' })) await handleSaveFinalMaskDraft();
  };

  const handleSelectEditCanvasRegion = (id) => updateEditSession((prev) => (prev ? { ...prev, selectedId: id } : null));

  const handleAdjustEditBrushSize = (dir) => {
    const limit = Math.min(1000, Math.max(imageSize.width, imageSize.height) * 2);
    updateEditSession((prev) => {
      if (!prev) return null;
      const step = Math.max(2, Math.round(prev.brushSize * 0.15));
      return { ...prev, brushSize: clamp(prev.brushSize + dir * step, 1, limit) };
    });
  };

  const handleEditBaseErase = (nextBaseErase) => {
    applyEditChange(useReviewStore.getState().editSession.regions, nextBaseErase);
  };

  const handleToggleEditLock = (id) => {
    if (editCanvasRef.current?.hasDraft()) return setError('Hãy kết thúc nét vẽ trước khi khóa vùng.');
    toggleLock(id);
  };

  const handleSelectEditClass = (cid) => updateEditSession((prev) => (prev ? { ...prev, activeClassId: cid, selectedId: null } : null));

  const handleSelectEditRegion = (id) => updateEditSession((prev) => {
    if (!prev) return null;
    const region = prev.regions.find((r) => r.id === id);
    return {
      ...prev,
      selectedId: id,
      activeClassId: region && classes.some((c) => c.id === region.classId && c.active)
        ? region.classId
        : prev.activeClassId
    };
  });

  const handleChangeEditRegion = (id, patch) => {
    if (lockedIds.has(id) || !editSession) return;
    const next = editSession.regions.map((r) => (r.id === id ? { ...r, ...patch } : r));
    applyEditChange(next);
  };

  const handleToggleEditRegionVisible = (id) => {
    if (!editSession) return;
    const next = editSession.regions.map((r) => (r.id === id ? { ...r, visible: !r.visible } : r));
    applyEditChange(next);
  };

  const handleDeleteEditRegion = (id) => {
    if (lockedIds.has(id) || !editSession) return;
    const next = editSession.regions.filter((r) => r.id !== id);
    applyEditChange(next);
    if (editSession.selectedId === id) {
      updateEditSession((prev) => (prev ? { ...prev, selectedId: null } : null));
    }
  };

  const handleToggleEditMasksVisible = (val) => updateEditSession((prev) => (prev ? { ...prev, masksVisible: val } : null));
  const handleChangeEditOpacity = (val) => updateEditSession((prev) => (prev ? { ...prev, opacity: val } : null));
  const handleChangeEditBrushSize = (val) => updateEditSession((prev) => (prev ? { ...prev, brushSize: val } : null));

  const handleConflictClick = (cid) => {
    setActiveClassId(cid);
    setMode('isolated');
  };

  return {
    // Store state & setters
    selectedImageId,
    mode,
    setMode: handleSetMode,
    validRaterCount,
    meetsMinRaters,
    minSegmentationRaters,
    threshold,
    setThreshold,
    fillOpacity,
    setFillOpacity,
    showHatching,
    setShowHatching,
    savingReview,
    error,
    setError,
    status,
    setStatus,
    editSession,
    filterMinTwoRaters,
    setFilterMinTwoRaters,
    filterSmallDisagreements,
    setFilterSmallDisagreements,
    minDisagreementAreaPx,
    setMinDisagreementAreaPx,
    reviewFilter,
    setReviewFilter,
    conflictOnly,
    setConflictOnly,
    search,
    setSearch,
    // Layout & refs
    focused,
    setFocused,
    listOpen,
    setListOpen,
    panelOpen,
    setPanelOpen,
    viewportRef,
    editCanvasRef,
    // Locks
    lockedIds,
    guardHistory,
    // Project, session, decision & export
    project,
    session,
    decisionAndExport,
    currentReview,
    canUseMask,
    previewAnnotations,
    previewImage,
    analysis,
    // Actions & handlers
    startEditFinalMask,
    applyEditChange,
    handleEditUndo,
    handleEditRedo,
    handleCancelEdit,
    safeSelectImage,
    selectFromList,
    handleSelectProject,
    handleReloadData,
    saveOrOpenDraft,
    handleSelectEditCanvasRegion,
    handleAdjustEditBrushSize,
    handleEditBaseErase,
    handleToggleEditLock,
    handleSelectEditClass,
    handleSelectEditRegion,
    handleChangeEditRegion,
    handleToggleEditRegionVisible,
    handleDeleteEditRegion,
    handleToggleEditMasksVisible,
    handleChangeEditOpacity,
    handleChangeEditBrushSize,
    handleConflictClick
  };
}
