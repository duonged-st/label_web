import { Check, Download, Edit2, Loader2, Power, Trash2, X } from 'lucide-react';
import { toast } from '../../../utils/toast';
import { parseLabelMapFileText } from '../utils/modelValidation';

export default function ModelCard({
  model,
  usedBy,
  isLoaded,
  isModelLoading,
  isEditing,
  isDeleting,
  isSavingModelEdit,
  editModelForm,
  onChangeEditForm,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDelete,
  onLoad,
  onUnload
}) {
  const handleLabelJsonFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const mapObj = parseLabelMapFileText(event.target.result);
          onChangeEditForm((prev) => ({
            ...prev,
            labelMapStr: JSON.stringify(mapObj, null, 2)
          }));
        } catch (err) {
          toast.error('File JSON không hợp lệ: ' + err.message);
        }
      };
      reader.readAsText(file);
    }
    e.target.value = '';
  };

  return (
    <div
      className={`border rounded-lg p-3 transition-colors ${
        isLoaded ? 'border-emerald-300 bg-emerald-50' : 'border-gray-200 bg-gray-50'
      }`}
    >
      {isEditing ? (
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1">Tên model *</label>
            <input
              type="text"
              value={editModelForm.name}
              onChange={(e) => onChangeEditForm({ ...editModelForm, name: e.target.value })}
              className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:outline-none focus:border-blue-500"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1">dbVersion *</label>
            <input
              type="text"
              value={editModelForm.dbVersion}
              onChange={(e) => onChangeEditForm({ ...editModelForm, dbVersion: e.target.value })}
              className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:outline-none focus:border-blue-500"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1">Mô tả</label>
            <textarea
              value={editModelForm.description}
              onChange={(e) => onChangeEditForm({ ...editModelForm, description: e.target.value })}
              className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:outline-none focus:border-blue-500"
              rows={2}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1 flex items-center justify-between">
              <span>Cấu hình nhãn (JSON Object)</span>
              <span className="text-[10px] text-gray-500 font-normal">Ví dụ: {'{'}"0": "vui"{'}'}</span>
            </label>
            <textarea
              value={editModelForm.labelMapStr}
              onChange={(e) => onChangeEditForm({ ...editModelForm, labelMapStr: e.target.value })}
              className="w-full px-2 py-1 text-xs font-mono border border-gray-300 rounded focus:outline-none focus:border-blue-500"
              rows={4}
              placeholder='VD: {"0": "angry", "1": "happy"}'
            />
            <div className="mt-1 flex items-center gap-1">
              <span className="text-[10px] text-gray-500">Hoặc chọn file:</span>
              <input
                type="file"
                accept=".json"
                onChange={handleLabelJsonFileChange}
                className="text-[10px] text-gray-500 file:mr-2 file:px-2 file:py-0.5 file:rounded file:border-0 file:bg-gray-100 file:text-gray-700 hover:file:bg-gray-200"
              />
            </div>
          </div>
          <div className="flex gap-2 justify-end">
            <button
              onClick={() => onSaveEdit(model._id)}
              disabled={isSavingModelEdit}
              className="flex items-center gap-1 px-3 py-1 bg-emerald-600 text-white text-xs rounded hover:bg-emerald-700 disabled:opacity-50"
            >
              {isSavingModelEdit ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
              Lưu
            </button>
            <button
              onClick={onCancelEdit}
              disabled={isSavingModelEdit}
              className="flex items-center gap-1 px-3 py-1 bg-gray-500 text-white text-xs rounded hover:bg-gray-600 disabled:opacity-50"
            >
              <X className="w-3 h-3" />
              Hủy
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-start justify-between gap-2 mb-2">
            <div className="flex-1">
              <div className="font-semibold text-gray-800 flex items-center gap-2">
                {model.name}
                {isLoaded && (
                  <span className="inline-flex items-center gap-1 text-xs bg-emerald-200 text-emerald-800 px-2 py-0.5 rounded">
                    ✓ Loaded
                  </span>
                )}
              </div>
              <div className="text-xs text-gray-500 mt-1">dbVersion: {model.dbVersion}</div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => onStartEdit(model)}
                className="p-1 text-blue-600 hover:bg-blue-100 rounded transition-colors"
                title="Sửa thông tin model"
              >
                <Edit2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onDelete(model._id, model.name)}
                disabled={isDeleting}
                className="p-1 text-red-600 hover:bg-red-100 rounded transition-colors disabled:opacity-50"
                title="Xóa model"
              >
                {isDeleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
          {model.description && (
            <p className="text-sm text-gray-600 mt-2 line-clamp-2">{model.description}</p>
          )}
          {model.labelMap && Object.keys(model.labelMap).length > 0 && (
            <div className="mt-2 text-xs text-gray-700 bg-gray-100 p-2 rounded max-h-24 overflow-y-auto">
              <span className="font-semibold block mb-1">Cấu hình nhãn (label.json):</span>
              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono">
                {Object.entries(model.labelMap)
                  .sort((a, b) => Number(a[0]) - Number(b[0]))
                  .map(([key, val]) => (
                    <span key={key} className="truncate" title={`${key}: ${val}`}>
                      {key}: {val}
                    </span>
                  ))}
              </div>
            </div>
          )}
          <div className="text-xs text-gray-600 mt-2">
            Đang dùng bởi: <span className="font-medium">{usedBy.length}</span> dự án
          </div>
          <div className="flex gap-2 mt-3 flex-wrap">
            {!isLoaded ? (
              <button
                onClick={() => onLoad(model._id, model.minioPath)}
                disabled={isModelLoading}
                className="flex-1 flex items-center justify-center gap-1 text-xs px-2 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50 transition-colors"
              >
                {isModelLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                {isModelLoading ? 'Loading...' : 'Load'}
              </button>
            ) : (
              <button
                onClick={() => onUnload(model._id, model.minioPath)}
                disabled={isModelLoading}
                className="flex-1 flex items-center justify-center gap-1 text-xs px-2 py-1.5 bg-amber-600 text-white rounded hover:bg-amber-700 disabled:opacity-50 transition-colors"
              >
                {isModelLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Power className="w-3 h-3" />}
                {isModelLoading ? 'Unloading...' : 'Unload'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
