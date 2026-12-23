import { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { ZoomIn, ZoomOut, Maximize, Hand } from 'lucide-react';
import { clamp, viewportToImage, zoomAt } from '../utils/segmentation';
import { ALL_CLASSES_ID, formatAgreement, raterStyle } from '../utils/consensus';

const KonvaReviewStage = lazy(() => import('../canvas/KonvaReviewStage'));

const ReviewViewport = forwardRef(function ReviewViewport({
  imageUrl,
  width,
  height,
  mode,
  tabs,
  visibleUserIds,
  onOpacityChange,
  layers, // { fillBitmap, conflictBitmap, ... }
  fillOpacity = 0.7,
  showHatching = false,
  threshold = 0.7,
  isolatedData = null, // { contours: [...], majorityPath, ... }
  activeClass = null,
  raters = [], // array of { userId, username } in order
  onProbe = null,
  probeResult = null,
  onConflictClick = null,
  classes = [],
  classStats = []
}, ref) {
  const viewportRef = useRef(null);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const viewRef = useRef(view);
  const fittedRef = useRef(false);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  const [tool, setTool] = useState('select'); // 'select' | 'pan'
  const interactionRef = useRef(null);
  const [cursor, setCursor] = useState(null);
  const [hoveredRaterId, setHoveredRaterId] = useState(null);
  const [tooltipPos, setTooltipPos] = useState(null);

  const changeView = useCallback((next) => {
    fittedRef.current = false;
    setCursor(null);
    viewRef.current = next;
    setView(next);
  }, []);

  const fit = useCallback(() => {
    if (!viewportRef.current || !width || !height) return;
    const bounds = viewportRef.current.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const padding = 0;
    const scale = Math.min((bounds.width - padding) / width, (bounds.height - padding) / height);
    changeView({
      scale,
      x: (bounds.width - width * scale) / 2,
      y: (bounds.height - height * scale) / 2
    });
    fittedRef.current = true;
  }, [width, height, changeView]);

  useImperativeHandle(ref, () => ({
    fit,
    focusRegion(region) {
      const bounds = viewportRef.current.getBoundingClientRect();
      const scale = Math.min(32, bounds.width / (region.width * 1.5), bounds.height / (region.height * 1.5));
      changeView({
        scale,
        x: bounds.width / 2 - (region.x + region.width / 2) * scale,
        y: bounds.height / 2 - (region.y + region.height / 2) * scale
      });
    }
  }), [fit, changeView]);

  useEffect(() => {
    if (!width || !height) return;
    fittedRef.current = false;
    fit();
  }, [imageUrl, width, height, fit]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const syncSize = () => {
      const bounds = el.getBoundingClientRect();
      setStageSize({ width: Math.max(0, Math.round(bounds.width)), height: Math.max(0, Math.round(bounds.height)) });
      if (fittedRef.current) fit();
    };
    const observer = new ResizeObserver(syncSize);
    observer.observe(el);
    syncSize();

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
    setTooltipPos({
      x: screenX + 192 > bounds.width ? Math.max(0, screenX - 180) : screenX + 14,
      y: Math.max(0, screenY - 76)
    });

    const p = localPoint(event, false);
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

    if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
      setCursor(null);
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
    if (tool === 'pan' || !atCursor) return;
    const hasConflict = probeResult?.counts?.some((c) => c.ratio < threshold);
    if (mode === 'consensus' && hasConflict && probeResult?.counts?.length > 0 && onConflictClick) {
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

  const atCursor = cursor && probeResult && probeResult.x === Math.floor(cursor.x) && probeResult.y === Math.floor(cursor.y);
  const isAllClasses = mode === 'consensus' && activeClass === ALL_CLASSES_ID;
  const cls = isAllClasses ? null : classes.find(c => c.id === activeClass);
  const presentClassIds = new Set(classStats.filter((item) => item.any > 0).map((item) => item.classId));
  const legendClasses = presentClassIds.size > 0
    ? classes.filter((c) => presentClassIds.has(c.id))
    : classes.filter((c) => c.active !== false);
  const count = visibleUserIds.length;
  const levels = count > 5 ? [1, Math.ceil(count / 2), count] : Array.from({ length: count }, (_, i) => i + 1);
  const raterIndexMap = new Map();
  raters.forEach((r, idx) => raterIndexMap.set(r.userId, idx));

  return (
    <div className="relative flex-1 min-w-0 min-h-0 flex flex-col bg-gray-900 overflow-hidden select-none">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 px-3 py-2.5 text-sm">
        {tabs}
        <div className="flex items-center gap-1 text-gray-800 dark:text-gray-200">
          <button onClick={() => setTool(tool === 'pan' ? 'select' : 'pan')} aria-pressed={tool === 'pan'}
            className="p-2 rounded hover:bg-gray-100 dark:hover:bg-gray-800 aria-pressed:bg-blue-50 dark:aria-pressed:bg-blue-950 aria-pressed:text-blue-600 dark:aria-pressed:text-blue-400" title="Kéo ảnh (Alt)"><Hand size={17} /></button>
          <button onClick={() => zoom(0.8)} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded" title="Thu nhỏ"><ZoomOut size={19} /></button>
          <span className="min-w-12 text-center tabular-nums">{Math.round(view.scale * 100)}%</span>
          <button onClick={() => zoom(1.25)} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded" title="Phóng to"><ZoomIn size={19} /></button>
          <button onClick={fit} className="px-3 ml-1 hover:text-blue-600 dark:hover:text-blue-400 border-l border-gray-200 dark:border-gray-700" title="Vừa khung hình (F)"><Maximize size={18} /></button>
        </div>
      </div>

      {/* Viewport Area */}
      <div
        ref={viewportRef}
        data-testid="review-viewport"
        className="relative flex-1 min-h-0 overflow-hidden outline-none touch-none"
        style={{ cursor: tool === 'pan' ? 'grab' : 'crosshair' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onClick={handleCanvasClick}
        onPointerLeave={() => {
          setCursor(null);
          setHoveredRaterId(null);
        }}
      >
        <Suspense fallback={null}>
          <KonvaReviewStage
            stageWidth={stageSize.width}
            stageHeight={stageSize.height}
            view={view}
            imageUrl={imageUrl}
            width={width}
            height={height}
            mode={mode}
            layers={layers}
            fillOpacity={fillOpacity}
            showHatching={showHatching}
            isolatedData={isolatedData && {
              ...isolatedData,
              contours: isolatedData.contours.filter(c => visibleUserIds.includes(c.userId))
            }}
            raters={raters}
            hoveredRaterId={hoveredRaterId}
            onHoverRater={setHoveredRaterId}
            tool={tool}
          />
        </Suspense>

        {mode === 'consensus' && atCursor && tooltipPos && probeResult.counts.length > 0 && (
          <div className="absolute z-20 pointer-events-none bg-gray-950/90 text-white rounded-md px-3 py-2 text-xs shadow-md border border-white/30 min-w-44 max-w-64" style={{ left: tooltipPos.x, top: tooltipPos.y }}>
            {isAllClasses ? (
              <div className="space-y-1.5">
                {probeResult.isTie && (
                  <div className="inline-block rounded bg-amber-500/90 text-gray-950 font-semibold px-1.5 py-0.5 text-[10px]">
                    Bằng phiếu · xung đột nhãn
                  </div>
                )}
                {!probeResult.isTie && probeResult.isOverlap && (
                  <div className="inline-block rounded bg-sky-400/90 text-gray-950 font-semibold px-1.5 py-0.5 text-[10px]">
                    Trùng nhiều nhãn
                  </div>
                )}
                {probeResult.counts.map((item) => {
                  const itemCls = classes.find((c) => c.id === item.classId);
                  return (
                    <div key={item.classId} className="space-y-0.5">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <span className="w-3 h-3 shrink-0 rounded" style={{ backgroundColor: itemCls?.color || '#9ca3af' }} />
                        <span className="truncate">{itemCls?.name || `Lớp ${item.classId}`}</span>
                      </div>
                      <div className="pl-4.5 text-[11px] text-gray-200 tabular-nums">
                        {item.count}/{probeResult.R} người · {(100 * item.ratio).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1.5 font-semibold mb-1">
                  <span className="w-3 h-3 shrink-0 rounded" style={{ backgroundColor: cls?.color }} />
                  <span className="truncate">{cls?.name}</span>
                </div>
                {probeResult.counts[0].count}/{probeResult.R} người · {(100 * probeResult.counts[0].ratio).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%
              </>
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

      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#23252b] px-5 py-3 text-xs sm:text-sm text-white">
        {mode === 'consensus' ? (
          isAllClasses ? (
            <div className="flex flex-wrap items-center gap-3">
              <strong>Tất cả nhãn</strong>
              {!count && <span className="text-gray-300">Không có mask đang hiện</span>}
              {count > 0 && legendClasses.map((c) => (
                <span key={c.id} className="flex gap-1.5 items-center text-xs">
                  <span className="w-3.5 h-3.5 rounded-sm border border-white/30 shrink-0" style={{ backgroundColor: c.color }} />
                  <span>{c.name}</span>
                </span>
              ))}
              {count > 1 && (
                <span className="flex gap-1.5 items-center text-xs text-amber-200" title="Vùng có nhiều nhãn chồng nhau hoặc bằng phiếu được đánh dấu bằng gạch chéo trắng/đen">
                  <span
                    className="w-4 h-4 rounded-sm border border-white/40 shrink-0"
                    style={{
                      backgroundImage: 'repeating-linear-gradient(45deg, rgba(0,0,0,0.75) 0 2px, transparent 2px 5px), repeating-linear-gradient(-45deg, #ffffff 0 1.5px, transparent 1.5px 5px)'
                    }}
                  />
                  Trùng / bằng phiếu
                </span>
              )}
              <span className="text-[11px] text-gray-300">Độ đậm = tỷ lệ đồng thuận</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-4">
              <strong>Đồng thuận</strong>
              {!count && <span className="text-gray-300">Không có mask đang hiện</span>}
              {levels.map(n => (
                <span key={n} className="flex gap-1.5 items-center">
                  <span className="rounded bg-gray-200 overflow-hidden">
                    <span className="block w-5 h-5" style={{ backgroundColor: cls?.color, opacity: n / count }} />
                  </span>{n}/{count}
                </span>
              ))}
            </div>
          )
        ) : <span>Viền màu theo người gán · Nét đứt trắng là đường viền đa số</span>}
        {mode === 'consensus' && (
          <label className="flex items-center gap-3">
            Độ mờ
            <input className="accent-blue-500 w-24 xl:w-32" type="range" min="0" max="100" value={Math.round(fillOpacity * 100)} onChange={e => onOpacityChange(Number(e.target.value) / 100)} />
            <span className="w-10 tabular-nums">{Math.round(fillOpacity * 100)}%</span>
          </label>
        )}
      </div>
    </div>
  );
});

export default ReviewViewport;
