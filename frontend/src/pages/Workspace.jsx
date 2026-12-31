import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight, ChevronRight, Folder, Plus, RefreshCw, Images, Tags, ScanSearch, Clock3, History } from 'lucide-react';
import Navigation from '../components/Navigation';
import JobForm from '../components/JobForm';
import { stageOf, stages } from '../utils/jobStatus';
import JobList from '../components/JobList';
import ProjectTaskBadges from '../components/ProjectTaskBadges';
import { requestJson } from '../utils/api';
import { getProjectTaskTypes, hasTaskType, matchesTaskTypeFilter } from '../utils/projectTaskTypes';

const formatTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
});

function RecentUpdates({ jobs, projects }) {
  const names = new Map(projects.map(p => [p._id, p.name]));
  const updates = jobs.filter(job => names.has(job.projectId) && job.updatedAt).slice(0, 5);
  return (
    <aside className="bg-white rounded-lg border p-4 min-w-0">
      <h2 className="flex gap-2 items-center font-semibold mb-2"><History size={17} className="text-gray-500"/>Cập nhật gần đây</h2>
      <ul className="divide-y">
        {updates.map(job => (
          <li key={job._id}>
            <Link to={'/projects/' + job.projectId} className="block py-3 text-sm hover:text-blue-700" title={'Mở dự án ' + names.get(job.projectId)}>
              <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
                <span className="truncate">{names.get(job.projectId)}</span>
                <time dateTime={job.updatedAt} className="shrink-0">{formatTime.format(new Date(job.updatedAt))}</time>
              </div>
              <p className="mt-1 font-medium truncate">{job.title}</p>
              <p className="mt-1 text-xs text-gray-600">{stages[stageOf(job)]}</p>
            </Link>
          </li>
        ))}
      </ul>
      {!updates.length && <p className="text-sm text-gray-500 pt-2">Chưa có cập nhật công việc.</p>}
    </aside>
  );
}

function Progress({ label, value, total, color }) {
  const percent = total ? Math.round(value * 100 / total) : 0;
  return <div>
    <div className="flex justify-between text-xs mb-1.5 text-gray-600"><span>{label}</span><span className="tabular-nums">{value} / {total} · {percent}%</span></div>
    <div className="h-1.5 rounded-full bg-gray-100 overflow-hidden"><div className={`h-full rounded-full ${color}`} style={{ width: percent + '%' }}/></div>
  </div>;
}

