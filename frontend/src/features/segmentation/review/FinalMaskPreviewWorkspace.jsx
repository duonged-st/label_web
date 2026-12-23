import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Columns3,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Unlink2,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import {
  cameraToTransform,
  fitCamera,
  panCameraBy,
  zoomCameraAt
} from '../utils/finalMaskViewport';

const PANELS = [
  { id: 'original', label: '1. Ảnh gốc chưa mask', shortLabel: 'Ảnh gốc' },
  { id: 'overlay', label: '2. Ảnh có mask', shortLabel: 'Ảnh có mask' },
  { id: 'mask', label: '3. Chỉ hiện mask', shortLabel: 'Chỉ hiện mask' }
];

const DEFAULT_CAMERA = { scale: 1, cx: 0, cy: 0 };

function PreviewPane({
  panel,
  imageUrl,
  preview,
  previewError,
  imageWidth,
  imageHeight,
  camera,
  overlayOpacity,
  isSingle,
  onExpand,
  onCollapse,
  onSizeChange,
  onPan,
  onZoomWheel
}) {
  const boxRef = useRef(null);
  const dragRef = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const sizeRef = useRef(size);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      const next = { width: Math.max(0, Math.round(rect.width)), height: Math.max(0, Math.round(rect.height)) };
      sizeRef.current = next;
      setSize(next);
      onSizeChange?.(panel.id, next);
    };
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    sync();

    const onWheel = (e) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * 0.0015);
      onZoomWheel(panel.id, factor, { x: e.clientX - rect.left, y: e.clientY - rect.top }, sizeRef.current);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      observer.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, [panel.id, onSizeChange, onZoomWheel]);

  const handlePointerDown = (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    dragRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  const handlePointerMove = (e) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    dragRef.current = { x: e.clientX, y: e.clientY };
    if (dx !== 0 || dy !== 0) {
      onPan(panel.id, dx, dy);
    }
  };

  const handlePointerUp = (e) => {
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const transform = cameraToTransform(camera, size.width, size.height);
  const pixelStyle = camera.scale >= 1 ? 'pixelated' : 'auto';
  const showMaskSpinner = panel.id !== 'original' && !preview && !previewError;
  const isMaskBg = panel.id === 'mask';

  return (
    <figure
      data-testid={`final-mask-pane-${panel.id}`}
      className="min-w-0 min-h-0 flex flex-col overflow-hidden rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900"
    >
      <figcaption className="flex items-center justify-between gap-2 border-b border-gray-200 dark:border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-700 dark:text-gray-200 shrink-0">
        <span className="truncate">{panel.label}</span>
        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-[11px] text-gray-500 dark:text-gray-400 tabular-nums">
            {Math.round(camera.scale * 100)}%
          </span>
          {isSingle ? (
            <button
              type="button"
              onClick={onCollapse}
              title="Quay lại xem 3 ảnh"
              className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300"
            >
              <Minimize2 size={14} />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onExpand(panel.id)}
              title={`Phóng to ${panel.shortLabel}`}
              aria-label={`Phóng to ${panel.shortLabel}`}
              className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300"
            >
              <Maximize2 size={14} />
            </button>
          )}
        </div>
      </figcaption>
      <div
        ref={boxRef}
        data-testid={`final-mask-canvas-${panel.id}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`relative flex-1 min-h-0 overflow-hidden select-none touch-none cursor-grab active:cursor-grabbing ${
          isMaskBg ? 'bg-black' : 'bg-gray-900'
        }`}
      >
        {imageWidth > 0 && imageHeight > 0 && (
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: imageWidth,
              height: imageHeight,
              transformOrigin: '0 0',
              transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
              willChange: 'transform'
            }}
          >
            {panel.id === 'original' && (
              <img
                data-testid="saved-original-preview"
                src={imageUrl}
                alt="Ảnh gốc chưa mask"
                width={imageWidth}
                height={imageHeight}
                draggable={false}
                style={{ width: imageWidth, height: imageHeight, imageRendering: pixelStyle }}
                className="block max-w-none max-h-none pointer-events-none"
              />
            )}
            {panel.id === 'overlay' && (
              <>
                <img
                  data-testid="saved-overlay-source"
                  src={imageUrl}
                  alt="Ảnh gốc trong bản chồng mask"
                  width={imageWidth}
                  height={imageHeight}
                  draggable={false}
                  style={{ position: 'absolute', left: 0, top: 0, width: imageWidth, height: imageHeight, imageRendering: pixelStyle }}
                  className="block max-w-none max-h-none pointer-events-none"
                />
                {preview && (
                  <img
                    data-testid="saved-overlay-mask"
                    src={preview.overlayUrl}
                    alt="Lớp mask màu chồng lên ảnh gốc"
                    width={imageWidth}
                    height={imageHeight}
                    draggable={false}
                    style={{
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      width: imageWidth,
                      height: imageHeight,
                      opacity: overlayOpacity,
                      imageRendering: 'pixelated'
                    }}
                    className="block max-w-none max-h-none pointer-events-none"
                  />
                )}
              </>
            )}
            {panel.id === 'mask' && preview && (
              <img
                data-testid="saved-mask-preview"
                src={preview.maskUrl}
                alt="Chỉ hiện mask màu trên nền đen"
                width={imageWidth}
                height={imageHeight}
                draggable={false}
                style={{ width: imageWidth, height: imageHeight, imageRendering: 'pixelated' }}
                className="block max-w-none max-h-none pointer-events-none"
              />
            )}
          </div>
        )}
        {showMaskSpinner && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-gray-900/60 text-white text-xs pointer-events-none">
            <Loader2 className="animate-spin" size={16} />
            Đang tạo preview...
          </div>
        )}
      </div>
    </figure>
  );
}

export default function FinalMaskPreviewWorkspace({
  annotation,
  imageUrl,
  consensus = null,
  rawPixels = null,
  customTitle = null,
  customSubtitle = null,
  badgeText = null
}) {
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  const [layoutMode, setLayoutMode] = useState('grid'); // 'grid' | 'single'
  const [activePane, setActivePane] = useState('overlay');
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [overlayOpacity, setOverlayOpacity] = useState(0.5);

  const [sharedCamera, setSharedCamera] = useState(DEFAULT_CAMERA);
  const [paneCameras, setPaneCameras] = useState({
    original: DEFAULT_CAMERA,
    overlay: DEFAULT_CAMERA,
    mask: DEFAULT_CAMERA
  });
  const paneSizesRef = useRef({
    original: { width: 0, height: 0 },
    overlay: { width: 0, height: 0 },
    mask: { width: 0, height: 0 }
  });
  const autoFitRef = useRef(true);

  const imageWidth = annotation?.width || 0;
  const imageHeight = annotation?.height || 0;

  useEffect(() => {
    if (!annotation) return undefined;
    let cancelled = false;
    const urls = [];
    const instance = new Worker(new URL('../workers/segmentationExport.js', import.meta.url), { type: 'module' });
    instance.onmessage = ({ data }) => {
      if (cancelled) return;
      if (data.error) {
        setError(data.error);
        instance.terminate();
        return;
      }
      const maskUrl = URL.createObjectURL(data.maskBlob);
      const overlayUrl = URL.createObjectURL(data.overlayBlob);
      urls.push(maskUrl, overlayUrl);
      setPreview({ maskUrl, overlayUrl, empty: data.empty });
      instance.terminate();
    };
    instance.onerror = () => {
      if (!cancelled) setError('Không tạo được ảnh xem trước. Hãy thử lại.');
      instance.terminate();
    };
    instance.postMessage({
      mode: 'saved-preview',
      regions: annotation.regions,
      width: annotation.width,
      height: annotation.height,
      classes: annotation.classes,
      consensus,
      rawPixels
    });
    return () => {
      cancelled = true;
      instance.terminate();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [annotation, imageUrl, attempt, consensus, rawPixels]);

  const fitAll = useCallback((preferredPane = null) => {
    if (!imageWidth || !imageHeight) return;
    const refPaneId = preferredPane || (layoutMode === 'single' ? activePane : 'overlay');
    const refSize = paneSizesRef.current[refPaneId];
    const nextShared = refSize?.width > 0 && refSize?.height > 0
      ? fitCamera(imageWidth, imageHeight, refSize.width, refSize.height)
      : { scale: 1, cx: imageWidth / 2, cy: imageHeight / 2 };
    setSharedCamera(nextShared);
    setPaneCameras({
      original: paneSizesRef.current.original.width > 0
        ? fitCamera(imageWidth, imageHeight, paneSizesRef.current.original.width, paneSizesRef.current.original.height)
        : nextShared,
      overlay: paneSizesRef.current.overlay.width > 0
        ? fitCamera(imageWidth, imageHeight, paneSizesRef.current.overlay.width, paneSizesRef.current.overlay.height)
        : nextShared,
      mask: paneSizesRef.current.mask.width > 0
        ? fitCamera(imageWidth, imageHeight, paneSizesRef.current.mask.width, paneSizesRef.current.mask.height)
        : nextShared
    });
    autoFitRef.current = true;
  }, [imageWidth, imageHeight, layoutMode, activePane]);

  const handleSizeChange = useCallback((paneId, nextSize) => {
    paneSizesRef.current[paneId] = nextSize;
    if (autoFitRef.current && imageWidth > 0 && imageHeight > 0 && nextSize.width > 0 && nextSize.height > 0) {
      const fitted = fitCamera(imageWidth, imageHeight, nextSize.width, nextSize.height);
      if (syncEnabled || layoutMode === 'single') {
        if (paneId === (layoutMode === 'single' ? activePane : 'overlay') || paneSizesRef.current.overlay.width === 0) {
          setSharedCamera(fitted);
        }
      }
      setPaneCameras((prev) => ({ ...prev, [paneId]: fitted }));
    }
  }, [imageWidth, imageHeight, syncEnabled, layoutMode, activePane]);

  useEffect(() => {
    autoFitRef.current = true;
  }, [imageUrl, imageWidth, imageHeight]);

  const getActiveCamera = (paneId) => (syncEnabled || layoutMode === 'single' ? sharedCamera : paneCameras[paneId]);

  const handlePan = useCallback((paneId, dx, dy) => {
    autoFitRef.current = false;
    if (syncEnabled || layoutMode === 'single') {
      setSharedCamera((prev) => panCameraBy(prev, dx, dy));
    } else {
      setPaneCameras((prev) => ({ ...prev, [paneId]: panCameraBy(prev[paneId], dx, dy) }));
    }
  }, [syncEnabled, layoutMode]);

  const handleZoomWheel = useCallback((paneId, factor, pointer, paneSize) => {
    if (!paneSize.width || !paneSize.height) return;
    autoFitRef.current = false;
    if (syncEnabled || layoutMode === 'single') {
      setSharedCamera((prev) => zoomCameraAt(prev, prev.scale * factor, pointer, paneSize.width, paneSize.height));
    } else {
      setPaneCameras((prev) => ({
        ...prev,
        [paneId]: zoomCameraAt(prev[paneId], prev[paneId].scale * factor, pointer, paneSize.width, paneSize.height)
      }));
    }
  }, [syncEnabled, layoutMode]);

  const zoomCenter = (factor) => {
    autoFitRef.current = false;
    if (syncEnabled || layoutMode === 'single') {
      setSharedCamera((prev) => ({ ...prev, scale: Math.max(0.05, Math.min(32, prev.scale * factor)) }));
    } else {
      setPaneCameras((prev) => ({
        ...prev,
        [activePane]: { ...prev[activePane], scale: Math.max(0.05, Math.min(32, prev[activePane].scale * factor)) }
      }));
    }
  };

  const setOneToOne = () => {
    autoFitRef.current = false;
    if (syncEnabled || layoutMode === 'single') {
      setSharedCamera((prev) => ({ ...prev, scale: 1 }));
    } else {
      setPaneCameras((prev) => ({ ...prev, [activePane]: { ...prev[activePane], scale: 1 } }));
    }
  };

  const handleToggleSync = () => {
    setSyncEnabled((prev) => {
      const next = !prev;
      if (next) {
        setSharedCamera(paneCameras[activePane] || sharedCamera);
      } else {
        setPaneCameras({ original: sharedCamera, overlay: sharedCamera, mask: sharedCamera });
      }
      return next;
    });
  };

  const handleExpandPane = (paneId) => {
    if (!syncEnabled) {
      setSharedCamera(paneCameras[paneId] || sharedCamera);
    }
    setActivePane(paneId);
    setLayoutMode('single');
  };

  const handleCollapseToGrid = () => {
    if (!syncEnabled) {
      setPaneCameras((prev) => ({ ...prev, [activePane]: sharedCamera }));
    }
    setLayoutMode('grid');
  };

  const currentCamera = getActiveCamera(activePane);
  const title = customTitle || (consensus ? 'Xem trước PNG sẽ xuất' : 'Xem trước sau khi lưu');
  const subtitle = customSubtitle || (annotation
    ? `${annotation.filename} · ${consensus ? `${consensus.length} người gán được chọn` : `Phiên bản ${annotation.revision}`} · ${imageWidth} × ${imageHeight} px`
    : '');

  return (
    <section
      aria-label={title}
      data-testid="review-export-preview"
      data-image-id={annotation?.imageId || ''}
      className="flex-1 min-w-0 min-h-0 flex flex-col bg-gray-100 dark:bg-gray-950 overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 text-xs shrink-0">
        <div className="min-w-0 flex items-center gap-2">
          <div className="min-w-0">
            <h2 className="font-semibold text-gray-800 dark:text-gray-100 truncate">{title}</h2>
            {subtitle && <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{subtitle}</p>}
          </div>
          {badgeText && (
            <span className="shrink-0 rounded bg-green-50 dark:bg-green-950 px-2 py-0.5 text-[11px] text-green-700 dark:text-green-300 border border-green-200 dark:border-green-800">
              {badgeText}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Layout switcher: 3 ảnh vs 1 ảnh lớn */}
          <div className="inline-flex rounded border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800 overflow-hidden">
            <button
              type="button"
              aria-pressed={layoutMode === 'grid'}
              onClick={handleCollapseToGrid}
              className="flex items-center gap-1 px-2.5 py-1 font-medium text-gray-700 dark:text-gray-200 aria-pressed:bg-blue-600 aria-pressed:text-white"
            >
              <Columns3 size={14} />
              3 ảnh
            </button>
            <button
              type="button"
              aria-pressed={layoutMode === 'single'}
              onClick={() => handleExpandPane(activePane)}
              className="flex items-center gap-1 px-2.5 py-1 font-medium text-gray-700 dark:text-gray-200 aria-pressed:bg-blue-600 aria-pressed:text-white"
            >
              <Maximize2 size={13} />
              1 ảnh lớn
            </button>
          </div>

          {layoutMode === 'single' ? (
            <div className="inline-flex rounded border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800 overflow-hidden">
              {PANELS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={activePane === p.id}
                  onClick={() => setActivePane(p.id)}
                  className="px-2 py-1 font-medium text-gray-700 dark:text-gray-200 aria-pressed:bg-blue-600 aria-pressed:text-white"
                >
                  {p.shortLabel}
                </button>
              ))}
            </div>
          ) : (
            <button
              type="button"
              aria-pressed={syncEnabled}
              onClick={handleToggleSync}
              title={syncEnabled ? 'Đang đồng bộ zoom/pan giữa 3 ảnh' : 'Đang zoom/pan độc lập từng ảnh'}
              className={`flex items-center gap-1 px-2.5 py-1 rounded border font-medium ${
                syncEnabled
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300'
              }`}
            >
              {syncEnabled ? <Link2 size={14} /> : <Unlink2 size={14} />}
              Đồng bộ
            </button>
          )}

          {/* Zoom controls */}
          <div className="flex items-center gap-1 text-gray-700 dark:text-gray-200 border-l border-gray-200 dark:border-gray-700 pl-2">
            <button type="button" onClick={() => zoomCenter(0.8)} title="Thu nhỏ" className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800">
              <ZoomOut size={15} />
            </button>
            <span className="min-w-10 text-center font-mono tabular-nums">{Math.round(currentCamera.scale * 100)}%</span>
            <button type="button" onClick={() => zoomCenter(1.25)} title="Phóng to" className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800">
              <ZoomIn size={15} />
            </button>
            <button type="button" onClick={() => fitAll()} className="px-2 py-1 rounded border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800">
              Vừa khung
            </button>
            <button type="button" onClick={setOneToOne} className="px-2 py-1 rounded border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800 font-mono">
              1:1
            </button>
          </div>

          <label className="flex items-center gap-1.5 text-gray-600 dark:text-gray-300 border-l border-gray-200 dark:border-gray-700 pl-2">
            <span>Độ mờ</span>
            <input
              type="range"
              min="0"
              max="100"
              value={Math.round(overlayOpacity * 100)}
              onChange={(e) => setOverlayOpacity(Number(e.target.value) / 100)}
              className="w-20 accent-blue-600"
            />
            <span className="w-8 tabular-nums font-mono">{Math.round(overlayOpacity * 100)}%</span>
          </label>
        </div>
      </div>

      {error && (
        <div className="mx-3 mt-2 flex items-center justify-between gap-2 rounded bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 p-2 text-xs text-red-700 dark:text-red-300 shrink-0">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              setPreview(null);
              setError('');
              setAttempt((value) => value + 1);
            }}
            className="inline-flex items-center gap-1 underline shrink-0"
          >
            <RotateCcw size={13} />
            Thử lại preview
          </button>
        </div>
      )}

      <div
        className={`flex-1 min-h-0 p-2 gap-2 ${
          layoutMode === 'grid' ? 'grid grid-cols-1 md:grid-cols-3' : 'flex flex-col'
        }`}
      >
        {(layoutMode === 'grid' ? PANELS : PANELS.filter((p) => p.id === activePane)).map((panel) => (
          <PreviewPane
            key={panel.id}
            panel={panel}
            imageUrl={imageUrl}
            preview={preview}
            previewError={error}
            imageWidth={imageWidth}
            imageHeight={imageHeight}
            camera={getActiveCamera(panel.id)}
            overlayOpacity={overlayOpacity}
            isSingle={layoutMode === 'single'}
            onExpand={handleExpandPane}
            onCollapse={handleCollapseToGrid}
            onSizeChange={handleSizeChange}
            onPan={handlePan}
            onZoomWheel={handleZoomWheel}
          />
        ))}
      </div>

      {annotation && preview?.empty && (
        <p className="px-3 py-1.5 bg-white dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 text-xs text-gray-500 dark:text-gray-400 shrink-0">
          {rawPixels
            ? 'Final Mask hiện toàn nền (âm tính).'
            : 'PNG sẽ toàn nền vì chưa có pixel nhãn nào đạt đa số.'}
        </p>
      )}
    </section>
  );
}
