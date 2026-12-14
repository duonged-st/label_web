import { Ban } from 'lucide-react';

export default function SegmentationEditorBanners({
  loading,
  saving,
  exporting,
  busy,
  sam,
  onApplySam,
  onDismissSam,
  isNegativeConfirmed,
  onToggleNegative,
  error,
  projectLoadError,
  onRetryProjectLoad,
  hasCurrentImage,
  onLoadServer,
  document,
  pendingDraft,
  onRestorePendingDraft,
  onDiscardPendingDraft
}) {
  return (
    <>
      {(loading || saving || exporting || (sam && !sam.region)) && (
        <div className="h-0.5 w-full overflow-hidden bg-blue-100" aria-hidden="true">
          <div className="h-full bg-blue-600 animate-indeterminate" />
        </div>
      )}
      {sam?.region && (
        <div className="flex flex-wrap items-center gap-3 border-b border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-900">
          <span>Mask MedSAM tham khảo · Kiểm tra trước khi áp dụng.</span>
          <button onClick={onApplySam} disabled={busy} className="rounded bg-blue-600 px-3 py-1.5 text-white disabled:opacity-40">Áp dụng mask SAM</button>
          <button onClick={onDismissSam} disabled={busy} className="rounded border border-blue-300 px-3 py-1.5 disabled:opacity-40">Hủy SAM</button>
        </div>
      )}
      {isNegativeConfirmed && (
        <div data-testid="negative-confirmation-banner" className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900">
          <span className="inline-flex items-center gap-2 font-medium">
            <Ban size={15} className="text-emerald-700 shrink-0" />
            Ảnh này đang được xác nhận là <strong>Không có vùng cần gán</strong> (âm tính chủ đích).
          </span>
          <button
            type="button"
            onClick={onToggleNegative}
            disabled={busy || Boolean(pendingDraft)}
            className="rounded border border-emerald-300 bg-white px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-40"
          >
            Hủy xác nhận để vẽ lại
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="px-4 py-2 bg-red-50 border-b border-red-200 text-red-700 text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          {projectLoadError ? (
            <button type="button" onClick={onRetryProjectLoad} disabled={busy} className="underline font-medium shrink-0">Thử lại</button>
          ) : (
            hasCurrentImage && <button onClick={onLoadServer} disabled={busy} className="underline shrink-0">Tải lại bản máy chủ</button>
          )}
        </div>
      )}
      {document?.review?.previousStatus === 'changes_requested' && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-amber-900 text-sm whitespace-pre-wrap break-words">
          <strong>{document.review.status === 'changes_requested' ? 'Admin yêu cầu sửa' : 'Chờ duyệt lại · Ghi chú trước đó'}</strong> — {document.review.note}
        </div>
      )}
      {pendingDraft && (
        <div role="alert" className="px-4 py-3 bg-amber-50 border-b border-amber-200 text-amber-900 text-sm flex flex-wrap gap-3 items-center">
          <span>
            {pendingDraft.fromOtherTab
              ? `Phát hiện bản nháp chưa lưu từ tab khác (phiên bản ${pendingDraft.revision}; máy chủ hiện là ${document?.revision}).`
              : `Bản nháp dùng phiên bản ${pendingDraft.revision}; máy chủ hiện là ${document?.revision}.`} Chọn dữ liệu để tiếp tục.
          </span>
          <button className="underline font-semibold" onClick={onRestorePendingDraft}>
            Khôi phục bản nháp
          </button>
          <button className="underline" onClick={onDiscardPendingDraft}>
            Dùng bản máy chủ
          </button>
        </div>
      )}
    </>
  );
}
