import { requestJson as api } from '../../../utils/api';
import { clamp, createClientId, encodeMaskOverlayPng, isMask, removeErasedMasks } from '../utils/segmentation';
import { toast } from '../../../utils/toast';
import { fetchDecodedFinalMaskPng } from './finalMaskLoader';
import { useReviewStore } from './useReviewStore';

export function useFinalMaskEditor({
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
}) {
  const selectedImageId = useReviewStore((s) => s.selectedImageId);
  const setSavingReview = useReviewStore((s) => s.setSavingReview);
  const setError = useReviewStore((s) => s.setError);
  const setStatus = useReviewStore((s) => s.setStatus);
  const updateEditSession = useReviewStore((s) => s.updateEditSession);

  const startEditFinalMask = async ({ kind, raterUserId = null, finalMaskVersion = null }) => {
    if (!currentReview || !imageSize.width || !imageSize.height || decisionInFlight.current) return false;
    decisionInFlight.current = true;
    setSavingReview(true);
    setError('');
    try {
      const defaultClassId = classes.find((c) => c.active)?.id || classes[0]?.id || null;
      const defaultBrush = clamp(Math.round(Math.min(imageSize.width, imageSize.height) * 0.04), 4, 1000);
      let nextRegions = [];
      let baseEraseStrokes = [];
      let baseOverlayUrl = null;
      let sourceType = 'edited_consensus';
      let sourceLabel = '';
      let sourceRaterIds = Array.from(includedUserIds);
      let basedOnFinalMaskVersion = null;
      let useBaseRasterFromVersion = null;
      let useBaseRasterFromConsensus = false;
      let savedDraftVersion = null;

      if (kind === 'single_rater') {
        const targetRater = annotations.find((a) => String(a.userId) === String(raterUserId));
        if (!targetRater) {
          toast.error('Không tìm thấy bản gán của người dùng đã chọn.');
          return;
        }
        // Only mask regions (Polygon/Brush); unconverted ROIs are excluded from Final Mask.
        nextRegions = (targetRater.regions || []).filter(isMask).map((r) => structuredClone(r));
        sourceType = 'edited_single_rater';
        sourceLabel = `Bản của ${targetRater.username} (v${targetRater.revision})`;
        sourceRaterIds = [targetRater.userId];
      } else if (kind === 'final_mask') {
        const data = await api(`/segmentation/review/images/${selectedImageId}/final-mask?version=${finalMaskVersion}`);
        const fm = data.finalMask;
        nextRegions = removeErasedMasks((data.regions || []).filter(isMask), imageSize.width, imageSize.height);
        baseEraseStrokes = data.baseEraseStrokes || [];
        sourceType = 'edited_final';
        sourceLabel = `Final Mask v${fm.version}`;
        sourceRaterIds = (fm.sourceRaterIds && fm.sourceRaterIds.length > 0)
          ? fm.sourceRaterIds
          : Array.from(includedUserIds);
        basedOnFinalMaskVersion = fm.version;
        savedDraftVersion = fm.status === 'draft' ? fm.version : null;

        if (data.usesBaseRaster && data.baseMaskVersion) {
          const baseKind = data.baseMaskKind === 'mask' ? 'mask' : 'base';
          const decoded = await fetchDecodedFinalMaskPng({
            imageId: selectedImageId,
            version: data.baseMaskVersion,
            kind: baseKind,
            token: localStorage.getItem('token'),
            errorMessage: 'Không tải được lớp nền Final Mask.'
          });
          const overlayBlob = await encodeMaskOverlayPng(decoded.pixels, decoded.width, decoded.height, classes);
          revokeBaseOverlayUrl();
          baseOverlayUrl = URL.createObjectURL(overlayBlob);
          baseOverlayUrlRef.current = baseOverlayUrl;
          useBaseRasterFromVersion = data.baseMaskVersion;
        }
      } else {
        if (!workerReady || includedUserIds.size === 0) {
          toast.warning('Chọn ít nhất một người gán để khởi tạo từ đồng thuận.');
          return;
        }
        const requestId = createClientId();
        const result = await requestConsensusRegions(requestId, Array.from(includedUserIds));

        sourceType = 'edited_consensus';
        sourceLabel = `Mask đồng thuận (${includedUserIds.size} người gán)`;
        sourceRaterIds = Array.from(includedUserIds);

        if (result.exceededRunLimit && result.pixelsBuffer) {
          const pixels = new Uint16Array(result.pixelsBuffer);
          const overlayBlob = await encodeMaskOverlayPng(pixels, result.width, result.height, classes);
          revokeBaseOverlayUrl();
          baseOverlayUrl = URL.createObjectURL(overlayBlob);
          baseOverlayUrlRef.current = baseOverlayUrl;
          useBaseRasterFromConsensus = true;
          nextRegions = [];
        } else {
          nextRegions = result.regions || [];
        }
      }

      updateEditSession({
        sourceType,
        sourceLabel,
        sourceRaterIds,
        basedOnFinalMaskVersion,
        useBaseRasterFromVersion,
        useBaseRasterFromConsensus,
        hasBaseRaster: Boolean(baseOverlayUrl),
        baseMaskOverlayUrl: baseOverlayUrl,
        baseEraseStrokes,
        regions: nextRegions,
        history: [],
        future: [],
        selectedId: nextRegions[0]?.id || null,
        activeClassId: defaultClassId,
        opacity: 42,
        masksVisible: true,
        brushSize: defaultBrush,
        dirty: false,
        savedDraftVersion
      });
      setStatus(`Đang chỉnh sửa Final Mask (${sourceLabel}).`);
      return true;
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      decisionInFlight.current = false;
      setSavingReview(false);
    }
  };

  const applyEditChange = (nextRegions, nextBaseErase = null) => {
    updateEditSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        history: [...prev.history.slice(-49), { regions: prev.regions, baseEraseStrokes: prev.baseEraseStrokes }],
        future: [],
        regions: nextRegions,
        baseEraseStrokes: nextBaseErase !== null ? nextBaseErase : prev.baseEraseStrokes,
        dirty: true
      };
    });
  };

  const handleEditUndo = () => {
    updateEditSession((prev) => {
      if (!prev || !prev.history.length) return prev;
      const previous = prev.history.at(-1);
      return {
        ...prev,
        history: prev.history.slice(0, -1),
        future: [{ regions: prev.regions, baseEraseStrokes: prev.baseEraseStrokes }, ...prev.future],
        regions: previous.regions,
        baseEraseStrokes: previous.baseEraseStrokes,
        selectedId: null,
        dirty: true
      };
    });
  };

  const handleEditRedo = () => {
    updateEditSession((prev) => {
      if (!prev || !prev.future.length) return prev;
      const nextEntry = prev.future[0];
      return {
        ...prev,
        history: [...prev.history.slice(-49), { regions: prev.regions, baseEraseStrokes: prev.baseEraseStrokes }],
        future: prev.future.slice(1),
        regions: nextEntry.regions,
        baseEraseStrokes: nextEntry.baseEraseStrokes,
        selectedId: null,
        dirty: true
      };
    });
  };

  const handleSaveFinalMaskDraft = async () => {
    const sess = useReviewStore.getState().editSession;
    if (!sess || !currentReview || decisionInFlight.current) return;
    if (editCanvasRef.current?.hasDraft()) {
      toast.warning('Hãy đóng Polygon hoặc hủy nét đang vẽ (Esc) trước khi lưu.');
      return;
    }
    decisionInFlight.current = true;
    setSavingReview(true);
    setError('');
    try {
      const payload = {
        snapshot: currentReview.snapshot,
        reviewVersion: currentReview.version,
        sourceType: sess.sourceType,
        raterIds: sess.sourceRaterIds.length > 0 ? sess.sourceRaterIds : Array.from(includedUserIds),
        basedOnFinalMaskVersion: sess.basedOnFinalMaskVersion,
        useBaseRasterFromVersion: sess.useBaseRasterFromVersion,
        useBaseRasterFromConsensus: sess.useBaseRasterFromConsensus,
        width: imageSize.width,
        height: imageSize.height,
        regions: sess.regions,
        baseEraseStrokes: sess.baseEraseStrokes
      };
      const data = await api(`/segmentation/review/images/${selectedImageId}/final-mask/draft`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      const savedDraft = data.draftFinalMask;
      setDraftFinalMask(savedDraft);
      setFinalMaskHistory((prev) => [savedDraft, ...prev.filter((item) => item.version !== savedDraft.version)]);
      updateEditSession((prev) => prev ? {
        ...prev,
        dirty: false,
        savedDraftVersion: savedDraft.version,
        basedOnFinalMaskVersion: savedDraft.version,
        useBaseRasterFromVersion: prev.useBaseRasterFromConsensus ? savedDraft.version : prev.useBaseRasterFromVersion,
        useBaseRasterFromConsensus: false
      } : null);
      toast.success(`Đã lưu bản nháp Final Mask v${savedDraft.version} lên máy chủ.`);
      setStatus(`Đã lưu nháp Final Mask v${savedDraft.version}.`);
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      decisionInFlight.current = false;
      setSavingReview(false);
    }
  };

  const handleCancelEdit = () => {
    if (!confirmLeaveDirtyEdit()) return;
    revokeBaseOverlayUrl();
    updateEditSession(null);
    setStatus('Đã thoát chế độ chỉnh sửa Final Mask.');
  };

  return {
    startEditFinalMask,
    applyEditChange,
    handleEditUndo,
    handleEditRedo,
    handleSaveFinalMaskDraft,
    handleCancelEdit
  };
}
