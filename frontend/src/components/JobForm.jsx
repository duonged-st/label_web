import { useEffect, useState, useRef } from 'react';
import { X } from 'lucide-react';
import { requestJson } from '../utils/api';
import { PROJECT_TASK_TYPES, TASK_TYPE_META } from '../utils/projectTaskTypes';
import { toast } from '../utils/toast';

export default function JobForm({ projectId, projectName, imageIds, taskTypes, onClose, onCreated }) {
  const allowedModes = PROJECT_TASK_TYPES.filter((type) => (
    Array.isArray(taskTypes) && taskTypes.length > 0 ? taskTypes.includes(type) : true
  ));
  const modeOptions = allowedModes.length > 0 ? allowedModes : PROJECT_TASK_TYPES;
  const dialog = useRef(null);
  const [people, setPeople] = useState([]);
  const [assignee, setAssignee] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const modal = dialog.current;
    modal.showModal();
    const controller = new AbortController();
    requestJson('/users', { signal: controller.signal }).then(users => {
      setPeople(users.filter(user => user.role === 'admin' || user.projectPermissions?.some(entry =>
        (entry.projectId?._id || entry.projectId) === projectId && entry.partIds?.length)));
    }).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => { controller.abort(); modal.close(); };
  }, [projectId]);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      const job = await requestJson('/jobs', {
        method: 'POST', body: JSON.stringify({ ...fields, projectId, imageIds })
      });
      toast.success(`Đã giao ${job.imageIds.length} ảnh.`);
      onCreated();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  const input = 'block mt-1 w-full border border-gray-300 rounded-md p-2 bg-white font-normal';
  return (
    <dialog ref={dialog} aria-labelledby="job-title" className="m-auto w-[min(94vw,480px)] rounded-xl shadow-xl backdrop:bg-slate-900/40" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={submit} className="p-6 space-y-4 text-sm text-gray-800">
        <div className="flex justify-between items-center"><h2 id="job-title" className="font-semibold text-lg">Giao việc · {projectName}</h2>
          <button type="button" aria-label="Đóng" onClick={onClose} disabled={busy}><X size={18} /></button>
        </div>
        <p className="text-gray-600">{imageIds ? `${imageIds.length} ảnh đã chọn. Cả hai người cần có quyền trên các ảnh này.` : 'Giao tất cả ảnh hiện có mà cả hai người được phép truy cập. Ảnh tải lên sau sẽ không tự thêm vào công việc.'}</p>
        <label className="block font-medium">Tên công việc<input name="title" required maxLength={140} className={input} /></label>
        <label className="block font-medium">Loại gán nhãn<select name="mode" defaultValue={modeOptions[0]} className={input}>
          {modeOptions.map((mode) => (
            <option key={mode} value={mode}>{TASK_TYPE_META[mode].label}</option>
          ))}
        </select></label>
        <label className="block font-medium">Người gán nhãn<select className={input} required name="assigneeId" value={assignee} onChange={e => setAssignee(e.target.value)}>
          <option value="">Chọn người gán nhãn</option>
          {people.map(person => <option value={person._id} key={person._id}>{person.username}</option>)}
        </select></label>
        <label className="block font-medium">Người duyệt<select key={assignee} className={input} required name="reviewerId">
          <option value="">Chọn người duyệt</option>
          {people.filter(p => ['admin', 'reviewer'].includes(p.role) && p._id !== assignee).map(person =>
            <option value={person._id} key={person._id}>{person.username}</option>)}
        </select></label>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex gap-3 justify-end">
          <button type="button" onClick={onClose} disabled={busy}>Hủy</button>
          <button disabled={busy} className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md">{busy ? 'Đang giao…' : 'Xác nhận giao việc'}</button>
        </div>
      </form>
    </dialog>
  );
}
