import { Link } from 'react-router-dom';
import AuthImage from '../../../components/AuthImage';
import { PERSONAL_SEG_LABELS, REVIEW_BADGE_MAP, formatUploadDate } from '../utils/imageStatus';

function renderThumbnailBadges(image, filterAnnotationType, isAdmin, { hasCls, hasSeg, hasExistingSegData }) {
  if (image.deletionPending) {
    return (
      <div className="absolute top-2 right-2 px-2 py-1 rounded text-xs font-medium bg-gray-700 text-white shadow-sm">
        Chờ xóa
      </div>
    );
  }

  const clsLabeled = image.classification?.status === 'labeled';
  const segReview = image.segmentation?.reviewStatus || 'unlabeled';
  const segPersonal = image.segmentation?.personalStatus || 'unannotated';
  const segBadge = REVIEW_BADGE_MAP[segReview] || REVIEW_BADGE_MAP.unlabeled;

  if (filterAnnotationType === 'classification') {
    return (
      <div className={`absolute top-2 right-2 px-2 py-1 rounded text-xs font-medium shadow-sm ${
        clsLabeled ? 'bg-green-500 text-white' : 'bg-orange-500 text-white'
      }`}>
        {clsLabeled ? 'Đã gán' : 'Chưa gán'}
      </div>
    );
  }

  if (filterAnnotationType === 'segmentation') {
    const showNegPending = isAdmin
      ? Boolean(image.segmentation?.allNegative && segReview === 'pending')
      : (segPersonal === 'negative' && segReview === 'pending');
    return (
      <div className={`absolute top-2 right-2 px-2 py-1 rounded text-xs font-medium shadow-sm ${segBadge.cls}`}>
        {showNegPending ? 'Âm tính · Chờ duyệt' : segBadge.label}
      </div>
    );
  }

  // Mode 'all': show compact Cls & Seg badges based on project taskTypes (or existing data)
  const showClsBadge = hasCls;
  const showSegBadge = hasSeg || hasExistingSegData;
  const segCompactText = segReview !== 'unlabeled'
    ? segBadge.label
    : segPersonal === 'negative'
      ? 'Âm tính'
      : segPersonal === 'annotated'
        ? 'Đã lưu'
        : 'Chưa gán';
  const segCompactCls = segReview !== 'unlabeled'
    ? segBadge.cls
    : segPersonal === 'negative'
      ? 'bg-emerald-600 text-white'
      : segPersonal === 'annotated'
        ? 'bg-blue-600 text-white'
        : 'bg-gray-600 text-white';

  return (
    <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
      {showClsBadge && (
        <span className={`px-1.5 py-0.5 rounded text-[11px] font-medium shadow-sm ${
          clsLabeled ? 'bg-green-600 text-white' : 'bg-orange-500 text-white'
        }`}>
          Cls: {clsLabeled ? 'Đã gán' : 'Chưa gán'}
        </span>
      )}
      {showSegBadge && (
        <span className={`px-1.5 py-0.5 rounded text-[11px] font-medium shadow-sm ${segCompactCls}`}>
          Seg: {segCompactText}
        </span>
      )}
    </div>
  );
}

