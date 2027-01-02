import { Loader2, Search, X } from 'lucide-react';
import ProjectTaskBadges from '../../../components/ProjectTaskBadges';
import { getProjectTaskTypes } from '../../../utils/projectTaskTypes';

export default function ImageFilterBar({
  searchQuery,
  onSearchChange,
  onClearSearch,
  filterAnnotationType,
  onAnnotationTypeChange,
  filterStatus,
  onStatusChange,
  filterCategory,
  onCategoryChange,
  filterPart = 'all',
  onPartChange,
  partOptions = [],
  filterLabel,
  onLabelChange,
  projects,
  labelOptions,
  isAdmin,
  isLoading,
  selectedCount,
  onOpenAssignment,
  onDeleteSelected,
  onDeleteAllByProject
}) {
  const selectedProject = filterCategory !== 'all'
    ? projects.find((project) => String(project._id) === String(filterCategory)) || null
    : null;
  const allowedAnnotationTypes = selectedProject ? getProjectTaskTypes(selectedProject) : ['classification', 'segmentation'];

  return (
    <div className="bg-white border border-gray-200 rounded p-4 mb-4">
      <div className="flex flex-wrap gap-3 mb-3">
        {/* Server-side Search */}
        <div className="flex-1 min-w-[220px] relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            aria-label="Tìm theo tên file hoặc nhãn"
            placeholder="Tìm theo tên file hoặc nhãn trên toàn bộ dataset..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="w-full pl-10 pr-8 py-2 border border-gray-300 rounded focus:border-blue-500 outline-none text-sm"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={onClearSearch}
              aria-label="Xóa từ khóa tìm kiếm"
              title="Xóa từ khóa"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <select
          aria-label="Loại gán nhãn"
          value={filterAnnotationType}
          onChange={(e) => onAnnotationTypeChange(e.target.value)}
          className="px-3 py-2 border border-gray-300 rounded outline-none text-sm bg-white"
        >
          <option value="all">Loại: Tất cả</option>
          {(allowedAnnotationTypes.includes('classification') || filterAnnotationType === 'classification') && (
            <option value="classification">Classification</option>
          )}
          {(allowedAnnotationTypes.includes('segmentation') || filterAnnotationType === 'segmentation') && (
            <option value="segmentation">Segmentation</option>
          )}
        </select>

        <select
          aria-label="Trạng thái gán nhãn"
          value={filterStatus}
          onChange={(e) => onStatusChange(e.target.value)}
          className="px-3 py-2 border border-gray-300 rounded outline-none text-sm bg-white max-w-xs"
        >
          {filterAnnotationType === 'all' && (
            <>
              <option value="all">Tất cả trạng thái</option>
              <option value="Đã gán">Đã gán (Cls hoặc Seg)</option>
              <option value="Chưa gán">Chưa gán cả hai loại</option>
              <option value="both_labeled">Đã gán cả Classification &amp; Segmentation</option>
              <option value="classification_only">Chỉ gán Classification</option>
              <option value="segmentation_only">Chỉ gán Segmentation</option>
              <option value="seg_review_approved">Seg: Đã duyệt</option>
              <option value="seg_review_changes_requested">Seg: Yêu cầu sửa</option>
              <option value="seg_review_pending">Seg: Chờ duyệt</option>
              {isAdmin && <option value="Chờ xóa">Chờ xóa</option>}
            </>
          )}
          {filterAnnotationType === 'classification' && (
            <>
              <option value="all">Tất cả trạng thái Classification</option>
              <option value="Đã gán">Đã gán Classification</option>
              <option value="Chưa gán">Chưa gán Classification</option>
              {isAdmin && <option value="Chờ xóa">Chờ xóa</option>}
            </>
          )}
          {filterAnnotationType === 'segmentation' && (
            <>
              <option value="all">Tất cả trạng thái Segmentation</option>
              <optgroup label="Annotation cá nhân">
                <option value="seg_unannotated">Cá nhân: Chưa gán</option>
                <option value="seg_annotated">Cá nhân: Đã lưu annotation</option>
                <option value="seg_negative">Cá nhân: Không có vùng cần gán</option>
              </optgroup>
              <optgroup label="Kiểm duyệt tổng thể">
                <option value="seg_review_unlabeled">Duyệt: Chưa có bản gán</option>
                <option value="seg_review_pending">Duyệt: Chờ duyệt</option>
                <option value="seg_review_changes_requested">Duyệt: Yêu cầu sửa</option>
                <option value="seg_review_approved">Duyệt: Đã duyệt</option>
                {isAdmin && <option value="seg_any_negative">Có xác nhận âm tính</option>}
              </optgroup>
              {isAdmin && <option value="Chờ xóa">Chờ xóa</option>}
            </>
          )}
        </select>

        <select
          aria-label="Lọc theo dự án"
          value={filterCategory}
          onChange={(e) => onCategoryChange(e.target.value)}
          className="px-3 py-2 border border-gray-300 rounded outline-none text-sm bg-white max-w-xs"
        >
          <option value="all">Tất cả dự án</option>
          {projects.map((p) => (
            <option key={p._id} value={p._id}>{p.name}</option>
          ))}
        </select>
        {selectedProject && <ProjectTaskBadges project={selectedProject} />}

        {filterCategory !== 'all' && partOptions.length > 0 && (
          <select
            aria-label="Lọc theo phần ảnh"
            value={filterPart}
            onChange={(e) => onPartChange?.(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded outline-none text-sm bg-white max-w-xs"
          >
            <option value="all">Tất cả phần</option>
            {partOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        )}

        <select
          aria-label="Lọc theo nhãn"
          value={filterLabel}
          onChange={(e) => onLabelChange(e.target.value)}
          className="px-3 py-2 border border-gray-300 rounded outline-none text-sm bg-white max-w-xs"
        >
          <option value="all">Tất cả nhãn</option>
          {labelOptions.map((label) => (
            <option key={label} value={label}>{label}</option>
          ))}
        </select>
      </div>

      {isAdmin && (
        <div className="flex flex-wrap gap-2">
          <button
            disabled={!selectedCount || isLoading}
            className="bg-blue-600 text-white px-4 py-2 rounded text-sm disabled:opacity-50"
            onClick={onOpenAssignment}
          >
            Giao việc ({selectedCount})
          </button>
          <button
            onClick={onDeleteSelected}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded text-sm disabled:opacity-50 transition-colors"
            disabled={selectedCount === 0 || isLoading}
          >
            {isLoading ? <Loader2 className="w-4 h-4 animate-spin inline mr-1" /> : null}
            Xóa ({selectedCount})
          </button>
          <button
            onClick={onDeleteAllByProject}
            className="px-4 py-2 bg-red-800 hover:bg-red-900 text-white rounded text-sm disabled:opacity-50 transition-colors"
            disabled={filterCategory === 'all' || isLoading}
            title={filterCategory === 'all' ? 'Hãy chọn dự án cụ thể để xóa toàn bộ ảnh' : 'Xóa toàn bộ ảnh của dự án đang chọn'}
          >
            Xóa tất cả theo dự án
          </button>
        </div>
      )}
    </div>
  );
}
