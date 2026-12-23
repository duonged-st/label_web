import { useState } from 'react';
import { Loader2, Save, Users } from 'lucide-react';

export default function ProjectSegmentationConfigPanel({
  selectedProject,
  isSaving,
  onSaveMinRaters
}) {
  const savedValue = selectedProject?.minSegmentationRaters ?? 1;
  const [draft, setDraft] = useState(String(savedValue));

  const parsed = Number(draft);
  const isValid = /^\s*\d+\s*$/.test(draft) && Number.isInteger(parsed) && parsed >= 1 && parsed <= 50;
  const dirty = isValid && parsed !== savedValue;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!selectedProject || !isValid || isSaving) return;
    onSaveMinRaters(selectedProject._id, parsed);
  };

  return (
    <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded p-4">
      <h2 className="font-bold flex items-center gap-2 text-gray-900 dark:text-gray-100 mb-2">
        <Users className="w-5 h-5 text-blue-600 dark:text-blue-400" />
        Cấu hình duyệt Segmentation
      </h2>
      {!selectedProject ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">Chọn một dự án ở bên trái để cấu hình ngưỡng người gán tối thiểu.</p>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm text-gray-700 dark:text-gray-200">
              Số người gán Segmentation tối thiểu
              <input
                type="number"
                min={1}
                max={50}
                step={1}
                value={draft}
                disabled={isSaving}
                onChange={(e) => setDraft(e.target.value)}
                aria-label="Số người gán Segmentation tối thiểu"
                className="mt-1 block w-28 px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:border-blue-500"
              />
            </label>
            <button
              type="submit"
              disabled={!isValid || !dirty || isSaving}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 text-white text-sm font-medium rounded hover:bg-blue-700 disabled:opacity-40"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Lưu ngưỡng duyệt
            </button>
          </div>
          {!isValid && (
            <p className="text-xs text-red-600 dark:text-red-400">
              Vui lòng nhập số nguyên từ 1 đến 50.
            </p>
          )}
          <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
            Hiện tại: <strong className="text-gray-800 dark:text-gray-200">≥ {savedValue} người gán hợp lệ</strong>. Chỉ tính các bản gán hoàn tất hợp lệ của những người dùng khác nhau (bao gồm ảnh âm tính đã xác nhận, không tính bản nháp). Thay đổi giá trị này không chia lại ảnh, không thu hồi quyền và không làm mất hiệu lực các Final Mask đã duyệt.
          </p>
        </form>
      )}
    </div>
  );
}
