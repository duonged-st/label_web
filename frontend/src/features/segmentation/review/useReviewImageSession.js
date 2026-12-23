import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requestJson as api, downloadBlob } from '../../../utils/api';
import { acquireImageBlobUrl, naturalSize } from '../../../utils/authImage';
import { ALL_CLASSES_ID, defaultIncludedRaterIds, isExplicitNegativeAnnotation } from '../utils/consensus';
import { toast } from '../../../utils/toast';
import { fetchDecodedFinalMaskPng } from './finalMaskLoader';
import { loadWithImageAsset } from '../utils/loadWithImageAsset';
import { parseReviewImage } from '../utils/segmentationSchemas';
import { useReviewStore } from './useReviewStore';

function layerBitmap(data, key) {
  if (data[key + 'Bitmap']) return data[key + 'Bitmap'];
  if (!data[key + 'Buffer']) return null;
  const canvas = document.createElement('canvas');
  canvas.width = data.workW;
  canvas.height = data.workH;
  const pixels = new Uint8ClampedArray(data[key + 'Buffer']);
  canvas.getContext('2d').putImageData(new ImageData(pixels, data.workW, data.workH), 0, 0);
  return canvas;
}

const fitsImage = (ann, size) => ann.width === size.width && ann.height === size.height;

export function useReviewImageSession({
  activeClassId,
  setActiveClassId,
  setImages,
  setClasses,
  revokeBaseOverlayUrl,
  reportImageConflict = null
}) {
  const selectedImageId = useReviewStore((s) => s.selectedImageId);
  const reload = useReviewStore((s) => s.reload);
  const mode = useReviewStore((s) => s.mode);
  const setMode = useReviewStore((s) => s.setMode);
  const threshold = useReviewStore((s) => s.threshold);
  const isEditing = useReviewStore((s) => Boolean(s.editSession));
  const updateEditSession = useReviewStore((s) => s.updateEditSession);
  const setError = useReviewStore((s) => s.setError);
  const setStatus = useReviewStore((s) => s.setStatus);
  const [review, setReview] = useState(null);
  const [finalMask, setFinalMask] = useState(null);
  const [draftFinalMask, setDraftFinalMask] = useState(null);
  const [finalMaskHistory, setFinalMaskHistory] = useState([]);
  const [previewSource, setPreviewSource] = useState('approved');
  const [approvedPreviewPixels, setApprovedPreviewPixels] = useState(null);

  const [annotations, setAnnotations] = useState([]);
  const [incompleteAnnotations, setIncompleteAnnotations] = useState([]);
  const [raterMaskPixels, setRaterMaskPixels] = useState(null);
  const [includedUserIds, setIncludedUserIds] = useState(new Set());
  const [hiddenIds, setHiddenIds] = useState(new Set());
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [currentImageUrl, setCurrentImageUrl] = useState('');

  const [loadingImage, setLoadingImage] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [warnings, setWarnings] = useState([]);

  const [workerReady, setWorkerReady] = useState(false);
  const [layers, setLayers] = useState(null);
  const [workPixelCount, setWorkPixelCount] = useState(1);
  const [classStats, setClassStats] = useState([]);
  const [isolatedData, setIsolatedData] = useState(null);
  const [probeResult, setProbeResult] = useState(null);

  const workerRef = useRef(null);
  const sessionIdRef = useRef(0);
  const layersReqIdRef = useRef(0);
  const isolateReqIdRef = useRef(0);
  const probeReqIdRef = useRef(0);
  const consensusEditReqRef = useRef(null);
  const exportJobRef = useRef(null);
  const annotationsRef = useRef([]);
  const hasPreviousDecisionRef = useRef(false);

  const callbacksRef = useRef({});
  useEffect(() => {
    callbacksRef.current = {
      setMode,
      setActiveClassId,
      setImages,
      setClasses,
      revokeBaseOverlayUrl,
      reportImageConflict,
      updateEditSession,
      setError,
      setStatus
    };
  });

  useEffect(() => {
    const worker = new Worker(
      new URL('../workers/segmentationReview.js', import.meta.url),
      { type: 'module' }
    );
    workerRef.current = worker;
    worker.onerror = () => {
      exportJobRef.current = null;
      consensusEditReqRef.current?.reject(new Error('Không thể tạo Final Mask. Hãy tải lại dữ liệu.'));
      consensusEditReqRef.current = null;
      setExporting(false);
      setWorkerReady(false);
      callbacksRef.current.setError('Không thể xử lý mask. Hãy tải lại trang để thử lại.');
    };

    worker.onmessage = async ({ data }) => {
      if (data.sessionId !== sessionIdRef.current) {
        data.fillBitmap?.close?.();
        data.conflictBitmap?.close?.();
        data.overlapBitmap?.close?.();
        return;
      }

      if (data.type === 'error') {
        if (data.operation === 'export' && exportJobRef.current?.requestId === data.requestId) {
          exportJobRef.current = null;
          setExporting(false);
          callbacksRef.current.setStatus('Xuất PNG thất bại.');
        }
        if (consensusEditReqRef.current?.requestId === data.requestId) {
          consensusEditReqRef.current.reject(new Error(data.error));
          consensusEditReqRef.current = null;
        }
        callbacksRef.current.setError(data.error);
        return;
      }

      if (data.type === 'loaded') {
        const pixelMap = Object.fromEntries(
          (data.raterMaskPixels || []).map((item) => [item.userId, item.maskPixels])
        );
        setRaterMaskPixels(pixelMap);
        if (!hasPreviousDecisionRef.current && annotationsRef.current.length > 0) {
          const nextIds = defaultIncludedRaterIds(annotationsRef.current, null, pixelMap);
          setIncludedUserIds(new Set(nextIds));
          const excluded = annotationsRef.current.filter(
            (ann) => !nextIds.includes(ann.userId) && !isExplicitNegativeAnnotation(ann)
          );
          if (excluded.length > 0) {
            const names = excluded.map((ann) => ann.username).join(', ');
            setWarnings((prev) => {
              const msg = `Đã tự động bỏ chọn ${excluded.length} bản gán rỗng (${names}) khỏi phép tính đồng thuận. Tick lại ở bảng bên phải nếu đó là phiếu âm tính chủ đích.`;
              return prev.includes(msg) ? prev : [...prev, msg];
            });
          }
        }
        if (data.classIds.length) {
          callbacksRef.current.setActiveClassId((id) => (
            id === ALL_CLASSES_ID || data.classIds.includes(id) ? id : ALL_CLASSES_ID
          ));
        }
        setWorkerReady(true);
        callbacksRef.current.setStatus(`Đã nạp ${data.raterCount} bản gán nhãn.`);
      } else if (data.type === 'layers') {
        if (data.requestId === layersReqIdRef.current) {
          setLayers({
            fillBitmap: layerBitmap(data, 'fill'),
            conflictBitmap: layerBitmap(data, 'conflict'),
            overlapBitmap: layerBitmap(data, 'overlap'),
            displayKey: data.displayKey,
            analysis: data.analysis,
            stats: data.stats,
            imageHasConflict: data.imageHasConflict,
            selectionKey: data.selectionKey,
            threshold: data.threshold
          });
          setClassStats(data.stats?.perClass || []);
          if (data.stats?.workPixels) {
            setWorkPixelCount(data.stats.workPixels);
          }
        } else {
          data.fillBitmap?.close?.();
          data.conflictBitmap?.close?.();
          data.overlapBitmap?.close?.();
        }
      } else if (data.type === 'isolate') {
        if (data.requestId === isolateReqIdRef.current) {
          setIsolatedData({
            contours: data.contours,
            majorityPath: data.majorityPath,
            perUser: data.perUser,
            selectionKey: data.selectionKey,
            classId: data.classId
          });
        }
      } else if (data.type === 'probe') {
        if (data.requestId === probeReqIdRef.current) {
          setProbeResult(data);
        }
      } else if (data.type === 'consensus-regions') {
        if (consensusEditReqRef.current?.requestId === data.requestId) {
          const pending = consensusEditReqRef.current;
          consensusEditReqRef.current = null;
          pending.resolve(data);
        }
      } else if (exportJobRef.current?.requestId === data.requestId) {
        if (data.type === 'export-progress') {
          callbacksRef.current.setStatus(`Đang xử lý dải ảnh: ${Math.round(data.progress * 100)}%...`);
        } else if (data.type === 'export') {
          downloadBlob(data.blob, exportJobRef.current.filename);
          exportJobRef.current = null;
          setExporting(false);
          const exportMsg = data.empty
            ? 'Đã xuất PNG tham khảo toàn nền. Không có nhãn nào đạt đa số.'
            : 'Đã xuất PNG tham khảo 16-bit theo kích thước ảnh gốc.';
          callbacksRef.current.setStatus(exportMsg);
          toast.success(exportMsg);
        }
      }
    };

    return () => {
      worker.terminate();
      callbacksRef.current.revokeBaseOverlayUrl();
    };
  }, []);

  useEffect(() => () => {
    layers?.fillBitmap?.close?.();
    layers?.conflictBitmap?.close?.();
    layers?.overlapBitmap?.close?.();
  }, [layers]);

  useEffect(() => {
    const controller = new AbortController();
    const session = ++sessionIdRef.current;
    exportJobRef.current = null;
    consensusEditReqRef.current = null;
    let releaseImage = null;

    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      setLoadingImage(Boolean(selectedImageId));
      setCurrentImageUrl('');
      setWorkerReady(false);
      setExporting(false);
      setLayers(null);
      setClassStats([]);
      setIsolatedData(null);
      setReview(null);
      setFinalMask(null);
      setDraftFinalMask(null);
      setFinalMaskHistory([]);
      setApprovedPreviewPixels(null);
      callbacksRef.current.revokeBaseOverlayUrl();
      callbacksRef.current.updateEditSession(null);
      setAnnotations([]);
      setIncompleteAnnotations([]);
      annotationsRef.current = [];
      hasPreviousDecisionRef.current = false;
      setHiddenIds(new Set());
      setRaterMaskPixels(null);
      setIncludedUserIds(new Set());
      setImageSize({ width: 0, height: 0 });
      setProbeResult(null);
      callbacksRef.current.setError('');
      setWarnings([]);
    });

    if (!selectedImageId) return () => controller.abort();

    loadWithImageAsset({
      signal: controller.signal,
      loadMetadata: async (signal) => {
        const data = await api(`/segmentation/review/images/${selectedImageId}`, { signal });
        return parseReviewImage(data, selectedImageId);
      },
      acquireAsset: (signal) => acquireImageBlobUrl(selectedImageId, signal)
    })
      .then(async ({ metadata: data, asset, releaseAsset }) => {
        releaseImage = releaseAsset;
        const size = await naturalSize(asset.url);
        if (controller.signal.aborted) {
          releaseAsset();
          releaseImage = null;
          return;
        }
        setCurrentImageUrl(asset.url);
        setImageSize(size);

        const validAnns = [];
        const warnList = [];

        (data.annotations || []).forEach((ann) => {
          if (!fitsImage(ann, size)) {
            warnList.push(
              `Bản gán của "${ann.username}" có kích thước (${ann.width}×${ann.height}) không khớp ảnh gốc (${size.width}×${size.height}) và đã được bỏ qua.`
            );
          } else {
            validAnns.push(ann);
          }
        });

        setWarnings(warnList);
        callbacksRef.current.setClasses(data.classes);
        annotationsRef.current = validAnns;
        setAnnotations(validAnns);
        setIncompleteAnnotations(data.incompleteAnnotations || []);
        const rev = data.review;
        const previousRaters = rev.status === rev.decision?.status && rev.decision.raters;
        hasPreviousDecisionRef.current = Boolean(Array.isArray(previousRaters) && previousRaters.length > 0);
        const initialIncluded = defaultIncludedRaterIds(validAnns, previousRaters || null);
        if (!hasPreviousDecisionRef.current && initialIncluded.length < validAnns.length) {
          const excludedNames = validAnns
            .filter((ann) => !initialIncluded.includes(ann.userId) && !isExplicitNegativeAnnotation(ann))
            .map((ann) => ann.username)
            .join(', ');
          if (excludedNames) {
            warnList.push(
              `Đã tự động bỏ chọn ${validAnns.length - initialIncluded.length} bản gán rỗng (${excludedNames}) khỏi phép tính đồng thuận. Tick lại ở bảng bên phải nếu đó là phiếu âm tính chủ đích.`
            );
            setWarnings([...warnList]);
          }
        }
        setIncludedUserIds(new Set(initialIncluded));
        setReview({ ...rev, imageId: selectedImageId });
        setFinalMask(data.finalMask || null);
        setDraftFinalMask(data.draftFinalMask || null);
        setFinalMaskHistory(data.finalMaskHistory || []);
        setPreviewSource(data.finalMask ? 'approved' : 'reference');
        const nextRaterIds = [];
        const seenCompleted = new Set();
        for (const ann of data.annotations || []) {
          const uid = String(ann.userId);
          if (seenCompleted.has(uid)) continue;
          seenCompleted.add(uid);
          nextRaterIds.push(ann.userId);
        }
        const nextValidCount = Number.isInteger(data.validRaterCount) && data.validRaterCount >= 0
          ? data.validRaterCount
          : nextRaterIds.length;
        const nextIncompleteCount = Number.isInteger(data.incompleteRaterCount) && data.incompleteRaterCount >= 0
          ? data.incompleteRaterCount
          : new Set(
              (data.incompleteAnnotations || [])
                .map((ann) => String(ann.userId))
                .filter((uid) => !seenCompleted.has(uid))
            ).size;
        callbacksRef.current.setImages((items) =>
          items.map((image) =>
            image._id === selectedImageId &&
            (
              image.snapshot !== rev.snapshot ||
              image.reviewStatus !== rev.status ||
              image.validRaterCount !== nextValidCount ||
              image.incompleteRaterCount !== nextIncompleteCount
            )
              ? {
                  ...image,
                  snapshot: rev.snapshot,
                  reviewStatus: rev.status,
                  raterIds: nextRaterIds,
                  validRaterCount: nextValidCount,
                  incompleteRaterCount: nextIncompleteCount
                }
              : image
          )
        );
        callbacksRef.current.setMode('consensus');
        callbacksRef.current.setActiveClassId(ALL_CLASSES_ID);

        workerRef.current?.postMessage({
          type: 'load',
          sessionId: session,
          width: size.width,
          height: size.height,
          annotations: validAnns,
          classes: data.classes
        });
      })
      .catch((err) => {
        if (releaseImage) {
          releaseImage();
          releaseImage = null;
        }
        if (err.name !== 'AbortError' && !controller.signal.aborted) {
          callbacksRef.current.setError(err.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingImage(false);
      });

    return () => {
      controller.abort();
      if (releaseImage) {
        releaseImage();
        releaseImage = null;
      }
    };
  }, [selectedImageId, reload]);

  // Load approved FinalMask 16-bit pixels for preview tab when available
  useEffect(() => {
    if (mode !== 'preview' || !finalMask || previewSource !== 'approved' || !selectedImageId) {
      return undefined;
    }
    const controller = new AbortController();
    fetchDecodedFinalMaskPng({
      imageId: selectedImageId,
      version: finalMask.version,
      token: localStorage.getItem('token'),
      signal: controller.signal,
      errorMessage: 'Không tải được bản xem trước Final Mask.'
    })
      .then((decoded) => {
        if (!controller.signal.aborted) setApprovedPreviewPixels(decoded.pixels);
      })
      .catch((err) => {
        if (err.name !== 'AbortError' && !controller.signal.aborted) {
          console.error('Lỗi tải preview Final Mask:', err);
          setApprovedPreviewPixels(null);
        }
      });
    return () => controller.abort();
  }, [mode, finalMask, previewSource, selectedImageId]);

  const selectionKey = useMemo(() => [...includedUserIds].sort().join(','), [includedUserIds]);

  const visibleUserIds = useMemo(() => [...includedUserIds].filter(id => !hiddenIds.has(id)), [includedUserIds, hiddenIds]);
  const displayKey = JSON.stringify([activeClassId, visibleUserIds, threshold]);
  const toggleVisibility = (id) => setHiddenIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  useEffect(() => {
    if (!workerReady || !workerRef.current || isEditing) return;

    const userIds = Array.from(includedUserIds);

    if (activeClassId !== null && activeClassId !== undefined && activeClassId !== '') {
      const reqId = ++layersReqIdRef.current;
      workerRef.current.postMessage({
        type: 'layers',
        classId: activeClassId,
        visibleUserIds,
        displayKey,
        sessionId: sessionIdRef.current,
        requestId: reqId,
        includedUserIds: userIds,
        selectionKey,
        threshold
      });
    }
  }, [workerReady, threshold, includedUserIds, activeClassId, selectionKey, isEditing, displayKey, visibleUserIds]);

  // Report current image conflict state back to the lazy conflict scanner (zero extra HTTP requests).
  // Uses the exact same canonical predicate (hasVoteConflict over all completed raters) as hasReviewConflict.
  useEffect(() => {
    if (!reportImageConflict || !review || !layers || review.imageId !== selectedImageId) return;
    if (layers.threshold !== threshold) return;
    if (annotations.length < 2 || typeof layers.imageHasConflict !== 'boolean') return;
    reportImageConflict(selectedImageId, review.snapshot, threshold, layers.imageHasConflict);
  }, [reportImageConflict, review, layers, selectedImageId, threshold, annotations.length]);

  useEffect(() => {
    if (workerReady && workerRef.current && !isEditing && mode === 'isolated' && activeClassId && activeClassId !== ALL_CLASSES_ID) {
      const reqId = ++isolateReqIdRef.current;
      workerRef.current.postMessage({
        type: 'isolate',
        sessionId: sessionIdRef.current,
        requestId: reqId,
        classId: activeClassId,
        selectionKey,
        includedUserIds: [...includedUserIds]
      });
    }
  }, [workerReady, mode, includedUserIds, activeClassId, selectionKey, isEditing]);

  const handleProbe = useCallback((x, y) => {
    if (!workerReady || !workerRef.current || mode !== 'consensus' || useReviewStore.getState().editSession) return;
    const reqId = ++probeReqIdRef.current;
    workerRef.current.postMessage({
      type: 'probe',
      sessionId: sessionIdRef.current,
      requestId: reqId,
      x,
      y,
      includedUserIds: visibleUserIds,
      classId: activeClassId,
      displayKey
    });
  }, [workerReady, mode, visibleUserIds, activeClassId, displayKey]);

  const handleToggleRater = (userId) => {
    if (hiddenIds.has(userId)) toggleVisibility(userId);
    setIncludedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const handleSelectAllRaters = () => {
    setHiddenIds(new Set());
    if (includedUserIds.size === annotations.length) {
      setIncludedUserIds(new Set());
    } else {
      setIncludedUserIds(new Set(annotations.map((a) => a.userId)));
    }
  };

  const requestConsensusRegions = (requestId, userIds) => new Promise((resolve, reject) => {
    consensusEditReqRef.current = { requestId, resolve, reject };
    workerRef.current.postMessage({
      type: 'consensus-regions',
      sessionId: sessionIdRef.current,
      requestId,
      includedUserIds: userIds
    });
  });

  const startReferencePngExport = (requestId, filename, userIds) => {
    if (!workerRef.current || exportJobRef.current) return false;
    setExporting(true);
    exportJobRef.current = { requestId, filename };
    workerRef.current.postMessage({
      type: 'export',
      sessionId: sessionIdRef.current,
      requestId,
      includedUserIds: userIds
    });
    return true;
  };

  return {
    review,
    setReview,
    finalMask,
    setFinalMask,
    draftFinalMask,
    setDraftFinalMask,
    finalMaskHistory,
    setFinalMaskHistory,
    previewSource,
    setPreviewSource,
    approvedPreviewPixels,
    annotations,
    incompleteAnnotations,
    raterMaskPixels,
    includedUserIds,
    selectionKey,
    imageSize,
    currentImageUrl,
    loadingImage,
    exporting,
    warnings,
    workerReady,
    layers: layers?.displayKey === displayKey && layers.selectionKey === selectionKey ? layers : null,
    visibleUserIds,
    toggleVisibility,
    workPixelCount,
    classStats,
    isolatedData: isolatedData?.classId === activeClassId && isolatedData?.selectionKey === selectionKey ? isolatedData : null,
    probeResult: probeResult?.displayKey === displayKey ? probeResult : null,
    handleProbe,
    handleToggleRater,
    handleSelectAllRaters,
    requestConsensusRegions,
    startReferencePngExport
  };
}
