import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  ScanSearch,
  Users,
  Layers,
  Filter,
  Loader2,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Search
} from 'lucide-react';
import Navigation from '../components/Navigation';
import ReviewViewport from '../components/review/ReviewViewport';
import ReviewPanel from '../components/review/ReviewPanel';
import ReviewDecision from '../components/review/ReviewDecision';
import useConflictFilter from '../components/review/useConflictFilter';
import SavedSegmentationPreview from '../components/SavedSegmentationPreview';
import { downloadBlob } from '../utils/segmentation';

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${localStorage.getItem('token')}`,
      ...options.headers
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.message || `Yêu cầu thất bại (${response.status}).`), {
      status: response.status
    });
  }
  return data;
}

const imageUrl = (image) => (image?.path || '').replace(/^http:\/\/minio:9000/, '/minio-storage');

const naturalSize = (url) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () =>
      reject(new Error('Không tải được ảnh từ MinIO. Hãy kiểm tra kết nối mạng hoặc định dạng ảnh.'));
    img.src = url;
  });

const reviewLabels = {
  pending: 'Chờ duyệt',
  approved: 'Đã duyệt',
  changes_requested: 'Yêu cầu sửa',
  unlabeled: 'Chưa có bản gán'
};

const fitsImage = (ann, size) => ann.width === size.width && ann.height === size.height;

async function loadConflictCandidate(image, signal) {
  const data = await api(`/segmentation/review/images/${image._id}`, { signal });
  // Use the stored size during a scan so the queue does not download every original image.
  const size = data.annotations[0];
  if (!size || !data.annotations.every((ann) => fitsImage(ann, size))) {
    throw new Error('Các bản gán có kích thước khác nhau.');
  }
  return { annotations: data.annotations, width: size.width, height: size.height, classCount: data.classes.length };
}

export default function SegmentationReview() {
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [images, setImages] = useState([]);
  const [selectedImageId, setSelectedImageId] = useState('');
  const [classes, setClasses] = useState([]);
  const [activeClassId, setActiveClassId] = useState(null);

  const [mode, setMode] = useState('consensus');
  const [threshold, setThreshold] = useState(0.7);
  const [fillOpacity, setFillOpacity] = useState(0.5);
  const [showHatching, setShowHatching] = useState(true);

  const [filterMinTwoRaters, setFilterMinTwoRaters] = useState(false);
  const [reviewFilter, setReviewFilter] = useState('all');
  const [conflictOnly, setConflictOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [reload, setReload] = useState(0);
  const [review, setReview] = useState(null);
  const [savingReview, setSavingReview] = useState(false);

  const [annotations, setAnnotations] = useState([]);
  const [includedUserIds, setIncludedUserIds] = useState(new Set());
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });

  const [loadingList, setLoadingList] = useState(false);
  const [loadingImage, setLoadingImage] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState([]);
  const [status, setStatus] = useState('Chọn dataset và ảnh để bắt đầu duyệt.');

  // Worker state
  const workerRef = useRef(null);
  const viewportRef = useRef(null);
  const sessionIdRef = useRef(0);
  const layersReqIdRef = useRef(0);
  const isolateReqIdRef = useRef(0);
  const probeReqIdRef = useRef(0);
  const exportJob = useRef(null);
  const decisionInFlight = useRef(false);

  const [workerReady, setWorkerReady] = useState(false);
  const [layers, setLayers] = useState(null);
  const [workPixelCount, setWorkPixelCount] = useState(1);
  const [classStats, setClassStats] = useState([]);
  const [isolatedData, setIsolatedData] = useState(null);
  const [probeResult, setProbeResult] = useState(null);

  const currentImage = images.find((img) => img._id === selectedImageId);
  const currentImageUrl = imageUrl(currentImage);
  const matchingImages = useMemo(() => images.filter((image) =>
    image.filename.toLowerCase().includes(search.toLowerCase()) &&
    (!filterMinTwoRaters || image.raterIds.length >= 2) &&
    (reviewFilter === 'all' || image.reviewStatus === reviewFilter)
  ), [images, search, filterMinTwoRaters, reviewFilter]);
  const conflictCandidates = useMemo(() =>
    matchingImages.filter((image) => image.raterIds.length >= 2), [matchingImages]);
  const scan = useConflictFilter(conflictOnly, conflictCandidates, threshold, loadConflictCandidate);
  const scanning = conflictOnly && conflictCandidates.length > (scan?.checked || 0);
  const filteredImages = useMemo(() => conflictOnly
    ? matchingImages.filter((image) => scan?.matches.has(image._id))
    : matchingImages, [conflictOnly, matchingImages, scan]);
  const currentIndex = filteredImages.findIndex((image) => image._id === selectedImageId);
  const currentReview = review?.imageId === selectedImageId ? review : null;
  const canUseMask = Boolean(currentReview && workerReady && includedUserIds.size);
  const previewAnnotations = useMemo(() =>
    annotations.filter((item) => includedUserIds.has(item.userId)), [annotations, includedUserIds]);
  const selectionKey = [...includedUserIds].sort().join(',');
  const previewImage = useMemo(() => currentImage && ({ ...imageSize, classes, imageId: currentImage._id,
    filename: currentImage.filename }), [currentImage, imageSize, classes]);

  useEffect(() => {
    if (loadingList || scanning || savingReview || currentIndex >= 0) return;
    const next = filteredImages.find((image) => image.reviewStatus === 'pending') || filteredImages[0];
    queueMicrotask(() => setSelectedImageId(next?._id || ''));
  }, [currentIndex, filteredImages, loadingList, scanning, savingReview]);

  // Keyboard shortcuts (1: Mode 3, 2: Mode 2, F: Fit, Left/Right: Navigate)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || decisionInFlight.current) return;
      if (e.key === '1') {
        setMode('consensus');
      } else if (e.key === '2') {
        setMode('isolated');
      } else if (e.key === '3') {
        setMode('preview');
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        viewportRef.current?.fit();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (currentIndex > 0) {
          setSelectedImageId(filteredImages[currentIndex - 1]._id);
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (currentIndex >= 0 && currentIndex < filteredImages.length - 1) {
          setSelectedImageId(filteredImages[currentIndex + 1]._id);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentIndex, filteredImages]);

  // 1) Fetch project list on mount
  useEffect(() => {
    const controller = new AbortController();
    api('/projects', { signal: controller.signal })
      .then((items) => {
        setProjects(items);
        if (items.length > 0) setSelectedProjectId(items[0]._id);
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      });
    return () => controller.abort();
  }, []);

  // 2) Fetch review project images & metadata
  useEffect(() => {
    if (!selectedProjectId) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      setLoadingList(true);
      setError('');
    });

    api(`/segmentation/review/projects/${selectedProjectId}`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setImages(data.images || []);
        setClasses(data.classes || []);
        if (data.classes?.length > 0) {
          setActiveClassId(data.classes[0].id);
        }
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingList(false);
      });

    return () => controller.abort();
  }, [selectedProjectId, reload]);

  // 3) Create Web Worker
  useEffect(() => {
    const worker = new Worker(
      new URL('../workers/segmentationReview.js', import.meta.url),
      { type: 'module' }
    );
    workerRef.current = worker;
    worker.onerror = () => {
      exportJob.current = null;
      setExporting(false);
      setWorkerReady(false);
      setError('Không thể xử lý mask. Hãy tải lại trang để thử lại.');
    };

    worker.onmessage = ({ data }) => {
      if (data.sessionId !== sessionIdRef.current) {
        data.fillBitmap?.close();
        data.conflictBitmap?.close();
        return;
      }

      if (data.type === 'error') {
        if (data.operation === 'export' && exportJob.current?.requestId === data.requestId) {
          exportJob.current = null;
          setExporting(false);
          setStatus('Xuất PNG thất bại.');
        }
        setError(data.error);
        return;
      }

      if (data.type === 'loaded') {
        setWorkerReady(true);
        setStatus(`Đã nạp ${data.raterCount} bản gán nhãn.`);
      } else if (data.type === 'layers') {
        if (data.requestId === layersReqIdRef.current) {
          setLayers({
            fillBitmap: data.fillBitmap,
            conflictBitmap: data.conflictBitmap,
            selectionKey: data.selectionKey,
            threshold: data.threshold
          });
          setClassStats(data.stats?.perClass || []);
          if (data.stats?.workPixels) {
            setWorkPixelCount(data.stats.workPixels);
          }
        } else {
          data.fillBitmap?.close();
          data.conflictBitmap?.close();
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
      } else if (exportJob.current?.requestId === data.requestId) {
        if (data.type === 'export-progress') {
          setStatus(`Đang xử lý dải ảnh: ${Math.round(data.progress * 100)}%...`);
        } else if (data.type === 'export') {
          downloadBlob(data.blob, exportJob.current.filename);
          exportJob.current = null;
          setExporting(false);
          setStatus(data.empty ? 'Đã xuất PNG toàn nền. Không có nhãn nào đạt đa số.' : 'Đã xuất mask 16-bit theo kích thước ảnh gốc.');
        }
      }
    };

    return () => {
      worker.terminate();
    };
  }, []);

  useEffect(() => () => {
    layers?.fillBitmap?.close();
    layers?.conflictBitmap?.close();
  }, [layers]);

  // 4) Load selected image data
  useEffect(() => {
    const controller = new AbortController();
    const session = ++sessionIdRef.current;
    exportJob.current = null;
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      setLoadingImage(Boolean(selectedImageId && currentImageUrl));
      setWorkerReady(false);
      setExporting(false);
      setLayers(null);
      setClassStats([]);
      setIsolatedData(null);
      setReview(null);
      setAnnotations([]);
      setIncludedUserIds(new Set());
      setImageSize({ width: 0, height: 0 });
      setProbeResult(null);
      setError('');
      setWarnings([]);
    });

    if (!selectedImageId || !currentImageUrl) return () => controller.abort();

    Promise.all([
      api(`/segmentation/review/images/${selectedImageId}`, { signal: controller.signal }),
      naturalSize(currentImageUrl)
    ])
      .then(([data, size]) => {
        if (controller.signal.aborted) return;
        setImageSize(size);

        // Filter out annotations with dimension mismatch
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
        setClasses(data.classes);
        setAnnotations(validAnns);
        const review = data.review;
        const previousRaters = review.status === review.decision?.status && review.decision.raters;
        setIncludedUserIds(new Set(validAnns.filter((ann) =>
          !previousRaters || previousRaters.some((item) => item.userId === ann.userId)).map((ann) => ann.userId)));
        setReview({ ...review, imageId: selectedImageId });
        setImages((items) => items.map((image) => image._id === selectedImageId &&
          (image.snapshot !== review.snapshot || image.reviewStatus !== review.status)
          ? { ...image, snapshot: review.snapshot, reviewStatus: review.status, raterIds: data.annotations.map((ann) => ann.userId) }
          : image));
        if (validAnns.length === 1) setMode('preview');
        else if (!validAnns.length) setMode('consensus');

        // Send to worker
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
        if (err.name !== 'AbortError' && !controller.signal.aborted) {
          setError(err.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingImage(false);
      });

    return () => controller.abort();
  }, [selectedImageId, currentImageUrl, reload]);

  // 5) Request layers or isolated contours when parameters change
  useEffect(() => {
    if (!workerReady || !workerRef.current) return;

    const userIds = Array.from(includedUserIds);

    if (mode === 'consensus') {
      const reqId = ++layersReqIdRef.current;
      workerRef.current.postMessage({
        type: 'layers',
        sessionId: sessionIdRef.current,
        requestId: reqId,
        includedUserIds: userIds,
        selectionKey,
        threshold
      });
    } else if (mode === 'isolated' && activeClassId) {
      const reqId = ++isolateReqIdRef.current;
      workerRef.current.postMessage({
        type: 'isolate',
        sessionId: sessionIdRef.current,
        requestId: reqId,
        classId: activeClassId,
        selectionKey,
        includedUserIds: userIds
      });
    }
  }, [workerReady, mode, threshold, includedUserIds, activeClassId, selectionKey]);

  // Hover probe in mode 3
  const handleProbe = useCallback(
    (x, y) => {
      if (!workerReady || !workerRef.current || mode !== 'consensus') return;
      const reqId = ++probeReqIdRef.current;
      workerRef.current.postMessage({
        type: 'probe',
        sessionId: sessionIdRef.current,
        requestId: reqId,
        x,
        y,
        includedUserIds: Array.from(includedUserIds)
      });
    },
    [workerReady, mode, includedUserIds]
  );

  // Toggle single rater
  const handleToggleRater = (userId) => {
    setIncludedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  // Select all or none
  const handleSelectAllRaters = () => {
    if (includedUserIds.size === annotations.length) {
      setIncludedUserIds(new Set());
    } else {
      setIncludedUserIds(new Set(annotations.map((a) => a.userId)));
    }
  };

  // Export consensus PNG (full-res)
  const handleExportPng = () => {
    if (!workerRef.current || !canUseMask || exportJob.current) return;
    setExporting(true);
    setStatus('Đang tổng hợp mask đồng thuận full-resolution...');
    const requestId = crypto.randomUUID?.() || String(Date.now());
    exportJob.current = { requestId, filename: `${currentImage.filename.replace(/\.[^/.]+$/, '')}_consensus_ids_16bit.png` };
    workerRef.current.postMessage({
      type: 'export',
      sessionId: sessionIdRef.current,
      requestId,
      includedUserIds: Array.from(includedUserIds)
    });
  };

  // Export consensus JSON report
  const handleExportJson = () => {
    if (!canUseMask) return;

    const includedList = annotations.filter((a) => includedUserIds.has(a.userId));
    const baseName = (currentImage?.filename || 'image').replace(/\.[^/.]+$/, '');

    const payload = {
      datasetId: selectedProjectId,
      imageId: currentImage._id,
      filename: currentImage.filename,
      exportedAt: new Date().toISOString(),
      dimensions: { width: imageSize.width, height: imageSize.height },
      reviewStatus: currentReview.status,
      annotationSnapshot: currentReview.snapshot,
      consensusRule: 'Majority (> 50% of active raters)',
      activeRatersCount: includedList.length,
      threshold,
      raters: includedList.map((a) => ({
        userId: a.userId,
        username: a.username,
        revision: a.revision,
        updatedAt: a.updatedAt
      })),
      classCatalog: classes,
      classStatistics: layers?.threshold === threshold && layers.selectionKey === selectionKey ? classStats : null,
      isolatedMetricsByClass: isolatedData?.classId === activeClassId && isolatedData.selectionKey === selectionKey
        ? { [activeClassId]: isolatedData.perUser } : {}
    };

    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `${baseName}_consensus_report.json`
    );
    setStatus('Đã xuất báo cáo đồng thuận JSON.');
  };

  const nextPending = !scanning && [...filteredImages.slice(currentIndex + 1), ...filteredImages.slice(0, currentIndex)]
    .find((image) => image._id !== selectedImageId && image.reviewStatus === 'pending');

  const saveDecision = async (status, note) => {
    if (!canUseMask || decisionInFlight.current) return;
    decisionInFlight.current = true;
    setSavingReview(true);
    setError('');
    const nextImage = status === 'approved' ? nextPending : null;
    try {
      const saved = await api(`/segmentation/review/images/${selectedImageId}`, {
        method: 'PUT',
        body: JSON.stringify({ status, note, snapshot: currentReview.snapshot, version: currentReview.version,
          raterIds: Array.from(includedUserIds) })
      });
      setReview({ ...saved, imageId: selectedImageId });
      setImages((items) => items.map((image) => image._id === selectedImageId ? { ...image, reviewStatus: saved.status } : image));
      setStatus(nextImage ? `Đã duyệt. Đang mở ${nextImage.filename}.` : `Đã lưu: ${reviewLabels[saved.status]}.`);
      if (nextImage) setSelectedImageId(nextImage._id);
    } catch (failure) {
      setError(failure.message);
    } finally {
      decisionInFlight.current = false;
      setSavingReview(false);
    }
  };

  return (
    <div className="flex h-screen bg-gray-100 overflow-hidden">
      <Navigation />

      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Top Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 bg-white border-b border-gray-200 px-4 py-2.5 z-10">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="flex items-center gap-2 font-semibold text-gray-800 text-sm">
              <ScanSearch size={20} className="text-blue-600 shrink-0" />
              <span>Duyệt Segmentation</span>
            </h1>
            <span className="text-gray-300">|</span>
            <div className="flex items-center bg-gray-100 p-0.5 rounded-lg border border-gray-200 text-xs">
              <button
                onClick={() => setMode('consensus')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md font-medium transition-all ${
                  mode === 'consensus'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Layers size={14} />
                <span>Bản đồ đồng thuận</span>
              </button>
              <button
                onClick={() => setMode('isolated')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md font-medium transition-all ${
                  mode === 'isolated'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Filter size={14} />
                <span>Lọc theo nhãn</span>
              </button>
              <button
                onClick={() => setMode('preview')}
                className={`px-3 py-1 rounded-md font-medium ${mode === 'preview' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}
              >
                Xem trước PNG sẽ xuất
              </button>
            </div>
          </div>

          <div className="text-xs text-gray-500 truncate">
            {projects.find((p) => p._id === selectedProjectId)?.name || 'Dataset'}
            {currentImage ? ` / ${currentImage.filename}` : ''}
          </div>
        </header>

        {/* Warning & Error alerts */}
        {error && (
          <div className="px-4 py-2 bg-red-50 border-b border-red-200 text-red-700 text-xs flex items-center justify-between">
            <span>{error}</span>
            <div className="flex gap-3 shrink-0">
              <button onClick={() => setReload((value) => value + 1)} className="underline" disabled={savingReview}>Tải lại dữ liệu</button>
              <button onClick={() => setError('')} className="underline">Đóng</button>
            </div>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-amber-800 text-xs space-y-1">
            {warnings.map((w, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <AlertTriangle size={13} className="shrink-0 text-amber-600" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {/* Main 3-column layout */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Column: Dataset & Image list */}
          <aside className="w-60 flex-shrink-0 flex flex-col bg-white border-r border-gray-200 text-sm">
            <div className="p-3 border-b border-gray-200 space-y-2">
              <label htmlFor="review-dataset" className="block text-xs text-gray-500 font-medium">Bộ dữ liệu</label>
              <select
                id="review-dataset"
                value={selectedProjectId}
                disabled={savingReview}
                onChange={(e) => {
                  setImages([]);
                  setSelectedImageId('');
                  setSelectedProjectId(e.target.value);
                }}
                className="w-full rounded border border-gray-300 p-1.5 text-xs bg-white text-gray-800"
              >
                {projects.map((p) => (
                  <option key={p._id} value={p._id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-2 text-gray-400" />
                <input
                  type="text"
                  placeholder="Tìm tên ảnh..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-8 pr-2 py-1.5 rounded border border-gray-200 text-xs text-gray-800 placeholder-gray-400"
                />
              </div>

              <label className="block text-xs text-gray-600">
                Trạng thái duyệt
                <select value={reviewFilter} onChange={(e) => setReviewFilter(e.target.value)} disabled={savingReview}
                  className="mt-1 w-full rounded border border-gray-300 p-1.5 text-xs bg-white">
                  <option value="all">Tất cả trạng thái</option>
                  {Object.entries(reviewLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer">
                <input type="checkbox" checked={conflictOnly} disabled={savingReview}
                  onChange={(e) => setConflictOnly(e.target.checked)} className="accent-blue-600" />
                Có xung đột
              </label>
              {conflictOnly && <p className="text-[11px] text-gray-500">So sánh tất cả bản gán ở độ phân giải xem trước, ngưỡng {Math.round(threshold * 100)}%.
                {scanning && ` Đang kiểm tra ${scan?.checked || 0}/${conflictCandidates.length} ảnh…`}
                {scan?.failed > 0 && ` Có ${scan.failed} ảnh chưa kiểm tra được.`}
              </p>}
              <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={filterMinTwoRaters}
                  onChange={(e) => setFilterMinTwoRaters(e.target.checked)}
                  className="accent-blue-600 rounded"
                />
                <span>Chỉ ảnh có ≥ 2 người gán</span>
              </label>
            </div>

            <div className="flex items-center justify-between px-3 py-2 bg-gray-50 border-b border-gray-200 text-xs text-gray-500">
              <span className="font-medium">Danh sách ảnh</span>
              <span>{filteredImages.length} ảnh</span>
            </div>

            {/* Images List */}
            <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
              {loadingList || (scanning && !filteredImages.length) ? (
                <p className="p-3 text-xs text-gray-400 flex items-center gap-1.5">
                  <Loader2 size={14} className="animate-spin" />
                  {loadingList ? 'Đang tải danh sách...' : 'Đang tìm ảnh có xung đột...'}
                </p>
              ) : filteredImages.length === 0 ? (
                <p className="p-3 text-xs text-gray-400 italic">Không tìm thấy ảnh phù hợp.</p>
              ) : (
                filteredImages.map((img) => {
                  const raterCount = (img.raterIds || []).length;
                  const isSelected = img._id === selectedImageId;

                  return (
                    <button
                      key={img._id}
                      disabled={savingReview}
                      onClick={() => setSelectedImageId(img._id)}
                      className={`w-full flex items-center justify-between p-2 rounded text-left border transition-all ${
                        isSelected
                          ? 'bg-blue-50 border-blue-300 shadow-sm'
                          : 'border-transparent hover:bg-gray-50'
                      }`}
                    >
                      <div className="min-w-0 pr-1">
                        <span className="block truncate text-xs font-medium text-gray-800">
                          {img.filename}
                        </span>
                        <span className="block text-[10px] text-gray-400 mt-0.5">
                          {reviewLabels[img.reviewStatus]}{raterCount > 0 && ` · ${raterCount} người gán`}
                        </span>
                      </div>

                      <span
                        className={`text-[11px] px-1.5 py-0.5 rounded font-mono font-medium flex items-center gap-1 shrink-0 ${
                          raterCount >= 2
                            ? 'bg-green-100 text-green-800'
                            : raterCount === 1
                            ? 'bg-blue-100 text-blue-700'
                            : 'bg-gray-100 text-gray-400'
                        }`}
                        title={`${raterCount} người gán`}
                      >
                        <Users size={11} />
                        {raterCount}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {/* Prev/Next buttons */}
            <div className="flex items-center justify-between p-2 border-t border-gray-200 bg-gray-50 text-xs">
              <button
                disabled={savingReview || currentIndex <= 0}
                onClick={() => setSelectedImageId(filteredImages[currentIndex - 1]._id)}
                className="p-1 rounded text-gray-600 hover:bg-gray-200 disabled:opacity-30"
                title="Ảnh trước"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="text-[11px] text-gray-500 font-mono">
                {`${currentIndex + 1} / ${filteredImages.length}`}
              </span>
              <button
                disabled={savingReview || currentIndex < 0 || currentIndex >= filteredImages.length - 1}
                onClick={() => setSelectedImageId(filteredImages[currentIndex + 1]._id)}
                className="p-1 rounded text-gray-600 hover:bg-gray-200 disabled:opacity-30"
                title="Ảnh kế tiếp"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </aside>

          {/* Center Column: Viewport */}
          {loadingImage ? (
            <main className="flex-1 flex items-center justify-center bg-gray-900 text-white text-xs">
              <Loader2 size={24} className="animate-spin mr-2 text-blue-500" />
              Đang nạp ảnh và dữ liệu annotation...
            </main>
          ) : currentReview && mode === 'preview' ? (
            <main className="flex-1 min-w-0 overflow-auto bg-gray-100">
              {canUseMask ? <SavedSegmentationPreview
                key={`${selectedImageId}:${currentReview.snapshot}:${selectionKey}`}
                annotation={previewImage} imageUrl={currentImageUrl} consensus={previewAnnotations}
              /> : <p className="p-4 text-sm text-gray-600">Chọn ít nhất một bản gán hợp lệ để xem trước PNG.</p>}
            </main>
          ) : currentReview && imageSize.width > 0 ? (
            <ReviewViewport
              ref={viewportRef}
              imageUrl={currentImageUrl}
              width={imageSize.width}
              height={imageSize.height}
              mode={mode}
              layers={layers}
              fillOpacity={fillOpacity}
              showHatching={showHatching}
              threshold={threshold}
              isolatedData={isolatedData}
              activeClass={activeClassId}
              raters={annotations}
              onProbe={handleProbe}
              probeResult={probeResult}
              onConflictClick={(cid) => {
                setActiveClassId(cid);
                setMode('isolated');
              }}
              classes={classes}
            />
          ) : (
            <main className="flex-1 flex items-center justify-center bg-gray-900 text-gray-400 text-xs">
              Chọn dataset và ảnh để bắt đầu duyệt đồng thuận.
            </main>
          )}

          {/* Right Column: ReviewPanel */}
          <ReviewPanel
            mode={mode}
            setMode={setMode}
            raters={annotations}
            includedUserIds={includedUserIds}
            onToggleRater={handleToggleRater}
            onSelectAllRaters={handleSelectAllRaters}
            threshold={threshold}
            setThreshold={setThreshold}
            fillOpacity={fillOpacity}
            setFillOpacity={setFillOpacity}
            showHatching={showHatching}
            setShowHatching={setShowHatching}
            classes={classes}
            activeClassId={activeClassId}
            setActiveClassId={setActiveClassId}
            classStats={classStats}
            workPixelCount={workPixelCount}
            isolatedData={isolatedData}
            onExportPng={handleExportPng}
            onExportJson={handleExportJson}
            exporting={exporting}
            canExport={canUseMask}
            decisionPanel={currentReview && <ReviewDecision
              key={`${selectedImageId}:${currentReview.version}:${currentReview.snapshot}`}
              review={currentReview} label={reviewLabels[currentReview.status]}
              onSave={saveDecision} disabled={!canUseMask || savingReview} saving={savingReview} hasNext={Boolean(nextPending)}
            />}
          />
        </div>

        {/* Footer Status Bar */}
        <footer className="border-t border-gray-200 bg-white px-4 py-1.5 text-xs flex justify-between text-gray-600">
          <span>{status}</span>
          <span className="text-gray-400 text-[11px]">
            {annotations.length} người gán ·{' '}
            {includedUserIds.size === annotations.length
              ? 'Tất cả đang tính vào R'
              : `Đang tính ${includedUserIds.size}/${annotations.length}`}
          </span>
        </footer>
      </div>
    </div>
  );
}

