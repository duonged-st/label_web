import { useEffect, useRef, useState, useCallback, forwardRef, useImperativeHandle } from 'react';
import { ZoomIn, ZoomOut, Maximize, Hand, MousePointer2 } from 'lucide-react';
import { clamp, viewportToImage, zoomAt } from '../../utils/segmentation';
import { formatAgreement, raterStyle } from '../../utils/consensus';

const ReviewViewport = forwardRef(function ReviewViewport({
  imageUrl,
  width,
  height,
  mode, // 'consensus' (Mode 3) or 'isolated' (Mode 2)
  layers, // { fillBitmap, conflictBitmap, ... }
  fillOpacity = 0.5,
  showHatching = true,
  threshold = 0.7,
  isolatedData = null, // { contours: [...], majorityPath, ... }
  activeClass = null,
  raters = [], // array of { userId, username } in order
  onProbe = null,
  probeResult = null,
  onConflictClick = null,
  classes = []
}, ref) {
  const viewportRef = useRef(null);
  const canvasRef = useRef(null);
  const offscreenHatchRef = useRef(null);
  const patternCanvasRef = useRef(null);

  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const viewRef = useRef(view);
  const fittedRef = useRef(false);

  const [tool, setTool] = useState('select'); // 'select' | 'pan'
  const interactionRef = useRef(null);
  const [imageElement, setImageElement] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [hoveredRaterId, setHoveredRaterId] = useState(null);
  const [tooltipPos, setTooltipPos] = useState(null);

  // Keep viewRef synced
  const changeView = useCallback((next) => {
    viewRef.current = next;
    setView(next);
  }, []);

  // Fit image to viewport
  const fit = useCallback(() => {
    if (!viewportRef.current || !width || !height) return;
    const bounds = viewportRef.current.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const padding = 32;
    const scale = Math.min((bounds.width - padding) / width, (bounds.height - padding) / height);
    changeView({
      scale,
      x: (bounds.width - width * scale) / 2,
      y: (bounds.height - height * scale) / 2
    });
    fittedRef.current = true;
  }, [width, height, changeView]);

  useImperativeHandle(ref, () => ({ fit }), [fit]);

  // Load natural image
  useEffect(() => {
    if (!imageUrl) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) {
        setImageElement(img);
        if (!fittedRef.current) fit();
      }
    };
    img.src = imageUrl;
    return () => {
      cancelled = true;
    };
  }, [imageUrl, fit]);

  // Handle resize and wheel zoom
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (!fittedRef.current) fit();
    });
    observer.observe(el);

    const onWheel = (e) => {
      e.preventDefault();
      const bounds = el.getBoundingClientRect();
      const current = viewRef.current;
      const factor = Math.exp(-e.deltaY * 0.0015);
      const nextScale = clamp(current.scale * factor, 0.02, 32);
      changeView(zoomAt(current, nextScale, { x: e.clientX - bounds.left, y: e.clientY - bounds.top }));
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      observer.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, [fit, changeView]);

  // Prepare pattern canvas
  useEffect(() => {
    const p = document.createElement('canvas');
    p.width = 12;
    p.height = 12;
    const pctx = p.getContext('2d');
    pctx.strokeStyle = '#FACC15'; // Bright yellow
    pctx.lineWidth = 2.5;
    pctx.beginPath();
    pctx.moveTo(0, 12);
    pctx.lineTo(12, 0);
    pctx.moveTo(-6, 6);
    pctx.lineTo(6, -6);
    pctx.moveTo(6, 18);
    pctx.lineTo(18, 6);
    pctx.stroke();
    patternCanvasRef.current = p;
  }, []);

  // Main draw loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imageElement || !width || !height) return;

    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const bounds = viewportRef.current?.getBoundingClientRect();
    const vpW = bounds?.width || 800;
    const vpH = bounds?.height || 600;

    if (canvas.width !== Math.round(vpW * dpr) || canvas.height !== Math.round(vpH * dpr)) {
      canvas.width = Math.round(vpW * dpr);
      canvas.height = Math.round(vpH * dpr);
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const toImage = [
      dpr * view.scale,
      0,
      0,
      dpr * view.scale,
      dpr * view.x,
      dpr * view.y
    ];

    // 1) Draw base image
    ctx.setTransform(...toImage);
    ctx.imageSmoothingEnabled = view.scale < 1;
    ctx.drawImage(imageElement, 0, 0, width, height);

    // 2) Draw mode 3 consensus layers
    if (mode === 'consensus' && layers) {
      if (layers.fillBitmap) {
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = fillOpacity;
        ctx.drawImage(layers.fillBitmap, 0, 0, width, height);
        ctx.globalAlpha = 1.0;
      }

      // 3) Draw conflict hatching in screen-space
      if (layers.conflictBitmap && showHatching && patternCanvasRef.current) {
        if (!offscreenHatchRef.current) {
          offscreenHatchRef.current = document.createElement('canvas');
        }
        const hatchCanvas = offscreenHatchRef.current;
        if (hatchCanvas.width !== canvas.width || hatchCanvas.height !== canvas.height) {
          hatchCanvas.width = canvas.width;
          hatchCanvas.height = canvas.height;
        }

        const hctx = hatchCanvas.getContext('2d');
        hctx.setTransform(1, 0, 0, 1, 0, 0);
        hctx.globalCompositeOperation = 'source-over';
        hctx.clearRect(0, 0, hatchCanvas.width, hatchCanvas.height);

        // Fill with pattern
        const pat = hctx.createPattern(patternCanvasRef.current, 'repeat');
        hctx.fillStyle = pat;
        hctx.fillRect(0, 0, hatchCanvas.width, hatchCanvas.height);

        // Mask with conflict bitmap
        hctx.globalCompositeOperation = 'destination-in';
        hctx.setTransform(...toImage);
        hctx.imageSmoothingEnabled = false;
        hctx.drawImage(layers.conflictBitmap, 0, 0, width, height);

        // Composite onto main canvas
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(hatchCanvas, 0, 0);
      }
    }
  }, [view, imageElement, width, height, mode, layers, fillOpacity, showHatching]);

  // Pointer interactions for pan and hover probe
  const localPoint = (event, bounded = true) => {
    const bounds = viewportRef.current.getBoundingClientRect();
    const point = viewportToImage(
      { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
      viewRef.current
    );
    return bounded
      ? { x: clamp(point.x, 0, width), y: clamp(point.y, 0, height) }
      : point;
  };

  const handlePointerDown = (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    if (tool === 'pan' || event.button === 1 || event.altKey) {
      interactionRef.current = {
        kind: 'pan',
        x: event.clientX,
        y: event.clientY,
        view: viewRef.current
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
    }
  };

  const handlePointerMove = (event) => {
    const bounds = viewportRef.current.getBoundingClientRect();
    const screenX = event.clientX - bounds.left;
    const screenY = event.clientY - bounds.top;
    setTooltipPos({ x: screenX + 16, y: screenY + 16 });

    const p = localPoint(event);
    setCursor(p);

    if (interactionRef.current?.kind === 'pan') {
      const act = interactionRef.current;
      changeView({
        ...act.view,
        x: act.view.x + event.clientX - act.x,
        y: act.view.y + event.clientY - act.y
      });
      return;
    }

    if (mode === 'consensus' && onProbe) {
      onProbe(Math.floor(p.x), Math.floor(p.y));
    }
  };

  const handlePointerUp = (event) => {
    interactionRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleCanvasClick = () => {
    const hasConflict = probeResult?.counts?.some((c) => c.ratio < threshold);
    if (mode === 'consensus' && hasConflict && probeResult?.counts?.length > 0 && onConflictClick) {
      // Find class with most votes at conflict point
      const sorted = [...probeResult.counts].sort((a, b) => b.count - a.count);
      onConflictClick(sorted[0].classId);
    }
  };

  const zoom = (factor) => {
    if (!viewportRef.current) return;
    const bounds = viewportRef.current.getBoundingClientRect();
    changeView(
      zoomAt(viewRef.current, clamp(viewRef.current.scale * factor, 0.02, 32), {
        x: bounds.width / 2,
        y: bounds.height / 2
      })
    );
  };

  // Build rater index map for styling
  const raterIndexMap = new Map();
  raters.forEach((r, idx) => raterIndexMap.set(r.userId, idx));

  return (
    <div className="relative flex-1 min-w-0 min-h-0 flex flex-col bg-gray-900 overflow-hidden select-none">
      {/* Top Toolbar */}
      <div className="flex items-center justify-between gap-2 bg-gray-800/90 backdrop-blur border-b border-gray-700 px-3 py-1.5 text-xs text-gray-200 z-10">
        <div className="flex items-center gap-1">
          <button
            onClick={() => setTool('select')}
            className={`p-1.5 rounded flex items-center gap-1 ${
              tool === 'select' ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700'
            }`}
            title="Công cụ soi điểm / di chuột"
          >
            <MousePointer2 size={15} />
            <span className="hidden sm:inline">Soi điểm</span>
          </button>
          <button
            onClick={() => setTool('pan')}
            className={`p-1.5 rounded flex items-center gap-1 ${
              tool === 'pan' ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700'
            }`}
            title="Kéo di chuyển ảnh (hoặc giữ Alt)"
          >
            <Hand size={15} />
            <span className="hidden sm:inline">Pan</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => zoom(1 / 1.25)}
            className="p-1 text-gray-300 hover:text-white hover:bg-gray-700 rounded"
            title="Thu nhỏ"
          >
            <ZoomOut size={16} />
          </button>
          <span className="w-12 text-center text-xs font-mono">{Math.round(view.scale * 100)}%</span>
          <button
            onClick={() => zoom(1.25)}
            className="p-1 text-gray-300 hover:text-white hover:bg-gray-700 rounded"
            title="Phóng to"
          >
            <ZoomIn size={16} />
          </button>
          <button
            onClick={fit}
            className="p-1 text-gray-300 hover:text-white hover:bg-gray-700 rounded ml-1"
            title="Vừa khung hình"
          >
            <Maximize size={16} />
          </button>
        </div>
      </div>

      {/* Viewport Area */}
      <div
        ref={viewportRef}
        data-testid="review-viewport"
        className="relative flex-1 min-h-[300px] overflow-hidden outline-none touch-none"
        style={{ cursor: tool === 'pan' ? 'grab' : 'crosshair' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onClick={handleCanvasClick}
        onPointerLeave={() => {
          setCursor(null);
          setHoveredRaterId(null);
        }}
      >
        {/* Raster Layer (Canvas) */}
        <canvas
          ref={canvasRef}
          className="absolute inset-0 pointer-events-none"
          style={{ width: '100%', height: '100%' }}
        />

        {/* Vector Overlay Layer (SVG) */}
        {width > 0 && height > 0 && (
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            style={{
              position: 'absolute',
              left: view.x,
              top: view.y,
              width: width * view.scale,
              height: height * view.scale,
              overflow: 'hidden'
            }}
            className="pointer-events-none"
          >
            {/* Mode 2: Isolated contours per rater */}
            {mode === 'isolated' && isolatedData && (
              <g>
                {/* 1) Individual Rater Contours */}
                {isolatedData.contours.map((item) => {
                  const rIdx = raterIndexMap.get(item.userId) ?? 0;
                  const st = raterStyle(rIdx);
                  const isHovered = hoveredRaterId === item.userId;
                  const isAnyHovered = hoveredRaterId !== null;

                  return (
                    <path
                      key={item.userId}
                      d={item.path}
                      fill="none"
                      stroke={st.color}
                      strokeWidth={isHovered ? 3.5 : 2}
                      strokeDasharray={st.dash}
                      vectorEffect="non-scaling-stroke"
                      pointerEvents="stroke"
                      className="transition-opacity duration-150 cursor-pointer"
                      style={{
                        opacity: isAnyHovered ? (isHovered ? 1 : 0.25) : 0.9
                      }}
                      onPointerEnter={() => setHoveredRaterId(item.userId)}
                      onPointerLeave={() => setHoveredRaterId(null)}
                    />
                  );
                })}

                {/* 2) Majority Vote Contour (Underlay black + Overlay dashed white) */}
                {isolatedData.majorityPath && (
                  <g pointerEvents="none">
                    {/* Shadow / dark halo */}
                    <path
                      d={isolatedData.majorityPath}
                      fill="none"
                      stroke="#000000"
                      strokeWidth={3.5}
                      vectorEffect="non-scaling-stroke"
                      opacity={0.8}
                    />
                    {/* Dashed bright white */}
                    <path
                      d={isolatedData.majorityPath}
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={1.8}
                      strokeDasharray="6 4"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                )}
              </g>
            )}
          </svg>
        )}

        {/* Floating Tooltip in Mode 3 (Probe) */}
        {mode === 'consensus' && cursor && probeResult && tooltipPos && (
          <div
            className="absolute z-20 pointer-events-none bg-gray-900/90 text-white rounded-md px-2.5 py-1.5 text-xs shadow-lg border border-gray-700 backdrop-blur max-w-xs"
            style={{ left: tooltipPos.x, top: tooltipPos.y }}
          >
            <div className="font-mono text-[10px] text-gray-400 mb-1">
              ({Math.round(cursor.x)}, {Math.round(cursor.y)}) · {probeResult.R} người gán
            </div>
            {probeResult.counts.length === 0 ? (
              <div className="text-gray-400 italic">Nền (0 người gán)</div>
            ) : (
              <div className="space-y-0.5">
                {probeResult.counts.map((c) => {
                  const cls = classes.find((item) => item.id === c.classId);
                  const isConflict = c.ratio < threshold;
                  return (
                    <div key={c.classId} className="flex items-center gap-2 justify-between">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: cls?.color || '#3b82f6' }}
                        />
                        <span className="truncate">{cls?.name || `Lớp ${c.classId}`}</span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 font-mono">
                        <span className="font-semibold">
                          {c.count}/{probeResult.R}
                        </span>
                        <span className="text-[10px] text-gray-400">({Math.round(c.ratio * 100)}%)</span>
                        {isConflict && (
                          <span className="text-[10px] text-yellow-400 font-bold" title="Xung đột">
                            !
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {probeResult.counts.some((c) => c.ratio < threshold) && (
              <div className="mt-1 text-[10px] text-yellow-300 border-t border-gray-700 pt-0.5">
                Click để soi chi tiết ở Chế độ 2
              </div>
            )}
          </div>
        )}

        {/* Floating Tooltip in Mode 2 (Isolated hover) */}
        {mode === 'isolated' && hoveredRaterId && tooltipPos && isolatedData && (
          <div
            className="absolute z-20 pointer-events-none bg-gray-900/90 text-white rounded-md px-2.5 py-1.5 text-xs shadow-lg border border-gray-700 backdrop-blur"
            style={{ left: tooltipPos.x, top: tooltipPos.y }}
          >
            {(() => {
              const u = isolatedData.perUser.find((item) => item.userId === hoveredRaterId);
              const rIdx = raterIndexMap.get(hoveredRaterId) ?? 0;
              const st = raterStyle(rIdx);
              return (
                <div>
                  <div className="flex items-center gap-1.5 font-semibold">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: st.color }} />
                    <span>{u?.username || 'Người gán'}</span>
                  </div>
                  {u && (
                    <div className="mt-1 text-[11px] text-gray-300">
                      <div>Dice: <span className="font-mono font-medium text-white">{formatAgreement(u.dice)}</span></div>
                      <div>IoU: <span className="font-mono font-medium text-white">{formatAgreement(u.iou)}</span></div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* Bottom status bar */}
      <div className="flex items-center justify-between border-t border-gray-800 bg-gray-900 px-3 py-1 text-[11px] text-gray-400">
        <div>
          {width} × {height} px ·{' '}
          {mode === 'consensus'
            ? 'Chế độ 3: Bản đồ đồng thuận (Vùng gạch chéo = xung đột P < τ)'
            : `Chế độ 2: Soi chi tiết nhãn "${classes.find((c) => c.id === activeClass)?.name || activeClass}"`}
        </div>
        <div>Cuộn chuột để Zoom · Giữ Alt hoặc chọn Pan để kéo ảnh</div>
      </div>
    </div>
  );
});

export default ReviewViewport;

