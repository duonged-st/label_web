import { AlertTriangle, Info, Loader2, Plus, SplitSquareHorizontal, X } from 'lucide-react';
import { SPLIT_OPTIONS } from '../utils/projectSplit';

function formatEvenRange(previewParts) {
  if (!previewParts.length) return '';
  const counts = previewParts.map((part) => Number(part.count || 0));
  const min = Math.min(...counts);
  const max = Math.max(...counts);
  return min === max ? `${min} ảnh/phần` : `${min}–${max} ảnh/phần`;
}

export default function ProjectSplitConfigPanel({
  selectedProject,
  splitMode,
  onChangeSplitMode,
  imagesPerPart,
  onChangeImagesPerPart,
  evenPartCount,
  onChangeEvenPartCount,
  splitRatiosDraft,
  ratiosAreValid,
  previewParts,
  savedParts = [],
  splitHasEmptyParts,
  isSplitConfigChanged = false,
  savedDiffersFromPreview = false,
  isLoading,
  isSavingSplit,
  isSavingAccess,
  onChangeRatio,
  onRemoveRatioPart,
  onAddRatioPart,
  onEvenSplit,
  onSaveSplit
}) {
  const showMismatchNotice = Boolean(selectedProject?.imageCount && ratiosAreValid && !splitHasEmptyParts && (
    isSplitConfigChanged || savedDiffersFromPreview
  ));

  return (
    <div className="bg-white border border-gray-200 rounded p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2">
          <SplitSquareHorizontal className="w-5 h-5 text-blue-600" />
          <h2 className="font-bold">Cấu hình chia phần ảnh</h2>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Chế độ chia ảnh">
          <button
            type="button"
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
            type="button"
            onClick={() => onChangeSplitMode('imageCount')}
            className={`px-3 py-1 text-sm rounded transition-colors ${
              splitMode === 'imageCount'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
            }`}
          >
            Theo số ảnh
          </button>
          <button
            type="button"
            onClick={() => onChangeSplitMode('evenParts')}
            className={`px-3 py-1 text-sm rounded transition-colors ${
              splitMode === 'evenParts'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
            }`}
          >
            Chia đều theo số phần
          </button>
        </div>
      </div>

      {!selectedProject ? (
        <p className="text-sm text-gray-500 italic">Chọn một dự án ở bên trái để cấu hình chia phần.</p>
      ) : (
        <div className="space-y-4">
          {selectedProject.splitPending && (
            <div role="alert" className="flex items-start gap-2 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <div>
                <div className="font-semibold">Dự án đang chờ khôi phục chia phần</div>
                <p className="text-xs mt-0.5">
                  Lần chia trước bị gián đoạn. User/Reviewer đang tạm bị chặn truy cập, gán nhãn, duyệt và xuất dữ liệu của dự án này cho đến khi bạn lưu lại cấu hình chia phần.
                </p>
              </div>
            </div>
          )}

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
                Sẽ tạo {previewParts.length} phần với tối đa {imagesPerPart} ảnh/phần
              </p>
            </div>
          )}

          {splitMode === 'evenParts' && (
            <div className="bg-blue-50 border border-blue-200 rounded p-3">
              <label htmlFor="even-part-count-input" className="block text-sm font-medium text-blue-900 mb-2">
                Số phần muốn chia đều (1–100)
              </label>
              <input
                id="even-part-count-input"
                type="number"
                value={evenPartCount}
                onChange={onChangeEvenPartCount}
                min="1"
                max="100"
                step="1"
                className="w-full px-3 py-2 border border-blue-300 rounded focus:outline-none focus:border-blue-500"
                placeholder="Ví dụ: 7"
              />
              <p className="text-xs text-blue-700 mt-2">
                {!ratiosAreValid
                  ? 'Nhập số nguyên từ 1 đến 100.'
                  : splitHasEmptyParts
                    ? 'Số phần vượt quá tổng số ảnh hiện có.'
                    : previewParts.length > 0
                      ? `Dự kiến chia đều ${previewParts.length} phần (${formatEvenRange(previewParts)}, chênh lệch tối đa 1 ảnh).`
                      : 'Chưa có ảnh để tính phân bố.'}
              </p>
            </div>
          )}

          <div className={`grid grid-cols-1 ${splitMode === 'percentage' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-3 text-sm`}>
            <div className="bg-gray-50 border border-gray-200 rounded p-3">
              <div className="text-gray-500 text-xs uppercase mb-1">Tổng ảnh</div>
              <div className="font-bold text-lg">{selectedProject.imageCount || 0}</div>
            </div>
            <div className="bg-gray-50 border border-gray-200 rounded p-3">
              <div className="text-gray-500 text-xs uppercase mb-1">Số phần dự kiến</div>
              <div className="font-bold text-lg">{splitHasEmptyParts ? 0 : previewParts.length}</div>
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
                  type="button"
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
                  type="button"
                  onClick={onAddRatioPart}
                  className="inline-flex items-center gap-2 px-3 py-2 border border-blue-300 text-blue-700 rounded hover:bg-blue-50"
                >
                  {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  Thêm phần
                </button>
                <button
                  type="button"
                  onClick={onEvenSplit}
                  className="inline-flex items-center gap-2 px-3 py-2 border border-gray-300 text-gray-700 rounded hover:bg-gray-50"
                  title="Chia đều các phần hiện tại theo bội số 10%"
                >
                  Chia đều %
                </button>
              </div>
              {!ratiosAreValid && (
                <span className="text-xs text-orange-700">Tổng tỉ lệ phải bằng 100% (mỗi phần bước 10%).</span>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3">
            <section aria-label="Phân bố hiện tại (đã lưu)" className="bg-emerald-50/70 border border-emerald-200 rounded p-3">
              <div className="text-sm font-medium mb-1 text-emerald-900">Phân bố hiện tại (đã lưu)</div>
              <p className="text-xs text-emerald-800 mb-2">
                Đây là số ảnh thực tế đang gán cho từng phần. Ảnh cũ giữ nguyên phần khi upload thêm ảnh mới.
              </p>
              {!savedParts.length ? (
                <p className="text-sm text-gray-500 italic">Dự án này chưa có dữ liệu phân phần đã lưu.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {savedParts.map((part) => (
                    <span
                      key={part.partId}
                      className="px-3 py-1 rounded-full bg-white border border-emerald-200 text-sm text-emerald-900"
                    >
                      {part.label}: {part.count} ảnh
                    </span>
                  ))}
                </div>
              )}
            </section>

            <section aria-label="Dự kiến sau khi chia lại" className="bg-gray-50 border border-gray-200 rounded p-3">
              <div className="text-sm font-medium mb-2 text-gray-700">Dự kiến sau khi chia lại</div>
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
                      {part.label} ({part.count} ảnh{splitMode === 'percentage' ? `, ${part.ratio}%` : ''}): {part.start}-{part.end}
                    </span>
                  ))}
                </div>
              )}
              {showMismatchNotice && (
                isSplitConfigChanged ? (
                  <div className="mt-2 flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      Bản dự kiến khác cấu hình đã lưu. Nếu bấm &quot;Lưu cấu hình chia&quot;, hệ thống sẽ chia lại ảnh và thu hồi quyền phần cũ của User/Reviewer để Admin cấp lại.
                    </span>
                  </div>
                ) : (
                  <div className="mt-2 flex items-start gap-2 rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900">
                    <Info className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      Phân bố thực tế đang lệch với bản dự kiến (do ảnh cũ được giữ nguyên phần khi upload thêm). Giữ nguyên cấu hình sẽ không chia lại ảnh và không thu hồi quyền hiện tại.
                    </span>
                  </div>
                )
              )}
            </section>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onSaveSplit}
              disabled={isSavingSplit || isSavingAccess || !ratiosAreValid || splitHasEmptyParts || !previewParts.length}
              className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
            >
              {isSavingSplit ? 'Đang lưu...' : selectedProject.splitPending ? 'Lưu lại để khôi phục chia phần' : 'Lưu cấu hình chia'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
