import { Download, Users, Sliders, Filter, FileText, CheckSquare, Square, Loader2, AlertTriangle } from 'lucide-react';
import { formatAgreement, raterStyle } from '../../utils/consensus';

export default function ReviewPanel({
  mode,
  setMode,
  raters = [], // array of { userId, username, revision, updatedAt }
  includedUserIds = new Set(),
  onToggleRater,
  onSelectAllRaters,
  threshold = 0.7,
  setThreshold,
  fillOpacity = 0.5,
  setFillOpacity,
  showHatching = true,
  setShowHatching,
  classes = [],
  activeClassId = null,
  setActiveClassId,
  classStats = [], // array of { classId, any, majority, conflict }
  workPixelCount = 1,
  isolatedData = null, // { perUser: [...] }
  onExportPng,
  onExportJson,
  exporting = false,
  canExport,
  decisionPanel
}) {
  const R = includedUserIds.size;
  const totalRaters = raters.length;

  // Build rater index map for styling
  const raterIndexMap = new Map();
  raters.forEach((r, idx) => raterIndexMap.set(r.userId, idx));

  // Dynamic explanation for threshold
  const getThresholdNote = () => {
    if (R <= 1) return 'Cần ít nhất 2 người gán để phát hiện xung đột.';
    const k = Math.ceil(threshold * R);
    return `Gạch vàng khi một nhãn nhận từ 1 đến ${k - 1} phiếu. PNG chỉ giữ nhãn có trên ${R / 2} phiếu.`;
  };

  return (
    <aside className="w-80 flex-shrink-0 flex flex-col bg-white border-l border-gray-200 text-sm overflow-y-auto">
      {decisionPanel}
      {/* 1) Raters section */}
      <div className="p-3 border-b border-gray-200">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1.5 font-semibold text-gray-800">
            <Users size={16} className="text-blue-600" />
            <span>Người gán ({R}/{totalRaters})</span>
          </div>
          <button
            onClick={onSelectAllRaters}
            className="text-[11px] text-blue-600 hover:underline"
          >
            {R === totalRaters ? 'Bỏ chọn hết' : 'Chọn tất cả'}
          </button>
        </div>

        {totalRaters === 0 ? (
          <p className="text-xs text-gray-400 italic">Chưa có ai lưu Segmentation cho ảnh này.</p>
        ) : (
          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {raters.map((rater) => {
              const isIncluded = includedUserIds.has(rater.userId);
              const rIdx = raterIndexMap.get(rater.userId) ?? 0;
              const st = raterStyle(rIdx);

              return (
                <div
                  key={rater.userId}
                  onClick={() => onToggleRater(rater.userId)}
                  className={`flex items-center justify-between p-1.5 rounded cursor-pointer border text-xs transition-colors ${
                    isIncluded ? 'bg-blue-50/50 border-blue-200' : 'bg-gray-50 border-gray-200 opacity-60'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-blue-600">
                      {isIncluded ? <CheckSquare size={14} /> : <Square size={14} />}
                    </span>
                    <span
                      className="w-3 h-1 rounded shrink-0"
                      style={{
                        backgroundColor: st.color,
                        borderBottom: st.dash ? '1px dashed white' : 'none'
                      }}
                      title={`Màu đại diện của ${rater.username}`}
                    />
                    <span className="font-medium text-gray-800 truncate">{rater.username}</span>
                  </div>
                  <span className="text-[10px] text-gray-400 shrink-0 font-mono">
                    v{rater.revision || 1}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {R === 1 && (
          <div className="mt-2.5 p-2 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-800 flex items-start gap-1.5">
            <AlertTriangle size={14} className="shrink-0 text-amber-600 mt-0.5" />
            <span>Cần ≥ 2 người để đánh giá đồng thuận. Hiện chỉ có 1 người được chọn.</span>
          </div>
        )}
      </div>

      {/* 2) Controls for Mode 3 */}
      {mode === 'consensus' && (
        <div className="p-3 border-b border-gray-200 space-y-3">
          <div className="flex items-center gap-1.5 font-semibold text-gray-800 text-xs">
            <Sliders size={14} className="text-blue-600" />
            <span>Tham số đồng thuận</span>
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1">
              <span className="text-gray-600">Ngưỡng cảnh báo (gạch vàng)</span>
              <span className="font-semibold text-blue-700">{Math.round(threshold * 100)}%</span>
            </div>
            <input
              type="range"
              min="0.5"
              max="1.0"
              step="0.05"
              value={threshold}
              onChange={(e) => setThreshold(parseFloat(e.target.value))}
              className="w-full accent-blue-600"
            />
            <p className="mt-1 text-[11px] text-gray-500 leading-tight">
              {getThresholdNote()}
            </p>
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1">
              <span className="text-gray-600">Độ đậm lớp tô (Opacity):</span>
              <span className="font-semibold text-blue-700">{Math.round(fillOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min="0.1"
              max="1.0"
              step="0.05"
              value={fillOpacity}
              onChange={(e) => setFillOpacity(parseFloat(e.target.value))}
              className="w-full accent-blue-600"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={showHatching}
              onChange={(e) => setShowHatching(e.target.checked)}
              className="accent-blue-600 rounded"
            />
            <span>Hiện họa tiết gạch chéo vùng xung đột</span>
          </label>
        </div>
      )}

      {/* 3) Per-class stats (in Mode 3) */}
      {mode === 'consensus' && (
        <div className="p-3 border-b border-gray-200 flex-1">
          <div className="flex items-center justify-between mb-2">
            <span className="font-semibold text-gray-800 text-xs">Thống kê theo nhãn</span>
            <span className="text-[10px] text-gray-400">Click nhãn để soi chi tiết</span>
          </div>

          {classStats.length === 0 ? (
            <p className="text-xs text-gray-400 italic">Không có vùng gán nhãn nào.</p>
          ) : (
            <div className="space-y-1">
              {classStats.map((item) => {
                const cls = classes.find((c) => c.id === item.classId);
                const majPct = workPixelCount > 0 ? ((item.majority / workPixelCount) * 100).toFixed(1) : 0;
                const confPct = workPixelCount > 0 ? ((item.conflict / workPixelCount) * 100).toFixed(1) : 0;

                return (
                  <div
                    key={item.classId}
                    onClick={() => {
                      setActiveClassId(item.classId);
                      setMode('isolated');
                    }}
                    className="p-1.5 rounded border border-gray-100 hover:border-blue-300 hover:bg-blue-50/50 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: cls?.color || '#6b7280' }}
                        />
                        <span className="font-medium text-xs truncate text-gray-800">
                          {cls?.name || `Lớp ${item.classId}`}
                        </span>
                      </div>
                      <Filter size={12} className="text-gray-400 hover:text-blue-600" />
                    </div>

                    <div className="flex items-center justify-between mt-1 text-[11px] text-gray-500">
                      <span>Đa số: <strong className="text-gray-700">{majPct}%</strong></span>
                      {item.conflict > 0 && (
                        <span className="text-amber-600 font-medium">Xung đột: {confPct}%</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 4) Mode 2: Isolated Class view & metrics table */}
      {mode === 'isolated' && (
        <div className="p-3 border-b border-gray-200 flex-1 space-y-3">
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">
              Nhãn đang soi chi tiết:
            </label>
            <select
              value={activeClassId || ''}
              onChange={(e) => setActiveClassId(Number(e.target.value))}
              className="w-full rounded border border-gray-300 p-1.5 text-xs bg-white text-gray-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              {classes.map((cls) => {
                const stat = classStats.find((s) => s.classId === cls.id);
                const hasVotes = stat && stat.any > 0;
                return (
                  <option key={cls.id} value={cls.id}>
                    {cls.name} (Lớp {cls.id}){hasVotes ? '' : ' — Chưa có ai gán'}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="text-[11px] text-gray-500 leading-relaxed bg-gray-50 p-2 rounded border border-gray-200">
            <div className="flex items-center gap-1.5 mb-1 text-gray-700 font-medium">
              <span className="w-3 h-0.5 border-b-2 border-white bg-black inline-block" />
              <span>Viền nét đứt trắng: Vùng Đa số</span>
            </div>
            Mỗi người gán được vẽ bằng một màu viền riêng. Di chuột lên viền để xem ai vẽ.
          </div>

          {/* Rater Agreement Table */}
          <div>
            <span className="block font-semibold text-xs text-gray-800 mb-1.5">
              So sánh Dice / IoU
            </span>
            <p className="mb-2 text-[11px] text-gray-500">Mỗi người so với đa số những người còn lại, theo nhãn đang chọn.</p>
            {isolatedData?.perUser?.length > 0 ? (
              <div className="overflow-x-auto border border-gray-200 rounded text-[11px]">
                <table aria-label="So sánh Dice và IoU" className="w-full text-left divide-y divide-gray-200">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      <th className="p-1.5">Người</th>
                      <th title="Dice = 2 × phần trùng / tổng diện tích hai mask" className="p-1.5 text-right">Dice</th>
                      <th title="IoU = phần trùng / phần gộp hai mask" className="p-1.5 text-right">IoU</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 font-mono">
                    {isolatedData.perUser.map((u) => {
                      const rIdx = raterIndexMap.get(u.userId) ?? 0;
                      const st = raterStyle(rIdx);
                      // Keep equivalent warnings: IoU < 70% corresponds to Dice < 82.35…%.
                      const isLowAgreement = Number.isFinite(u.iou) && u.iou < 0.7;

                      return (
                        <tr key={u.userId} className="hover:bg-gray-50">
                          <td className="p-1.5 font-sans flex items-center gap-1 truncate max-w-[90px]">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: st.color }}
                            />
                            <span className="truncate">{u.username}</span>
                          </td>
                          <td className={`p-1.5 text-right font-semibold ${isLowAgreement ? 'text-red-600' : 'text-gray-700'}`}>
                            {formatAgreement(u.dice)}
                          </td>
                          <td
                            className={`p-1.5 text-right font-semibold ${
                              isLowAgreement ? 'text-red-600' : 'text-gray-700'
                            }`}
                          >
                            {formatAgreement(u.iou)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-gray-400 italic">Không có dữ liệu so sánh.</p>
            )}
            <p className="mt-2 text-[10px] text-gray-400">“—”: chưa đủ người so sánh hoặc cả hai mask rỗng.</p>
          </div>
        </div>
      )}

      {/* 5) Export buttons */}
      <div className="p-3 border-t border-gray-200 bg-gray-50 space-y-2">
        <span className="block text-xs font-semibold text-gray-700">Xuất kết quả đồng thuận</span>

        <button
          onClick={onExportPng}
          disabled={exporting || !canExport}
          className="w-full flex items-center justify-center gap-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 text-xs font-medium disabled:opacity-40 shadow-sm"
          title="Xuất mask 16-bit tổng hợp đa số phiếu (độ phân giải gốc)"
        >
          {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
          <span>Xuất Mask đồng thuận (16-bit PNG)</span>
        </button>

        <button
          onClick={onExportJson}
          disabled={exporting || !canExport}
          className="w-full flex items-center justify-center gap-1.5 rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 px-3 py-1.5 text-xs font-medium disabled:opacity-40"
          title="Xuất báo cáo JSON gồm thống kê đồng thuận và độ tương đồng của từng annotator"
        >
          <FileText size={14} />
          <span>Báo cáo đồng thuận JSON</span>
        </button>

        <p className="text-[10px] text-gray-400 leading-tight pt-1">
          PNG giữ nhãn có trên 50% phiếu của những người được chọn. Các pixel còn lại có giá trị 0. Ngưỡng gạch vàng chỉ điều khiển cảnh báo. ROI chưa chuyển mask được bỏ qua.
        </p>
      </div>
    </aside>
  );
}
