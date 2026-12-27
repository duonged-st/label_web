import { useState, useEffect, useId, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { downloadCsv } from '../utils/api';
import Navigation from '../components/Navigation';
import { ChevronDown, Download, Loader2 } from 'lucide-react';
import { toast } from '../utils/toast';

export default function Statistics() {
  const [mode, setMode] = useState('classification');
  return (
    <div className="flex min-h-screen bg-gray-50">
      <Navigation />
      <main className="flex-1 min-w-0 p-6 overflow-y-auto animate-fade-in">
        <h1 className="text-2xl font-bold mb-6 text-gray-800">Báo cáo Thống kê</h1>
        <div role="tablist" aria-label="Loại thống kê" className="mb-6 grid grid-cols-2 rounded border border-gray-200 bg-white">
          {['Classification', 'Segmentation'].map((label) => {
            const tab = label.toLowerCase();
            return <button key={tab} type="button" role="tab" id={`statistics-tab-${tab}`}
              aria-selected={mode === tab} aria-controls={`statistics-panel-${tab}`}
              className={`border-b-2 px-3 py-3 text-sm font-semibold ${mode === tab ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-transparent text-gray-600 hover:bg-gray-50'}`}
              onClick={() => setMode(tab)}>{label}</button>;
          })}
        </div>
        <div id="statistics-panel-classification" role="tabpanel" aria-labelledby="statistics-tab-classification" hidden={mode !== 'classification'}>
          {mode === 'classification' && <ClassificationStatistics />}
        </div>
        <div id="statistics-panel-segmentation" role="tabpanel" aria-labelledby="statistics-tab-segmentation" hidden={mode !== 'segmentation'}>
          {mode === 'segmentation' && <SegmentationStatistics />}
        </div>
      </main>
    </div>
  );
}

function ClassificationStatistics() {
  const navigate = useNavigate();
  const [data, setData] = useState({
    totalLabeledImages: 0,
    userStatistics: [],
    projectStatistics: []
  });
  const [isLoading, setIsLoading] = useState(true);
  const [exportingProjectId, setExportingProjectId] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    const fetchStatistics = async () => {
      try {
        const token = localStorage.getItem('token');
        const response = await fetch('/api/statistics/dashboard', {
          signal: controller.signal,
          headers: { 'Authorization': `Bearer ${token}` }
        });
        
        if (response.ok) {
          const result = await response.json();
          if (controller.signal.aborted) return;
          setData({
            totalLabeledImages: result.totalLabeledImages || 0,
            userStatistics: result.userStatistics || [],
            projectStatistics: result.projectStatistics || result.projectStats || []
          });
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error('Lỗi tải thống kê:', error);
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    };

    fetchStatistics();
    return () => controller.abort();
  }, []);

  const handleExportCSV = async (projectId, projectName, format = 'stats') => {
    setExportingProjectId(projectId);
    const isLegacy = format === 'legacy';
    const label = isLegacy ? 'CSV tương thích 1.07' : 'CSV thống kê';
    const path = isLegacy ? `${projectId}?format=legacy` : projectId;
    const filename = isLegacy ? `DuAn_${projectName}_1.07_Export.csv` : `DuAn_${projectName}_Export.csv`;
    const toastId = toast.loading(`Đang xuất ${label} dự án "${projectName}"...`);
    try {
      await downloadCsv(path, filename);
      toast.update(toastId, { type: 'success', message: `Đã tải xuống ${label} của dự án "${projectName}".` });
    } catch (error) {
      console.error('Lỗi tải CSV:', error);
      toast.update(toastId, { type: 'error', message: error.message || 'Không thể tải file lúc này!' });
    } finally {
      setExportingProjectId(null);
    }
  };

  if (isLoading) {
    return <div role="status" aria-label="Đang tải thống kê Classification" className="flex justify-center p-6">
      <Loader2 className="w-10 h-10 animate-spin text-blue-600" />
    </div>;
  }

  const projectStats = data.projectStatistics || data.projectStats || [];

  return (
    <>
        <div className="bg-white border border-gray-200 rounded p-6 mb-6 shadow-sm max-w-sm">
          <p className="text-sm font-medium text-gray-500 mb-2 uppercase tracking-wide">Tổng ảnh đã gán nhãn toàn hệ thống</p>
          <p className="text-4xl font-extrabold text-blue-600">{data.totalLabeledImages}</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          <div className="lg:col-span-1">
            <div className="bg-white border border-gray-200 rounded shadow-sm overflow-hidden">
              <div className="bg-gray-50 px-4 py-3 border-b border-gray-200">
                <h2 className="font-bold text-gray-800">Người gán nhãn năng suất</h2>
              </div>
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Người dùng</th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Đã gán / Được phân</th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Năng suất</th>
                  </tr>
                </thead>
                <tbody>
                  {data.userStatistics.length === 0 ? (
                    <tr><td colSpan="3" className="text-center py-4 text-gray-500">Chưa có dữ liệu</td></tr>
                  ) : (
                    data.userStatistics.map((user, index) => (
                      <tr key={index} className="border-b border-gray-100 hover:bg-gray-50">
                        <td className="px-4 py-3 font-medium text-gray-800">{user.userName}</td>
                        <td 
                          onClick={() => navigate(`/user-labeling-detail/${user.userId}`)}
                          className="px-4 py-3 text-right font-bold text-blue-600 cursor-pointer hover:underline transition-colors"
                          title="Bấm để xem chi tiết"
                        >
                          {user.totalLabeled}/{user.totalAssigned}
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-green-600">
                          {user.productivityPercent}%
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-2 space-y-4">
            <h2 className="font-bold text-xl text-gray-800 mb-2">Tiến độ theo Dự án</h2> 
            {projectStats.length === 0 ? (
              <div className="bg-white border border-gray-200 rounded p-8 text-center text-gray-500">
                Chưa có dự án nào trên hệ thống
              </div>
            ) : (
              projectStats.map((project) => (
                <div key={project._id} className="bg-white border border-gray-200 rounded p-5 shadow-sm">
                  
                  <div className="flex justify-between items-start mb-4">
                    <h3 className="font-bold text-lg text-blue-700">{project.name}</h3>
                  </div>

                  <div className="grid grid-cols-3 gap-4 mb-3">
                    <div className="bg-gray-50 p-3 rounded border border-gray-100">
                      <p className="text-xs text-gray-500 uppercase mb-1">Tổng ảnh</p>
                      <p className="text-xl font-bold">{project.totalImages}</p>
                    </div>
                    <div className="bg-green-50 p-3 rounded border border-green-100">
                      <p className="text-xs text-green-600 uppercase mb-1">Đã gán nhãn</p>
                      <p className="text-xl font-bold text-green-700">{project.labeledImages}</p>
                    </div>
                    <div className="bg-orange-50 p-3 rounded border border-orange-100">
                      <p className="text-xs text-orange-600 uppercase mb-1">Chưa gán</p>
                      <p className="text-xl font-bold text-orange-700">{project.unlabeledImages}</p>
                    </div>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2 mb-5 overflow-hidden">
                    <div 
                      className="bg-green-500 h-2 rounded-full transition-all duration-500" 
                      style={{ width: `${project.totalImages > 0 ? (project.labeledImages / project.totalImages) * 100 : 0}%` }}
                    />
                  </div>
                  <div className="mb-5">
                    <p className="text-sm font-semibold text-gray-700 mb-2">Tỉ lệ phân bổ nhãn đã gán:</p>
                    {project.labelDistribution.length === 0 ? (
                      <p className="text-sm text-gray-400 italic">Dự án này chưa được gán nhãn nào.</p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {project.labelDistribution.map((item, idx) => (
                          <span key={idx} className="inline-flex items-center gap-1 px-3 py-1 bg-gray-100 border border-gray-200 rounded-full text-sm">
                            <span className="font-medium text-gray-800">{item.label}</span>
                            <span className="text-gray-500">|</span>
                            <span className="font-bold text-blue-600">{item.percentage}%</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="pt-4 border-t border-gray-100 flex justify-end">
                    <ProjectCsvExportMenu
                      projectName={project.name}
                      exporting={exportingProjectId === project._id}
                      onExport={(format) => handleExportCSV(project._id, project.name, format)}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
          
        </div>
    </>
  );
}

function ProjectCsvExportMenu({ projectName, exporting, onExport }) {
  const [open, setOpen] = useState(false);
  const container = useRef(null);
  const trigger = useRef(null);
  const panelId = useId();
  const expanded = open && !exporting;

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (event) => {
      if (!container.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [expanded]);

  const choose = (format) => {
    setOpen(false);
    trigger.current?.focus();
    onExport(format);
  };

  return (
    <div
      ref={container}
      className="relative"
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return;
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        disabled={exporting}
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-2 px-4 py-2 bg-gray-800 hover:bg-gray-900 text-white rounded text-sm font-medium transition-colors disabled:opacity-60"
      >
        {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
        {exporting ? 'Đang xuất CSV...' : 'Xuất dữ liệu CSV'}
        <ChevronDown className="w-4 h-4" />
      </button>
      <div
        id={panelId}
        hidden={!expanded}
        role="group"
        aria-label={`Định dạng xuất CSV dự án ${projectName}`}
        className="absolute right-0 bottom-full z-30 mb-1 w-72 rounded border border-gray-200 bg-white p-1 shadow-lg"
      >
        <button
          type="button"
          className="block w-full rounded px-3 py-2 text-left text-sm text-gray-800 hover:bg-blue-50 focus-visible:bg-blue-50"
          onClick={() => choose('stats')}
        >
          <span className="block font-medium">CSV thống kê (mặc định)</span>
          <span className="block text-xs text-gray-500">Kèm image_id, số người gán và % đồng thuận</span>
        </button>
        <button
          type="button"
          className="block w-full rounded px-3 py-2 text-left text-sm text-gray-800 hover:bg-blue-50 focus-visible:bg-blue-50"
          onClick={() => choose('legacy')}
        >
          <span className="block font-medium">CSV tương thích 1.07</span>
          <span className="block text-xs text-gray-500">Cấu trúc cột: image, label, &lt;username&gt;...</span>
        </button>
      </div>
    </div>
  );
}

const reviewCounts = [
  ['unlabeled', 'Chưa gán', 'bg-gray-50 text-gray-700'],
  ['pending', 'Chờ duyệt', 'bg-blue-50 text-blue-700'],
  ['approved', 'Đã duyệt', 'bg-green-50 text-green-700'],
  ['changes_requested', 'Yêu cầu sửa', 'bg-amber-50 text-amber-800']
];

function SegmentationStatistics() {
  const [projects, setProjects] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/statistics/segmentation', {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` }
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Không thể tải thống kê Segmentation.');
      if (!controller.signal.aborted) setProjects(data.projectStatistics);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [attempt]);

  if (error) return <div role="alert" className="flex flex-wrap items-center gap-3 rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
    {error}
    <button type="button" className="underline" onClick={() => { setError(''); setAttempt((value) => value + 1); }}>Thử lại</button>
  </div>;
  if (!projects) return <div role="status" aria-label="Đang tải thống kê Segmentation" className="flex justify-center p-6">
    <Loader2 className="w-10 h-10 animate-spin text-blue-600" />
  </div>;
  if (!projects.length) return <p className="rounded border border-gray-200 bg-white p-8 text-center text-gray-500">Chưa có bộ dữ liệu nào.</p>;

  return <div className="space-y-4">
    <h2 className="text-xl font-bold text-gray-800">Tiến độ Segmentation theo bộ dữ liệu</h2>
    {projects.map((project) => <article key={project._id} aria-label={project.name} className="rounded border border-gray-200 bg-white p-5 shadow-sm">
      <h3 className="mb-4 text-lg font-bold text-blue-700">{project.name}</h3>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        <div className="rounded bg-gray-100 p-3 text-gray-800">
          <dt className="text-xs">Tổng ảnh</dt>
          <dd className="text-xl font-bold">{project.totalImages}</dd>
        </div>
        {reviewCounts.map(([status, label, color]) => <div key={status} className={`rounded p-3 ${color}`}>
          <dt className="text-xs">{label}</dt>
          <dd className="text-xl font-bold">{project.counts[status]}</dd>
        </div>)}
      </dl>
    </article>)}
  </div>;
}
