import { ArrowLeft, ArrowRight, Loader2, RotateCcw, Save, Send } from 'lucide-react';

const button = 'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-xs sm:text-sm font-medium disabled:opacity-40';

export default function SegmentationFooter({
  document, status, error, busy, saving, locked, currentIndex, visibleImages,
  onSelect, onSave, onNext, onReload, onSubmit, submitting
}) {
  const saved = document?.revision && !document.dirty;
  const canAdvance = visibleImages.length > 1 || (visibleImages.length === 1 && currentIndex < 0);
  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t bg-white px-3 py-2 text-gray-800 sm:px-4">
      <button className={button + ' hover:bg-gray-50'} disabled={busy || currentIndex <= 0}
        onClick={() => onSelect(visibleImages[currentIndex - 1]._id)} aria-label="Ảnh trước">
        <ArrowLeft size={16}/><span className="hidden sm:inline">Ảnh trước</span>
      </button>
      <button className="p-1 rounded hover:bg-gray-100 disabled:opacity-30" disabled={busy || currentIndex < 0 || currentIndex + 1 >= visibleImages.length}
        title="Ảnh tiếp theo" aria-label="Ảnh tiếp theo" onClick={() => onSelect(visibleImages[currentIndex + 1]._id)}><ArrowRight size={16}/></button>
      <div role="status" aria-live="polite" className="flex flex-1 justify-center items-center min-w-0 gap-2 text-xs text-gray-600">
        <span className={`h-2 w-2 shrink-0 rounded-full ${error ? 'bg-red-500' : saved ? 'bg-emerald-500' : 'bg-amber-500'}`}/>
        <span className="truncate font-medium" title={status}>{error ? 'Cần xử lý lỗi' : saving ? 'Đang lưu…' : saved ? 'Đã lưu · v' + document.revision : 'Chưa lưu'}</span>
        {document && <button title="Tải lại annotation" aria-label="Tải lại annotation" disabled={busy} onClick={onReload} className="p-1 hover:text-blue-600"><RotateCcw size={13}/></button>}
        <span className="sr-only">{status}</span>
      </div>
      <button onClick={onSave} disabled={locked} title="Lưu (Ctrl+S)" className={button + ' hover:bg-gray-50'}>
        {saving ? <Loader2 size={15} className="animate-spin"/> : <Save size={15}/>} Lưu
      </button>
      {onSubmit && <button disabled={locked} onClick={onSubmit} className={button + ' border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700'}>
        {submitting ? <Loader2 size={15} className="animate-spin"/> : <Send size={15}/>} Gửi duyệt
      </button>}
      <button onClick={onNext} disabled={locked || !canAdvance}
        title="Lưu và ưu tiên ảnh chưa gán (Ctrl+Enter)" className={button + ' border-blue-600 bg-blue-600 text-white hover:bg-blue-700'}>
        Lưu &amp; ảnh tiếp <ArrowRight size={16}/>
      </button>
    </footer>
  );
}