export default function ImageGridCard({
  image,
  projectTaskTypes = ['classification', 'segmentation'],
  filterAnnotationType,
  isAdmin,
  currentRole,
  isSelected,
  hasDraft,
  onToggleSelect
}) {
  const clsLabels = image.classification?.labels || image.finalLabels || [];
  const segLabels = image.segmentation?.labels || [];
  const segPersonal = image.segmentation?.personalStatus || 'unannotated';
  const segReview = image.segmentation?.reviewStatus || 'unlabeled';
  const hasCls = projectTaskTypes.includes('classification');
  const hasSeg = projectTaskTypes.includes('segmentation');
  const hasExistingSegData = segReview !== 'unlabeled' || segPersonal !== 'unannotated' || segLabels.length > 0 || hasDraft;
  const showSegMeta = filterAnnotationType !== 'classification' && !image.deletionPending && (hasSeg || hasExistingSegData);
  const project = image.projectId?._id || image.projectId;
  const target = '/labeling?' + new URLSearchParams({ project, image: image._id });
  const defaultMode = !hasSeg && hasCls
    ? 'classification'
    : !hasCls && hasSeg
      ? 'segmentation'
      : (filterAnnotationType === 'segmentation' || (filterAnnotationType === 'all' && hasDraft) ? 'segmentation' : 'classification');

  return (
    <div
      className={`bg-white border rounded overflow-hidden transition-all ${
        isSelected ? 'border-blue-500 border-2 shadow-md' : 'border-gray-200 hover:shadow-sm'
      }`}
    >
      <div className="relative aspect-square bg-gray-100 group">
        {image.deletionPending ? (
          <div className="w-full h-full flex items-center justify-center px-5 text-center text-sm text-gray-600">
            Ảnh đang chờ dọn dữ liệu. Chọn ảnh và nhấn Xóa để thử lại.
          </div>
        ) : (
          <AuthImage imageId={image._id} variant="grid" alt={image.filename} lazy className="w-full h-full object-cover" />
        )}

        {renderThumbnailBadges(image, filterAnnotationType, isAdmin, { hasCls, hasSeg, hasExistingSegData })}
        {!image.deletionPending && (
          <Link
            className="absolute inset-0 focus-visible:ring-2 ring-blue-500"
            aria-label={`Gán nhãn ${image.filename}`}
            to={target + `&mode=${defaultMode}`}
          />
        )}

        {isAdmin && (
          <input
            type="checkbox"
            aria-label={`Chọn ${image.filename}`}
            checked={isSelected}
            onChange={() => onToggleSelect(image._id)}
            className="absolute top-3 left-3 w-4 h-4 cursor-pointer"
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </div>

      <div className="p-3">
        <h3 className="font-medium text-sm mb-1 truncate" title={image.filename}>
          {image.filename}
        </h3>
        <p className="text-xs text-gray-500 mb-1.5 truncate">
          Dự án: <span className="font-medium text-gray-700">{image.projectId?.name || 'Không xác định'}</span>
          {image.partId ? <span className="text-gray-500"> · Phần {image.partId}</span> : null}
        </p>

        {!image.deletionPending && (
          <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-blue-700">
            {hasCls && <Link className="hover:underline" to={target + '&mode=classification'}>Gán theo lớp</Link>}
            {(hasSeg || hasExistingSegData) && (
              <Link className="hover:underline" to={target + '&mode=segmentation'}>Gán theo vùng</Link>
            )}
            {(hasSeg || hasExistingSegData) && ['admin', 'reviewer'].includes(currentRole) && (
              <Link className="hover:underline" to={`/segmentation-review?project=${project}&image=${image._id}`}>Duyệt</Link>
            )}
          </div>
        )}
        {showSegMeta && hasDraft && <p className="text-xs text-amber-700 mb-1">Bản nháp trên máy này</p>}
        {showSegMeta && (
          <p
            className="text-[11px] text-gray-500 mb-2 truncate"
            title={`Cá nhân: ${PERSONAL_SEG_LABELS[segPersonal]} · Kiểm duyệt: ${REVIEW_BADGE_MAP[segReview]?.label}${image.segmentation?.reviewNote ? ` — ${image.segmentation.reviewNote}` : ''}`}
          >
            Seg cá nhân:{' '}
            <span className={`font-medium ${
              segPersonal === 'negative'
                ? 'text-emerald-700'
                : segPersonal === 'annotated'
                  ? 'text-blue-700'
                  : 'text-gray-600'
            }`}>
              {segPersonal === 'unannotated' && image.segmentation?.personalRevision > 0
                ? 'Chưa hoàn thành'
                : PERSONAL_SEG_LABELS[segPersonal] || 'Chưa gán'}
            </span>
            {isAdmin && image.segmentation?.negativeCount > 0 && (
              <span className="ml-1 text-emerald-700 font-medium">
                · {image.segmentation.negativeCount} âm tính
              </span>
            )}
            {segReview === 'changes_requested' && image.segmentation?.reviewNote && (
              <span className="ml-1 text-amber-700 font-medium">
                · {image.segmentation.reviewNote}
              </span>
            )}
          </p>
        )}

        <div className="flex flex-wrap gap-1 mb-2 min-h-[1.5rem]">
          {filterAnnotationType !== 'segmentation' && clsLabels.map((label, idx) => (
            <span
              key={`cls-${idx}`}
              className="px-2 py-0.5 bg-blue-100 text-blue-700 text-xs rounded border border-blue-200"
              title="Nhãn Classification"
            >
              {label}
            </span>
          ))}
          {filterAnnotationType !== 'classification' && segLabels.map((label, idx) => (
            <span
              key={`seg-${idx}`}
              className="px-2 py-0.5 bg-emerald-50 text-emerald-700 text-xs rounded border border-emerald-200"
              title="Nhãn Segmentation"
            >
              {label}
            </span>
          ))}
        </div>

        <div className="text-xs text-gray-400 mt-1">
          Upload: {formatUploadDate(image.uploadDate || image.createdAt)}
        </div>
      </div>
    </div>
  );
}
