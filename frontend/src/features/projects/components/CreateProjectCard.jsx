import { Loader2, Plus } from 'lucide-react';
import {
  PROJECT_TASK_TYPES,
  TASK_TYPE_META,
  toggleTaskTypeSelection
} from '../../../utils/projectTaskTypes';

export default function CreateProjectCard({
  newDatasetName,
  onChangeName,
  newTaskTypes = ['classification'],
  onChangeTaskTypes,
  newMinSegmentationRaters = '1',
  onChangeMinSegmentationRaters,
  onAddDataset,
  isLoading
}) {
  const hasSeg = newTaskTypes.includes('segmentation');

  return (
    <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded p-4 mb-6">
      <h2 className="font-bold mb-3 text-gray-900 dark:text-gray-100">Thêm dự án mới</h2>
      <div className="flex flex-wrap gap-2 items-center">
        <input
          type="text"
          value={newDatasetName}
          onChange={(e) => onChangeName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onAddDataset()}
          placeholder="Nhập tên dự án mới..."
          className="flex-1 min-w-52 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:border-blue-500"
          disabled={isLoading}
        />
        {onChangeTaskTypes && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Loại bài toán cho dự án mới">
            {PROJECT_TASK_TYPES.map((type) => {
              const checked = newTaskTypes.includes(type);
              const meta = TASK_TYPE_META[type];
              return (
                <label
                  key={type}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded border text-xs font-medium cursor-pointer select-none transition-colors ${
                    checked
                      ? meta.badgeClass
                      : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={isLoading || (checked && newTaskTypes.length === 1)}
                    onChange={() => onChangeTaskTypes(toggleTaskTypeSelection(newTaskTypes, type))}
                  />
                  {meta.label}
                </label>
              );
            })}
          </div>
        )}
        {hasSeg && onChangeMinSegmentationRaters && (
          <label className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 whitespace-nowrap" title="Số người gán Segmentation tối thiểu để duyệt">
            <span>Tối thiểu (Seg):</span>
            <input
              type="number"
              min={1}
              max={50}
              step={1}
              value={newMinSegmentationRaters}
              onChange={(e) => onChangeMinSegmentationRaters(e.target.value)}
              disabled={isLoading}
              className="w-16 px-2 py-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:border-blue-500"
            />
          </label>
        )}
        <button
          onClick={onAddDataset}
          disabled={isLoading}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:bg-blue-300"
        >
          {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
          {isLoading ? 'Đang thêm...' : 'Thêm'}
        </button>
      </div>
    </div>
  );
}
