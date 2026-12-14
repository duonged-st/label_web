import { Fragment, useEffect, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Image, Radio, RefreshCw, Users } from 'lucide-react';
import Navigation from '../components/Navigation';
import { requestJson } from '../utils/api';

const time = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
const format = date => time.format(new Date(date));
const input = 'min-w-0 rounded-md border border-gray-300 bg-white px-2.5 py-2 text-sm';
const button = 'inline-flex items-center justify-center gap-2 rounded-md border border-gray-200 bg-white px-3 py-2 text-sm font-medium hover:bg-gray-50 disabled:opacity-40';
const issues = { script: 'JavaScript', promise: 'Promise chưa xử lý', image: 'Tải ảnh', network: 'Kết nối API', save: 'Gửi dữ liệu' };
const states = { annotated: 'Có mask', negative: 'Âm tính', unannotated: 'Chưa hoàn thành' };
const initial = { userId: '', projectId: '', action: '', from: '', to: '', page: 1 };
const objectLabel = row => {
  if (row.imageId) return 'Ảnh · ' + row.imageId.slice(-8);
  if (row.jobId) return 'Việc · ' + row.jobId.slice(-8);
  if (row.targetUserId) return 'Tài khoản · ' + row.targetUserId.slice(-8);
  if (row.issue) return issues[row.issue];
  if (row.status) return 'HTTP ' + row.status;
  return row.count != null ? row.count + ' ảnh' : '—';
};

function Details({ row, users }) {
  const person = id => id && (users.get(id) || id);
  const fields = [
    ['Nguồn', row.source === 'browser' ? 'Trình duyệt báo cáo' : 'Máy chủ'],
    ['Mã người dùng', row.userId], ['Vai trò', row.role], ['Mã dự án', row.projectId],
    ['Mã ảnh', row.imageId], ['Mã công việc', row.jobId], ['Chế độ', row.mode],
    ['Tài khoản liên quan', person(row.targetUserId)], ['Người duyệt', person(row.reviewerId)],
    ['Phiên bản', row.revision], ['Trạng thái', states[row.state]],
    [row.action === 'access' ? 'Số phần' : row.action.startsWith('mask_') ? 'Số vùng' : 'Số ảnh', row.count],
    ['Trước', row.before?.join(', ') || (row.before ? 'Trống' : null)],
    ['Sau', row.after?.join(', ') || (row.after ? 'Trống' : null)],
    ['API', row.route && row.method + ' ' + row.route], ['Mã HTTP', row.status],
    ['Trang', row.page], ['Loại lỗi', issues[row.issue]], ['Dòng', row.line], ['Cột', row.column]
  ];
  return <dl className="grid gap-3 bg-slate-50 p-4 text-xs sm:grid-cols-2 xl:grid-cols-4">
    {fields.filter(([,value]) => value != null).map(([key, value]) => (
      <div key={key}><dt className="mb-1 text-gray-500">{key}</dt><dd className="break-words font-medium">{value}</dd></div>
    ))}
  </dl>;
}

