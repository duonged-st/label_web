import { useCallback, useEffect, useRef, useState } from 'react';
import { requestSam } from '../utils/medsamStream';
import { createClientId } from '../utils/segmentation';
import { MAX_RASTER_RUNS, pixelBox } from '../utils/rasterMask';
import { toast } from '../../../utils/toast';

export function useSegmentationSam({
  active,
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
  const samRequest = useRef(null);

  const cancelSam = useCallback(() => {
    samRequest.current?.abort();
    samRequest.current = null;
    setSam(null);
  }, []);

  const dismissSam = useCallback(() => {
    const hadRegion = Boolean(sam?.region);
    cancelSam();
    setError('');
    setStatus(hadRegion ? 'Đã bỏ mask SAM tham khảo.' : 'Đã dừng chờ kết quả SAM.');
  }, [sam, cancelSam, setError, setStatus]);

  useEffect(() => {
    if (!active) {
      samRequest.current?.abort();
      samRequest.current = null;
      queueMicrotask(() => setSam(null));
    }
  }, [active]);

  useEffect(() => () => {
    samRequest.current?.abort();
    samRequest.current = null;
  }, []);

  const startSam = async (drawnBox) => {
    const document = documentRef.current;
    if (!document || busy || samRequest.current || !activeClassId || !noDraftGesture()) return;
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
      const data = await requestSam(document.imageId, {
        box, width: document.width, height: document.height
      }, controller.signal, ({ state, position }) => {
        if (samRequest.current === controller) setSam({ ...proposal, state, position });
      });
      if (samRequest.current !== controller) return;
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

  return { sam, hasSamRequest: () => Boolean(samRequest.current), cancelSam, dismissSam, startSam, applySam };
}
