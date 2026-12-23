import { AlertTriangle, ChevronsRight, Maximize2, Minimize2, PanelRight, ScanSearch } from 'lucide-react';

export default function ReviewHeader({
  listOpen,
  onOpenList,
  focused,
  onToggleFocused,
  panelOpen,
  onTogglePanel,
  projects,
  selectedProjectId,
  onSelectProject,
  minSegmentationRaters = 1,
  savingReview,
  jobTitle,
  currentFilename,
  currentIndex,
  filteredImagesCount,
  loadingImage,
  exporting,
  exportingApproved,
  error,
  onReloadData,
  onClearError,
  warnings
}) {
  return (
    <>
      <header className="flex items-center gap-3 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 pl-14 lg:pl-5 pr-3 py-3 text-gray-900 dark:text-gray-100">
        {!listOpen && !focused && (
          <button title="Mở danh sách ảnh" onClick={onOpenList}>
            <ChevronsRight size={19} />
          </button>
        )}
        <h1 className="flex items-center gap-2 font-bold text-lg shrink-0">
          <ScanSearch size={23} />
          <span className="hidden md:inline">Duyệt Segmentation</span>
        </h1>
        <select
          aria-label="Bộ dữ liệu"
          value={selectedProjectId}
          disabled={savingReview}
          onChange={(e) => onSelectProject(e.target.value)}
          className="rounded-md border border-gray-300 dark:border-gray-600 py-1.5 px-2 text-sm font-medium min-w-0 max-w-44 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        >
          {projects.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
        </select>
        {minSegmentationRaters > 1 && (
          <span
            className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 shrink-0"
            title="Số người gán hợp lệ tối thiểu để duyệt mỗi ảnh"
          >
            Tối thiểu {minSegmentationRaters} người
          </span>
        )}
        <span className="flex-1 border-l border-gray-300 dark:border-gray-700 pl-3 truncate font-medium text-sm" title={currentFilename}>
          {jobTitle && jobTitle + ' · '}{currentFilename}
        </span>
        <div className="hidden xl:block w-44 mr-3 text-sm">
          Ảnh {filteredImagesCount ? Math.max(0, currentIndex + 1) : 0} / {filteredImagesCount}
          <div className="bg-gray-200 dark:bg-gray-700 rounded-full h-1.5 mt-1">
            <div className="h-full rounded-full bg-blue-600" style={{ width: 100 * Math.max(0, currentIndex + 1) / Math.max(1, filteredImagesCount) + '%' }} />
          </div>
        </div>
        {!focused && (
          <button title="Bảng điều khiển" aria-pressed={panelOpen} className="p-1 hover:text-blue-600 dark:hover:text-blue-400" onClick={onTogglePanel}>
            <PanelRight size={18} />
          </button>
        )}
        <button
          onClick={onToggleFocused}
          aria-pressed={focused}
          title="Tập trung"
          className="flex items-center whitespace-nowrap gap-2 font-medium text-sm border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 hover:bg-gray-50 dark:hover:bg-gray-800"
        >
          {focused ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          <span className="hidden sm:inline">{focused ? 'Thoát tập trung' : 'Tập trung'}</span>
        </button>
      </header>
      {(loadingImage || exporting || exportingApproved || savingReview) && (
        <div className="h-0.5 w-full overflow-hidden bg-blue-100 dark:bg-blue-950 shrink-0" aria-hidden="true">
          <div className="h-full bg-blue-600 animate-indeterminate" />
        </div>
      )}
      {error && (
        <div className="px-4 py-2 bg-red-50 dark:bg-red-950/60 border-b border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs flex items-center justify-between">
          <span>{error}</span>
          <div className="flex gap-3 shrink-0">
            <button onClick={onReloadData} className="underline" disabled={savingReview}>
              Tải lại dữ liệu
            </button>
            <button onClick={onClearError} className="underline">Đóng</button>
          </div>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs space-y-1">
          {warnings.map((w, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <AlertTriangle size={13} className="shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
