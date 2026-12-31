import { useMemo, useState } from 'react';
import AuthImage from './AuthImage';
import { Link } from 'react-router-dom';
import { ChevronDown, CheckCircle2, Clock3 } from 'lucide-react';
import { requestJson } from '../utils/api';
import { toast } from '../utils/toast';

import { needsReview, needsRevision, stageOf, stages } from '../utils/jobStatus';
import { hasTaskType } from '../utils/projectTaskTypes';

const queues = [
  ['active', 'Đang xử lý', job => !['approved', 'cancelled'].includes(stageOf(job))],
  ['revise', 'Cần tôi sửa', needsRevision],
  ['review', 'Chờ tôi duyệt', needsReview],
  ['waiting', 'Đã gửi duyệt', job => job.isOwner && stageOf(job) === 'submitted'],
  ['all', 'Tất cả', () => true]
];

function priority(job) {
  if (needsRevision(job)) return 0;
  if (needsReview(job)) return 1;
  if (job.isOwner && job.status === 'assigned') return 2;
  return 3;
}

const states = { missing: 'Không còn ảnh', negative: 'Âm tính', annotated: 'Đã gán', unannotated: 'Chưa hoàn thành' };
const button = 'px-3 py-2 rounded-md text-sm font-medium border bg-white hover:bg-gray-50 disabled:opacity-40';
const primary = 'px-3 py-2 rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40';

function imageLink(job, row) {
  const route = job.canReview && job.mode === 'segmentation' ? '/segmentation-review' : '/labeling';
  return route + '?' + new URLSearchParams({ project: job.projectId, mode: job.mode, image: row.imageId });
}

