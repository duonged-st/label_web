import { useCallback, useEffect, useRef } from 'react';
import { createClientId } from '../utils/segmentation';
import {
  getDraftUserId,
  getOrCreateTabId,
  parseTabSavedBroadcast,
  readDraftForTab,
  removeTabDraft,
  saveTabDraft,
  setTabId
} from '../utils/segmentationDraft';

export function useSegmentationDraftSync({ documentRef, hasCanvasDraft, onStatus, onStorageError }) {
  const tabIdRef = useRef(
    getOrCreateTabId(typeof window !== 'undefined' ? window.sessionStorage : null, createClientId)
  );
  const instanceIdRef = useRef(createClientId());
  const channelRef = useRef(null);

  const persistDraft = useCallback((value) => {
    const userId = getDraftUserId(localStorage);
    return saveTabDraft(userId, value.projectId, value.imageId, tabIdRef.current, value).catch(() => {
      onStorageError('Không lưu được bản nháp trong trình duyệt. Hãy nhấn Lưu trước khi đóng trang.');
    });
  }, [onStorageError]);

  const removeDraft = useCallback((value, extraKey = null, { extraOnly = false } = {}) => {
    const userId = getDraftUserId(localStorage);
    return removeTabDraft(userId, value.projectId, value.imageId, extraOnly ? null : tabIdRef.current, extraKey).catch(() => {
      /* Server save is already durable. */
    });
  }, []);

  const readDraft = useCallback((projectId, imageId) => (
    readDraftForTab(getDraftUserId(localStorage), projectId, imageId, tabIdRef.current)
  ), []);

  const notifySaved = useCallback((projectId, imageId, revision) => {
    try {
      channelRef.current?.postMessage({
        type: 'saved',
        userId: getDraftUserId(localStorage),
        projectId: String(projectId),
        imageId: String(imageId),
        tabId: tabIdRef.current,
        revision,
        at: Date.now()
      });
    } catch {
      /* Ignore BroadcastChannel notification failure */
    }
  }, []);

  useEffect(() => {
    const beforeUnload = (event) => {
      if (documentRef.current?.dirty || hasCanvasDraft()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };

    let channel = null;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('labelweb-segmentation-tabs');
      channelRef.current = channel;
      channel.onmessage = ({ data }) => {
        if (!data) return;
        if (data.type === 'probe' && data.tabId === tabIdRef.current && data.instanceId !== instanceIdRef.current) {
          channel.postMessage({ type: 'in-use', tabId: data.tabId, targetInstanceId: data.instanceId });
        } else if (data.type === 'in-use' && data.targetInstanceId === instanceIdRef.current && data.tabId === tabIdRef.current) {
          const freshTabId = createClientId();
          tabIdRef.current = freshTabId;
          setTabId(window.sessionStorage, freshTabId);
          if (documentRef.current?.dirty) void persistDraft(documentRef.current);
        } else if (data.type === 'saved') {
          const current = documentRef.current;
          if (!current) return;
          const notice = parseTabSavedBroadcast(
            data,
            getDraftUserId(localStorage),
            current.projectId,
            current.imageId,
            tabIdRef.current
          );
          if (!notice) return;
          if (current.dirty) {
            void persistDraft(current);
            onStatus(
              `Ảnh vừa được lưu ở một tab khác (phiên bản ${notice.revision}). Bản nháp của tab này vẫn được giữ riêng; tải lại bản máy chủ để đối chiếu trước khi lưu.`
            );
          } else {
            onStatus(`Ảnh vừa được cập nhật ở một tab khác (phiên bản ${notice.revision}). Nhấn Tải lại để xem bản mới nhất.`);
          }
        }
      };
      channel.postMessage({ type: 'probe', tabId: tabIdRef.current, instanceId: instanceIdRef.current });
    }

    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      if (channelRef.current === channel) channelRef.current = null;
      channel?.close();
    };
  }, [documentRef, hasCanvasDraft, onStatus, persistDraft]);

  return {
    tabIdRef,
    persistDraft,
    removeDraft,
    readDraft,
    notifySaved,
    currentUserId: () => getDraftUserId(localStorage)
  };
}
