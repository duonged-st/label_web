import { X, AlertTriangle } from 'lucide-react';
import RegionActions from '../components/RegionActions';
import { clamp, isMask } from '../utils/segmentation';

export default function FinalMaskEditorPanel({
  editSession,
  classes = [],
  width = 0,
  height = 0,
  saving = false,
  onSelectClass,
  onSelectRegion,
  lockedIds,
  onToggleLock,
  onChangeRegion,
  onToggleRegionVisible,
  onDeleteRegion,
  onToggleMasksVisible,
  onChangeOpacity,
  onChangeBrushSize,
  onCancelEdit
}) {
  const {
    sourceLabel,
    regions = [],
    baseEraseStrokes = [],
    baseMaskOverlayUrl = null,
    selectedId,
    activeClassId,
    opacity = 42,
    masksVisible = true,
    brushSize = 24,
    dirty = false,
    savedDraftVersion = null
  } = editSession;
  const hasBaseRaster = Boolean(editSession.hasBaseRaster || baseMaskOverlayUrl);

  const activeClasses = classes.filter((item) => item.active);
  const selected = regions.find((r) => r.id === selectedId);
  const brushLimit = width && height ? Math.min(1000, Math.max(width, height) * 2) : 100;
  const brushPresets = width && height
    ? [
        ['Nhỏ', clamp(Math.round(Math.min(width, height) * 0.015), 4, brushLimit)],
        ['Vừa', clamp(Math.round(Math.min(width, height) * 0.04), 4, brushLimit)],
        ['Lớn', clamp(Math.round(Math.min(width, height) * 0.1), 4, brushLimit)]
      ]
    : [['Nhỏ', 8], ['Vừa', 24], ['Lớn', 64]];

  return (
    <aside className="w-80 flex-shrink-0 flex flex-col bg-white border-l border-gray-200 text-sm overflow-y-auto">
      <div className="p-3 border-b border-blue-200 bg-blue-50/70 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-bold text-blue-900 uppercase tracking-wide">Chỉnh sửa Final Mask</h2>
          <span className={`px-2 py-0.5 rounded text-[11px] font-medium ${
            dirty ? 'bg-amber-100 text-amber-900' : 'bg-green-100 text-green-800'
          }`}>
            {dirty ? 'Chưa lưu nháp' : savedDraftVersion ? `Nháp v${savedDraftVersion}` : 'Đang chỉnh'}
          </span>
        </div>
        <p className="text-[11px] text-blue-800 leading-snug">
          Nguồn khởi tạo: <strong>{sourceLabel}</strong>
        </p>
        {hasBaseRaster && (
          <div className="p-2 rounded border border-amber-200 bg-amber-50 text-[11px] text-amber-900 flex items-start gap-1.5">
            <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
            <span>Mask nền phức tạp đang giữ nguyên độ phân giải gốc ({baseEraseStrokes.length} nét tẩy nền). Có thể dùng Brush/Polygon/Eraser để sửa trực tiếp.</span>
          </div>
        )}

        <button type="button" disabled={saving} onClick={onCancelEdit}
          className="inline-flex items-center gap-1.5 border border-gray-300 rounded-md px-3 py-1.5 text-xs bg-white">
          <X size={14}/> Thoát chỉnh sửa
        </button>
      </div>

      {/* Class selector */}
      <div className="p-3 border-b border-gray-200">
        <h3 className="font-semibold text-gray-800 text-xs mb-2">Lớp nhãn</h3>
        {!activeClasses.length && <p className="text-xs text-gray-500">Dataset chưa có lớp nhãn hoạt động.</p>}
        <div className="space-y-1">
          {activeClasses.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              disabled={saving}
              onClick={() => onSelectClass(item.id)}
              className={`w-full text-left rounded px-2 py-1.5 flex items-center gap-2 border text-xs transition-colors ${
                activeClassId === item.id ? 'border-blue-300 bg-blue-50 font-medium' : 'border-transparent hover:bg-gray-50'
              }`}
            >
              <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
              <span className="truncate flex-1">{item.name}</span>
              {idx < 9 && <span className="text-[11px] font-mono text-gray-400 px-1 rounded bg-gray-100">{idx + 1}</span>}
            </button>
          ))}
        </div>
      </div>

      {/* Visibility, opacity, brush size */}
      <div className="p-3 border-b border-gray-200 space-y-2.5">
        <label className="flex items-center justify-between text-xs cursor-pointer">
          <span>Hiển thị mask</span>
          <input
            type="checkbox"
            checked={masksVisible}
            onChange={(e) => onToggleMasksVisible(e.target.checked)}
            aria-label="Hiển thị mask"
            className="accent-blue-600"
          />
        </label>
        <label className="block text-xs">
          Độ trong suốt: {opacity}%
          <input
            aria-label="Độ trong suốt mask"
            type="range"
            min="5"
            max="95"
            value={opacity}
            onChange={(e) => onChangeOpacity(Number(e.target.value))}
            className="w-full accent-blue-600 mt-1"
          />
        </label>
        <div>
          <label className="block text-xs">
            Brush / Eraser: {brushSize} px gốc
            <input
              aria-label="Kích thước Brush và Eraser"
              type="range"
              min="1"
              max={brushLimit}
              value={brushSize}
              onChange={(e) => onChangeBrushSize(Number(e.target.value))}
              className="w-full accent-blue-600 mt-1"
            />
          </label>
          <div className="mt-1.5 grid grid-cols-3 gap-1">
            {brushPresets.map(([label, presetSize]) => (
              <button
                key={label}
                type="button"
                onClick={() => onChangeBrushSize(presetSize)}
                className={`rounded border py-1 text-[11px] transition-colors ${
                  brushSize === presetSize ? 'border-blue-400 bg-blue-50 text-blue-700 font-medium' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                }`}
              >
                {label} ({presetSize})
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Mask regions list */}
      <div className="p-3 flex-1">
        <h3 className="font-semibold text-xs text-gray-800 mb-2">Vùng mask ({regions.length})</h3>
        {selected && (
          <div className="mb-2 border border-blue-200 bg-blue-50 rounded p-2">
            <label className="block text-xs mb-1" htmlFor="final-mask-region-label">Đổi nhãn vùng đang chọn</label>
            <select
              id="final-mask-region-label"
              value={selected.classId}
              disabled={saving || lockedIds.has(selectedId)}
              onChange={(e) => onChangeRegion(selected.id, { classId: Number(e.target.value) })}
              className="w-full rounded border border-gray-300 p-1 text-xs bg-white"
            >
              {classes.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}{item.active ? '' : ' (đã xóa)'}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="space-y-1">
          {regions.map((region, index) => {
            const cls = classes.find((item) => item.id === region.classId);
            return (
              <div
                key={region.id}
                className={`flex items-center gap-1 rounded border px-2 py-1.5 ${
                  selectedId === region.id ? 'border-blue-300 bg-blue-50' : 'border-transparent hover:bg-gray-50'
                }`}
              >
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onSelectRegion(region.id)}
                  className="flex items-center gap-2 min-w-0 flex-1 text-left"
                >
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: cls?.color || '#6b7280' }} />
                  <span className="min-w-0">
                    <span className="block text-xs truncate">{cls?.name || `Lớp ${region.classId}`}</span>
                    <span className="block text-[10px] text-gray-500">Vùng {index + 1} · {region.type} · {isMask(region) ? 'Mask' : 'ROI'}</span>
                  </span>
                </button>
                <RegionActions region={region} index={index} disabled={saving} locked={lockedIds.has(region.id)}
                  onToggleLock={onToggleLock} onToggleVisible={onToggleRegionVisible} onDelete={onDeleteRegion} />
              </div>
            );
          })}
        </div>
        {!regions.length && !hasBaseRaster && (
          <p className="border border-dashed rounded p-3 text-center text-xs text-gray-500">
            Mask đang trống (âm tính). Có thể vẽ thêm bằng Brush hoặc Polygon.
          </p>
        )}
      </div>
    </aside>
  );
}