export default function ActivityPage() {
  const [filters, setFilters] = useState(initial);
  const [refresh, setRefresh] = useState(0);
  const [summary, setSummary] = useState(null);
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState('');
  const [summaryError, setSummaryError] = useState('');
  const [expanded, setExpanded] = useState('');
  const [showPeople, setShowPeople] = useState(false);
  const reload = () => setRefresh(n => n + 1);
  const change = (key, value) => {
    setFilters(current => ({ ...current, page: 1, [key]: value }));
    setExpanded('');
  };

  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) reload(); }, 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const data = await requestJson('/activity/summary', { signal });
        if (!signal.aborted) {
          setSummary(data);
          setSummaryError('');
        }
      } catch (error) {
        if (!signal.aborted) setSummaryError(error.message);
      }
    };
    load();
    return () => controller.abort();
  }, [refresh]);

  const query = new URLSearchParams(Object.entries(filters).filter(([,v]) => v !== '')).toString();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    requestJson('/activity?' + query, { signal }).then(data => {
      if (signal.aborted) return;
      setResult({ ...data, query });
      setFailure('');
    }).catch(error => {
      if (!signal.aborted) setFailure(error.message);
    });
    return () => controller.abort();
  }, [query, refresh]);

  const users = new Map(summary?.users.map(u => [u._id, u.username]));
  const projects = new Map(summary?.projects.map(p => [p._id, p.name]));
  const rows = result?.query === query ? result : null;
  const pages = rows ? Math.max(1, Math.ceil(rows.total / rows.pageSize)) : 1;
  const online = summary?.presence.filter(person => person.online).length;
  const cards = [
    ['Đang online', online, Radio, 'text-emerald-600 bg-emerald-50'],
    ['Người dùng hôm nay', summary?.today.users, Users, 'text-blue-600 bg-blue-50'],
    ['Ảnh đã gán hôm nay', summary?.today.labeled, Image, 'text-violet-600 bg-violet-50'],
    ['Lỗi hôm nay', summary?.today.errors, CircleAlert, 'text-rose-600 bg-rose-50']
  ];
  return <div className="flex min-h-screen bg-gray-50 text-gray-900">
    <Navigation/>
    <main className="flex-1 min-w-0 max-w-[1500px] mx-auto p-4 sm:p-6 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3 pl-12 lg:pl-0">
        <h1 className="text-2xl font-bold">Nhật ký hoạt động</h1>
        <button className={button} onClick={reload}><RefreshCw size={15}/>Làm mới</button>
      </header>
      {summaryError && <p role="alert" className="text-sm text-red-700">{summaryError}</p>}
      <section className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        {cards.map(([label, value, icon, tone]) => {
          const Icon = icon;
          return <div key={label} className="flex items-center gap-3 bg-white border rounded-lg p-4">
            <span className={'hidden sm:block p-2.5 rounded-lg ' + tone}><Icon size={20}/></span>
            <div><span className="text-sm text-gray-500">{label}</span><p className="text-2xl font-bold tabular-nums">{value ?? '—'}</p></div>
          </div>;
        })}
      </section>
      <section className="rounded-lg border bg-white text-sm">
        <button onClick={() => setShowPeople(v => !v)} aria-expanded={showPeople} className="flex w-full items-center gap-2 px-4 py-3 font-semibold">
          <Users size={17}/>Hoạt động người dùng hôm nay
          <ChevronDown size={16} className={showPeople ? 'ml-auto rotate-180' : 'ml-auto'}/>
        </button>
        {showPeople && <div className="border-t p-4">
          <p className="text-xs text-gray-500 mb-2">Online khi có tín hiệu trong 2 phút gần nhất. Thời gian ước tính theo số phút tab hiển thị, gộp các tab trùng phút.</p>
          <div className="max-h-64 overflow-auto">
            {summary?.presence.map(person => <button key={person.userId} onClick={() => change('userId', person.userId)}
              className="w-full grid sm:grid-cols-4 gap-1 text-left px-2 py-2 hover:bg-blue-50 border-b last:border-0">
              <span className="truncate font-medium text-blue-700">{person.username}</span>
              <span className={person.online ? 'text-emerald-700' : 'text-gray-500'}>{person.online ? 'Online' : 'Offline'}</span>
              <span>{person.minutes} phút</span><span>{format(person.lastSeen)}</span>
            </button>)}
            {!summary?.presence.length && <p className="py-2 text-gray-500">Chưa nhận tín hiệu.</p>}
          </div>
        </div>}
      </section>
      <section className="rounded-lg border bg-white">
        <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1.3fr_9rem_9rem_auto] items-end">
          {[
            ['userId', 'Người dùng', users], ['projectId', 'Dự án', projects],
            ['action', 'Hoạt động', new Map([['errors', 'Tất cả lỗi'], ...Object.entries(summary?.actions || {})])]
          ].map(([key, label, entries]) => <label key={key} className="flex flex-col gap-1 text-xs font-medium text-gray-700">{label}
            <select className={input} value={filters[key]} onChange={e => change(key, e.target.value)}>
              <option value="">Tất cả</option>
              {filters[key] && !entries.has(filters[key]) && <option value={filters[key]}>{filters[key]}</option>}
              {[...entries].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>)}
          {[['from','Từ ngày'], ['to','Đến ngày']].map(([key, label]) => <label key={key} className="flex flex-col gap-1 text-xs font-medium text-gray-700">
            {label}<input className={input} type="date" value={filters[key]} onChange={e => change(key, e.target.value)}/>
          </label>)}
          <button className={button} onClick={() => { setFilters(initial); setExpanded(''); }}>Xóa lọc</button>
        </div>
        {failure ? <p role="alert" className="border-t p-5 text-red-700">{failure}</p> :
          !rows ? <p className="p-5 text-gray-500">Đang tải nhật ký…</p> :
          <div className="overflow-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-gray-50 border-y text-xs text-gray-600"><tr>
                {['Thời gian', 'Người dùng', 'Hoạt động', 'Dự án', 'Đối tượng', ''].map(label =>
                  <th key={label} className="px-4 py-3 font-semibold">{label}</th>)}
              </tr></thead>
              <tbody>{rows.items.map(row => {
                const open = expanded === row._id;
                const action = summary?.actions[row.action] || row.action;
                const toggle = () => setExpanded(open ? '' : row._id);
                return <Fragment key={row._id}>
                  <tr onClick={toggle} className="cursor-pointer border-b hover:bg-blue-50">
                    <td className="px-4 py-3 whitespace-nowrap text-xs text-gray-600 tabular-nums">{format(row.at)}</td>
                    <td className="px-4 py-3 font-medium break-all">{row.username}</td>
                    <td className={'px-4 py-3 font-medium ' + (summary?.errors.includes(row.action) ? 'text-red-700' : 'text-gray-900')}>{action}</td>
                    <td className="px-4 py-3 max-w-52 truncate">{projects.get(row.projectId) || row.projectId || '—'}</td>
                    <td className="px-4 py-3 text-xs text-gray-600">{objectLabel(row)}</td>
                    <td className="pr-4"><button aria-expanded={open} aria-label={'Chi tiết ' + action} className="p-1"><ChevronDown size={16} className={open ? 'rotate-180' : ''}/></button></td>
                  </tr>
                  {open && <tr><td colSpan={6}><Details row={row} users={users}/></td></tr>}
                </Fragment>;
              })}</tbody>
            </table>
            {!rows.items.length && <p className="p-8 text-center text-sm text-gray-500">Không có hoạt động phù hợp.</p>}
          </div>}
        <div className="p-3 flex items-center gap-3 text-xs text-gray-600">
          <span className="mr-auto">{rows?.total ?? '—'} sự kiện · Lưu 90 ngày</span>
          <button className={button} disabled={filters.page <= 1} onClick={() => change('page', filters.page - 1)} aria-label="Trang trước"><ChevronLeft size={15}/></button>
          Trang {filters.page} / {pages}
          <button className={button} disabled={filters.page >= pages} onClick={() => change('page', filters.page + 1)} aria-label="Trang tiếp theo"><ChevronRight size={15}/></button>
        </div>
      </section>
    </main>
  </div>;
}
