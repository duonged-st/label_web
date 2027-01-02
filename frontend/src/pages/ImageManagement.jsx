import { AlertTriangle, Loader2, RefreshCw, Search } from 'lucide-react';
import JobForm from '../components/JobForm';
import Navigation from '../components/Navigation';
import { useImageManagement } from '../features/images/hooks/useImageManagement';
import ImageFilterBar from '../features/images/components/ImageFilterBar';
import ImageGridCard from '../features/images/components/ImageGridCard';
import ImagePagination from '../features/images/components/ImagePagination';
import { getProjectTaskTypes } from '../utils/projectTaskTypes';

export default function ImageManagement() {
  const state = useImageManagement();

  return (
    <div className="flex min-h-screen bg-gray-50">
      <Navigation />
      <main className="flex-1 min-w-0 p-6 animate-fade-in">
        <h1 className="text-2xl font-bold mb-6">Quản lý ảnh</h1>
        {state.assignment && (
          <JobForm
            {...state.assignment}
            onClose={state.handleCloseAssignment}
            onCreated={state.handleAssignmentCreated}
          />
        )}

        <div className="bg-white border border-gray-200 rounded p-4 mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <div>Tổng số ảnh trong bộ lọc: <strong className="text-blue-600">{state.loadError ? '—' : state.stats.total}</strong></div>
          <div className="text-gray-500 italic">
            *Tìm kiếm áp dụng trên toàn bộ tập ảnh được phân quyền ({state.isAdmin ? 'trạng thái tổng hợp toàn hệ thống' : 'trạng thái cá nhân & kiểm duyệt'})
          </div>
        </div>

        <ImageFilterBar
          searchQuery={state.searchQuery}
          onSearchChange={state.setSearchQuery}
          onClearSearch={state.handleClearSearch}
          filterAnnotationType={state.filterAnnotationType}
          onAnnotationTypeChange={state.handleAnnotationTypeChange}
          filterStatus={state.filterStatus}
          onStatusChange={state.handleStatusChange}
          filterCategory={state.filterCategory}
          onCategoryChange={state.handleCategoryChange}
          filterPart={state.filterPart}
          onPartChange={state.handlePartChange}
          partOptions={state.partOptions}
          filterLabel={state.filterLabel}
          onLabelChange={state.handleLabelChange}
          projects={state.projects}
          labelOptions={state.labelOptions}
          isAdmin={state.isAdmin}
          isLoading={state.isLoading}
          selectedCount={state.selectedImages.length}
          onOpenAssignment={state.handleOpenAssignment}
          onDeleteSelected={state.handleDeleteSelected}
          onDeleteAllByProject={state.handleDeleteAllByProject}
        />

        {state.isLoading ? (
          <div className="flex justify-center items-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
          </div>
        ) : state.loadError ? (
          <div role="alert" className="bg-red-50 border border-red-200 rounded p-8 text-center">
            <AlertTriangle className="w-10 h-10 mx-auto text-red-500 mb-3" />
            <h3 className="font-medium mb-1 text-red-800">Không thể tải danh sách ảnh</h3>
            <p className="text-sm text-red-700 mb-4">{state.loadError}</p>
            <button
              type="button"
              onClick={state.handleRetryLoad}
              className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded text-sm transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              Thử lại
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {state.images.map((image) => {
                const projectId = String(image.projectId?._id || image.projectId || '');
                const fullProject = state.projectsById.get(projectId) || image.projectId;
                return (
                  <ImageGridCard
                    key={image._id}
                    image={image}
                    projectTaskTypes={getProjectTaskTypes(fullProject)}
                    filterAnnotationType={state.filterAnnotationType}
                    isAdmin={state.isAdmin}
                    currentRole={state.currentRole}
                    isSelected={state.selectedImages.includes(image._id)}
                    hasDraft={state.drafts.has(image._id)}
                    onToggleSelect={state.toggleImageSelection}
                  />
                );
              })}
            </div>

            {!state.isLoading && state.images.length === 0 && (
              <div className="bg-white border border-gray-200 rounded p-12 text-center">
                <Search className="w-12 h-12 mx-auto text-gray-300 mb-3" />
                <h3 className="font-medium mb-1 text-gray-800">Không tìm thấy ảnh</h3>
                <p className="text-sm text-gray-500">Thử thay đổi từ khóa, bộ lọc hoặc tải thêm ảnh lên hệ thống.</p>
              </div>
            )}

            <ImagePagination
              page={state.page}
              totalPages={state.totalPages}
              onPageChange={state.setPage}
            />
          </>
        )}
      </main>
    </div>
  );
}
