import { useEffect, useRef } from 'react';

export function useSegmentationEditorShortcuts({
  active,
  editingLocked,
  pendingDraft,
  busy,
  sam,
  activeClasses,
  saveCurrent,
  saveAndNext,
  applySam,
  setActiveClassId,
  setSelectedId
}) {
  const shortcutActionsRef = useRef({});

  useEffect(() => {
    shortcutActionsRef.current = {
      save: () => { if (!editingLocked && !pendingDraft) saveCurrent({ explicit: true, showPreview: false }); },
      saveAndNext,
      applySam: () => { if (sam?.region && !busy) applySam(); },
      selectClassByIndex: (idx) => {
        if (editingLocked || pendingDraft) return;
        const item = activeClasses[idx];
        if (item) {
          setActiveClassId(item.id);
          setSelectedId(null);
        }
      }
    };
  });

  useEffect(() => {
    if (!active) return undefined;
    const onGlobalKeyDown = (event) => {
      if (event.target?.closest('input,select,textarea,[contenteditable]')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        shortcutActionsRef.current.save?.();
      } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        shortcutActionsRef.current.saveAndNext?.();
      } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        shortcutActionsRef.current.applySam?.();
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key >= '1' && event.key <= '9') {
        event.preventDefault();
        shortcutActionsRef.current.selectClassByIndex?.(Number(event.key) - 1);
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [active]);
}
