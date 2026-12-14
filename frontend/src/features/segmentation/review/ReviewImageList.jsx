import { useCallback } from 'react';
import { CircleCheck, ChevronsLeft, SlidersHorizontal, Loader2, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import AuthImage from '../../../components/AuthImage';
import { REVIEW_LABELS } from './useReviewDecisionAndExport';
import SegmentationVirtualList from '../components/SegmentationVirtualList';

export default function ReviewImageList({
  onCollapse,
  disagreementCount,
  search,
  onSearchChange,
  reviewFilter,
  onReviewFilterChange,
  conflictOnly,
  onConflictOnlyChange,
  threshold,
  scanning,
  scan,
  conflictCandidatesCount,
  filterMinTwoRaters,
  onFilterMinTwoRatersChange,
  loadingList,
  filteredImages,
  selectedImageId,
  onSelectImage,
  currentIndex,
  savingReview
}) {
  const renderReviewRow = useCallback((img) => {
    const raterCount = (img.raterIds || []).length;
    const isSelected = img._id === selectedImageId;
    const approved = img.reviewStatus === 'approved';
    const showCount = isSelected && disagreementCount > 0 && img.reviewStatus === 'pending';
    return (
      <button
        disabled={savingReview}
        onClick={() => onSelectImage(img._id)}
        title={img.filename + ' · ' + raterCount + ' người gán'}
        aria-current={isSelected}
        className={'w-full h-[68px] flex items-center gap-3 px-2 rounded-md text-left border ' + (
          isSelected ? 'bg-blue-100 border-blue-500' : 'border-transparent border-b-gray-100 hover:bg-gray-50'
        )}
      >
        <AuthImage imageId={img._id} variant="list" lazy alt="" className="w-[52px] h-[52px] object-contain rounded bg-gray-100 shrink-0" />
        <span className="min-w-0">
          <span className="block truncate font-medium">{img.filename}</span>
          <span className="flex items-center gap-1.5 text-xs text-gray-600 mt-1">
            {approved ? <CircleCheck size={15} className="fill-green-500 text-white" /> :
              <span className={'w-2.5 h-2.5 rounded-full shrink-0 ' + (showCount || img.reviewStatus === 'changes_requested' ? 'bg-amber-400' : 'bg-gray-400')} />}
            {showCount ? disagreementCount + ' bất đồng' : REVIEW_LABELS[img.reviewStatus]}
            {img.finalMaskVersion ? ' · v' + img.finalMaskVersion : ''}
          </span>
        </span>
      </button>
    );
  }, [selectedImageId, savingReview, onSelectImage, disagreementCount]);

  const listIsLoading = loadingList || (scanning && !filteredImages.length);
  const hasFilters = conflictOnly || filterMinTwoRaters || !['all', 'pending'].includes(reviewFilter);

  return (
    <aside className="w-60 2xl:w-[266px] h-full flex flex-col bg-white border-r border-gray-200 text-sm">
      <div className="px-3 pt-4 space-y-3 relative">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">Danh sách ảnh</h2>
          <button onClick={onCollapse} title="Thu gọn danh sách" className="hover:text-blue-600 p-1"><ChevronsLeft size={17}/></button>
        </div>
        <div className="relative">
          <Search size={16} className="absolute left-2.5 top-2.5 text-gray-400" />
          <input
            type="text"
            placeholder="Tìm tên ảnh..."
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            className="w-full pl-8 pr-9 py-1.5 rounded-md border border-gray-300 text-sm text-gray-800 placeholder-gray-400"
          />
          <details className="absolute top-0 right-0">
            <summary title="Lọc ảnh" className={'p-2.5 list-none cursor-pointer rounded ' + (hasFilters ? 'bg-blue-100 text-blue-600' : 'text-gray-500')}><SlidersHorizontal size={15}/></summary>
            <div className="absolute right-0 top-10 z-20 w-52 bg-white shadow-lg rounded-lg p-3 space-y-2 border">
              <label className="block text-xs text-gray-600">
                Trạng thái duyệt
                <select
                  value={reviewFilter}
                  onChange={(e) => onReviewFilterChange(e.target.value)}
                  disabled={savingReview}
                  className="mt-1 w-full rounded border border-gray-300 p-1.5 text-xs bg-white"
                >
                  <option value="all">Tất cả trạng thái</option>
                  {Object.entries(REVIEW_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={conflictOnly}
                  disabled={savingReview}
                  onChange={(e) => onConflictOnlyChange(e.target.checked)}
                  className="accent-blue-600"
                />
                Có xung đột
              </label>
              {conflictOnly && (
                <p className="text-[11px] text-gray-500">
                  So sánh tất cả bản gán ở độ phân giải xem trước, ngưỡng {Math.round(threshold * 100)}%.
                  {scanning && ` Đang kiểm tra ${scan?.checked || 0}/${conflictCandidatesCount} ảnh…`}
                  {scan?.failed > 0 && ` Có ${scan.failed} ảnh chưa kiểm tra được.`}
                </p>
              )}
              <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={filterMinTwoRaters}
                  onChange={(e) => onFilterMinTwoRatersChange(e.target.checked)}
                  className="accent-blue-600 rounded"
                />
                <span>Chỉ ảnh có ≥ 2 người gán</span>
              </label>
            </div>
          </details>
        </div>
        <div className="flex border-b">
          {[['all', 'Tất cả'], ['pending', 'Chờ duyệt']].map(([key, title]) => (
            <button key={key} disabled={savingReview} onClick={() => onReviewFilterChange(key)}
              aria-pressed={reviewFilter === key}
              className="flex-1 border-b-[3px] border-transparent pb-2 aria-pressed:border-blue-600 aria-pressed:text-blue-600 aria-pressed:font-semibold">{title}</button>
          ))}
        </div>
      </div>

      <SegmentationVirtualList
        items={filteredImages}
        selectedId={selectedImageId}
        active={true}
        isLoading={listIsLoading}
        loadingState={(
          <p className="p-3 text-xs text-gray-400 flex items-center gap-1.5">
            <Loader2 size={14} className="animate-spin" />
            {loadingList ? 'Đang tải danh sách...' : 'Đang tìm ảnh có xung đột...'}
          </p>
        )}
        emptyState={<p className="p-3 text-xs text-gray-400 italic">Không tìm thấy ảnh phù hợp.</p>}
        estimateSize={68}
        gap={2}
        overscan={8}
        className="p-1.5"
        testId="review-image-list"
        renderRow={renderReviewRow}
      />

      <div className="flex items-center justify-between p-2 border-t border-gray-200 bg-gray-50 text-xs">
        <button
          disabled={savingReview || currentIndex <= 0}
          onClick={() => onSelectImage(filteredImages[currentIndex - 1]._id)}
          className="px-3 py-1 rounded border bg-white text-gray-600 hover:bg-gray-200 disabled:opacity-30"
          title="Ảnh trước"
        >
          <ChevronLeft size={16} />
        </button>
        <span className="text-[11px] text-gray-500 font-mono">
          {`${currentIndex + 1} / ${filteredImages.length}`}
        </span>
        <button
          disabled={savingReview || currentIndex < 0 || currentIndex >= filteredImages.length - 1}
          onClick={() => onSelectImage(filteredImages[currentIndex + 1]._id)}
          className="px-3 py-1 rounded border bg-white text-gray-600 hover:bg-gray-200 disabled:opacity-30"
          title="Ảnh kế tiếp"
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </aside>
  );
}
