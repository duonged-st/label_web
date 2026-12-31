import { useState } from 'react';
import { Loader2, Save, Tags } from 'lucide-react';
import {
  PROJECT_TASK_TYPES,
  TASK_TYPE_META,
  getProjectTaskTypes,
  toggleTaskTypeSelection
} from '../../../utils/projectTaskTypes';

export default function ProjectTaskTypesPanel({
  selectedProject,
  isSaving,
  onSaveTaskTypes
}) {
  const savedTypes = selectedProject ? getProjectTaskTypes(selectedProject) : ['classification'];
  const [draft, setDraft] = useState(savedTypes);

  const savedKey = savedTypes.join(',');
  const draftKey = draft.join(',');
  const dirty = draftKey !== savedKey && draft.length > 0;

  const handleToggle = (type) => {
    setDraft((prev) => toggleTaskTypeSelection(prev, type));
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (!selectedProject || draft.length === 0 || !dirty || isSaving) return;
    onSaveTaskTypes(selectedProject._id, draft);
  };

  return (
    <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded p-4">
      <h2 className="font-bold flex items-center gap-2 text-gray-900 dark:text-gray-100 mb-2">
        <Tags className="w-5 h-5 text-blue-600 dark:text-blue-400" />
        Loại bài toán dự án
      </h2>
      {!selectedProject ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Chọn một dự án ở bên trái để cấu hình thẻ Classification / Segmentation.
        </p>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {PROJECT_TASK_TYPES.map((type) => {
              const checked = draft.includes(type);
              const meta = TASK_TYPE_META[type];
              return (
                <label
                  key={type}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded border text-sm font-medium cursor-pointer select-none transition-colors ${
                    checked
                      ? meta.badgeClass
                      : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={isSaving || (checked && draft.length === 1)}
                    onChange={() => handleToggle(type)}
                    className="rounded"
                  />
                  {meta.label}
                </label>
              );
            })}
            <button
              type="submit"
              disabled={!dirty || isSaving}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-600 text-white text-sm font-medium rounded hover:bg-blue-700 disabled:opacity-40 ml-auto"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Lưu loại dự án
            </button>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
            Tắt một loại chỉ ẩn luồng làm việc trên giao diện, không xóa dữ liệu đã gán, không chia lại ảnh và không thu hồi quyền.
          </p>
        </form>
      )}
    </div>
  );
}
