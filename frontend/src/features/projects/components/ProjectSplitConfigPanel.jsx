import { Loader2, Plus, SplitSquareHorizontal, X } from 'lucide-react';
import { SPLIT_OPTIONS } from '../utils/projectSplit';

export default function ProjectSplitConfigPanel({
  selectedProject,
  splitMode,
  onChangeSplitMode,
  imagesPerPart,
  onChangeImagesPerPart,
  splitRatiosDraft,
  ratiosAreValid,
  previewParts,
  splitHasEmptyParts,
  isLoading,
  isSavingSplit,
  isSavingAccess,
  onChangeRatio,
  onRemoveRatioPart,
  onAddRatioPart,
  onEvenSplit,
  onSaveSplit
}) {
  return (
    <div className="bg-white border border-gray-200 rounded p-4">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <SplitSquareHorizontal className="w-5 h-5 text-blue-600" />
          <h2 className="font-bold">Cấu hình tỉ lệ theo phần</h2>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => onChangeSplitMode('percentage')}
            className={`px-3 py-1 text-sm rounded transition-colors ${
              splitMode === 'percentage'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
            }`}
          >
            Theo %
          </button>
          <button
            onClick={() => onChangeSplitMode('imageCount')}
            className={`px-3 py-1 text-sm rounded transition-colors ${
              splitMode === 'imageCount'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
            }`}
          >
            Theo số ảnh
          </button>
        </div>
      </div>

      {!selectedProject ? (
        <p className="text-sm text-gray-500 italic">Chọn một dự án ở bên trái để cấu hình chia phần.</p>
      ) : (
        <div className="space-y-4">
          {splitMode === 'imageCount' && (
            <div className="bg-blue-50 border border-blue-200 rounded p-3">
              <label className="block text-sm font-medium text-blue-900 mb-2">Số ảnh trên mỗi phần</label>
              <input
                type="number"
                value={imagesPerPart}
                onChange={onChangeImagesPerPart}
                min="1"
                className="w-full px-3 py-2 border border-blue-300 rounded focus:outline-none focus:border-blue-500"
                placeholder="Nhập số ảnh mỗi phần (vd: 100)"
              />
              <p className="text-xs text-blue-700 mt-2">
                Sẽ tạo {previewParts.length} phần với khoảng {imagesPerPart} ảnh/phần
              </p>
            </div>
          )}

          <div className={`grid grid-cols-1 ${splitMode === 'percentage' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-3 text-sm`}>
            <div className="bg-gray-50 border border-gray-200 rounded p-3">
              <div className="text-gray-500 text-xs uppercase mb-1">Tổng ảnh</div>
              <div className="font-bold text-lg">{selectedProject.imageCount || 0}</div>
            </div>
            <div className="bg-gray-50 border border-gray-200 rounded p-3">
              <div className="text-gray-500 text-xs uppercase mb-1">Số phần</div>
              <div className="font-bold text-lg">{previewParts.length}</div>
            </div>
            {splitMode === 'percentage' && (
              <div className={`border rounded p-3 ${ratiosAreValid ? 'bg-green-50 border-green-200' : 'bg-orange-50 border-orange-200'}`}>
                <div className="text-gray-500 text-xs uppercase mb-1">Tổng tỉ lệ</div>
                <div className={`font-bold text-lg ${ratiosAreValid ? 'text-green-700' : 'text-orange-700'}`}>
                  {splitRatiosDraft.reduce((sum, ratio) => sum + Number(ratio || 0), 0)}%
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2">
            {splitMode === 'percentage' && splitRatiosDraft.map((ratio, index) => (
              <div key={`ratio-${index}`} className="flex items-center gap-2">
                <span className="text-sm text-gray-700 w-20">Phần {index + 1}</span>
                <select
                  value={ratio}
                  onChange={(event) => onChangeRatio(index, event.target.value)}
                  className="flex-1 px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
                >
                  {SPLIT_OPTIONS.map((option) => (
                    <option key={option} value={option}>{option}%</option>
                  ))}
                </select>
                <button
                  onClick={() => onRemoveRatioPart(index)}
                  className="p-2 text-red-500 hover:bg-red-50 rounded"
                  title="Xóa phần"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          {splitMode === 'percentage' && (
            <div className="flex justify-between items-center">
              <div className="flex gap-2">
                <button
                  onClick={onAddRatioPart}
                  className="inline-flex items-center gap-2 px-3 py-2 border border-blue-300 text-blue-700 rounded hover:bg-blue-50"
                >
                  {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  Thêm phần
                </button>
                <button
                  onClick={onEvenSplit}
                  className="inline-flex items-center gap-2 px-3 py-2 border border-gray-300 text-gray-700 rounded hover:bg-gray-50"
                  title="Chia đều các phần hiện tại"
                >
                  Chia đều
                </button>
              </div>
              {!ratiosAreValid && (
                <span className="text-xs text-orange-700">Tổng tỉ lệ phải bằng 100% (mỗi phần bước 10%).</span>
              )}
            </div>
          )}

          <div className="bg-gray-50 border border-gray-200 rounded p-3">
            <div className="text-sm font-medium mb-2 text-gray-700">Xem trước cách chia ảnh</div>
            {!selectedProject.imageCount || !ratiosAreValid ? (
              <p className="text-sm text-gray-500 italic">
                {selectedProject.imageCount > 0 ? 'Cấu hình chia phần chưa hợp lệ.' : 'Dự án này chưa có ảnh để chia phần.'}
              </p>
            ) : splitHasEmptyParts ? (
              <p className="text-sm text-red-600 italic">Không đủ ảnh để chia theo cấu hình phần hiện tại — một số phần sẽ rỗng.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {previewParts.map((part) => (
                  <span key={part.partId} className="px-3 py-1 rounded-full bg-white border border-gray-200 text-sm text-gray-700">
                    {part.label} {splitMode === 'imageCount' ? `(${part.count} ảnh)` : `(${part.ratio}%)`}: {part.start}-{part.end}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button
              onClick={onSaveSplit}
              disabled={isSavingSplit || isSavingAccess || !ratiosAreValid || splitHasEmptyParts || !previewParts.length}
              className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
            >
              {isSavingSplit ? 'Đang lưu...' : 'Lưu cấu hình chia'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
