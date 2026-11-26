import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Download, Loader2 } from 'lucide-react';

const optionClass = 'block w-full rounded px-3 py-2 text-left text-sm text-gray-800 hover:bg-blue-50 focus-visible:bg-blue-50';

export default function PersonalExportMenu({ disabled, exporting, onExportJson, onExportMask }) {
  const [open, setOpen] = useState(false);
  const container = useRef(null);
  const trigger = useRef(null);
  const panelId = useId();
  const expanded = open && !disabled;

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (event) => {
      if (!container.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [expanded]);

  const choose = (action) => {
    setOpen(false);
    trigger.current?.focus();
    action();
  };

  return <div ref={container} className="relative"
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || !expanded) return;
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }}
  >
    <button ref={trigger} type="button" aria-expanded={expanded} aria-controls={panelId}
      disabled={disabled} onClick={() => setOpen((value) => !value)}
      className="inline-flex items-center gap-1.5 rounded border border-gray-300 px-3 py-2 hover:bg-gray-50 disabled:opacity-40">
      {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
      Tải bản cá nhân
      <ChevronDown size={14} />
    </button>
    <div id={panelId} hidden={!expanded} role="group" aria-label="Định dạng tải bản cá nhân"
      className="absolute right-0 top-full z-30 mt-1 w-44 rounded border border-gray-200 bg-white p-1 shadow-lg">
      <button type="button" className={optionClass} onClick={() => choose(onExportJson)}>JSON</button>
      <button type="button" className={optionClass} onClick={() => choose(() => onExportMask('preview'))}>PNG màu</button>
      <button type="button" className={optionClass} onClick={() => choose(() => onExportMask('data'))}>Mask ID 16-bit</button>
    </div>
  </div>;
}
