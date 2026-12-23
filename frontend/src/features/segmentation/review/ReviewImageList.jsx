import { useCallback } from 'react';
import {
  AlertTriangle,
  CircleCheck,
  ChevronsLeft,
  SlidersHorizontal,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Search
} from 'lucide-react';
import AuthImage from '../../../components/AuthImage';
import { REVIEW_FILTER_LABELS, REVIEW_STATUS_ORDER } from '../utils/reviewStatus';
import SegmentationVirtualList from '../components/SegmentationVirtualList';

const STATUS_TONE_CLASSES = {
  green: 'text-emerald-700 dark:text-emerald-300',
  amber: 'text-amber-700 dark:text-amber-300',
  red: 'text-red-700 dark:text-red-300 font-medium',
  blue: 'text-blue-700 dark:text-blue-300',
  slate: 'text-slate-600 dark:text-slate-300',
  gray: 'text-gray-500 dark:text-gray-400'
};

const DOT_TONE_CLASSES = {
  amber: 'bg-amber-400',
  red: 'bg-red-500',
  blue: 'bg-blue-500',
  slate: 'bg-slate-400',
  gray: 'bg-gray-300 dark:bg-gray-600'
};

export default function ReviewImageList({
  onCollapse,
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
  displayStatusById,
  statusCounts,
  onVisibleIdsChange,
  selectedImageId,
  onSelectImage,
  currentIndex,
  savingReview
}) {
  const renderReviewRow = useCallback((img) => {
    const isSelected = img._id === selectedImageId;
    const ds = displayStatusById?.get(img._id) || {
      key: img.reviewStatus || 'unlabeled',
      label: REVIEW_FILTER_LABELS[img.reviewStatus] || 'Chưa gán',
      validCount: (img.raterIds || []).length,
      minRaters: 1,
      tone: 'gray'
    };
    const isApproved = ds.key === 'approved';
    const isConflict = ds.key === 'conflict';
    return (
      <button
        disabled={savingReview}
        onClick={() => onSelectImage(img._id)}
        title={`${img.filename} · ${ds.label}`}
        aria-current={isSelected}
        className={'w-full h-[68px] flex items-center gap-3 px-2 rounded-md text-left border transition-colors ' + (
          isSelected
            ? 'bg-blue-100 dark:bg-blue-950/70 border-blue-500 text-gray-900 dark:text-gray-100'
            : 'border-transparent border-b-gray-100 dark:border-b-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/70 text-gray-800 dark:text-gray-200'
        )}
      >
        <AuthImage imageId={img._id} variant="list" lazy alt="" className="w-[52px] h-[52px] object-contain rounded bg-gray-100 dark:bg-gray-800 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{img.filename}</span>
          <span className={`flex items-center gap-1.5 text-xs mt-1 ${STATUS_TONE_CLASSES[ds.tone] || STATUS_TONE_CLASSES.gray}`}>
            {isApproved ? (
              <CircleCheck size={14} className="fill-emerald-500 text-white shrink-0" />
            ) : isConflict ? (
              <AlertTriangle size={13} className="text-red-500 shrink-0" />
            ) : (
              <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${DOT_TONE_CLASSES[ds.tone] || DOT_TONE_CLASSES.gray}`} />
            )}
            <span className="truncate">
              {ds.label}
              {img.finalMaskVersion ? ` · v${img.finalMaskVersion}` : ''}
            </span>
          </span>
        </span>
      </button>
    );
  }, [selectedImageId, savingReview, onSelectImage, displayStatusById]);

  const listIsLoading = loadingList || (scanning && !filteredImages.length);
  const hasFilters = conflictOnly || filterMinTwoRaters || reviewFilter !== 'all';
  const countOf = (key) => statusCounts?.[key] ?? 0;

  return (
    <aside className="w-64 2xl:w-[278px] h-full flex flex-col bg-white dark:bg-gray-900 border-r border-gray-200 dark:border-gray-700 text-sm text-gray-900 dark:text-gray-100">
      <div className="px-3 pt-4 pb-2 space-y-2.5 relative">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">Danh sách ảnh</h2>
          <button onClick={onCollapse} title="Thu gọn danh sách" className="hover:text-blue-600 dark:hover:text-blue-400 p-1">
            <ChevronsLeft size={17} />
          </button>
        </div>
        <div className="relative">
          <Search size={16} className="absolute left-2.5 top-2.5 text-gray-400" />
          <input
            type="text"
            placeholder="Tìm tên ảnh..."
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            className="w-full pl-8 pr-9 py-1.5 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-gray-800 dark:text-gray-100 placeholder-gray-400"
          />
          <details className="absolute top-0 right-0">
            <summary
              title="Lọc ảnh"
              className={'p-2 list-none cursor-pointer rounded ' + (hasFilters ? 'bg-blue-100 dark:bg-blue-950 text-blue-600 dark:text-blue-400' : 'text-gray-500 dark:text-gray-400')}
            >
              <SlidersHorizontal size={15} />
            </summary>
            <div className="absolute right-0 top-10 z-20 w-56 bg-white dark:bg-gray-900 shadow-lg rounded-lg p-3 space-y-2 border border-gray-200 dark:border-gray-700">
              <label className="block text-xs text-gray-600 dark:text-gray-300">
                Trạng thái duyệt
                <select
                  value={reviewFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    onReviewFilterChange(next);
                    if (next !== 'conflict' && conflictOnly) onConflictOnlyChange(false);
                  }}
                  disabled={savingReview}
                  className="mt-1 w-full rounded border border-gray-300 dark:border-gray-600 p-1.5 text-xs bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                >
                  <option value="all">Tất cả ({countOf('all')})</option>
                  {REVIEW_STATUS_ORDER.map((key) => (
                    <option key={key} value={key}>
                      {REVIEW_FILTER_LABELS[key]} ({countOf(key)})
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 cursor-pointer pt-0.5">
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

        {/* Synchronized status filter pills with exact counts */}
        <div className="flex flex-wrap gap-1 pt-0.5" role="group" aria-label="Lọc theo trạng thái ảnh">
          {['all', ...REVIEW_STATUS_ORDER].map((key) => {
            const active = reviewFilter === key;
            return (
              <button
                key={key}
                type="button"
                disabled={savingReview}
                aria-pressed={active}
                onClick={() => {
                  onReviewFilterChange(key);
                  onConflictOnlyChange(false);
                }}
                className={`px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors ${
                  active
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                }`}
              >
                {REVIEW_FILTER_LABELS[key]} <span className="tabular-nums opacity-85">({countOf(key)})</span>
              </button>
            );
          })}
        </div>

        {(reviewFilter === 'conflict' || conflictOnly) && (scanning || scan?.failed > 0) && (
          <p className="text-[11px] text-gray-500 dark:text-gray-400 leading-tight">
            {scanning && `Đang kiểm tra bất đồng ${scan?.checked || 0}/${conflictCandidatesCount} ảnh (ngưỡng ${Math.round(threshold * 100)}%)…`}
            {scan?.failed > 0 && ` Có ${scan.failed} ảnh chưa kiểm tra được.`}
          </p>
        )}
      </div>

      <SegmentationVirtualList
        items={filteredImages}
        selectedId={selectedImageId}
        active={true}
        isLoading={listIsLoading}
        onVisibleIdsChange={onVisibleIdsChange}
        loadingState={(
          <p className="p-3 text-xs text-gray-400 flex items-center gap-1.5">
            <Loader2 size={14} className="animate-spin" />
            {loadingList ? 'Đang tải danh sách...' : 'Đang kiểm tra ảnh có bất đồng...'}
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

      <div className="flex items-center justify-between p-2 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 text-xs">
        <button
          disabled={savingReview || currentIndex <= 0}
          onClick={() => onSelectImage(filteredImages[currentIndex - 1]._id)}
          className="px-3 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-30"
          title="Ảnh trước"
        >
          <ChevronLeft size={16} />
        </button>
        <span className="text-[11px] text-gray-500 dark:text-gray-400 font-mono">
          {filteredImages.length ? `${Math.max(0, currentIndex + 1)} / ${filteredImages.length}` : '0 / 0'}
        </span>
        <button
          disabled={savingReview || currentIndex < 0 || currentIndex >= filteredImages.length - 1}
          onClick={() => onSelectImage(filteredImages[currentIndex + 1]._id)}
          className="px-3 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-30"
          title="Ảnh kế tiếp"
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </aside>
  );
}
