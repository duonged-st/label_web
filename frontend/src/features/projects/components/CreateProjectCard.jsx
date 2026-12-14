import { Loader2, Plus } from 'lucide-react';

export default function CreateProjectCard({
  newDatasetName,
  onChangeName,
  onAddDataset,
  isLoading
}) {
  return (
    <div className="bg-white border border-gray-200 rounded p-4 mb-6">
      <h2 className="font-bold mb-3">Thêm dự án mới</h2>
      <div className="flex gap-2">
        <input
          type="text"
          value={newDatasetName}
          onChange={(e) => onChangeName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onAddDataset()}
          placeholder="Nhập tên dự án mới..."
          className="flex-1 px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
          disabled={isLoading}
        />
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