function JobRow({ job, project, projectDoc, admin, reload, personal }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const pageSize = 25;
  const [previewId, setPreview] = useState(null);
  const preview = previewId && !job.blocked && job.images.find(row => row.imageId === previewId);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const stage = stageOf(job);
  const done = stage === 'approved';
  const cancelled = stage === 'cancelled';
  const submittable = job.isOwner && ['assigned', 'changes_requested', 'stale'].includes(stage);
  const reviewing = job.canReview && job.status === 'submitted';
  const next = job.images.find(row => row.state === 'unannotated') || job.images[0];
  const complete = job.completed === job.images.length;
  const scope = useMemo(() => open || (personal && submittable && !job.blocked) ? {
    submission: job.mode === 'segmentation' && submittable && !job.blocked
      ? { id: job._id, version: job.version } : null,
    projectId: job.projectId, title: job.title, imageIds: job.images.map(row => row.imageId)
  } : null, [open, job, submittable, personal]);

  async function act(action) {
    if (action === 'cancel' && !window.confirm('Hủy công việc này? Các nhãn đã lưu vẫn được giữ.')) return;
    setBusy(true);
    try {
      await requestJson('/jobs/' + job._id, {
        method: 'PATCH', body: JSON.stringify({ action, note, version: job.version })
      });
      toast.success(({ submit: 'Đã gửi duyệt', return: 'Đã yêu cầu sửa', approve: 'Đã duyệt công việc', cancel: 'Đã hủy công việc' })[action]);
      setNote('');
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
      reload();
    }
  }

  return (
    <article className="rounded-lg border border-gray-200 bg-white overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="flex items-center gap-3 flex-1 min-w-0 basis-full sm:basis-56 text-left group">
          {done ? <CheckCircle2 className="text-emerald-600 shrink-0" size={19}/> : <Clock3 className="text-blue-600 shrink-0" size={19}/>}
          <span className="flex-1 min-w-0">
            <span className="block font-semibold text-gray-900 truncate group-hover:text-blue-700" title={job.title}>{job.title}</span>
            <span className="block text-xs text-gray-500 truncate mt-1">
              {project} · {job.mode === 'segmentation' ? 'Segmentation' : 'Classification'}
              {projectDoc && !hasTaskType(projectDoc, job.mode) && (
                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                  thẻ dự án đang tắt
                </span>
              )}
            </span>
            <span className="block text-xs text-gray-500 truncate mt-1">{job.assignee || 'Tài khoản đã xóa'} → {job.reviewer || 'Tài khoản đã xóa'}</span>
          </span>
          <ChevronDown size={16} className={open ? 'rotate-180' : ''}/>
        </button>
        <div className="flex items-center gap-3 text-sm flex-wrap">
          <span className="tabular-nums text-gray-600">{job.completed}/{job.images.length} ảnh</span>
          <span className={`text-xs rounded px-2 py-1 font-medium ${done ? 'text-emerald-700 bg-emerald-50' : stage === 'stale' || stage === 'changes_requested' ? 'text-amber-800 bg-amber-50' : 'bg-blue-50 text-blue-700'}`}>{stages[stage]}</span>
          {personal && submittable && !job.blocked && next && !open &&
            <Link className={primary} state={scope} to={imageLink(job, next)}>{needsRevision(job) ? 'Mở để sửa' : complete ? 'Kiểm tra lại' : job.completed ? 'Tiếp tục' : 'Bắt đầu'}</Link>}
          {personal && needsReview(job) && !open && <button className={primary} onClick={() => setOpen(true)}>Xem và duyệt</button>}
        </div>
      </div>
      {personal && !open && (job.blocked || job.note || stage === 'stale') &&
        <p className="mx-4 mb-3 rounded bg-amber-50 px-3 py-2 text-sm text-amber-900 break-words line-clamp-2">
          {job.blocked ? 'Ảnh hoặc quyền truy cập đã thay đổi. Cần giao lại công việc.' :
            stage === 'stale' ? 'Bản gán đã thay đổi, cần kiểm tra và gửi lại.' : 'Phản hồi · ' + job.note}
        </p>}
      {open && <div className="border-t p-4 space-y-3 text-sm">
        {preview && <div className="rounded bg-gray-100 p-3">
          <div className="flex justify-between gap-2 mb-2"><span>{preview.filename} · {preview.labels.join(', ')}</span>
          <button className="text-blue-700" onClick={() => setPreview(null)}>Đóng ảnh</button></div>
          <AuthImage imageId={preview.imageId} alt={preview.filename} className="w-full max-h-[65vh] object-contain"/>
        </div>}
        {job.note && <p className="bg-amber-50 rounded p-3 text-amber-900 break-words">Ghi chú của người duyệt · {job.note}</p>}
        {job.blocked && <p className="text-red-700">Ảnh hoặc quyền truy cập đã thay đổi. Hãy liên hệ quản trị viên để giao lại.</p>}
        {stage === 'stale' && <p className="text-amber-700">Bản gán đã thay đổi sau lần gửi trước. Người gán cần kiểm tra và gửi lại.</p>}
        {job.mode === 'segmentation' && job.canReview && <p className="text-gray-600">Để tạo Final Mask chính thức, mở từng ảnh và duyệt trong Duyệt Segmentation.</p>}
        <ul key={page} className="divide-y max-h-64 overflow-y-auto border rounded">
          {job.images.slice(page * pageSize, (page + 1) * pageSize).map(row => (
            <li key={row.imageId} className="flex gap-4 items-center px-3 py-2">
              <span className="flex-1 truncate" title={row.filename}>{row.filename || 'Ảnh đã xóa'}</span>
              <span className="text-xs text-gray-600 max-w-[45%] break-words">{row.labels.length ? row.labels.join(', ') : states[row.state]}</span>
              {row.filename && !cancelled && !job.blocked && (
                job.canReview && job.mode === 'classification'
                  ? <button className="text-blue-700 hover:underline" onClick={() => setPreview(row.imageId)}>Xem ảnh</button>
                  : <Link className="text-blue-700 hover:underline" state={scope} to={imageLink(job, row)}>{job.canReview ? 'Xem duyệt' : 'Mở ảnh'}</Link>
              )}
            </li>
          ))}
        </ul>
        {job.images.length > pageSize && <div className="flex items-center justify-end gap-3 text-xs">
          <button className={button} disabled={!page} onClick={() => setPage(page - 1)}>Trước</button>
          Trang {page + 1} / {Math.ceil(job.images.length / pageSize)}
          <button className={button} disabled={(page + 1) * pageSize >= job.images.length} onClick={() => setPage(page + 1)}>Tiếp</button>
        </div>}
        {reviewing && !job.blocked && <textarea aria-label="Ghi chú duyệt" className="block w-full border rounded p-2" rows={2} maxLength={1000} placeholder="Nêu rõ phần cần sửa nếu trả lại" value={note} onChange={e => setNote(e.target.value)}/>}
        <div className="flex flex-wrap items-center gap-2">
          {submittable && !job.blocked && <>
            <Link className={button} state={scope} to={imageLink(job, next)}>{complete ? 'Kiểm tra lại' : 'Tiếp tục gán nhãn'}</Link>
            <button className={primary} disabled={busy || !complete} onClick={() => act('submit')}>Gửi duyệt</button>
          </>}
          {reviewing && !job.blocked && <>
            <button className={primary} disabled={busy || !complete || job.stale} onClick={() => act('approve')}>Duyệt công việc</button>
            <button className={button} disabled={busy || !note.trim()} onClick={() => act('return')}>Yêu cầu sửa</button>
          </>}
          {admin && !cancelled && !done && <button className="ml-auto text-red-600 hover:underline" disabled={busy} onClick={() => act('cancel')}>Hủy công việc</button>}
        </div>
      </div>}
    </article>
  );
}

