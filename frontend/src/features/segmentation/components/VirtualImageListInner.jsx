import { useEffect, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

export default function VirtualImageListInner({
  items,
  selectedId,
  active = true,
  estimateSize = 58,
  gap = 4,
  overscan = 8,
  className = '',
  testId,
  onVisibleIdsChange = null,
  renderRow
}) {
  const parentRef = useRef(null);
  const prevSelectedIdRef = useRef(null);
  const prevActiveRef = useRef(active);
  const prevVisibleKeyRef = useRef('');

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimateSize + gap,
    overscan,
    getItemKey: (index) => String(items[index]?._id ?? index)
  });

  const selectedIndex = selectedId ? items.findIndex((item) => item._id === selectedId) : -1;

  useEffect(() => {
    const selectedChanged = selectedId !== prevSelectedIdRef.current;
    const becameActive = active && !prevActiveRef.current;
    prevSelectedIdRef.current = selectedId;
    prevActiveRef.current = active;

    if (!active || selectedIndex < 0) return undefined;
    if (!selectedChanged && !becameActive) return undefined;

    const frameId = requestAnimationFrame(() => {
      const container = parentRef.current;
      if (!container || container.clientHeight <= 0) return;
      if (becameActive) virtualizer.measure();
      virtualizer.scrollToIndex(selectedIndex, { align: 'auto' });
    });
    return () => cancelAnimationFrame(frameId);
  }, [active, selectedId, selectedIndex, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    if (!onVisibleIdsChange) return;
    const ids = virtualItems
      .map((vi) => items[vi.index]?._id)
      .filter(Boolean);
    const key = ids.join(',');
    if (key === prevVisibleKeyRef.current) return;
    prevVisibleKeyRef.current = key;
    onVisibleIdsChange(ids);
  }, [virtualItems, items, onVisibleIdsChange]);

  return (
    <div ref={parentRef} data-testid={testId} className={`flex-1 overflow-y-auto ${className}`}>
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative'
        }}
      >
        {virtualItems.map((virtualItem) => {
          const item = items[virtualItem.index];
          if (!item) return null;
          return (
            <div
              key={virtualItem.key}
              data-index={virtualItem.index}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualItem.start}px)`,
                paddingBottom: `${gap}px`
              }}
            >
              {renderRow(item, virtualItem.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
