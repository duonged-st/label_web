import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  BrainCircuit,
  Loader2,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  Check,
  Zap
} from 'lucide-react';
import { getLabelStyleByPosition } from '../utils/labelStyle';
import { shuffleWithSeed } from '../utils/seededShuffle';
import { filterImagesByStatus, findNextImageId } from '../utils/labelingHelpers';
import { toast } from '../utils/toast';
import AuthImage from '../components/AuthImage';
import { usePrefetchImage } from '../utils/authImage';
import { useJobScope } from '../utils/useJobScope';

const AUTO_ADVANCE_KEY = 'labelweb:classification:autoAdvance';

export default function ClassificationLabeling({ projects, selectedProjectId, setSelectedProjectId, active = true, initialImage = '' }) {
  const requestedImage = useRef(initialImage);
  const scope = useJobScope(selectedProjectId);
  const [images, setImages] = useState([]);
  const [selectedImageId, setSelectedImageId] = useState(null);
  const [selectedLabels, setSelectedLabels] = useState([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [autoAdvance, setAutoAdvance] = useState(() => {
    try {
      const saved = localStorage.getItem(AUTO_ADVANCE_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [isFetchingImages, setIsFetchingImages] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(2);
  const [shuffleSeed, setShuffleSeed] = useState('');

  // AI Suggestion state
  const [aiSuggestions, setAiSuggestions] = useState([]);
  const [isPredicting, setIsPredicting] = useState(false);
  const [aiModelInfo, setAiModelInfo] = useState(null);
  const [isAiModelLoaded, setIsAiModelLoaded] = useState(false);
  const [predictionError, setPredictionError] = useState('');
  const predictionAbortRef = useRef(null);

  const getFileName = (image) => image?.filename || 'Unknown';

  const toggleAutoAdvance = (checked) => {
    setAutoAdvance(checked);
    try {
      localStorage.setItem(AUTO_ADVANCE_KEY, String(checked));
    } catch {
      // Ignore storage failures
    }
  };

  useEffect(() => {
    const fetchShuffleSeed = async () => {
      try {
        const token = localStorage.getItem('token');
        const response = await fetch('/api/users/me/shuffle-seed', {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (response.ok) {
          const data = await response.json();
          setShuffleSeed(data.shuffleSeed || '');
        } else {
          setShuffleSeed('fallback-seed');
        }
      } catch (error) {
        console.error('Lỗi lấy seed trộn ảnh:', error);
        setShuffleSeed('fallback-seed');
      }
    };
    fetchShuffleSeed();
  }, []);

  useEffect(() => {
    setAiSuggestions([]);
    setPredictionError('');
    setIsAiModelLoaded(false);
    const project = projects.find((p) => p._id === selectedProjectId);
    if (project?.aiModelId) {
      const modelId = project.aiModelId._id || project.aiModelId;
      const modelName = project.aiModelId.name || 'AI Model';
      setAiModelInfo({ id: String(modelId), name: modelName });
    } else {
      setAiModelInfo(null);
    }
  }, [selectedProjectId, projects]);

  useEffect(() => {
    let cancelled = false;

    const checkLoadedModel = async () => {
      if (!aiModelInfo?.id) {
        setIsAiModelLoaded(false);
        return;
      }

      try {
        const token = localStorage.getItem('token');
        const response = await fetch(`/api/ai-models/${aiModelInfo.id}/status`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        const data = await response.json().catch(() => ({}));
        if (cancelled) return;

        const loaded = response.ok && Boolean(data.loaded);
        setIsAiModelLoaded(loaded);
        if (!loaded) {
          setAiSuggestions([]);
          setPredictionError('');
        }
      } catch (error) {
        if (cancelled) return;
        console.error('Lỗi kiểm tra trạng thái model:', error);
        setIsAiModelLoaded(false);
        setAiSuggestions([]);
        setPredictionError('');
      }
    };

    checkLoadedModel();
    return () => {
      cancelled = true;
    };
  }, [aiModelInfo?.id]);

  useEffect(() => {
    if (!selectedProjectId || !shuffleSeed) {
      setImages([]);
      return;
    }
    const controller = new AbortController();
    const fetchImages = async () => {
      setIsFetchingImages(true);
      try {
        const token = localStorage.getItem('token');
        const response = await fetch(`/api/images?projectId=${selectedProjectId}&limit=all&personal=true`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal
        });
        const data = await response.json();
        if (response.ok && !controller.signal.aborted) {
          const rows = data.images || [];
          const fetchedImages = shuffleWithSeed(scope ? scope.filter(rows) : rows, shuffleSeed);
          const requested = fetchedImages.find(img => img._id === requestedImage.current);
          if (requestedImage.current && !requested) toast.warning('Ảnh không còn trong danh sách bạn có thể truy cập.');
          requestedImage.current = '';
          setImages(fetchedImages);
          if (fetchedImages.length > 0) {
            const firstUnlabeled = fetchedImages.find((img) => img.status !== 'Đã gán');
            setSelectedImageId((requested || firstUnlabeled || fetchedImages[0])._id);
          } else {
            setSelectedImageId(null);
          }
          setSelectedLabels([]);
        }
      } catch (error) {
        if (error.name !== 'AbortError') {
          console.error('Lỗi tải danh sách ảnh:', error);
          toast.error('Không thể tải danh sách ảnh.');
        }
      } finally {
        if (!controller.signal.aborted) setIsFetchingImages(false);
      }
    };
    fetchImages();
    return () => controller.abort();
  }, [selectedProjectId, shuffleSeed, scope]);

  const selectedProject = projects.find((p) => p._id === selectedProjectId);
  const visibleImages = useMemo(() => filterImagesByStatus(images, statusFilter), [images, statusFilter]);
  const currentImage = images.find((img) => img._id === selectedImageId) || null;
  const visibleIndex = currentImage ? visibleImages.findIndex((img) => img._id === selectedImageId) : -1;
  const totalVisible = visibleImages.length;
  usePrefetchImage(active && visibleIndex >= 0 ? visibleImages[visibleIndex + 1]?._id : null);
  const labeledCount = useMemo(() => images.filter((img) => img.status === 'Đã gán').length, [images]);
  const unlabeledCount = images.length - labeledCount;

  useEffect(() => {
    if (visibleImages.length === 0) return;
    if (!selectedImageId || !visibleImages.some((img) => img._id === selectedImageId)) {
      setSelectedImageId(visibleImages[0]._id);
    }
  }, [visibleImages, selectedImageId]);

  useEffect(() => {
    if (currentImage) {
      setSelectedLabels(
        currentImage.finalLabels && currentImage.finalLabels.length > 0
          ? currentImage.finalLabels
          : []
      );
    }
  }, [selectedImageId, currentImage]);

  const runPrediction = useCallback(async (imageId, modelId) => {
    if (!imageId || !modelId) return;

    if (predictionAbortRef.current) {
      predictionAbortRef.current.abort();
    }
    const controller = new AbortController();
    predictionAbortRef.current = controller;

    setIsPredicting(true);
    setAiSuggestions([]);
    setPredictionError('');

    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`/api/ai-models/${modelId}/predict`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ imageId }),
        signal: controller.signal
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const msg = String(data.message || '');
        const isNotLoaded =
          response.status === 409 ||
          msg.includes('chưa được nạp') ||
          msg.includes('load lại model') ||
          msg.includes('chưa được load');

        if (isNotLoaded) {
          setIsAiModelLoaded(false);
          setAiSuggestions([]);
          setPredictionError('');
          return;
        }

        setPredictionError(msg || 'Không thể lấy gợi ý từ model.');
        return;
      }

      const predictions = Array.isArray(data.predictions) ? data.predictions : [];
      const sorted = [...predictions].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
      setAiSuggestions(sorted);
    } catch (error) {
      if (error.name === 'AbortError') return;
      console.error('Lỗi predict:', error);
      setPredictionError('Không thể kết nối đến AI service.');
    } finally {
      setIsPredicting(false);
    }
  }, []);

  useEffect(() => {
    if (!active || !currentImage || !aiModelInfo || !isAiModelLoaded) {
      if (predictionAbortRef.current) {
        predictionAbortRef.current.abort();
        predictionAbortRef.current = null;
      }
      setIsPredicting(false);
      setAiSuggestions([]);
      setPredictionError('');
      return;
    }
    runPrediction(currentImage._id, aiModelInfo.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedImageId, aiModelInfo, isAiModelLoaded, active]);

  const handleToggleLabel = useCallback((label) => {
    setSelectedLabels((prev) =>
      prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label]
    );
  }, []);

  const saveLabels = useCallback(async (labelsToSave) => {
    if (!labelsToSave.length) {
      toast.warning('Vui lòng chọn ít nhất một nhãn để lưu');
      return;
    }
    if (!currentImage || isLoading || isResetting) return;

    setIsLoading(true);
    try {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/evaluate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          imageId: currentImage._id,
          projectId: selectedProjectId,
          finalLabels: labelsToSave
        })
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        const newImages = images.map((img) =>
          img._id === currentImage._id
            ? { ...img, status: 'Đã gán', finalLabels: labelsToSave }
            : img
        );
        setImages(newImages);
        setSelectedLabels(labelsToSave);

        const nextCandidateList = filterImagesByStatus(newImages, statusFilter);
        const remainingUnlabeled = newImages.filter((img) => img.status !== 'Đã gán').length;
        const nextId = autoAdvance
          ? findNextImageId(nextCandidateList, currentImage._id, { preferUnlabeled: true })
          : null;

        if (autoAdvance && nextId && nextId !== currentImage._id) {
          setSelectedImageId(nextId);
          toast.success(`Đã lưu "${labelsToSave.join(', ')}" — chuyển ảnh tiếp theo.`);
        } else if (remainingUnlabeled === 0) {
          toast.success(`Đã lưu "${labelsToSave.join(', ')}" · Hoàn thành tất cả ảnh!`);
        } else {
          toast.success(`Đã lưu nhãn "${labelsToSave.join(', ')}" cho ${getFileName(currentImage)}.`);
        }
      } else {
        toast.error(data.message || 'Lỗi khi lưu nhãn!');
      }
    } catch (error) {
      console.error('Lỗi:', error);
      toast.error('Không thể kết nối đến máy chủ để lưu nhãn.');
    } finally {
      setIsLoading(false);
    }
  }, [currentImage, isLoading, isResetting, selectedProjectId, images, statusFilter, autoAdvance]);

  const handleSaveLabel = useCallback(() => {
    saveLabels(selectedLabels);
  }, [saveLabels, selectedLabels]);

  const handleApplyAllSuggestions = () => {
    const labels = aiSuggestions.map((s) => s.label).filter(Boolean);
    if (!labels.length) return;
    setSelectedLabels((prev) => {
      const merged = [...prev];
      labels.forEach((l) => {
        if (!merged.includes(l)) merged.push(l);
      });
      return merged;
    });
  };

  const handleApplyAndSaveSuggestions = () => {
    const projectLabels = new Set(selectedProject?.labels || []);
    const suggested = aiSuggestions
      .map((s) => s.label)
      .filter((l) => l && (!projectLabels.size || projectLabels.has(l)));
    if (!suggested.length) {
      toast.warning('Không có nhãn gợi ý hợp lệ thuộc bộ nhãn dự án.');
      return;
    }
    const merged = [...selectedLabels];
    suggested.forEach((l) => {
      if (!merged.includes(l)) merged.push(l);
    });
    setSelectedLabels(merged);
    saveLabels(merged);
  };

  const handleReset = async () => {
    if (!currentImage || isLoading || isResetting) return;
    if (currentImage.status === 'Đã gán') {
      if (!window.confirm('Ảnh này đã lưu nhãn. Bạn có chắc muốn xóa nhãn trên hệ thống?')) return;
      setIsResetting(true);
      try {
        const token = localStorage.getItem('token');
        const response = await fetch(`/api/evaluate/${currentImage._id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` }
        });
        if (response.ok) {
          const newImages = images.map((img) =>
            img._id === currentImage._id
              ? { ...img, status: 'Chưa gán', finalLabels: [] }
              : img
          );
          setImages(newImages);
          setSelectedLabels([]);
          toast.info(`Đã xóa nhãn đã lưu của ${getFileName(currentImage)}.`);
        } else {
          toast.error('Không thể xóa nhãn trên hệ thống.');
        }
      } catch (error) {
        console.error('Lỗi reset nhãn:', error);
        toast.error('Không thể kết nối đến máy chủ.');
      } finally {
        setIsResetting(false);
      }
    } else {
      setSelectedLabels([]);
    }
  };

  const stepImage = useCallback((delta) => {
    if (visibleImages.length === 0 || visibleIndex < 0) return;
    const nextIdx = visibleIndex + delta;
    if (nextIdx >= 0 && nextIdx < visibleImages.length) {
      setSelectedImageId(visibleImages[nextIdx]._id);
    }
  }, [visibleImages, visibleIndex]);

  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event) => {
      if (event.target?.closest('input,select,textarea')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        handleSaveLabel();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.key >= '1' && event.key <= '9') {
        const idx = Number(event.key) - 1;
        const label = selectedProject?.labels?.[idx];
        if (label) {
          event.preventDefault();
          handleToggleLabel(label);
        }
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        handleSaveLabel();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepImage(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepImage(1);
      } else if (event.key === 'Escape') {
        setSelectedLabels([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, selectedProject, handleToggleLabel, handleSaveLabel, stepImage]);

  const getSelectedLabelStyle = (label) => {
    const index = selectedLabels.indexOf(label);
    return getLabelStyleByPosition(index, selectedLabels.length);
  };

  const getConfidenceColor = (confidence) => {
    if (confidence >= 0.8) return { bar: 'bg-emerald-500', text: 'text-emerald-700', bg: 'bg-emerald-50 border-emerald-200' };
    if (confidence >= 0.5) return { bar: 'bg-amber-400', text: 'text-amber-700', bg: 'bg-amber-50 border-amber-200' };
    return { bar: 'bg-rose-400', text: 'text-rose-700', bg: 'bg-rose-50 border-rose-200' };
  };

  return (
    <div className="flex flex-1 overflow-hidden h-full animate-fade-in">
      {/* Sidebar */}
      <aside className="w-64 bg-white border-r border-gray-200 flex flex-col">
        <div className="p-3 border-b border-gray-200">
          <div className="text-xs text-gray-500 mb-1">Bộ dữ liệu:</div>
          <select
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="w-full border border-gray-300 rounded p-1.5 text-sm font-bold focus:outline-none focus:border-blue-500 text-gray-800 bg-white"
          >
            {projects.length === 0 ? (
              <option value="">Chưa có dữ liệu</option>
            ) : (
              projects.map((p) => (
                <option key={p._id} value={p._id}>{p.name}</option>
              ))
            )}
          </select>
          {aiModelInfo && (
            <div className="mt-2 flex items-center gap-1.5 text-xs text-blue-600 bg-blue-50 border border-blue-100 rounded px-2 py-1">
              <BrainCircuit className="w-3 h-3 shrink-0" />
              <span className="truncate font-medium">{aiModelInfo.name}</span>
            </div>
          )}

          <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-md bg-gray-100 p-0.5 text-[11px]">
            {[
              ['all', `Tất cả (${images.length})`],
              ['unlabeled', `Chưa (${unlabeledCount})`],
              ['labeled', `Xong (${labeledCount})`]
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`rounded py-1 px-1 font-medium transition-colors truncate ${
                  statusFilter === key ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="mt-2 flex items-center justify-between gap-2 text-xs text-gray-600 cursor-pointer select-none">
            <span>Tự chuyển ảnh khi lưu</span>
            <input
              type="checkbox"
              checked={autoAdvance}
              onChange={(e) => toggleAutoAdvance(e.target.checked)}
              className="accent-blue-600 rounded"
            />
          </label>
        </div>

        <div className="p-3 border-b border-gray-200 flex justify-between items-center">
          <h2 className="font-bold text-sm text-gray-800">Danh sách ảnh</h2>
          {totalVisible > 0 && (
            <span className="text-xs font-semibold bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">
              {visibleIndex >= 0 ? `${visibleIndex + 1} / ${totalVisible}` : totalVisible}
            </span>
          )}
        </div>

        <div className="p-2 overflow-y-auto flex-1">
          {isFetchingImages ? (
            <div className="flex items-center gap-2 p-3 text-xs text-gray-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              Đang tải danh sách ảnh...
            </div>
          ) : visibleImages.length === 0 ? (
            <p className="p-3 text-xs text-gray-400 italic">Không có ảnh trong mục này.</p>
          ) : (
            visibleImages.map((image) => {
              const fileName = getFileName(image);
              const isSelected = selectedImageId === image._id;
              return (
                <button
                  key={image._id}
                  onClick={() => setSelectedImageId(image._id)}
                  className={`w-full text-left px-3 py-2 text-sm rounded mb-1 truncate transition-all duration-150 ${
                    isSelected
                      ? 'bg-blue-100 text-blue-800 border border-blue-300 font-medium'
                      : image.status === 'Đã gán'
                      ? 'bg-green-50 text-green-700 border border-green-200 hover:bg-green-100/70'
                      : 'text-gray-700 border border-transparent hover:bg-gray-100'
                  }`}
                  title={fileName}
                >
                  {fileName}
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between p-2 border-t border-gray-200 bg-gray-50">
          <button
            type="button"
            aria-label="Ảnh trước"
            disabled={visibleIndex <= 0}
            onClick={() => stepImage(-1)}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs text-gray-700 hover:bg-gray-200 rounded disabled:opacity-30 transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
            Trước
          </button>
          <button
            type="button"
            aria-label="Ảnh tiếp theo"
            disabled={visibleIndex < 0 || visibleIndex >= visibleImages.length - 1}
            onClick={() => stepImage(1)}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs text-gray-700 hover:bg-gray-200 rounded disabled:opacity-30 transition-colors"
          >
            Tiếp
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Main */}
      <main className="flex-1 p-6 overflow-y-auto">
        {currentImage ? (
          <div className="max-w-4xl mx-auto animate-fade-up" key={currentImage._id}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h1 className="text-xl font-bold text-gray-800 truncate">
                {getFileName(currentImage)}
              </h1>
              <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${
                currentImage.status === 'Đã gán' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-800'
              }`}>
                {currentImage.status}
              </span>
            </div>

            {/* Image viewer */}
            <div className="bg-white border border-gray-200 rounded-lg p-6 mb-5 shadow-sm flex flex-col items-center">
              <div className="relative w-full h-[50vh] flex justify-center items-center bg-gray-100 rounded border border-gray-200 overflow-hidden">
                <AuthImage
                  imageId={currentImage._id}
                  enabled={active}
                  alt={getFileName(currentImage)}
                  style={{ transform: `scale(${zoomLevel})`, transition: 'transform 0.2s ease-in-out' }}
                  className="max-w-full max-h-full object-contain origin-center"
                />
              </div>
              <div className="mt-4 flex items-center gap-4 w-full max-w-md bg-gray-50 px-4 py-2 rounded border border-gray-200">
                <ZoomOut className="w-4 h-4 text-gray-500" />
                <input
                  type="range" min="0.5" max="4" step="0.1"
                  value={zoomLevel}
                  onChange={(e) => setZoomLevel(parseFloat(e.target.value))}
                  className="flex-1 h-2 bg-gray-300 rounded-lg appearance-none cursor-pointer accent-blue-600"
                />
                <ZoomIn className="w-4 h-4 text-gray-500" />
                <div className="w-12 text-right text-sm font-medium text-gray-700">
                  {Math.round(zoomLevel * 100)}%
                </div>
                <button
                  onClick={() => setZoomLevel(2)}
                  className="p-1 text-gray-500 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors"
                  title="Đặt lại mức zoom"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <div className="flex flex-wrap gap-2.5">
                <button
                  onClick={handleSaveLabel}
                  disabled={!selectedLabels.length || isLoading || isResetting}
                  className="inline-flex items-center gap-2 px-6 py-2 bg-green-600 hover:bg-green-700 text-white rounded-md font-medium disabled:opacity-50 transition-all shadow-sm"
                >
                  {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  {isLoading ? 'Đang lưu...' : autoAdvance ? 'Lưu & ảnh tiếp' : 'Lưu nhãn'}
                </button>
                <button
                  onClick={handleReset}
                  disabled={isLoading || isResetting}
                  className="inline-flex items-center gap-2 px-5 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded-md font-medium disabled:opacity-50 transition-colors"
                >
                  {isResetting && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isResetting ? 'Đang xóa...' : 'Reset'}
                </button>
              </div>
              <span className="text-xs text-gray-500">
                Phím tắt: <kbd className="px-1.5 py-0.5 bg-gray-100 border rounded text-[11px]">1-9</kbd> chọn nhãn ·{' '}
                <kbd className="px-1.5 py-0.5 bg-gray-100 border rounded text-[11px]">Enter</kbd> lưu ·{' '}
                <kbd className="px-1.5 py-0.5 bg-gray-100 border rounded text-[11px]">←/→</kbd> đổi ảnh
              </span>
            </div>

            {/* AI Suggestions Panel */}
            {aiModelInfo && isAiModelLoaded && (
              <div className="bg-white border border-gray-200 rounded-lg p-5 shadow-sm mb-5 animate-fade-in">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2">
                    <div className="p-1.5 bg-blue-100 rounded">
                      <Sparkles className="w-4 h-4 text-blue-600" />
                    </div>
                    <div>
                      <h2 className="font-bold text-gray-800 text-base leading-none">Gợi ý từ AI</h2>
                      <p className="text-xs text-gray-500 mt-0.5">{aiModelInfo.name}</p>
                    </div>
                  </div>
                  {aiSuggestions.length > 0 && !isPredicting && (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleApplyAllSuggestions}
                        className="text-xs px-3 py-1.5 border border-blue-600 text-blue-700 rounded hover:bg-blue-50 transition-colors font-medium"
                      >
                        Chọn tất cả
                      </button>
                      <button
                        onClick={handleApplyAndSaveSuggestions}
                        disabled={isLoading}
                        className="inline-flex items-center gap-1 text-xs px-3 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors font-medium disabled:opacity-50"
                      >
                        <Zap className="w-3.5 h-3.5" />
                        Áp dụng & Lưu
                      </button>
                    </div>
                  )}
                </div>

                {isPredicting && (
                  <div className="flex items-center gap-3 py-4 text-gray-500">
                    <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
                    <span className="text-sm">Đang phân tích ảnh...</span>
                  </div>
                )}

                {!isPredicting && predictionError && (
                  <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                    {predictionError}
                  </div>
                )}

                {!isPredicting && !predictionError && aiSuggestions.length === 0 && (
                  <p className="text-sm text-gray-400 italic">Chưa có kết quả gợi ý.</p>
                )}

                {!isPredicting && aiSuggestions.length > 0 && (
                  <div className="space-y-2">
                    {aiSuggestions.map((suggestion, index) => {
                      const label = suggestion.label || String(index);
                      const confidence = typeof suggestion.confidence === 'number' ? suggestion.confidence : 0;
                      const pct = Math.round(confidence * 100);
                      const colors = getConfidenceColor(confidence);
                      const isSelected = selectedLabels.includes(label);

                      return (
                        <button
                          key={`${label}-${index}`}
                          onClick={() => handleToggleLabel(label)}
                          className={`w-full text-left rounded-lg border px-4 py-3 transition-all ${
                            isSelected
                              ? 'border-blue-400 bg-blue-50 ring-1 ring-blue-300'
                              : `${colors.bg} hover:opacity-90`
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1.5">
                            <div className="flex items-center gap-2">
                              {isSelected && (
                                <span className="w-4 h-4 rounded-full bg-blue-500 flex items-center justify-center shrink-0 animate-pop">
                                  <svg className="w-2.5 h-2.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                  </svg>
                                </span>
                              )}
                              <span className="text-sm font-semibold text-gray-800">{label}</span>
                            </div>
                            <span className={`text-xs font-bold ${isSelected ? 'text-blue-600' : colors.text}`}>
                              {pct}%
                            </span>
                          </div>
                          <div className="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${isSelected ? 'bg-blue-500' : colors.bar}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Manual labeling */}
            <div className="bg-white border border-gray-200 rounded-lg p-5 shadow-sm">
              <h2 className="font-bold mb-4 text-gray-800 text-lg">Gán nhãn thủ công</h2>
              {!selectedProject || !selectedProject.labels || selectedProject.labels.length === 0 ? (
                <p className="text-sm text-gray-500 italic">Bộ dữ liệu này chưa có nhãn.</p>
              ) : (
                <div className="flex flex-wrap gap-3">
                  {selectedProject.labels.map((label, idx) => {
                    const activeLabel = selectedLabels.includes(label);
                    return (
                      <button
                        key={label}
                        onClick={() => handleToggleLabel(label)}
                        className={`inline-flex items-center gap-2 px-5 py-2.5 border rounded-md font-medium transition-all duration-150 ${
                          activeLabel
                            ? 'shadow-sm animate-pop'
                            : 'border-gray-200 hover:bg-gray-50 hover:border-gray-300 text-gray-700'
                        }`}
                        style={activeLabel ? getSelectedLabelStyle(label) : undefined}
                      >
                        {idx < 9 && (
                          <span className={`text-[11px] font-mono px-1.5 py-0.5 rounded border ${
                            activeLabel ? 'border-white/40 bg-black/10' : 'border-gray-200 bg-gray-100 text-gray-500'
                          }`}>
                            {idx + 1}
                          </span>
                        )}
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-white border border-gray-200 rounded-lg p-12 text-center shadow-sm mt-10">
            <p className="text-gray-500">
              {statusFilter !== 'all' && images.length > 0
                ? 'Không có ảnh nào trong bộ lọc này. Hãy chuyển sang tab khác ở cột trái.'
                : 'Hãy chọn một bộ dữ liệu và click vào ảnh để bắt đầu gán nhãn.'}
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
