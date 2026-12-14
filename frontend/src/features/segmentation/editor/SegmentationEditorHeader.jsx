import { Eye, Maximize2, Minimize2, PanelLeftOpen, PanelRightOpen, ScanLine } from 'lucide-react';
import PersonalExportMenu from '../components/PersonalExportMenu';

const action = 'inline-flex items-center justify-center gap-1.5 rounded border border-gray-300 px-2.5 py-2 font-medium hover:bg-gray-50 disabled:opacity-40';

export default function SegmentationEditorHeader({
  projectName, jobTitle, completed, total, loading,
  showImageList, onToggleImageList, showInspector, onToggleInspector, focusMode, onToggleFocusMode,
  savedAnnotation, onScrollPreview, documentLoaded, editingLocked,
  selectedImageId, exporting, onExportJson, onExportMask
}) {
  const percentage = total ? Math.round(completed / total * 100) : 0;
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-gray-200 bg-white px-3 py-2 text-xs text-gray-800 lg:px-4">
      <div className="flex items-center gap-2 min-w-0 flex-1 basis-36">
        {!showImageList && <button className="rounded p-1 hover:bg-gray-100" title="Hiện danh sách ảnh" aria-label="Hiện danh sách ảnh" onClick={onToggleImageList}><PanelLeftOpen size={18}/></button>}
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 font-semibold text-sm md:text-base"><ScanLine size={18} className="shrink-0"/>Segmentation 2D</h1>
          <p className="truncate text-gray-600" title={jobTitle}>{projectName || 'Chọn dataset'}{jobTitle && ' / ' + jobTitle}</p>
        </div>
      </div>
      <div className="flex-1 min-w-28 max-w-sm tabular-nums sm:mr-auto lg:mr-8">
        <div role="progressbar" aria-label="Tiến độ Segmentation" aria-valuenow={loading ? undefined : percentage} className="h-2 rounded-full overflow-hidden bg-slate-200">
          <div className="h-full bg-blue-600 rounded-full transition-[width]" style={{width: percentage + '%'}}/>
        </div>
        <div className="flex justify-between mt-1 text-gray-600"><span>{loading ? 'Đang tải…' : completed + ' / ' + total + ' ảnh'}</span>{!loading && <span>{percentage}%</span>}</div>
      </div>
      <div className="flex items-center gap-1.5 sm:gap-2">
        <button disabled={!savedAnnotation} onClick={onScrollPreview} aria-label="Xem trước" title="Xem bản đã lưu bên dưới" className={action}>
          <Eye size={15}/><span className="hidden md:inline">Xem trước</span>
        </button>
        <PersonalExportMenu key={selectedImageId} disabled={!documentLoaded || editingLocked} exporting={exporting} onExportJson={onExportJson} onExportMask={onExportMask}/>
        <button aria-pressed={focusMode} onClick={onToggleFocusMode} title={focusMode ? 'Thoát tập trung' : 'Tập trung'} className={action}>
          {focusMode ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
          <span className="hidden md:inline">{focusMode ? 'Thoát tập trung' : 'Tập trung'}</span>
        </button>
        {!showInspector && <button className="rounded p-1 hover:bg-gray-100" title="Hiện bảng nhãn" aria-label="Hiện bảng nhãn" onClick={onToggleInspector}><PanelRightOpen size={18}/></button>}
      </div>
    </header>
  );
}
