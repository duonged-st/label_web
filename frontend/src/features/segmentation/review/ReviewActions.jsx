import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, MessageSquare, Save } from 'lucide-react';

const button = 'inline-flex items-center justify-center gap-2 rounded-md border px-3 py-2 lg:px-4 text-sm font-medium disabled:opacity-40';
const secondary = button + ' border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-700';

export default function ReviewActions({
  hasPrevious, onPrevious, hasNext, count, status, review, saving, canUseMask,
  meetsMinRaters = true, validRaterCount = 0, minSegmentationRaters = 1,
  editSession, finalMask, draftFinalMask, onDraft, onDecision
}) {
  const dialog = useRef(null);
  const [note, setNote] = useState(review?.status === 'changes_requested' ? review.decision?.note || '' : '');
  const disabled = saving || !review || review.status === 'unlabeled' || (!editSession && !canUseMask);
  const approveDisabled = disabled || !meetsMinRaters;
  const openDraft = draftFinalMask && !editSession;
  const minRatersMsg = `Cần tối thiểu ${minSegmentationRaters} người gán hợp lệ trước khi duyệt (hiện có ${validRaterCount}/${minSegmentationRaters}).`;
  const approve = () => {
    if (!meetsMinRaters) return;
    if (!editSession && (finalMask || draftFinalMask) &&
      !window.confirm('Bạn đang duyệt lại từ các phiếu đã chọn. Để duyệt bản đã lưu, hãy mở bản đó trong Chỉnh sửa Final Mask. Tiếp tục duyệt từ phiếu?')) return;
    onDecision('approved', '', Boolean(editSession));
  };

  return (
    <footer className="flex flex-wrap gap-2 items-center justify-between px-4 py-3 border-t border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100">
      <button className={secondary} disabled={!hasPrevious || saving} onClick={onPrevious}><ArrowLeft size={17}/> Ảnh trước</button>
      <div role="status" className="hidden lg:flex items-center justify-center flex-1 min-w-0 text-sm gap-2">
        {!meetsMinRaters && review && review.status !== 'unlabeled' ? (
          <span className="truncate text-amber-700 dark:text-amber-300 font-medium">{minRatersMsg}</span>
        ) : editSession || saving || count == null ? (
          <span className="truncate">{status}</span>
        ) : (
          <><span className={'w-3 h-3 rounded-full ' + (count ? 'bg-amber-400' : 'bg-green-500')} />{count} vùng bất đồng</>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button className={secondary} disabled={disabled} onClick={() => dialog.current.showModal()}>
          <MessageSquare size={17}/> Yêu cầu sửa
        </button>
        <button className={secondary} disabled={disabled && !(openDraft && !saving && review)} onClick={onDraft}
          title={openDraft ? 'Mở lại Final Mask đã lưu' : editSession ? 'Lưu chỉnh sửa trên máy chủ' : 'Tạo bản nháp từ các phiếu đã chọn'}>
          <Save size={17}/> {openDraft ? 'Mở nháp' : 'Lưu nháp'}
        </button>
        <button
          className={button + ' bg-blue-600 border-blue-600 hover:bg-blue-700 text-white'}
          disabled={approveDisabled}
          onClick={approve}
          title={!meetsMinRaters ? minRatersMsg : editSession ? 'Duyệt Final Mask đang chỉnh sửa' : 'Duyệt tất cả nhãn từ các phiếu đã chọn'}
        >
          {hasNext ? <>Duyệt &amp; ảnh tiếp <ArrowRight size={18}/></> : 'Duyệt'}
        </button>
      </div>
      <dialog ref={dialog} className="m-auto w-96 max-w-full p-5 rounded-lg shadow-xl bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 backdrop:bg-gray-950/40">
        <form onSubmit={async e => {
          e.preventDefault();
          if (disabled || !note.trim()) return;
          if (await onDecision('changes_requested', note.trim(), Boolean(editSession))) dialog.current?.close();
        }}>
          <label className="block font-semibold">
            Yêu cầu sửa
            <textarea rows={4} required maxLength={1000} value={note} disabled={saving}
              onChange={e => setNote(e.target.value)} placeholder="Ghi phần cần sửa"
              className="block mt-3 w-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 rounded p-2 text-sm font-normal"/>
          </label>
          {editSession?.dirty && <p className="text-xs my-2 text-amber-800 dark:text-amber-300">Gửi yêu cầu sẽ bỏ các chỉnh sửa chưa lưu nháp.</p>}
          <div className="mt-4 flex gap-2 justify-end">
            <button type="button" className={secondary} disabled={saving} onClick={() => dialog.current.close()}>Hủy</button>
            <button type="submit" className={button + ' bg-blue-600 border-blue-600 text-white'} disabled={disabled || !note.trim()}>Gửi yêu cầu sửa</button>
          </div>
        </form>
      </dialog>
    </footer>
  );
}
