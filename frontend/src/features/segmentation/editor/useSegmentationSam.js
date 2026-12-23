import { useCallback, useEffect, useRef, useState } from 'react';
import { precomputeSam, requestSam } from '../utils/medsamStream';
import { createClientId } from '../utils/segmentation';
import { MAX_RASTER_RUNS, pixelBox } from '../utils/rasterMask';
import { toast } from '../../../utils/toast';

const IMAGE_SWITCH_DEBOUNCE_MS = 120;

export function useSegmentationSam({
  active,
  tool = 'brush',
  imageId = null,
  projectId = null,
  precomputeDisabled = false,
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
}) {
  const [sam, setSam] = useState(null);
  const [pageVisible, setPageVisible] = useState(() => (typeof document === 'undefined' ? true : !document.hidden));
  const [precomputeState, setPrecomputeState] = useState({ imageId: null, status: 'idle' });
  const samRequest = useRef(null);
  const precomputeRequest = useRef(null);
  const precomputeTimer = useRef(null);
  const lastPrecomputeImageId = useRef(null);

  const cancelSam = useCallback(() => {
    samRequest.current?.abort();
    samRequest.current = null;
    setSam(null);
  }, []);

  const cancelPrecompute = useCallback(() => {
    if (precomputeTimer.current) {
      clearTimeout(precomputeTimer.current);
      precomputeTimer.current = null;
    }
    precomputeRequest.current?.abort();
    precomputeRequest.current = null;
  }, []);

  const dismissSam = useCallback(() => {
    const hadRegion = Boolean(sam?.region);
    cancelSam();
    setError('');
    setStatus(hadRegion ? 'Đã bỏ mask SAM tham khảo.' : 'Đã dừng chờ kết quả SAM.');
  }, [sam, cancelSam, setError, setStatus]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onVisibilityChange = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  useEffect(() => {
    if (!active) {
      samRequest.current?.abort();
      samRequest.current = null;
      cancelPrecompute();
      queueMicrotask(() => setSam(null));
    }
  }, [active, cancelPrecompute]);

  useEffect(() => {
    cancelPrecompute();
    if (!active || !pageVisible || tool !== 'sam' || !imageId || precomputeDisabled) {
      if (!active || !pageVisible || tool !== 'sam' || !imageId) {
        lastPrecomputeImageId.current = null;
      }
      queueMicrotask(() => setPrecomputeState({ imageId: null, status: 'idle' }));
      return undefined;
    }

    const controller = new AbortController();
    precomputeRequest.current = controller;
    const delayMs = lastPrecomputeImageId.current && lastPrecomputeImageId.current !== imageId
      ? IMAGE_SWITCH_DEBOUNCE_MS
      : 0;
    lastPrecomputeImageId.current = imageId;

    const run = async () => {
      if (controller.signal.aborted) return;
      setPrecomputeState({ imageId, status: 'preparing' });
      try {
        await precomputeSam(imageId, controller.signal);
        if (controller.signal.aborted || precomputeRequest.current !== controller) return;
        setPrecomputeState({ imageId, status: 'ready' });
      } catch {
        if (controller.signal.aborted || precomputeRequest.current !== controller) return;
        setPrecomputeState({ imageId, status: 'idle' });
      }
    };

    if (delayMs > 0) {
      precomputeTimer.current = setTimeout(() => {
        precomputeTimer.current = null;
        run();
      }, delayMs);
    } else {
      queueMicrotask(run);
    }

    return () => {
      if (precomputeTimer.current) {
        clearTimeout(precomputeTimer.current);
        precomputeTimer.current = null;
      }
      controller.abort();
      if (precomputeRequest.current === controller) {
        precomputeRequest.current = null;
      }
    };
  }, [active, pageVisible, tool, imageId, projectId, precomputeDisabled, cancelPrecompute]);

  useEffect(() => () => {
    samRequest.current?.abort();
    samRequest.current = null;
    cancelPrecompute();
  }, [cancelPrecompute]);

  const startSam = async (drawnBox) => {
    const doc = documentRef.current;
    if (!doc || busy || samRequest.current || !activeClassId || !noDraftGesture()) return;
    const box = pixelBox(drawnBox);
    if (Math.min(box.width, box.height) < 1) {
      setError('Hãy kéo Box SAM rộng và cao ít nhất 1 pixel.');
      return;
    }
    const controller = new AbortController();
    samRequest.current = controller;
    const proposal = { box, classId: activeClassId };
    setSam(proposal);
    setError('');
    try {
      const data = await requestSam(doc.imageId, {
        box, width: doc.width, height: doc.height
      }, controller.signal, ({ state, position }) => {
        if (samRequest.current === controller) setSam({ ...proposal, state, position });
      });
      if (samRequest.current !== controller) return;
      setPrecomputeState({ imageId: doc.imageId, status: 'ready' });
      if (data.empty) {
        cancelSam();
        const emptyMsg = 'MedSAM chưa tìm được vùng. Hãy kéo Box khác và thử lại.';
        setStatus(emptyMsg);
        toast.warning(emptyMsg);
        return;
      }
      const region = {
        id: createClientId(),
        type: 'brush',
        classId: proposal.classId,
        visible: true,
        baseShape: data.baseShape,
        strokes: []
      };
      setSam({ ...proposal, region });
      setStatus('Mask MedSAM đã sẵn sàng. Nhấn Enter hoặc Áp dụng mask SAM, hoặc Esc để hủy.');
      toast.info('Mask MedSAM đã sẵn sàng!');
    } catch (failure) {
      if (samRequest.current !== controller) return;
      cancelSam();
      setError(failure.message);
      toast.error(failure.message);
    }
  };

  const applySam = () => {
    const regions = documentRef.current?.regions || [];
    if (!sam?.region || busy || !noDraftGesture()) return;
    const count = regions.reduce((sum, region) => sum + (region.baseShape?.runs?.length || 0) / 2, 0);
    if (count + sam.region.baseShape.runs.length / 2 > MAX_RASTER_RUNS) {
      setError('Annotation vượt giới hạn 60.000 dải pixel mask. Hãy giảm số vùng.');
      return;
    }
    editRegions([...regions, sam.region]);
    setSelectedId(sam.region.id);
    setActiveClassId(sam.region.classId);
    setMasksVisible(true);
    activateBrush();
    setStatus('Đã thêm mask MedSAM vào bản nháp. Có thể sửa bằng Brush/Eraser rồi Lưu.');
    toast.success('Đã áp dụng mask MedSAM vào bản nháp.');
  };

  const samPrecomputeStatus = (
    active &&
    pageVisible &&
    tool === 'sam' &&
    imageId &&
    !precomputeDisabled &&
    precomputeState.imageId === imageId
  )
    ? precomputeState.status
    : 'idle';

  return {
    sam,
    samPrecomputeStatus,
    hasSamRequest: () => Boolean(samRequest.current),
    cancelSam,
    cancelPrecompute,
    dismissSam,
    startSam,
    applySam
  };
}
