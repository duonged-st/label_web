import { useEffect, useRef, useState } from 'react';
import { defaultDisplay } from './displaySettings';

export function useEditorLayout({ focusMode, onError }) {
  const [display, setDisplay] = useState(defaultDisplay);
  const [panels, setPanels] = useState(() => ({
    normal: { list: window.innerWidth >= 960, inspector: window.innerWidth >= 720 },
    focus: { list: false, inspector: false }
  }));
  const panelMode = focusMode ? 'focus' : 'normal';
  const { list: showImageList, inspector: showInspector } = panels[panelMode];

  const togglePanel = (key) => setPanels((prev) => {
    const current = prev[panelMode];
    const next = { ...current, [key]: !current[key] };
    if (window.innerWidth < 960 && next[key]) next[key === 'list' ? 'inspector' : 'list'] = false;
    return { ...prev, [panelMode]: next };
  });

  const editorRef = useRef(null);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const sync = () => setFullscreen(window.document.fullscreenElement === editorRef.current);
    window.document.addEventListener('fullscreenchange', sync);
    return () => window.document.removeEventListener('fullscreenchange', sync);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (fullscreen) await window.document.exitFullscreen();
      else await editorRef.current.requestFullscreen();
    } catch {
      onError('Không thể mở toàn màn hình. Hãy dùng chế độ tập trung.');
    }
  };

  return {
    display,
    setDisplay,
    showImageList,
    showInspector,
    togglePanel,
    editorRef,
    fullscreen,
    toggleFullscreen
  };
}
