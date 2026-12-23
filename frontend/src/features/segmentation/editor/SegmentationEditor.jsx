import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { usePrefetchImage } from '../../../utils/authImage';
import { filterImagesByStatus } from '../../../utils/labelingHelpers';
import { toast } from '../../../utils/toast';
import SegmentationCanvas from '../canvas/SegmentationCanvas';
import SavedSegmentationPreview from '../components/SavedSegmentationPreview';
import { SegmentationQueryProvider } from '../queryClient';
import { useRegionLocks } from '../useRegionLocks';
import {
  ANNOTATION_STATES,
  adjustBrushSizeStep,
  clamp,
  isCompletedAnnotationState,
  isMask,
  resolveAnnotationState,
  roiToMask
} from '../utils/segmentation';
import SegmentationEditorBanners from './SegmentationEditorBanners';
import SegmentationEditorHeader from './SegmentationEditorHeader';
import SegmentationEditorSidebar from './SegmentationEditorSidebar';
import SegmentationFooter from './SegmentationFooter';
import SegmentationImageList from './SegmentationImageList';
import { useEditorLayout } from './useEditorLayout';
import { usePersonalSegmentationExport } from './usePersonalSegmentationExport';
import { useSegmentationDraftSync } from './useSegmentationDraftSync';
import { useSegmentationEditorShortcuts } from './useSegmentationEditorShortcuts';
import { useSegmentationHistory } from './useSegmentationHistory';
import { useSegmentationImage } from './useSegmentationImage';
import { useSegmentationProject } from './useSegmentationProject';
import { useSegmentationSam } from './useSegmentationSam';
import { useSegmentationSaveAndSubmit } from './useSegmentationSaveAndSubmit';

