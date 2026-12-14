import { Ban, Check, ChevronDown, ChevronsRight, Layers, Settings2, SlidersHorizontal, Tag } from 'lucide-react';
import RegionActions from '../components/RegionActions';
import { isMask } from '../utils/segmentation';

import { defaultDisplay } from './displaySettings';

function Slider({ label, ariaLabel, min, max, step = 1, value, unit = '', onChange }) {
  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="w-[5.25rem] shrink-0">{label}</span>
      <input className="min-w-0 w-full flex-1 accent-blue-600" type="range" aria-label={ariaLabel || label}
        min={min} max={max} step={step} value={value} onChange={event => onChange(Number(event.target.value))}/>
      <span className="min-w-9 text-right text-gray-600 tabular-nums">{step < 1 ? value.toFixed(1) : value}{unit}</span>
    </label>
  );
}

function Panel({ title, icon, children }) {
  const Icon = icon;
  return <details open className="group border-t border-gray-200 p-3">
    <summary className="flex cursor-pointer list-none items-center gap-2 font-semibold">
      <Icon size={16}/>{title}<ChevronDown size={16} className="ml-auto group-open:rotate-180"/>
    </summary>
    <div className="mt-3 space-y-2.5">{children}</div>
  </details>;
}

export default function SegmentationEditorSidebar({
  display, onDisplay, onCollapse,
  documentLoaded,
  editingLocked,
  pendingDraft,
  busy,
  isNegativeConfirmed,
  onToggleNegative,
  activeClasses,
  classes,
  activeClassId,
  onSelectClass,
  masksVisible,
  onToggleMasksVisible,
  opacity,
  onChangeOpacity,
  brushSize,
  brushLimit,
  brushPresets,
  onChangeBrushSize,
  regions,
  selectedId,
  selected,
  onSelectRegion,
  lockedIds,
  onToggleLock,
  onChangeSelected,
  onConvertSelectedRoi,
  onToggleRegionVisible,
  onDeleteRegion
}) {
  const hasLocked = regions.some(region => lockedIds.has(region.id));
  return (
    <aside className="min-h-0 overflow-y-auto bg-white border-l border-gray-200 text-sm text-gray-900 shrink-0 w-[clamp(16.5rem,21vw,21rem)] max-[959px]:absolute max-[959px]:inset-y-0 max-[959px]:right-0 max-[959px]:z-20 max-[959px]:shadow-lg">
      <div className="p-3">
        <div className="mb-2 flex items-center gap-2">
          <Tag size={16}/><h2 className="font-semibold">Nhãn</h2>
          <button aria-label="Thu gọn bảng nhãn" title="Thu gọn bảng nhãn" className="ml-auto p-1 rounded hover:bg-gray-100" onClick={onCollapse}><ChevronsRight size={16}/></button>
        </div>
        {!activeClasses.length && <p className="text-xs text-gray-500">Dataset chưa có nhãn. Admin cần thêm nhãn trong trang Quản lý nhãn.</p>}
        <div className="space-y-1 max-h-44 overflow-y-auto">
          {activeClasses.map((item, idx) => (
            <button
              key={item.id}
              aria-pressed={activeClassId === item.id}
              disabled={editingLocked || isNegativeConfirmed}
              onClick={() => onSelectClass(item.id)}
              className={`w-full text-left rounded px-2 py-1.5 flex items-center gap-2 border transition-colors ${activeClassId === item.id ? 'border-blue-400 bg-blue-100 font-medium' : 'border-transparent hover:bg-gray-50'}`}
            >
              <span className="w-3.5 h-3.5 rounded shrink-0" style={{ backgroundColor: item.color }} />
              <span className="truncate flex-1">{item.name}</span>
              {activeClassId === item.id ? <Check size={16} className="text-blue-600"/> : idx < 9 && <span className="text-[11px] font-mono text-gray-400 px-1 rounded bg-gray-100">{idx + 1}</span>}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={!documentLoaded || editingLocked || Boolean(pendingDraft) || hasLocked}
          title={hasLocked ? 'Mở khóa các vùng trước khi xác nhận âm tính' : undefined}
          onClick={onToggleNegative}
          aria-pressed={isNegativeConfirmed}
          data-testid="toggle-negative-annotation"
          className={`mt-2 w-full flex items-center justify-center gap-2 rounded border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
            isNegativeConfirmed
              ? 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700'
              : 'border-gray-300 bg-white text-gray-800 hover:bg-emerald-50 hover:border-emerald-400 hover:text-emerald-800'
          }`}
        >
          <Ban size={14} />
          <span>{isNegativeConfirmed ? 'Đã xác nhận: Không có vùng cần gán' : 'Không có vùng cần gán'}</span>
        </button>
      </div>
      <Panel title="Công cụ" icon={Settings2}>
        <Slider label="Cỡ cọ" ariaLabel="Kích thước Brush và Eraser" min={1} max={brushLimit} value={brushSize} unit=" px" onChange={onChangeBrushSize}/>
        <div>
          <div className="grid grid-cols-3 gap-1">
            {brushPresets.map(([label, presetSize]) => (
              <button
                key={label}
                type="button"
                onClick={() => onChangeBrushSize(presetSize)}
                className={`rounded border py-1 text-[11px] transition-colors ${brushSize === presetSize ? 'border-blue-400 bg-blue-50 text-blue-700 font-medium' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
              >
                {label} ({presetSize})
              </button>
            ))}
          </div>
        </div>
        <Slider label="Độ trong suốt" ariaLabel="Độ trong suốt mask" min={5} max={95} value={opacity} unit="%" onChange={onChangeOpacity}/>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={masksVisible} onChange={event => onToggleMasksVisible(event.target.checked)} aria-label="Hiển thị mask" className="accent-blue-600" />
          Hiển thị mask
        </label>
      </Panel>
      <Panel title={`Vùng đã gán (${regions.length})`} icon={Layers}>
        {selected && (
          <div className="mb-3 border border-blue-200 bg-blue-50 rounded p-2">
            <label className="block text-xs mb-1" htmlFor="seg-region-label">Đổi nhãn vùng đang chọn</label>
            <select
              id="seg-region-label"
              value={selected.classId}
              disabled={busy || lockedIds.has(selectedId)}
              onChange={(event) => onChangeSelected({ classId: Number(event.target.value) })}
              className="w-full rounded border border-gray-300 p-1 text-xs bg-white"
            >
              {!activeClasses.some((item) => item.id === selected.classId) && <option value={selected.classId} disabled>Nhãn đã xóa — hãy đổi</option>}
              {activeClasses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            {!isMask(selected) && (
              <div className="mt-3">
                <button
                  onClick={onConvertSelectedRoi}
                  disabled={lockedIds.has(selectedId) || editingLocked || Boolean(pendingDraft) || !activeClasses.some((item) => item.id === selected.classId)}
                  className="w-full rounded bg-blue-600 hover:bg-blue-700 text-white px-2 py-2 text-xs font-medium disabled:opacity-40"
                >
                  Tạo mask từ ROI
                </button>
                <p className="mt-1 text-[11px] text-blue-700">Tô kín toàn bộ {selected.type === 'ellipse' ? 'Ellipse' : 'Box'} bằng nhãn đã chọn để xuất PNG.</p>
              </div>
            )}
          </div>
        )}
        <div className="space-y-1 max-h-52 overflow-y-auto">
          {regions.map((region, index) => {
            const label = classes.find((item) => item.id === region.classId);
            return (
              <div key={region.id} className={`flex items-center gap-1 rounded border px-2 py-1 ${selectedId === region.id ? 'border-blue-300 bg-blue-50' : 'border-transparent hover:bg-gray-50'}`}>
                <button disabled={busy} onClick={() => onSelectRegion(region.id)} className="flex items-center gap-2 min-w-0 flex-1 text-left">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: label?.color || '#6b7280' }} />
                  <span className="min-w-0">
                    <span className="block text-xs truncate">{label?.name || `Lớp ${region.classId}`}{label?.active ? '' : ' (đã xóa)'}</span>
                    <span className="block text-[10px] text-gray-500">Vùng {index + 1} · {region.type} · {isMask(region) ? 'Mask' : 'ROI'}</span>
                  </span>
                </button>
                <RegionActions region={region} index={index} disabled={editingLocked || Boolean(pendingDraft)}
                  locked={lockedIds.has(region.id)} onToggleLock={onToggleLock}
                  onToggleVisible={onToggleRegionVisible} onDelete={onDeleteRegion} />
              </div>
            );
          })}
        </div>
        {!regions.length && <p className="border border-dashed rounded p-4 text-center text-xs text-gray-500">Chọn nhãn và công cụ để tạo vùng đầu tiên.</p>}
      </Panel>
      <Panel title="Điều chỉnh ảnh" icon={SlidersHorizontal}>
        <Slider label="Độ sáng" min={-100} max={100} value={display.brightness} onChange={brightness => onDisplay({ ...display, brightness })}/>
        <Slider label="Tương phản" min={-100} max={100} value={display.contrast} onChange={contrast => onDisplay({ ...display, contrast })}/>
        <Slider label="Gamma" min={0.2} max={3} step={0.1} value={display.gamma} onChange={gamma => onDisplay({ ...display, gamma })}/>
        <div className="flex items-center justify-between text-xs">
          <label className="flex items-center gap-2"><input className="accent-blue-600" type="checkbox" checked={display.invert} onChange={event => onDisplay({ ...display, invert: event.target.checked })}/> Đảo màu</label>
          <button className="text-blue-700 hover:underline" onClick={() => onDisplay(defaultDisplay)}>Đặt lại</button>
        </div>
      </Panel>
      <details className="p-3 border-t text-[11px] text-gray-500 leading-relaxed">
        <summary className="cursor-pointer font-medium text-gray-700 select-none">Hướng dẫn &amp; phím tắt</summary>
        <div className="mt-2 space-y-1.5">
          <p>Chọn mask để tô thêm hoặc tẩy riêng vùng đó. Nhấn Esc để bỏ chọn và dùng Brush tạo vùng mới. Nút khóa giữ nguyên vùng khi chỉnh sửa trên trình duyệt này.</p>
          <p><strong>Công cụ:</strong> V (Chọn), P (Polygon), B (Brush), E (Eraser), S (SAM), O (Ellipse), R (Box), H hoặc Space+kéo (Pan), F (Vừa khung).</p>
          <p><strong>Cỡ cọ &amp; nhãn:</strong> phím <code>1-9</code> chọn nhãn; <code>[</code>/<code>]</code> hoặc <code>Shift+Cuộn</code> chỉnh cỡ cọ; <code>Ctrl+S</code> lưu; <code>Ctrl+Enter</code> lưu &amp; sang ảnh tiếp.</p>
          <p><strong>ROI &amp; xuất:</strong> Polygon/Brush tạo mask. Ellipse/Box mặc định là ROI (nhấn <em>Tạo mask từ ROI</em> để đưa vào PNG). Chọn PNG màu để xem màu, Mask ID 16-bit dùng huấn luyện.</p>
        </div>
      </details>
    </aside>
  );
}
