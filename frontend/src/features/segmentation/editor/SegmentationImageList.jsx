import { useCallback } from 'react';
import { ChevronsLeft, Circle, CircleCheck, CircleDot, Search } from 'lucide-react';
import AuthImage from '../../../components/AuthImage';
import { ANNOTATION_STATES, resolveAnnotationState } from '../utils/segmentation';
import SegmentationVirtualList from '../components/SegmentationVirtualList';

export default function SegmentationImageList({
  onCollapse,
  projects,
  selectedProjectId,
  onSelectProject,
  search,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  totalCount,
  unlabeledCount,
  labeledCount,
  visibleImages,
  currentIndex,
  selectedImageId,
  onSelectImage,
  summary,
  documentDirty,
  listLoading,
  projectLoadError = false,
  busy,
  active
}) {
  const renderImageRow = useCallback((image) => {
    const item = summary[image._id];
    const itemState = resolveAnnotationState(item);
    const isDirtyCurrent = selectedImageId === image._id && documentDirty;
    const Status = isDirtyCurrent ? CircleDot : [ANNOTATION_STATES.NEGATIVE, ANNOTATION_STATES.ANNOTATED].includes(itemState) ? CircleCheck : Circle;
    const subtitle = isDirtyCurrent
      ? 'Bản nháp chưa lưu'
      : itemState === ANNOTATION_STATES.NEGATIVE
        ? 'Âm tính · không có vùng'
        : itemState === ANNOTATION_STATES.ANNOTATED
          ? `Đã gán · ${item?.maskCount || item?.regionCount || 0} mask`
          : item?.roiCount > 0
            ? `Chưa xong · ${item.roiCount} ROI`
            : item?.regionCount > 0
              ? 'Chưa xong · mask rỗng'
              : 'Chưa gán vùng';
    const subtitleColor = isDirtyCurrent
      ? 'text-blue-600'
      : itemState === ANNOTATION_STATES.NEGATIVE
        ? 'text-emerald-700 font-medium'
        : itemState === ANNOTATION_STATES.ANNOTATED
          ? 'text-green-600'
          : item?.regionCount > 0
            ? 'text-amber-700'
            : 'text-gray-500';
    return (
      <button
        aria-current={selectedImageId === image._id ? 'true' : undefined}
        disabled={busy}
        onClick={() => onSelectImage(image._id)}
        title={image.filename}
        className={`w-full flex items-center gap-2 text-left rounded p-2 border disabled:opacity-60 transition-colors ${selectedImageId === image._id ? 'bg-blue-50 border-blue-500' : 'border-transparent hover:bg-gray-50'}`}
      >
        <AuthImage imageId={image._id} variant="list" enabled={active} alt="" lazy className="w-12 h-12 object-contain bg-gray-100 rounded border border-gray-200 shrink-0" />
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-semibold text-gray-800">{image.filename}</span>
          <span className={`flex items-center gap-1 mt-1 text-[11px] ${subtitleColor}`}><Status size={13} className="shrink-0"/><span className="truncate">{subtitle}</span></span>
        </span>
      </button>
    );
  }, [summary, selectedImageId, documentDirty, busy, onSelectImage, active]);

  return (
    <aside className="flex min-h-0 flex-col bg-white border-r border-gray-200 shrink-0 w-[clamp(13.5rem,18vw,19rem)] max-[959px]:absolute max-[959px]:inset-y-0 max-[959px]:left-0 max-[959px]:z-20 max-[959px]:shadow-lg">
      <div className="p-3 border-b border-gray-200">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="mr-auto text-sm font-semibold">Danh sách ảnh</h2>
          <span className="text-[11px] text-gray-500">{currentIndex + 1}/{visibleImages.length}</span>
          <button onClick={onCollapse} title="Thu gọn danh sách ảnh" aria-label="Thu gọn danh sách ảnh" className="p-1 hover:bg-gray-100 rounded"><ChevronsLeft size={16}/></button>
        </div>
        <select
          id="seg-dataset"
          aria-label="Dataset Segmentation"
          value={selectedProjectId}
          disabled={busy}
          onChange={(event) => onSelectProject(event.target.value)}
          className="w-full p-1.5 rounded border border-gray-300 text-sm bg-white"
        >
          <option value="" disabled>Chọn dataset</option>
          {projects.map((project) => <option key={project._id} value={project._id}>{project.name}</option>)}
        </select>
        <div className="relative mt-2">
          <Search size={15} className="absolute left-2 top-2 text-gray-400"/>
          <input
            aria-label="Tìm ảnh Segmentation"
            placeholder="Tìm tên ảnh..."
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            className="w-full border border-gray-200 rounded pl-7 pr-2 py-1.5 text-xs"
          />
        </div>
        <div className="mt-2 grid grid-cols-3 gap-1 rounded bg-gray-100 p-0.5 text-[11px]">
          {[['all', 'Tất cả', totalCount], ['unlabeled', 'Chưa', unlabeledCount], ['labeled', 'Xong', labeledCount]].map(([key, text, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => onStatusFilterChange(key)}
              title={`${text} (${count})`}
              className={`rounded py-1 px-1 font-medium transition-colors flex items-center justify-center gap-1 ${statusFilter === key ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}
            >
              <span>{text}</span>
              <span className="text-[10px] opacity-75">{count}</span>
            </button>
          ))}
        </div>
      </div>
      <SegmentationVirtualList
        items={visibleImages}
        selectedId={selectedImageId}
        active={active}
        isLoading={listLoading}
        loadingState={<p className="p-3 text-sm text-gray-500">Đang tải ảnh...</p>}
        emptyState={projectLoadError
          ? <p className="p-3 text-xs text-red-700">Không tải được danh sách ảnh.</p>
          : <p className="p-3 text-xs text-gray-500">Chưa có ảnh phù hợp trong dataset này.</p>}
        estimateSize={66}
        gap={4}
        overscan={8}
        className="p-2"
        testId="seg-editor-image-list"
        renderRow={renderImageRow}
      />
    </aside>
  );
}