const SegmentationEditorInner = forwardRef(function SegmentationEditorInner(
  { projects, selectedProjectId, setSelectedProjectId, initialImage, jobScope, active = true, focusMode = false, onToggleFocusMode },
  ref
) {
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Chọn ảnh và nhãn để bắt đầu.');
  const [pendingDraft, setPendingDraft] = useState(null);
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [opacity, setOpacity] = useState(42);
  const [brushSize, setBrushSize] = useState(24);
  const [masksVisible, setMasksVisible] = useState(true);
  const [tool, setTool] = useState('brush');

  const {
    display,
    setDisplay,
    showImageList,
    showInspector,
    togglePanel,
    editorRef,
    fullscreen,
    toggleFullscreen
  } = useEditorLayout({ focusMode, onError: setError });

  const canvas = useRef(null);
  const requestServerChoice = useRef(false);
  const workspace = useRef(null);
  const previewAnchor = useRef(null);
  const samActiveRef = useRef(false);
  const cancelSamRef = useRef(() => {});
  const cancelPrecomputeRef = useRef(() => {});
  const invalidateImageRef = useRef(() => {});
  const clearHistoryRef = useRef(() => {});

  const handleProjectWillChange = useCallback(() => {
    cancelSamRef.current();
    cancelPrecomputeRef.current();
    invalidateImageRef.current();
    clearHistoryRef.current();
    setPendingDraft(null);
  }, []);

  const {
    images,
    summary,
    setSummary,
    selectedImageId,
    setSelectedImageId,
    classes,
    setClasses,
    activeClassId,
    setActiveClassId,
    loadedProjectId,
    isProjectReady,
    listLoading,
    projectLoadError,
    retryProjectLoad
  } = useSegmentationProject({
    initialImage,
    selectedProjectId,
    active,
    setError,
    onProjectWillChange: handleProjectWillChange
  });

  const busyRef = useRef(false);
  const hasCanvasDraft = useCallback(() => Boolean(canvas.current?.hasDraft()), []);
  const noDraftGesture = useCallback(() => {
    if (canvas.current?.hasDraft()) {
      setError('Hãy đóng Polygon hoặc hủy nét đang vẽ (Esc) trước khi lưu, chuyển ảnh hoặc xuất dữ liệu.');
      return false;
    }
    if (pendingDraft) {
      setError('Hãy chọn bản nháp hoặc bản máy chủ trước khi tiếp tục.');
      return false;
    }
    return true;
  }, [pendingDraft]);

  const showNotice = useCallback((message) => {
    setStatus(message);
    toast.info(message);
  }, []);

  const docHolderRef = useRef(null);
  const { persistDraft, removeDraft, readDraft, notifySaved, currentUserId } = useSegmentationDraftSync({
    documentRef: docHolderRef,
    hasCanvasDraft,
    onStatus: showNotice,
    onStorageError: setError
  });

  const invokeCancelSam = useCallback(() => cancelSamRef.current(), []);
  const {
    document,
    documentRef,
    savedAnnotation,
    savedAnnotationRef,
    history,
    future,
    selectedId,
    setSelectedId,
    setHistory,
    setFuture,
    replaceDocument,
    updateSavedAnnotation,
    clearHistoryState,
    editRegions,
    toggleNegativeConfirmation,
    undo,
    redo
  } = useSegmentationHistory({
    busyRef,
    pendingDraft,
    cancelSam: invokeCancelSam,
    persistDraft,
    noDraftGesture,
    setStatus
  });

  const syncSavedAnnotation = useCallback((saved) => {
    updateSavedAnnotation(saved);
    if (!saved) return;
    const maskCount = saved.regions.filter(isMask).length;
    setSummary((items) => ({
      ...items,
      [saved.imageId]: {
        regionCount: saved.regions.length,
        maskCount,
        roiCount: saved.regions.length - maskCount,
        maskPixelCount: saved.maskPixelCount,
        annotationState: saved.annotationState,
        revision: saved.revision
      }
    }));
  }, [updateSavedAnnotation, setSummary]);

  const currentImage = images.find((image) => image._id === selectedImageId);
  const { activeImageUrl, loading, invalidateLoadedImage } = useSegmentationImage({
    active,
    selectedImageId,
    selectedProjectId,
    loadedProjectId,
    listLoading,
    currentImage,
    reload,
    requestServerChoice,
    documentRef,
    replaceDocument,
    updateSavedAnnotation: syncSavedAnnotation,
    setPendingDraft,
    setSelectedId,
    setHistory,
    setFuture,
    setClasses,
    setActiveClassId,
    setBrushSize,
    setError,
    setStatus,
    cancelSam: invokeCancelSam,
    readDraft,
    workspaceRef: workspace
  });

  const baseFilename = (currentImage?.filename || 'image').replace(/\.[^/.]+$/, '');
  const { exporting, exportJson, exportMask } = usePersonalSegmentationExport({
    documentRef,
    classes,
    baseFilename,
    noDraftGesture,
    setError,
    setStatus
  });

  const isSegLabeled = (image) => {
    const item = summary[image._id];
    if (!item) return false;
    return isCompletedAnnotationState(resolveAnnotationState(item));
  };
  const visibleImages = filterImagesByStatus(images, statusFilter, isSegLabeled)
    .filter((image) => image.filename.toLowerCase().includes(search.toLowerCase()));
  const currentIndex = visibleImages.findIndex((image) => image._id === selectedImageId);
  usePrefetchImage(active && isProjectReady && !loading && currentIndex >= 0 ? visibleImages[currentIndex + 1]?._id : null);
  const labeledCount = images.filter(isSegLabeled).length;
  const unlabeledCount = images.length - labeledCount;

  const {
    saving,
    submitting,
    canSubmit,
    saveCurrent,
    saveAndNext,
    submitJob,
    restorePendingDraft,
    discardPendingDraft,
    prepareLeave
  } = useSegmentationSaveAndSubmit({
    document,
    documentRef,
    savedAnnotationRef,
    selectedId,
    setSelectedId,
    selectedImageId,
    setSelectedImageId,
    setClasses,
    replaceDocument,
    syncSavedAnnotation,
    pendingDraft,
    setPendingDraft,
    persistDraft,
    removeDraft,
    notifySaved,
    currentUserId,
    noDraftGesture,
    previewAnchor,
    jobScope,
    images,
    visibleImages,
    unlabeledCount,
    isSegLabeled,
    externalBusy: loading || listLoading || exporting,
    exporting,
    samActiveRef,
    cancelSamRef,
    setStatus,
    setError
  });

  const busy = submitting || loading || listLoading || saving || exporting;

  const activateBrush = useCallback(() => {
    canvas.current?.activateBrush();
    setTool('brush');
  }, []);

  const docAnnotationState = document ? resolveAnnotationState(document) : ANNOTATION_STATES.UNANNOTATED;
  const isNegativeConfirmed = docAnnotationState === ANNOTATION_STATES.NEGATIVE;

  const {
    sam,
    samPrecomputeStatus,
    cancelSam,
    cancelPrecompute,
    dismissSam,
    startSam,
    applySam
  } = useSegmentationSam({
    active,
    tool,
    imageId: document?.imageId || null,
    projectId: selectedProjectId,
    precomputeDisabled: Boolean(loading || listLoading || pendingDraft || isNegativeConfirmed),
    documentRef,
    busy,
    activeClassId,
    noDraftGesture,
    editRegions,
    setSelectedId,
    setActiveClassId,
    setMasksVisible,
    activateBrush,
    setError,
    setStatus
  });

  useEffect(() => {
    docHolderRef.current = document;
    clearHistoryRef.current = clearHistoryState;
    invalidateImageRef.current = invalidateLoadedImage;
    samActiveRef.current = Boolean(sam);
    cancelSamRef.current = cancelSam;
    cancelPrecomputeRef.current = cancelPrecompute;
    busyRef.current = busy;
  }, [document, clearHistoryState, invalidateLoadedImage, sam, cancelSam, cancelPrecompute, busy]);

  useImperativeHandle(ref, () => ({ prepareLeave }));

  const editingLocked = busy || Boolean(sam);
  const regions = document?.regions || [];
  const { lockedIds, toggleLock, guardHistory } = useRegionLocks('personal', selectedImageId, regions);
  const activeClasses = classes.filter((item) => item.active);
  const brushLimit = document ? Math.min(1000, Math.max(document.width, document.height) * 2) : 100;
  const selected = regions.find((region) => region.id === selectedId);

  useSegmentationEditorShortcuts({
    active,
    editingLocked,
    pendingDraft,
    busy,
    sam,
    activeClasses,
    saveCurrent,
    saveAndNext,
    applySam,
    setActiveClassId,
    setSelectedId
  });

  const selectImage = async (id) => {
    if (id === selectedImageId || busy || !noDraftGesture()) return;
    cancelSam();
    if (await saveCurrent()) setSelectedImageId(id);
  };
  const selectProject = async (id) => {
    if (busy || !noDraftGesture()) return;
    cancelSam();
    if (await saveCurrent()) setSelectedProjectId(id);
  };
  const selectRegion = (id) => {
    if (sam) cancelSam();
    setSelectedId(id);
    const region = regions.find((item) => item.id === id);
    if (region && activeClasses.some((item) => item.id === region.classId)) setActiveClassId(region.classId);
  };
  const changeSelected = (patch) => {
    if (!selected || lockedIds.has(selectedId)) return;
    editRegions(regions.map((region) => (region.id === selectedId ? { ...region, ...patch } : region)));
    setActiveClassId(patch.classId);
  };
  const convertSelectedRoi = () => {
    if (!selected || lockedIds.has(selectedId) || isMask(selected) || busy || pendingDraft || !noDraftGesture()) return;
    const mask = { ...roiToMask(selected), visible: true };
    editRegions(regions.map((region) => (region.id === selectedId ? mask : region)));
    setMasksVisible(true);
    setActiveClassId(mask.classId);
    canvas.current?.activateBrush();
    setStatus('Đã tô kín ROI thành mask. Dùng Brush/Eraser để chỉnh; Undo để trở lại ROI.');
  };
  const loadServer = () => {
    if (documentRef.current?.dirty && !window.confirm('Tải lại bản máy chủ? Bản nháp hiện tại sẽ được giữ để bạn có thể khôi phục.')) return;
    canvas.current?.cancelDraft();
    requestServerChoice.current = true;
    invalidateLoadedImage();
    setReload((value) => value + 1);
  };

  const brushPresets = document
    ? [
        ['Nhỏ', clamp(Math.round(Math.min(document.width, document.height) * 0.015), 4, brushLimit)],
        ['Vừa', clamp(Math.round(Math.min(document.width, document.height) * 0.04), 4, brushLimit)],
        ['Lớn', clamp(Math.round(Math.min(document.width, document.height) * 0.1), 4, brushLimit)]
      ]
    : [['Nhỏ', 8], ['Vừa', 24], ['Lớn', 64]];

  return (
    <section ref={editorRef} className="flex h-full min-h-0 flex-col bg-gray-50 animate-fade-in" aria-label="Gán nhãn theo vùng">
      <SegmentationEditorHeader
        showImageList={showImageList}
        onToggleImageList={() => togglePanel('list')}
        showInspector={showInspector}
        onToggleInspector={() => togglePanel('inspector')}
        completed={labeledCount}
        total={jobScope?.total ?? images.length}
        loading={listLoading}
        jobTitle={jobScope?.title}
        projectName={projects.find((project) => project._id === selectedProjectId)?.name}
        focusMode={focusMode}
        onToggleFocusMode={onToggleFocusMode}
        savedAnnotation={savedAnnotation}
        onScrollPreview={() => previewAnchor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        documentLoaded={Boolean(document)}
        editingLocked={editingLocked}
        selectedImageId={selectedImageId}
        exporting={exporting}
        onExportJson={exportJson}
        onExportMask={exportMask}
      />
      <SegmentationEditorBanners
        loading={loading}
        saving={saving}
        exporting={exporting}
        busy={busy}
        sam={sam}
        onApplySam={applySam}
        onDismissSam={dismissSam}
        isNegativeConfirmed={isNegativeConfirmed}
        onToggleNegative={toggleNegativeConfirmation}
        error={error}
        projectLoadError={projectLoadError}
        onRetryProjectLoad={retryProjectLoad}
        hasCurrentImage={Boolean(currentImage)}
        onLoadServer={loadServer}
        document={document}
        pendingDraft={pendingDraft}
        onRestorePendingDraft={restorePendingDraft}
        onDiscardPendingDraft={discardPendingDraft}
      />
      <div ref={workspace} data-testid="segmentation-workspace" className="flex-1 min-h-0 overflow-auto">
        <div className="relative flex h-full min-h-[400px]">
          {showImageList && (
            <SegmentationImageList
              onCollapse={() => togglePanel('list')}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={selectProject}
              search={search}
              onSearchChange={setSearch}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              totalCount={images.length}
              unlabeledCount={unlabeledCount}
              labeledCount={labeledCount}
              visibleImages={visibleImages}
              currentIndex={currentIndex}
              selectedImageId={selectedImageId}
              onSelectImage={selectImage}
              summary={summary}
              documentDirty={Boolean(document?.dirty)}
              listLoading={listLoading}
              projectLoadError={projectLoadError}
              busy={busy}
              active={active}
            />
          )}
          {document && currentImage && activeImageUrl ? (
            <SegmentationCanvas
              key={`${selectedImageId}:${reload}`}
              ref={canvas}
              filename={currentImage.filename}
              display={display}
              fullscreen={fullscreen}
              onToggleFullscreen={toggleFullscreen}
              imageUrl={activeImageUrl}
              width={document.width}
              height={document.height}
              regions={regions}
              classes={classes}
              activeClassId={activeClassId}
              selectedId={selectedId}
              onSelect={selectRegion}
              onChange={editRegions}
              lockedIds={lockedIds}
              onUndo={guardHistory(history.at(-1), undo)}
              onRedo={guardHistory(future[0], redo)}
              canUndo={history.length > 0}
              canRedo={future.length > 0}
              opacity={opacity}
              masksVisible={masksVisible}
              brushSize={brushSize}
              onAdjustBrushSize={(dir) => setBrushSize((sizeInPixels) => adjustBrushSizeStep(sizeInPixels, dir, brushLimit))}
              onStatus={showNotice}
              disabled={busy || Boolean(pendingDraft) || isNegativeConfirmed}
              active={active}
              sam={sam}
              tool={tool}
              onToolChange={setTool}
              samPrecomputeStatus={samPrecomputeStatus}
              onSamBox={startSam}
              onCancelSam={dismissSam}
            />
          ) : (
            <main className="flex flex-1 items-center justify-center bg-gray-100 text-sm text-gray-500 p-6 text-center">
              {loading || listLoading ? (
                <>
                  <Loader2 className="animate-spin mr-2" size={18} />
                  Đang nạp ảnh và annotation...
                </>
              ) : projectLoadError ? (
                'Không thể tải dữ liệu dataset. Hãy nhấn Thử lại hoặc chọn dataset khác.'
              ) : 'Chọn dataset và ảnh để bắt đầu gán nhãn vùng.'}
            </main>
          )}
          {showInspector && (
            <SegmentationEditorSidebar
              onCollapse={() => togglePanel('inspector')}
              display={display}
              onDisplay={setDisplay}
              documentLoaded={Boolean(document)}
              editingLocked={editingLocked}
              pendingDraft={pendingDraft}
              busy={busy}
              isNegativeConfirmed={isNegativeConfirmed}
              onToggleNegative={toggleNegativeConfirmation}
              activeClasses={activeClasses}
              classes={classes}
              activeClassId={activeClassId}
              onSelectClass={(id) => { setActiveClassId(id); setSelectedId(null); }}
              masksVisible={masksVisible}
              onToggleMasksVisible={setMasksVisible}
              opacity={opacity}
              onChangeOpacity={setOpacity}
              brushSize={brushSize}
              brushLimit={brushLimit}
              brushPresets={brushPresets}
              onChangeBrushSize={setBrushSize}
              regions={regions}
              selectedId={selectedId}
              selected={selected}
              onSelectRegion={selectRegion}
              lockedIds={lockedIds}
              onToggleLock={(id) => { if (noDraftGesture()) toggleLock(id); }}
              onChangeSelected={changeSelected}
              onConvertSelectedRoi={convertSelectedRoi}
              onToggleRegionVisible={(id) => editRegions(regions.map((item) => (item.id === id ? { ...item, visible: !item.visible } : item)))}
              onDeleteRegion={(id) => {
                if (lockedIds.has(id)) return;
                editRegions(regions.filter((item) => item.id !== id));
                if (selectedId === id) setSelectedId(null);
              }}
            />
          )}
        </div>
        <div ref={previewAnchor}>
          <SavedSegmentationPreview
            key={savedAnnotation ? `${savedAnnotation.imageId}:${savedAnnotation.revision}` : 'unsaved'}
            annotation={savedAnnotation && String(savedAnnotation.imageId) === String(selectedImageId) ? savedAnnotation : null}
            imageUrl={activeImageUrl}
            dirty={Boolean(document?.dirty)}
          />
        </div>
      </div>
      <SegmentationFooter
        document={document}
        status={status}
        error={error}
        saving={saving}
        busy={busy}
        locked={!document || editingLocked || Boolean(pendingDraft)}
        currentIndex={currentIndex}
        visibleImages={visibleImages}
        onSelect={selectImage}
        onReload={loadServer}
        onNext={saveAndNext}
        onSave={() => saveCurrent({ explicit: true })}
        onSubmit={canSubmit ? submitJob : null}
        submitting={submitting}
      />
    </section>
  );
});

const SegmentationEditor = forwardRef(function SegmentationEditor(props, ref) {
  return (
    <SegmentationQueryProvider>
      <SegmentationEditorInner {...props} ref={ref} />
    </SegmentationQueryProvider>
  );
});

export default SegmentationEditor;
