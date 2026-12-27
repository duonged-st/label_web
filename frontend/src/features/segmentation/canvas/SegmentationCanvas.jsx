import { forwardRef, lazy, Suspense, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { imageFilter } from '../editor/displaySettings';
import { MousePointer2, Pentagon, Paintbrush, Eraser, Circle, BoxSelect, Hand, ZoomIn, ZoomOut, Maximize, Undo2, Redo2, Expand, Shrink, Check, X, ScanLine, Loader2 } from 'lucide-react';
import { boxFrom, clamp, createClientId, isMask, pickEraserTarget, regionHasMaskPixels, regionPoints, translateRegion, viewportToImage } from '../utils/segmentation';
import { hitTestRegionsAtPoint, hitTestSelectedHandle, regionHandlePoints } from './konvaRegionRenderer';
import { useCanvasViewport } from './useCanvasViewport';

const KonvaSegmentationStage = lazy(() => import('./KonvaSegmentationStage'));

const tools = [
  ['select', 'Chọn / sửa (V)', MousePointer2], ['polygon', 'Polygon (P)', Pentagon], ['brush', 'Brush (B)', Paintbrush],
  ['eraser', 'Eraser (E)', Eraser], ['sam', 'SAM (S)', ScanLine], ['ellipse', 'Ellipse ROI (O)', Circle], ['box', 'Box ROI (R)', BoxSelect], ['pan', 'Pan (H)', Hand]
];
const captions = { select: 'Chọn', polygon: 'Polygon', brush: 'Brush', eraser: 'Tẩy', sam: 'SAM', ellipse: 'Ellipse', box: 'Box', pan: 'Pan' };
const TOOL_SHORTCUTS = {
  v: 'select',
  p: 'polygon',
  b: 'brush',
  e: 'eraser',
  s: 'sam',
  o: 'ellipse',
  r: 'box',
  h: 'pan'
};

const SegmentationCanvas = forwardRef(function SegmentationCanvas({
  imageUrl,
  display,
  filename,
  fullscreen,
  onToggleFullscreen,
  width,
  height,
  regions,
  classes,
  activeClassId,
  selectedId,
  lockedIds,
  onSelect,
  onChange,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  opacity,
  masksVisible,
  brushSize,
  onAdjustBrushSize,
  onStatus,
  disabled,
  active = true,
  sam,
  onSamBox,
  onCancelSam,
  tool: controlledTool = null,
  onToolChange = null,
  samPrecomputeStatus = 'idle',
  allowedTools = null,
  baseMaskOverlayUrl = null,
  baseEraseStrokes = [],
  onBaseErase = null
}, ref) {
  const gammaId = useId();
  const interaction = useRef(null);
  const { viewport, view, viewRef, stageSize, changeView, stopZoom, fit, zoom } = useCanvasViewport({
    width,
    height,
    display,
    active,
    interactionRef: interaction,
    onAdjustBrushSize
  });
  const [internalTool, setInternalTool] = useState('brush');
  const tool = controlledTool ?? internalTool;
  const setTool = onToolChange ?? setInternalTool;
  const [polygon, setPolygon] = useState([]);
  const polygonRef = useRef([]);
  const [preview, setPreview] = useState(null);
  const [pointer, setPointer] = useState(null);
  const cursor = pointer && viewportToImage(pointer, view);
  const [spacePan, setSpacePan] = useState(false);
  const spacePanRef = useRef(false);
  const keyActionsRef = useRef({});
  const samPending = Boolean(sam && !sam.region);
  const visibleTools = useMemo(
    () => (Array.isArray(allowedTools) ? tools.filter(([id]) => allowedTools.includes(id)) : tools),
    [allowedTools]
  );
  const allowedToolSet = useMemo(
    () => (Array.isArray(allowedTools) ? new Set(allowedTools) : null),
    [allowedTools]
  );
  const [previewBaseErase, setPreviewBaseErase] = useState(null);
  const shown = preview || regions;
  const shownBaseErase = previewBaseErase || baseEraseStrokes;
  const selected = shown.find((region) => region.id === selectedId);
  const selectedMask = selected && isMask(selected) ? selected : null;
  const selectedLocked = lockedIds.has(selectedId);
  const lockMessage = 'Vùng đã khóa. Mở khóa để chỉnh sửa hoặc nhấn Esc để bỏ chọn.';

  const clearDraft = () => {
    interaction.current = null;
    polygonRef.current = [];
    setPolygon([]);
    setPreview(null);
    setPreviewBaseErase(null);
  };
  useImperativeHandle(ref, () => ({
    hasDraft: () => polygonRef.current.length > 0 || Boolean(interaction.current),
    cancelDraft: clearDraft,
    activateBrush: () => { clearDraft(); setTool('brush'); }
  }));
  const finishPolygon = () => {
    if (polygonRef.current.length < 3) { onStatus('Polygon cần ít nhất 3 điểm.'); return; }
    if (!activeClassId) { onStatus('Chọn nhãn trước khi vẽ.'); return; }
    const id = createClientId();
    onChange([...regions, { id, type: 'polygon', classId: activeClassId, points: polygonRef.current, strokes: [], visible: true }]);
    onSelect(id);
    clearDraft();
  };
  const localPoint = (event, bounded = true) => {
    const bounds = viewport.current.getBoundingClientRect();
    const point = viewportToImage({ x: event.clientX - bounds.left, y: event.clientY - bounds.top }, viewRef.current);
    return bounded ? { x: clamp(point.x, 0, width), y: clamp(point.y, 0, height) } : point;
  };
  const applyInteraction = (point) => {
    const action = interaction.current;
    if (!action || action.kind === 'pan') return;
    if (action.kind === 'base-erase') {
      const last = action.stroke.points.at(-1);
      if (Math.hypot(last.x - point.x, last.y - point.y) >= Math.max(0.25, 1 / viewRef.current.scale)) {
        action.stroke.points.push(point);
      }
      action.nextBaseErase = [...baseEraseStrokes, { ...action.stroke, points: [...action.stroke.points] }];
      setPreviewBaseErase(action.nextBaseErase);
      return;
    }
    let next;
    if (action.kind === 'stroke') {
      const last = action.stroke.points.at(-1);
      if (Math.hypot(last.x - point.x, last.y - point.y) >= Math.max(0.25, 1 / viewRef.current.scale)) action.stroke.points.push(point);
      next = { ...action.region, strokes: [...(action.region.strokes || []), { ...action.stroke, points: [...action.stroke.points] }] };
    } else if (action.kind === 'roi') next = { ...action.region, box: boxFrom(action.start, point) };
    else if (action.kind === 'vertex') next = { ...action.region, points: action.region.points.map((value, index) => index === action.vertex ? point : value) };
    else if (action.kind === 'resize') next = { ...action.region, box: boxFrom(action.anchor, point) };
    else {
      const bounds = regionPoints(action.region).reduce((box, value) => ({ left: Math.min(box.left, value.x), right: Math.max(box.right, value.x), top: Math.min(box.top, value.y), bottom: Math.max(box.bottom, value.y) }), { left: width, right: 0, top: height, bottom: 0 });
      const dx = point.x - action.start.x, dy = point.y - action.start.y;
      next = action.region.baseShape?.type === 'rle'
        ? translateRegion(action.region, clamp(Math.round(dx), Math.ceil(-bounds.left), Math.floor(width - bounds.right)),
          clamp(Math.round(dy), Math.ceil(-bounds.top), Math.floor(height - bounds.bottom)))
        : translateRegion(action.region, clamp(dx, -bounds.left, width - bounds.right), clamp(dy, -bounds.top, height - bounds.bottom));
    }
    action.next = action.isNew ? [...regions, next] : regions.map((region) => region.id === next.id ? next : region);
    setPreview(action.next);
  };
  const pointerDown = (event) => {
    if (disabled || (event.button !== 0 && event.button !== 1)) return;
    stopZoom();
    viewport.current.focus({ preventScroll: true });
    if (tool === 'pan' || event.button === 1 || event.altKey || spacePanRef.current) {
      interaction.current = { kind: 'pan', x: event.clientX, y: event.clientY, view: viewRef.current };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    const raw = localPoint(event, false);
    if (sam) return;
    if (raw.x < 0 || raw.x > width || raw.y < 0 || raw.y > height) return;
    const point = localPoint(event);
    if (tool === 'polygon') {
      if (!activeClassId) { onStatus('Dataset cần có nhãn; hãy chọn nhãn trước khi vẽ.'); return; }
      if (event.detail > 1) return;
      if (polygonRef.current.length >= 3 && Math.hypot(point.x - polygonRef.current[0].x, point.y - polygonRef.current[0].y) * viewRef.current.scale < 9) { finishPolygon(); return; }
      polygonRef.current = [...polygonRef.current, point];
      setPolygon(polygonRef.current);
      return;
    }
    if (tool === 'select') {
      const selectedRegion = regions.find((item) => item.id === selectedId);
      const hitHandle = selectedRegion && !selectedLocked && (!isMask(selectedRegion) || masksVisible)
        ? hitTestSelectedHandle(selectedRegion, point, viewRef.current.scale)
        : null;
      if (hitHandle) {
        if (hitHandle.kind === 'vertex') {
          interaction.current = { kind: 'vertex', region: selectedRegion, start: point, vertex: hitHandle.index };
        } else {
          const box = selectedRegion.box;
          const anchor = {
            x: hitHandle.index & 1 ? box.x : box.x + box.width,
            y: hitHandle.index & 2 ? box.y : box.y + box.height
          };
          interaction.current = { kind: 'resize', region: selectedRegion, start: point, anchor };
        }
      } else {
        const selectableRegions = masksVisible ? regions : regions.filter((r) => !isMask(r));
        const region = hitTestRegionsAtPoint(selectableRegions, point, viewRef.current.scale);
        onSelect(region?.id || null);
        if (!region) return;
        if (lockedIds.has(region.id)) { onStatus(lockMessage); return; }
        interaction.current = { kind: 'move', region, start: point };
      }
    } else if (tool === 'eraser' || tool === 'brush') {
      if (selectedLocked) { onStatus(lockMessage); return; }
      if (!masksVisible || (selectedMask && !selectedMask.visible)) {
        onStatus('Hãy hiện mask trước khi tô hoặc tẩy.');
        return;
      }
      let eraseTarget;
      if (tool === 'eraser') {
        const visibleMasks = regions.filter((region) => region.visible && isMask(region));
        const hit = selectedMask || hitTestRegionsAtPoint(visibleMasks, point, viewRef.current.scale);
        if (!hit && baseMaskOverlayUrl && onBaseErase) {
          interaction.current = {
            kind: 'base-erase',
            stroke: { mode: 'erase', size: brushSize, points: [point] }
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
          applyInteraction(point);
          return;
        }
        eraseTarget = pickEraserTarget(visibleMasks, hit?.id, selectedMask?.id);
        if (!eraseTarget) { onStatus('Bấm lên mask cần tẩy hoặc chọn vùng trong danh sách bên phải.'); return; }
        if (lockedIds.has(eraseTarget.id)) { onStatus(lockMessage); return; }
      }
      if (tool === 'brush' && !selectedMask && !activeClassId) { onStatus('Chọn nhãn trước khi vẽ.'); return; }
      const existing = tool === 'eraser' ? eraseTarget : selectedMask;
      const region = existing || { id: createClientId(), type: 'brush', classId: activeClassId, visible: true, strokes: [] };
      interaction.current = { kind: 'stroke', region, isNew: !existing, stroke: { mode: tool === 'eraser' ? 'erase' : 'paint', size: brushSize, points: [point] } };
      onSelect(region.id);
    } else {
      if (!activeClassId) { onStatus('Chọn nhãn trước khi vẽ Box hoặc ROI.'); return; }
      const region = { id: createClientId(), type: tool === 'sam' ? 'box' : tool, classId: activeClassId, visible: true };
      interaction.current = { kind: 'roi', sam: tool === 'sam', region, isNew: true, start: point };
      if (tool !== 'sam') onSelect(region.id);
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
    applyInteraction(point);
  };
  const pointerMove = (event) => {
    const bounds = viewport.current.getBoundingClientRect();
    const position = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    setPointer(position);
    const action = interaction.current;
    if (action?.kind === 'pan') changeView({ ...action.view, x: action.view.x + event.clientX - action.x, y: action.view.y + event.clientY - action.y });
    else if (action) applyInteraction(localPoint(event));
  };
  const pointerUp = (event) => {
    const action = interaction.current;
    if (!action) return;
    if (action.kind === 'base-erase') {
      applyInteraction(localPoint(event));
      if (action.nextBaseErase && onBaseErase) {
        onBaseErase(action.nextBaseErase);
      }
      interaction.current = null;
      setPreviewBaseErase(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      return;
    }
    if (action.kind !== 'pan') {
      applyInteraction(localPoint(event));
      const target = action.next?.find((region) => region.id === action.region.id);
      if (action.sam) {
        interaction.current = null;
        if (target?.box) onSamBox(target.box);
      } else if (target && action.stroke?.mode === 'erase' && !regionHasMaskPixels(target, width, height)) {
        // Commit once so Undo restores the mask before the last eraser gesture.
        onChange(action.next.filter(region => region.id !== target.id));
        onSelect(null);
      } else if (target && (!target.box || (target.box.width >= 0.01 && target.box.height >= 0.01))) {
        onChange(action.next);
      }
    }
    interaction.current = null;
    setPreview(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  useEffect(() => {
    keyActionsRef.current = {
      handleKeyDown: (event) => {
        if (event.target?.closest('input,select,textarea,[contenteditable]')) return;
        if (event.code === 'Space') {
          event.preventDefault();
          if (!spacePanRef.current) {
            spacePanRef.current = true;
            setSpacePan(true);
          }
          return;
        }
        if (event.key === 'Escape') {
          if (sam) onCancelSam();
          else if (!interaction.current && !polygonRef.current.length) onSelect(null);
          clearDraft();
          return;
        }
        if (sam) return;
        if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
          event.preventDefault(); clearDraft();
          if (event.shiftKey || event.key.toLowerCase() === 'y') onRedo(); else onUndo();
          return;
        }
        if (disabled) return;
        if (event.key === 'Enter' && polygonRef.current.length) { event.preventDefault(); finishPolygon(); return; }
        if (event.key === 'Delete' && selectedId) {
          event.preventDefault();
          if (selectedLocked) { onStatus(lockMessage); return; }
          clearDraft();
          onChange(regions.filter(region => region.id !== selectedId));
          onSelect(null);
          return;
        }
        if (!event.ctrlKey && !event.metaKey && !event.altKey) {
          const lower = event.key.toLowerCase();
          if (lower === 'f') {
            event.preventDefault();
            fit();
            return;
          }
          if (TOOL_SHORTCUTS[lower] && (!allowedToolSet || allowedToolSet.has(TOOL_SHORTCUTS[lower]))) {
            event.preventDefault();
            clearDraft();
            setTool(TOOL_SHORTCUTS[lower]);
            return;
          }
          if (event.key === '[') { event.preventDefault(); onAdjustBrushSize?.(-1); }
          if (event.key === ']') { event.preventDefault(); onAdjustBrushSize?.(1); }
        }
      }
    };
  });

  useEffect(() => {
    if (!active) {
      spacePanRef.current = false;
      queueMicrotask(() => setSpacePan(false));
      return undefined;
    }
    const onKeyDown = (event) => keyActionsRef.current.handleKeyDown?.(event);
    const resetSpace = (event) => {
      if (!event || event.code === 'Space') {
        if (spacePanRef.current) {
          spacePanRef.current = false;
          setSpacePan(false);
        }
      }
    };
    const onBlur = () => resetSpace();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', resetSpace);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', resetSpace);
      window.removeEventListener('blur', onBlur);
    };
  }, [active]);
  const handlePoints = useMemo(() => tool === 'select' && !selectedLocked
    ? regionHandlePoints(selected) : [], [tool, selectedLocked, selected]);
  const toolButton = display
    ? 'flex flex-1 min-w-10 max-w-20 flex-col items-center gap-1 rounded-md py-1 text-[11px] disabled:opacity-40'
    : 'px-2 py-2 rounded text-xs flex items-center gap-1 disabled:opacity-40';
  const polygonActions = polygon.length > 0 && <>
    <button onClick={finishPolygon} className="px-2 text-xs text-blue-700 flex items-center gap-1"><Check size={15}/>Đóng Polygon ({polygon.length})</button>
    <button onClick={clearDraft} title="Hủy nét đang vẽ" className="p-2"><X size={16}/></button>
  </>;

  return <main className={display ? 'min-w-0 min-h-0 flex flex-1 flex-col bg-[#17191e]' : 'min-w-0 min-h-0 flex flex-col bg-[#17191e] border-r border-gray-200'}>
    <div className={display
      ? 'flex shrink-0 items-center overflow-x-auto bg-white border-b border-gray-200 px-1.5 py-1 gap-0.5'
      : 'flex flex-wrap gap-1 bg-white border-b border-gray-200 p-2'}>
      {visibleTools.map(([id, label, icon]) => {
        const Icon = icon;
        return (
          <button key={id} title={label} aria-label={label} aria-pressed={!sam && tool === id}
            disabled={disabled || Boolean(sam)} onClick={() => { clearDraft(); setTool(id); }}
            className={`${toolButton} ${display && id === 'polygon' ? '!min-w-12' : ''} ${!sam && tool === id ? 'bg-blue-100 text-blue-700 font-medium' : 'text-slate-700 hover:bg-gray-100'}`}>
            <Icon size={display ? 18 : 16}/>
            {display ? (selectedMask && id === 'brush' ? 'Tô thêm' : captions[id]) : <span className={id === 'sam' ? '' : 'hidden 2xl:inline'}>{label}</span>}
          </button>
        );
      })}
      <span className="h-7 border-l mx-1"/>
      {[[onUndo, canUndo, Undo2, 'Hoàn tác', 'Ctrl+Z'], [onRedo, canRedo, Redo2, 'Khôi phục', 'Ctrl+Y', 'Làm lại']].map(([run, canRun, icon, label, key, caption = label]) => {
        const Icon = icon;
        return (
          <button key={key} title={label + ' (' + key + ')'} aria-label={label} disabled={!canRun || disabled || Boolean(sam)}
            onClick={() => { clearDraft(); run(); }} className={`${toolButton} hover:bg-gray-100 ${display ? 'whitespace-nowrap !min-w-[51px]' : ''}`}>
            <Icon size={17}/>{display && caption}
          </button>
        );
      })}
      {display ? (
        <button onClick={onToggleFullscreen} title={fullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
          className="ml-auto p-2 rounded hover:bg-gray-100">
          {fullscreen ? <Shrink size={17}/> : <Expand size={17}/>}
        </button>
      ) : polygonActions}
    </div>
    {display && polygonActions && <div className="absolute left-1/2 -translate-x-1/2 mt-16 z-10 flex bg-white rounded shadow text-xs">{polygonActions}</div>}
    {display && <svg width="0" height="0" className="absolute" aria-hidden="true">
        <defs><filter id={gammaId} colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="gamma" amplitude="1" exponent={1 / display.gamma} offset="0"/>
            <feFuncG type="gamma" amplitude="1" exponent={1 / display.gamma} offset="0"/>
            <feFuncB type="gamma" amplitude="1" exponent={1 / display.gamma} offset="0"/>
          </feComponentTransfer>
        </filter></defs>
      </svg>}
    <div ref={viewport} tabIndex={0} aria-label="Canvas gán nhãn vùng" aria-busy={samPending} data-testid="segmentation-viewport" className={`relative flex-1 ${display ? 'min-h-0' : 'min-h-[360px]'} overflow-hidden outline-none touch-none`} style={{ cursor: sam ? 'crosshair' : (tool === 'pan' || spacePan) ? 'grab' : tool === 'select' ? 'default' : 'crosshair' }} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={clearDraft} onPointerLeave={() => setPointer(null)} onDoubleClick={() => { if (!sam && tool === 'polygon' && polygonRef.current.length >= 3) finishPolygon(); }} onContextMenu={(event) => event.preventDefault()}>
      <Suspense fallback={null}>
        <KonvaSegmentationStage
          stageWidth={stageSize.width}
          stageHeight={stageSize.height}
          view={view}
          imageUrl={imageUrl}
          photoFilter={imageFilter(display, gammaId)}
          width={width}
          height={height}
          baseMaskOverlayUrl={baseMaskOverlayUrl}
          shownBaseErase={shownBaseErase}
          masksVisible={masksVisible}
          opacity={opacity}
          shown={shown}
          classes={classes}
          selectedId={selectedId}
          sam={sam}
          tool={tool}
          selected={selected}
          handlePoints={handlePoints}
          polygon={polygon}
          activeClassId={activeClassId}
          cursor={cursor}
          brushSize={brushSize}
        />
      </Suspense>
      {samPending && <div className="pointer-events-none absolute inset-0 grid place-items-center bg-slate-900/10 p-3">
        <div className="flex flex-wrap items-center justify-center gap-3 rounded-lg border border-blue-200 bg-white px-4 py-3 text-sm text-blue-900 shadow-lg">
          <span role="status" aria-atomic="true" className="inline-flex items-center gap-2 font-medium">
            <Loader2 aria-hidden="true" size={18} className="motion-safe:animate-spin text-blue-600" />
            {sam.state === 'queued' ? (
              <span>
                MedSAM · Vị trí chờ {sam.position}
                <span className="block text-xs font-normal text-blue-800">
                  Còn {sam.position} yêu cầu phía trước. Tự chạy khi đến lượt.
                </span>
              </span>
            ) : sam.state === 'processing' ? 'MedSAM đang tạo mask…' : 'Đang gửi yêu cầu MedSAM…'}
          </span>
          <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={onCancelSam}
            className="pointer-events-auto rounded border border-blue-200 px-3 py-1.5 hover:bg-blue-50">
            Hủy SAM
          </button>
        </div>
      </div>}
      {!sam && selectedMask && (tool === 'brush' || tool === 'eraser') && (
        <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-2 rounded-md bg-slate-950/85 px-2 py-1 text-xs text-white shadow"
          onPointerDown={event => event.stopPropagation()}>
          <span>{selectedLocked ? 'Đã khóa' : !selectedMask.visible || !masksVisible ? 'Đang ẩn' : tool === 'brush' ? 'Tô thêm' : 'Tẩy'} · Vùng {shown.indexOf(selectedMask) + 1}</span>
          <button type="button" title="Bỏ chọn vùng (Esc)" aria-label="Bỏ chọn vùng"
            onClick={() => onSelect(null)} className="pointer-events-auto rounded p-0.5 hover:bg-white/20"><X size={14}/></button>
        </div>
      )}
    </div>
    <div className={`flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2 text-xs ${display ? 'border-gray-700 bg-[#252931] text-gray-100' : 'border-gray-200 bg-white text-gray-600'}`}>
      {display ? <div className="flex min-w-0 items-center gap-3">
        <span className="truncate" title={filename}>{filename}</span>
        <span className="hidden sm:inline shrink-0 text-gray-300 border-l border-slate-500 pl-3">{width} × {height} px</span>
        {tool === 'sam' && <span className="truncate">Kéo Box quanh đối tượng</span>}
      </div> : <span className="min-w-0 truncate">{width} × {height} px · {sam ? 'Esc hủy · Enter áp dụng SAM · Space+kéo pan' : tool === 'sam' ? 'Kéo Box quanh đối tượng để tạo mask MedSAM' : tool === 'polygon' ? 'Click thêm điểm · Enter đóng · Esc hủy' : tool === 'select' ? 'Kéo vùng / điểm để sửa · Delete xóa' : tool === 'eraser' ? 'Bấm trực tiếp lên mask cần tẩy · [ ] hoặc Shift+Cuộn đổi cỡ' : 'B/P/E/S/V/H · 1-9 chọn nhãn · Space+kéo pan · Shift+Cuộn cỡ cọ · F vừa khung'}</span>}
      <div className="flex shrink-0 items-center gap-2">
        {tool === 'sam' && (samPrecomputeStatus === 'preparing' || samPrecomputeStatus === 'ready') && (
          <span
            data-testid="sam-precompute-status"
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              samPrecomputeStatus === 'preparing'
                ? (display ? 'bg-blue-500/20 text-blue-200 border border-blue-400/30' : 'bg-blue-50 text-blue-700 border border-blue-200')
                : (display ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30' : 'bg-emerald-50 text-emerald-700 border border-emerald-200')
            }`}
          >
            {samPrecomputeStatus === 'preparing'
              ? <Loader2 size={12} aria-hidden="true" className="motion-safe:animate-spin shrink-0" />
              : <Check size={12} aria-hidden="true" className="shrink-0" />}
            <span>{samPrecomputeStatus === 'preparing' ? 'Đang chuẩn bị SAM…' : 'SAM sẵn sàng'}</span>
          </span>
        )}
        <button aria-label="Thu nhỏ" title="Thu nhỏ" onClick={() => zoom(1 / 1.25)}><ZoomOut size={16} /></button><span className="w-12 text-center">{Math.round(view.scale * 100)}%</span><button aria-label="Phóng to" title="Phóng to" onClick={() => zoom(1.25)}><ZoomIn size={16} /></button><button aria-label="Vừa khung" title="Vừa khung" onClick={fit}><Maximize size={16} /></button>
      </div>
    </div>
  </main>;
});
export default SegmentationCanvas;
