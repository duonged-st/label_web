import { useEffect, useRef, useState } from 'react';
import { requestJson as api } from '../../../utils/api';
import { acquireImageBlobUrl, naturalSize } from '../../../utils/authImage';
import { ANNOTATION_STATES, removeErasedMasks, resolveAnnotationState } from '../utils/segmentation';
import { loadWithImageAsset } from '../utils/loadWithImageAsset';
import { isSegmentationImageReadyForProject } from '../utils/segmentationGuards';

export function useSegmentationImage({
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
  updateSavedAnnotation,
  setPendingDraft,
  setSelectedId,
  setHistory,
  setFuture,
  setClasses,
  setActiveClassId,
  setBrushSize,
  setError,
  setStatus,
  cancelSam,
  readDraft,
  workspaceRef
}) {
  const [activeImageUrl, setActiveImageUrl] = useState('');
  const [loading, setLoading] = useState(false);

  const loadedKeyRef = useRef('');
  const imageReady = isSegmentationImageReadyForProject({
    active,
    selectedProjectId,
    loadedProjectId,
    listLoading,
    selectedImageId,
    currentImage
  });

  // Store callback refs inside an effect so render stays pure and effect deps don't reload drafts on saves.
  const callbacksRef = useRef({});
  useEffect(() => {
    callbacksRef.current = {
      replaceDocument,
      updateSavedAnnotation,
      setPendingDraft,
      setSelectedId,
      setHistory,
      setFuture,
      setClasses,
      setActiveClassId,
      setBrushSize,
      setError,
      setStatus,
      cancelSam,
      readDraft
    };
  });

  // 1. Annotation metadata load: gated by both `active` and project readiness, skips reload when returning to same image.
  useEffect(() => {
    if (!active) {
      return undefined;
    }

    const cb = callbacksRef.current;
    if (!imageReady) {
      // A same-project refresh must not clear the document and undo history on tab return.
      if (listLoading && documentRef.current?.projectId === selectedProjectId) return undefined;
      if (loadedKeyRef.current !== '' || documentRef.current !== null) {
        loadedKeyRef.current = '';
        cb.cancelSam();
        cb.replaceDocument(null);
        cb.updateSavedAnnotation(null);
        cb.setPendingDraft(null);
        cb.setSelectedId(null);
        cb.setHistory([]);
        cb.setFuture([]);
      }
      queueMicrotask(() => setLoading(false));
      return undefined;
    }

    const targetKey = `${selectedProjectId}:${selectedImageId}:${reload}`;
    if (loadedKeyRef.current === targetKey && documentRef.current && String(documentRef.current.imageId) === String(selectedImageId)) {
      queueMicrotask(() => setLoading(false));
      return undefined;
    }

    const controller = new AbortController();
    let releaseTempAsset = null;
    loadedKeyRef.current = '';
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      cb.cancelSam();
      cb.replaceDocument(null);
      cb.updateSavedAnnotation(null);
      cb.setPendingDraft(null);
      cb.setSelectedId(null);
      cb.setHistory([]);
      cb.setFuture([]);
      workspaceRef.current?.scrollTo({ top: 0 });
      setLoading(true);
      cb.setError('');
    });

    loadWithImageAsset({
      signal: controller.signal,
      loadMetadata: (signal) => api(`/segmentation/images/${selectedImageId}`, { signal }),
      acquireAsset: (signal) => acquireImageBlobUrl(selectedImageId, signal, 'original', 'high')
    })
      .then(async ({ metadata: data, asset, releaseAsset }) => {
        releaseTempAsset = releaseAsset;
        let size;
        try {
          size = await naturalSize(asset.url);
        } finally {
          releaseAsset();
          releaseTempAsset = null;
        }
        if (controller.signal.aborted) return;

        if (size.width * size.height > 64 * 1024 * 1024) {
          throw new Error('Ảnh vượt giới hạn 64 triệu pixel của trình gán nhãn.');
        }
        if (data.width && (data.width !== size.width || data.height !== size.height)) {
          throw new Error('Kích thước ảnh đã thay đổi so với annotation. Cần khôi phục ảnh gốc trước khi chỉnh sửa.');
        }

        cb.updateSavedAnnotation(data.revision ? { ...data, ...size } : null);
        let value = { ...data, ...size, dirty: false };
        let draftEntry = null;
        try {
          draftEntry = await cb.readDraft(data.projectId, data.imageId);
        } catch {
          /* An invalid browser draft does not replace server data. */
        }
        if (controller.signal.aborted) return;

        const stored = draftEntry?.draft;
        if (Array.isArray(stored?.regions) && stored.width === size.width && stored.height === size.height) {
          const draft = { ...stored, regions: removeErasedMasks(stored.regions, size.width, size.height) };
          const draftState = resolveAnnotationState({ ...draft, dirty: true, maskPixelCount: null });
          if (!draftEntry.fromOtherTab && draft.revision === data.revision && !requestServerChoice.current) {
            value = {
              ...value,
              regions: draft.regions,
              annotationState: draftState,
              maskPixelCount: draftState === ANNOTATION_STATES.NEGATIVE ? 0 : null,
              maskClassIds: [],
              dirty: true
            };
            cb.setStatus('Đã khôi phục bản nháp chưa lưu của ảnh này.');
          } else {
            cb.setPendingDraft({
              ...draft,
              annotationState: draftState,
              sourceKey: draftEntry.sourceKey,
              fromOtherTab: draftEntry.fromOtherTab
            });
            cb.setStatus(
              draftEntry.fromOtherTab
                ? 'Tìm thấy bản nháp chưa lưu từ một tab khác.'
                : 'Có bản nháp cũ và phiên bản mới hơn trên máy chủ.'
            );
          }
        } else {
          const loadedState = resolveAnnotationState(data);
          cb.setStatus(
            loadedState === ANNOTATION_STATES.NEGATIVE
              ? `Ảnh đã xác nhận âm tính (không có vùng cần gán) · phiên bản ${data.revision}.`
              : loadedState === ANNOTATION_STATES.ANNOTATED
                ? `Đã nạp annotation phiên bản ${data.revision}.`
                : data.revision
                  ? `Đã nạp bản ghi phiên bản ${data.revision} (chưa hoàn thành mask).`
                  : 'Ảnh chưa có annotation Segmentation.'
          );
        }

        loadedKeyRef.current = targetKey;
        cb.replaceDocument(value);
        requestServerChoice.current = false;
        cb.setBrushSize((sizeInPixels) => Math.min(sizeInPixels, Math.max(size.width, size.height) * 2));
        cb.setClasses(data.classes);
        cb.setActiveClassId((id) => (
          data.classes.find((item) => item.id === id && item.active)?.id ||
          data.classes.find((item) => item.active)?.id ||
          null
        ));
      })
      .catch((failure) => {
        if (failure.name !== 'AbortError' && !controller.signal.aborted) {
          cb.setError(failure.message);
        }
      })
      .finally(() => {
        if (releaseTempAsset) {
          releaseTempAsset();
          releaseTempAsset = null;
        }
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => {
      controller.abort();
      if (releaseTempAsset) {
        releaseTempAsset();
        releaseTempAsset = null;
      }
    };
  }, [active, imageReady, listLoading, selectedImageId, selectedProjectId, reload, documentRef, requestServerChoice, workspaceRef]);

  // 2. Live image blob reference: gated on imageReady & `active`, released cleanly on hide/unmount/switch.
  useEffect(() => {
    if (!imageReady) {
      return undefined;
    }

    const controller = new AbortController();
    let releaseImage = null;
    let disposed = false;

    acquireImageBlobUrl(selectedImageId, controller.signal, 'original', 'high')
      .then((asset) => {
        if (disposed || controller.signal.aborted) {
          asset.release();
          return;
        }
        releaseImage = asset.release;
        setActiveImageUrl(asset.url);
      })
      .catch((failure) => {
        if (failure.name !== 'AbortError' && !controller.signal.aborted) {
          callbacksRef.current.setError(failure.message);
        }
      });

    return () => {
      disposed = true;
      controller.abort();
      if (releaseImage) {
        releaseImage();
        releaseImage = null;
      }
      setActiveImageUrl('');
    };
  }, [imageReady, selectedImageId]);

  const invalidateLoadedImage = () => {
    loadedKeyRef.current = '';
  };

  return {
    activeImageUrl: imageReady ? activeImageUrl : '',
    loading: active && loading,
    invalidateLoadedImage
  };
}
