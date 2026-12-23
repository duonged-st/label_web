import { Suspense, lazy } from 'react';

const VirtualImageListInner = lazy(() => import('./VirtualImageListInner'));

export default function SegmentationVirtualList({
  items,
  selectedId,
  active = true,
  isLoading = false,
  loadingState = null,
  emptyState = null,
  estimateSize = 58,
  gap = 4,
  overscan = 8,
  className = '',
  testId,
  onVisibleIdsChange = null,
  renderRow
}) {
  if (isLoading) {
    return (
      <div className={`flex-1 overflow-y-auto ${className}`} data-testid={testId}>
        {loadingState}
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className={`flex-1 overflow-y-auto ${className}`} data-testid={testId}>
        {emptyState}
      </div>
    );
  }

  return (
    <Suspense
      fallback={(
        <div className={`flex-1 overflow-y-auto ${className}`} data-testid={testId}>
          <p className="p-3 text-xs text-gray-500">Đang chuẩn bị danh sách ảnh...</p>
        </div>
      )}
    >
      <VirtualImageListInner
        items={items}
        selectedId={selectedId}
        active={active}
        estimateSize={estimateSize}
        gap={gap}
        overscan={overscan}
        className={className}
        testId={testId}
        onVisibleIdsChange={onVisibleIdsChange}
        renderRow={renderRow}
      />
    </Suspense>
  );
}
