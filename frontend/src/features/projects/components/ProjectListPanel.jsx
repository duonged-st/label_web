import { Link } from 'react-router-dom';
import { Check, Edit2, Loader2, SplitSquareHorizontal, Trash2, X } from 'lucide-react';
import ProjectTaskBadges from '../../../components/ProjectTaskBadges';
import { hasTaskType, matchesTaskTypeFilter } from '../../../utils/projectTaskTypes';
import { normalizeRatiosFromProject } from '../utils/projectSplit';

function renderProjectPartSummary(project) {
  if (!project || project.imageCount === 0) {
    return <span className="text-xs text-gray-400">Chưa có ảnh</span>;
  }

  if (project.imagesPerPart && project.imagesPerPart > 0) {
    const partCount = Object.keys(project.partCounts || {}).length;
    return (
      <span className="text-xs text-gray-500">
        {partCount} phần • {project.imagesPerPart} ảnh/phần
      </span>
    );
  }

  if (project.evenPartCount && Number(project.evenPartCount) > 0) {
    const partCount = Object.keys(project.partCounts || {}).length || Number(project.evenPartCount);
    return (
      <span className="text-xs text-gray-500">
        {partCount} phần • chia đều
      </span>
    );
  }

  const ratios = normalizeRatiosFromProject(project);

  return (
    <span className="text-xs text-gray-500">
      {ratios.length} phần • {ratios.map((ratio) => `${ratio}%`).join(' / ')}
    </span>
  );
}

const FILTER_OPTIONS = [
  ['all', 'Tất cả'],
  ['classification', 'Classification'],
  ['segmentation', 'Segmentation']
];

export default function ProjectListPanel({
  datasets,
  taskTypeFilter = 'all',
  onChangeTaskTypeFilter,
  selectedProjectId,
  editingId,
  editName,
  savingEditId,
  deletingProjectId,
  onSelectProject,
  onStartEditing,
  onCancelEditing,
  onChangeEditName,
  onSaveEdit,
  onDeleteDataset
}) {
  const filteredDatasets = datasets.filter((dataset) => matchesTaskTypeFilter(dataset, taskTypeFilter));

  return (
    <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h2 className="font-bold text-gray-900 dark:text-gray-100">Danh sách dự án</h2>
        {onChangeTaskTypeFilter && (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Lọc dự án theo loại bài toán">
            {FILTER_OPTIONS.map(([key, label]) => {
              const count = datasets.filter((d) => matchesTaskTypeFilter(d, key)).length;
              const active = taskTypeFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeTaskTypeFilter(key)}
                  className={`px-2 py-1 rounded text-xs font-medium border transition-colors ${
                    active
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700'
                  }`}
                >
                  {label} ({count})
                </button>
              );
            })}
          </div>
        )}
      </div>
      {filteredDatasets.length === 0 ? (
        <p className="text-gray-500 text-center py-8">
          {datasets.length === 0 ? 'Chưa có dự án nào. Thêm dự án mới ở trên.' : 'Không có dự án phù hợp bộ lọc.'}
        </p>
      ) : (
        <div className="space-y-3">
          {filteredDatasets.map((dataset) => (
            <div
              key={dataset._id}
              onClick={() => onSelectProject(dataset)}
              className={`flex justify-between items-center p-4 border rounded cursor-pointer transition-colors ${
                selectedProjectId === dataset._id
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40'
                  : 'border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800/60'
              }`}
            >
              {editingId === dataset._id ? (
                <div className="flex-1 flex items-center gap-2 mr-4" onClick={(event) => event.stopPropagation()}>
                  <input
                    type="text"
                    value={editName}
                    onChange={(event) => onChangeEditName(event.target.value)}
                    onKeyDown={(event) => event.key === 'Enter' && onSaveEdit(dataset._id)}
                    className="flex-1 px-2 py-1 border border-blue-500 rounded focus:outline-none bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                    autoFocus
                  />
                  <button
                    onClick={() => onSaveEdit(dataset._id)}
                    disabled={savingEditId === dataset._id}
                    className="p-1 text-green-600 hover:bg-green-100 rounded disabled:opacity-50"
                    title="Lưu"
                  >
                    {savingEditId === dataset._id ? <Loader2 className="w-5 h-5 animate-spin" /> : <Check className="w-5 h-5" />}
                  </button>
                  <button onClick={onCancelEditing} className="p-1 text-gray-500 hover:bg-gray-200 rounded" title="Hủy">
                    <X className="w-5 h-5" />
                  </button>
                </div>
              ) : (
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <div className="font-bold text-gray-800 dark:text-gray-100">{dataset.name}</div>
                    <ProjectTaskBadges project={dataset} />
                    {dataset.splitPending && (
                      <span className="px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-700 border border-red-200">
                        Chờ chia lại
                      </span>
                    )}
                  </div>
                  <Link
                    className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                    to={`/projects/${dataset._id}`}
                    onClick={(event) => event.stopPropagation()}
                  >
                    Mở không gian dự án →
                  </Link>
                  <div className="text-sm text-gray-500 dark:text-gray-400">
                    {dataset.imageCount} ảnh • {dataset.labels ? dataset.labels.length : 0} nhãn
                  </div>
                  <div className="mt-1 text-xs text-gray-500 dark:text-gray-400 flex flex-wrap items-center gap-2">
                    <SplitSquareHorizontal className="w-3.5 h-3.5" />
                    {renderProjectPartSummary(dataset)}
                    {hasTaskType(dataset, 'segmentation') && (
                      <span className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-700">
                        Duyệt Seg: ≥ {dataset.minSegmentationRaters ?? 1} người
                      </span>
                    )}
                  </div>
                </div>
              )}

              {editingId !== dataset._id && (
                <div className="flex gap-1" onClick={(event) => event.stopPropagation()}>
                  <button
                    onClick={() => {
                      onStartEditing(dataset);
                      onSelectProject(dataset);
                    }}
                    className="p-2 text-blue-500 hover:bg-blue-50 hover:text-blue-700 rounded transition-colors"
                    title="Sửa tên"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => onDeleteDataset(dataset._id)}
                    disabled={deletingProjectId === dataset._id}
                    className="p-2 text-red-500 hover:bg-red-50 hover:text-red-700 rounded transition-colors disabled:opacity-50"
                    title="Xóa dự án"
                  >
                    {deletingProjectId === dataset._id ? <Loader2 className="w-5 h-5 animate-spin" /> : <Trash2 className="w-5 h-5" />}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
