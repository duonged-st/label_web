import { useMemo } from 'react';
import { createStore, useStore } from 'zustand';
import { persist } from 'zustand/middleware';
import { areRegionsEqual } from './utils/segmentation';
import { getDraftUserId } from './utils/segmentationDraft';
import { toast } from '../../utils/toast';

// Locks are personal editing preferences. Keep them out of masks, revisions and review snapshots.
export function useRegionLocks(scope, imageId, regions = []) {
  const user = getDraftUserId(localStorage);
  const store = useMemo(() => createStore(persist(
    () => ({ ids: [] }),
    { name: `segmentation:locks:${user}:${scope}:${imageId}` }
  )), [user, scope, imageId]);
  const ids = useStore(store, state => state.ids);
  const lockedIds = useMemo(() => new Set(ids), [ids]);

  function toggleLock(id) {
    const next = regions.filter(region => region.id === id ? !lockedIds.has(id) : lockedIds.has(region.id));
    try {
      store.setState({ ids: next.map(region => region.id) });
    } catch {
      toast.warning('Không lưu được trạng thái khóa trong trình duyệt.');
    }
  }

  function guardHistory(entry, run) {
    return () => {
      if (!entry) return;
      for (const region of regions) {
        if (!lockedIds.has(region.id)) continue;
        const previous = entry.regions.find(item => item.id === region.id);
        if (!previous || (previous !== region &&
          !areRegionsEqual([region], [{ ...previous, visible: region.visible }]))) {
          toast.info('Hãy mở khóa vùng trước khi hoàn tác hoặc làm lại thay đổi trên vùng đó.');
          return;
        }
      }
      run();
    };
  }

  return { lockedIds, toggleLock, guardHistory };
}
