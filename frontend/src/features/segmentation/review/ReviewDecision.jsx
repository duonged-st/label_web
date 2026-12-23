import { useState } from 'react';
import { Pencil, AlertTriangle } from 'lucide-react';

export default function ReviewDecision({
  review,
  saving,
  raters = [],
  includedCount = 0,
  meetsMinRaters = true,
  validRaterCount = 0,
  minSegmentationRaters = 1,
  finalMask = null,
  draftFinalMask = null,
  finalMaskHistory = [],
  onStartEdit
}) {
  const { status, decision } = review;
  const [choosingEditSource, setChoosingEditSource] = useState(false);
  const [selectedRaterId, setSelectedRaterId] = useState(() => raters[0]?.userId || '');

  const activeSelectedRaterId = raters.some((r) => r.userId === selectedRaterId)
    ? selectedRaterId
    : (raters[0]?.userId || '');

  const reopenTarget = draftFinalMask || finalMask || finalMaskHistory[0] || null;
  const hasStaleHistory = status !== 'approved' && finalMaskHistory.some((item) => item.status === 'stale');
  const isLegacyApprovalWithoutFinalMask = status === 'approved' && !finalMask;

  return (
    <section className="space-y-2 border-b border-gray-200 dark:border-gray-700 px-4 py-3" aria-label="Quyết định duyệt">
      {!meetsMinRaters && status !== 'unlabeled' && (
        <div className="p-2 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-1.5">
          <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <span>Cần tối thiểu <strong>{minSegmentationRaters}</strong> người gán hợp lệ trước khi duyệt (hiện có <strong>{validRaterCount}/{minSegmentationRaters}</strong>). Vẫn có thể gửi yêu cầu sửa nếu cần.</span>
        </div>
      )}
      {hasStaleHistory && (
        <div className="p-2 rounded border border-amber-200 bg-amber-50 text-[11px] text-amber-900 flex items-start gap-1.5">
          <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
          <span>Annotation nguồn đã thay đổi sau lần duyệt trước. Final Mask cũ đã được giữ lại trong lịch sử (trạng thái lỗi thời) và cần duyệt lại.</span>
        </div>
      )}

      {isLegacyApprovalWithoutFinalMask && (
        <div className="p-2 rounded border border-amber-200 bg-amber-50 text-[11px] text-amber-900 flex items-start gap-1.5">
          <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
          <span>Ảnh này được duyệt trước khi có Final Mask độc lập. Nhấn <strong>Duyệt</strong> hoặc <strong>Chỉnh sửa mask</strong> để tạo Final Mask chính thức trước khi xuất bản đã duyệt.</span>
        </div>
      )}

      {draftFinalMask && (
        <p className="text-[11px] text-blue-700 bg-blue-50 border border-blue-200 rounded px-2 py-1">
          Có bản nháp Final Mask <strong>v{draftFinalMask.version}</strong> đã lưu trên máy chủ.
        </p>
      )}

      {status !== 'unlabeled' && (
        <button
          type="button"
          disabled={saving || raters.length === 0}
          onClick={() => setChoosingEditSource(v => !v)}
          aria-expanded={choosingEditSource}
          className="w-full rounded-md py-2.5 font-medium border border-blue-600 text-blue-600 hover:bg-blue-50 flex items-center justify-center gap-2 disabled:opacity-40"
        >
          <Pencil size={16} />
          Chỉnh sửa Final Mask
        </button>
      )}

      {choosingEditSource && onStartEdit && (
        <div className="p-2 rounded border border-blue-200 bg-blue-50/60 space-y-2 text-xs">
          <p className="font-semibold text-blue-900">Chọn dữ liệu khởi tạo Final Mask:</p>
          <button
            type="button"
            disabled={saving || includedCount === 0}
            onClick={() => {
              setChoosingEditSource(false);
              onStartEdit({ kind: 'consensus' });
            }}
            className="w-full text-left rounded border border-blue-200 bg-white hover:bg-blue-50 px-2.5 py-1.5 font-medium text-gray-800 disabled:opacity-40"
          >
            1. Mask đồng thuận hiện tại ({includedCount} người gán)
          </button>

          {raters.length > 0 && (
            <div className="rounded border border-gray-200 bg-white p-2 space-y-1.5">
              <label className="block text-[11px] font-medium text-gray-700" htmlFor="edit-source-rater">
                2. Mask của một người gán cụ thể:
              </label>
              <div className="flex gap-1">
                <select
                  id="edit-source-rater"
                  value={activeSelectedRaterId}
                  onChange={(e) => setSelectedRaterId(e.target.value)}
                  className="flex-1 min-w-0 rounded border border-gray-300 px-1.5 py-1 text-xs bg-white"
                >
                  {raters.map((r) => (
                    <option key={r.userId} value={r.userId}>
                      {r.username} (v{r.revision}{r.annotationState === 'negative' ? ' · âm tính' : ''})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={saving || !activeSelectedRaterId}
                  onClick={() => {
                    setChoosingEditSource(false);
                    onStartEdit({ kind: 'single_rater', raterUserId: activeSelectedRaterId });
                  }}
                  className="rounded bg-blue-600 hover:bg-blue-700 text-white px-2 py-1 text-xs font-medium shrink-0 disabled:opacity-40"
                >
                  Mở
                </button>
              </div>
            </div>
          )}

          {reopenTarget && (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setChoosingEditSource(false);
                onStartEdit({ kind: 'final_mask', finalMaskVersion: reopenTarget.version });
              }}
              className="w-full text-left rounded border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 font-medium text-emerald-900 disabled:opacity-40"
            >
              3. Mở lại Final Mask đã lưu (v{reopenTarget.version} · {
                reopenTarget.status === 'draft'
                  ? 'Bản nháp'
                  : reopenTarget.status === 'approved'
                    ? 'Đã duyệt'
                    : 'Bản cũ'
              })
            </button>
          )}

          <button
            type="button"
            onClick={() => setChoosingEditSource(false)}
            className="text-[11px] text-gray-500 hover:underline"
          >
            Đóng lựa chọn
          </button>
        </div>
      )}

      {decision && (
        <details className="text-[11px] text-gray-600">
          <summary className="cursor-pointer">Chi tiết lần duyệt gần nhất</summary>
          <p className="mt-1">
            {status !== decision.status && 'Quyết định trước · '}
            {decision.reviewerName} · {new Date(decision.reviewedAt).toLocaleString('vi-VN')}
            {decision.finalMaskVersion ? ` · Final Mask v${decision.finalMaskVersion}` : ''}
          </p>
          {decision.note && <p className="whitespace-pre-wrap break-words">{decision.note}</p>}
        </details>
      )}
      {saving && <p role="status" className="text-xs text-gray-500">Đang lưu quyết định…</p>}
    </section>
  );
}
