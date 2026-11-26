import { useState } from 'react';

const button = 'rounded border px-2 py-1.5 text-xs font-medium disabled:opacity-40';

export default function ReviewDecision({ review, label, onSave, disabled, saving, hasNext }) {
  const { status, decision } = review;
  const [requestingChanges, setRequestingChanges] = useState(false);
  const savedNote = status === 'changes_requested' ? decision?.note || '' : '';
  const [note, setNote] = useState(savedNote);

  return <section className="space-y-2 border-b border-gray-200 px-3 py-2.5" aria-label="Quyết định duyệt">
    <div className="flex items-center justify-between gap-1">
      <h2 className="text-xs font-semibold text-gray-800">Quyết định duyệt</h2>
      <span className="rounded bg-blue-50 px-2 py-1 text-xs text-blue-800">{label}</span>
    </div>
    {status !== 'unlabeled' && (requestingChanges ? (
      <form className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && note.trim()) onSave('changes_requested', note);
      }}>
        <label className="block text-xs text-gray-600">
          Ghi chú duyệt
          <textarea value={note} onChange={(event) => setNote(event.target.value)} disabled={saving}
            placeholder="Ghi phần cần sửa" maxLength={1000} rows={2} required
            className="mt-1 w-full rounded border border-gray-300 p-2" />
        </label>
        <div className="flex flex-wrap gap-1.5">
          <button type="submit" disabled={disabled || !note.trim()} className={`${button} border-amber-300 bg-amber-50 text-amber-900`}>Gửi yêu cầu sửa</button>
          <button type="button" disabled={saving} onClick={() => { setNote(savedNote); setRequestingChanges(false); }}
            className={`${button} border-gray-300 text-gray-700`}>Hủy</button>
        </div>
      </form>
    ) : (
      <div className="flex flex-wrap gap-1.5">
        <button disabled={disabled} className={`${button} border-green-600 bg-green-600 text-white`}
          onClick={() => onSave('approved', '')}>{hasNext ? 'Duyệt & sang ảnh tiếp theo' : 'Duyệt'}</button>
        <button disabled={disabled} className={`${button} border-amber-300 bg-amber-50 text-amber-900`}
          onClick={() => setRequestingChanges(true)}>Yêu cầu sửa</button>
      </div>
    ))}
    {decision && !requestingChanges && <details className="text-[11px] text-gray-600">
      <summary className="cursor-pointer">Chi tiết lần duyệt gần nhất</summary>
      <p className="mt-1">{status !== decision.status && 'Quyết định trước · '}{decision.reviewerName} · {new Date(decision.reviewedAt).toLocaleString('vi-VN')}</p>
      {decision.note && <p className="whitespace-pre-wrap break-words">{decision.note}</p>}
    </details>}
    {saving && <p role="status" className="text-xs text-gray-500">Đang lưu quyết định…</p>}
  </section>;
}