function ProjectCard({ project, current }) {
  const showCls = hasTaskType(project, 'classification');
  const showSeg = hasTaskType(project, 'segmentation');
  return (
    <div className="rounded-lg border bg-white p-5 space-y-4 h-full hover:border-blue-300">
      <div className="flex items-center gap-2">
        <Folder size={20} className="text-blue-600 shrink-0"/>
        <h3 className="font-semibold truncate flex-1">{project.name}</h3>
        {!current && <ChevronRight size={17} className="text-gray-400"/>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-gray-500">{project.total} ảnh · {project.labels.length} nhãn</p>
        <ProjectTaskBadges project={project} />
      </div>
      {showCls && <Progress label="Classification" value={project.classification} total={project.total} color="bg-blue-600"/>}
      {showSeg && <Progress label="Segmentation" value={project.segmentation} total={project.total} color="bg-emerald-500"/>}
    </div>
  );
}

export default function Workspace({ personal }) {
  const { projectId } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [taskFilter, setTaskFilter] = useState('all');
  const reload = () => setTick(value => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const jobPath = personal ? '/jobs?scope=personal' :
      projectId ? '/jobs?projectId=' + encodeURIComponent(projectId) : '/jobs?view=summary';
    Promise.all([requestJson(personal ? '/workspace?view=names' : '/workspace', options), requestJson(jobPath, options)])
      .then(([workspace, jobs]) => {
        if (controller.signal.aborted) return;
        setData({ ...workspace, jobs });
        setError('');
      })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [tick, personal, projectId]);

  const { projects = [], jobs = [], role } = data || {};
  const admin = role === 'admin';
  const project = projects.find(item => item._id === projectId);
  const scope = project ? [project] : projects;
  const visible = jobs.filter(job => (!projectId || job.projectId === projectId) &&
    (!personal || job.isOwner || job.assignedReviewer));
  const sum = key => scope.reduce((total, p) => total + p[key], 0);
  const showCls = !project || hasTaskType(project, 'classification');
  const showSeg = !project || hasTaskType(project, 'segmentation');
  const metrics = [
    ['Tổng ảnh', sum('total'), Images, 'bg-slate-100 text-slate-600'],
    ...(showCls ? [['Đã gán theo lớp', sum('classification'), Tags, 'bg-blue-50 text-blue-600']] : []),
    ...(showSeg ? [['Đã gán theo vùng', sum('segmentation'), ScanSearch, 'bg-emerald-50 text-emerald-600']] : []),
    ['Việc chờ duyệt', visible.filter(job => stageOf(job) === 'submitted').length, Clock3, 'bg-amber-50 text-amber-600']
  ];
  const matches = projects.filter(p =>
    p.name.toLowerCase().includes(search.trim().toLowerCase()) && matchesTaskTypeFilter(p, taskFilter)
  );
  const links = [
    ['Quản lý ảnh', '/image-management'],
    ...(showCls ? [['Classification', '/labeling?mode=classification']] : []),
    ...(showSeg ? [['Segmentation', '/labeling?mode=segmentation']] : []),
    ...(showSeg && ['admin', 'reviewer'].includes(role) ? [['Duyệt Segmentation', '/segmentation-review']] : []),
    ...(admin ? [['Upload ảnh', '/dashboard']] : [])
  ];
  return (
    <div className="flex min-h-screen bg-gray-50 text-gray-800">
      <Navigation />
      <main className="flex-1 min-w-0 p-4 sm:p-6 space-y-6 max-w-[1500px] mx-auto">
        {projectId && <Link to="/overview" className="text-sm text-blue-700 hover:underline">← Tổng quan</Link>}
        <header className="flex gap-3 items-center flex-wrap pl-12 lg:pl-0">
          <div className="mr-auto">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-bold text-2xl break-words">{project?.name || (personal ? 'Công việc của tôi' : 'Tổng quan')}</h1>
              {project && <ProjectTaskBadges project={project} />}
            </div>
            {!personal && <p className="text-sm text-gray-500 mt-1">{admin ? 'Tiến độ của cả nhóm' : 'Tiến độ cá nhân trên các ảnh được phân quyền'}</p>}
          </div>
          {!personal && !projectId && <Link to="/my-work" className="flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline">Công việc của tôi <ArrowRight size={15}/></Link>}
          <button className="rounded-md border bg-white hover:bg-gray-100 p-2 text-sm flex items-center gap-2" onClick={reload}><RefreshCw size={15}/>Làm mới</button>
          {project && admin && <button onClick={() => setCreating(true)} disabled={!project.total} className="rounded-md bg-blue-600 text-white flex items-center gap-1 px-3 py-2 text-sm disabled:opacity-50"><Plus size={16}/>Giao việc</button>}
        </header>
        {error ? <p role="alert" className="text-red-700">{error}</p> : !data ? <p>Đang tải…</p> :
          personal ? <JobList jobs={visible} projects={projects} admin={admin} reload={reload} personal/> :
          projectId && !project ? <p role="alert">Dự án không tồn tại hoặc bạn chưa được cấp quyền.</p> :
          <>
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
              {metrics.map(([label, value, icon, tone]) => {
                const Icon = icon;
                return <div key={label} className="border rounded-lg bg-white p-4 flex items-center gap-3">
                  <span className={`hidden sm:block rounded-lg p-2.5 ${tone}`}><Icon size={20}/></span>
                  <div><div className="text-sm text-gray-500">{label}</div><div className="text-2xl font-semibold mt-1 tabular-nums">{value}</div></div>
                </div>;
              })}
            </div>
            {project && (
              <div className="grid lg:grid-cols-3 gap-4">
                <ProjectCard project={project} current />
                <div className="lg:col-span-2 bg-white border rounded-lg p-5 space-y-4">
                  <h2 className="font-semibold">Không gian dự án</h2>
                  {project.description && <p className="text-sm text-gray-600">{project.description}</p>}
                  <div className="flex flex-wrap gap-2">{links.map(([label, url]) =>
                    <Link className="text-sm rounded-md border px-3 py-2 text-blue-700 hover:bg-blue-50" key={label} to={url + (url.includes('?') ? '&' : '?') + 'project=' + projectId}>{label}</Link>)}</div>
                  {admin && <p className="text-xs text-gray-500">Để giao một nhóm ảnh cụ thể, chọn các ảnh trong Quản lý ảnh rồi bấm Giao việc.</p>}
                </div>
              </div>
            )}
            {project ? <JobList key={projectId} jobs={visible} projects={projects} admin={admin} reload={reload}/> :
              <div className="grid xl:grid-cols-[minmax(0,1fr)_19rem] gap-5 items-start">
                <section className="min-w-0">
                  <div className="flex gap-2 flex-wrap items-center justify-between mb-3">
                    <h2 className="font-semibold">Tiến độ dự án ({matches.length})</h2>
                    <div className="flex flex-wrap gap-2 items-center">
                      <select
                        aria-label="Lọc dự án theo loại"
                        className="text-sm border rounded-md px-2.5 py-2 bg-white"
                        value={taskFilter}
                        onChange={e => setTaskFilter(e.target.value)}
                      >
                        <option value="all">Mọi loại ({projects.length})</option>
                        <option value="classification">Classification ({projects.filter(p => hasTaskType(p, 'classification')).length})</option>
                        <option value="segmentation">Segmentation ({projects.filter(p => hasTaskType(p, 'segmentation')).length})</option>
                      </select>
                      <input type="search" className="text-sm border rounded-md px-3 py-2 max-w-full" placeholder="Tìm dự án…" aria-label="Tìm dự án" value={search} onChange={e => setSearch(e.target.value)}/>
                    </div>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-4">
                    {matches.map(p =>
                      <Link key={p._id} to={'/projects/' + p._id} className="min-w-0"><ProjectCard project={p}/></Link>)}
                  </div>
                  {!matches.length && <p className="text-gray-600 text-sm">{projects.length ? 'Không tìm thấy dự án phù hợp.' : 'Chưa có dự án khả dụng.'}</p>}
                </section>
                <RecentUpdates jobs={jobs} projects={projects}/>
              </div>}
            {creating && project && admin && <JobForm projectId={projectId} projectName={project.name} taskTypes={getProjectTaskTypes(project)} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); reload(); }}/>}
          </>}
      </main>
    </div>
  );
}