export default function JobList({ jobs, projects, admin, reload, personal }) {
  const [filter, setFilter] = useState('active');
  const [scope, setScope] = useState('all');
  const [search, setSearch] = useState('');
  const names = new Map(projects.map(p => [p._id, p.name]));
  const projectsById = new Map(projects.map(p => [p._id, p]));
  const term = search.trim().toLowerCase();
  const matches = jobs.filter(job =>
    (scope === 'all' || (scope === 'mine' ? job.isOwner : job.canReview)) &&
    [job.title, names.get(job.projectId), job.assignee, job.reviewer, job.note].join(' ').toLowerCase().includes(term)
  );
  const queue = queues.find(([key]) => key === filter);
  const filtered = matches.filter(queue ? queue[2] : job => stageOf(job) === filter);
  if (personal) filtered.sort((a, b) => priority(a) - priority(b));
  return (
    <section className="space-y-4">
      {personal && <div className="flex gap-2 flex-wrap border-b pb-3" role="group" aria-label="Nhóm công việc">
        {queues.map(([key, label, includes]) => (
          <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}
            className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${filter === key ? 'bg-blue-600 text-white' : 'bg-white border hover:bg-blue-50 text-gray-700'}`}>
            {label}<span className={`rounded px-1.5 text-xs tabular-nums ${filter === key ? 'bg-blue-500' : 'bg-gray-100'}`}>{matches.filter(includes).length}</span>
          </button>
        ))}
      </div>}
      <div className="flex flex-wrap gap-2 items-center">
        <h2 className="font-semibold text-gray-900 mr-auto">{personal ? (queue?.[1] || stages[filter]) : 'Công việc dự án'} ({filtered.length})</h2>
        <input aria-label="Tìm công việc" className="rounded-md text-sm border p-2" value={search} onChange={e => setSearch(e.target.value)} placeholder="Tìm việc, dự án, phản hồi…"/>
        <select aria-label="Vai trò trong công việc" className={button} value={scope} onChange={e => setScope(e.target.value)}>
          <option value="all">Tất cả công việc</option><option value="mine">Tôi gán nhãn</option>
          <option value="review">Tôi duyệt</option>
        </select>
        <select aria-label="Trạng thái công việc" className={button} value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="active">Đang xử lý</option><option value="all">Mọi trạng thái</option>
          {personal && queues.slice(1, -1).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          {Object.entries(stages).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {filtered.map(job => <JobRow personal={personal} key={job._id} job={job} project={names.get(job.projectId) || 'Dự án đã xóa'} projectDoc={projectsById.get(job.projectId) || null} admin={admin} reload={reload}/>)}
      {!filtered.length && <p className="rounded-lg bg-white border p-6 text-sm text-center text-gray-500">Không có công việc phù hợp với bộ lọc.</p>}
    </section>
  );
}
