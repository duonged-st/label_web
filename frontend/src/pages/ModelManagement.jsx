import { AlertTriangle, BrainCircuit, Link2, Loader2, RefreshCw, Save } from 'lucide-react';
import Navigation from '../components/Navigation';
import { useModelManagement } from '../features/models/hooks/useModelManagement';
import ModelUploadForm from '../features/models/components/ModelUploadForm';
import ProjectModelAssignmentTable from '../features/models/components/ProjectModelAssignmentTable';
import ModelCard from '../features/models/components/ModelCard';

export default function ModelManagement() {
  const state = useModelManagement();

  return (
    <div className="flex min-h-screen bg-gray-50">
      <Navigation />

      <main className="flex-1 p-6 space-y-6 animate-fade-in">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <BrainCircuit className="w-6 h-6 text-blue-600" />
            Quản lý AI Model
          </h1>
          <p className="text-sm text-gray-600 mt-1">
            Upload model và gán model cho từng dự án. Một model có thể dùng chung nhiều dự án, và mỗi dự án vẫn có thể chọn model riêng.
          </p>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ModelUploadForm
            uploadForm={state.uploadForm}
            selectedFile={state.selectedFile}
            selectedLabelFile={state.selectedLabelFile}
            fileError={state.fileError}
            isUploading={state.isUploading}
            uploadProgress={state.uploadProgress}
            modelFileInputRef={state.modelFileInputRef}
            labelFileInputRef={state.labelFileInputRef}
            onInputChange={state.handleUploadInputChange}
            onFileSelect={state.handleFileSelect}
            onLabelFileSelect={state.handleLabelFileSelect}
            onSubmit={state.handleUploadModel}
          />

          <section className="xl:col-span-2 bg-white border border-gray-200 rounded-lg p-4 shadow-sm">
            <div className="flex items-center justify-between gap-3 mb-4">
              <h2 className="font-bold text-gray-800 flex items-center gap-2">
                <Link2 className="w-5 h-5 text-blue-600" />
                Gán model cho dự án
              </h2>
              <button
                onClick={state.saveAssignments}
                disabled={state.isSavingAssignments || !state.hasAssignmentChanges || !state.hasLoadedData}
                className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded hover:bg-emerald-700 disabled:opacity-60 transition-colors"
              >
                {state.isSavingAssignments ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Lưu thay đổi
              </button>
            </div>

            {state.isLoading && !state.hasLoadedData ? (
              <div className="py-14 text-center text-gray-500">
                <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />
                Đang tải dữ liệu...
              </div>
            ) : state.loadError && !state.hasLoadedData ? (
              <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
                <AlertTriangle className="w-8 h-8 text-red-500 mx-auto mb-2" />
                <p className="text-sm font-medium text-red-800 mb-1">Không thể tải dữ liệu model và dự án</p>
                <p className="text-xs text-red-700 mb-4">{state.loadError}</p>
                <button
                  type="button"
                  onClick={state.retryFetch}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 text-white text-sm rounded hover:bg-red-700 transition-colors"
                >
                  <RefreshCw className="w-4 h-4" />
                  Thử lại
                </button>
              </div>
            ) : (
              <>
                {state.loadError && (
                  <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                      <span>{state.loadError} (Đang giữ dữ liệu hợp lệ gần nhất)</span>
                    </div>
                    <button
                      type="button"
                      onClick={state.retryFetch}
                      disabled={state.isLoading}
                      className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-600 text-white text-xs rounded hover:bg-red-700 disabled:opacity-50 transition-colors"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${state.isLoading ? 'animate-spin' : ''}`} />
                      Thử lại
                    </button>
                  </div>
                )}

                <ProjectModelAssignmentTable
                  projects={state.projects}
                  models={state.models}
                  assignmentDraft={state.assignmentDraft}
                  onChangeProjectModel={state.handleChangeProjectModel}
                />

                <div className="mt-5">
                  <h3 className="font-semibold text-gray-800 mb-3">Danh sách model hiện có</h3>
                  {state.models.length === 0 ? (
                    <p className="text-sm text-gray-500 italic">Chưa có model nào trong hệ thống.</p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {state.models.map((model) => {
                        const modelKey = String(model._id);
                        return (
                          <ModelCard
                            key={model._id}
                            model={model}
                            usedBy={state.modelUsage[modelKey] || []}
                            isLoaded={state.loadedModels.has(modelKey)}
                            isModelLoading={state.loadingModelId === modelKey}
                            isEditing={state.editingModelId === modelKey}
                            isDeleting={state.deletingModelId === model._id}
                            isSavingModelEdit={state.isSavingModelEdit}
                            editModelForm={state.editModelForm}
                            onChangeEditForm={state.setEditModelForm}
                            onStartEdit={state.handleStartEditModel}
                            onCancelEdit={state.handleCancelEditModel}
                            onSaveEdit={state.handleSaveModelEdit}
                            onDelete={state.handleDeleteModel}
                            onLoad={state.loadModel}
                            onUnload={state.unloadModel}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
