import { ShieldCheck } from 'lucide-react';
import Navigation from '../components/Navigation';
import { useProjectManagement } from '../features/projects/hooks/useProjectManagement';
import CreateProjectCard from '../features/projects/components/CreateProjectCard';
import ProjectListPanel from '../features/projects/components/ProjectListPanel';
import ProjectSplitConfigPanel from '../features/projects/components/ProjectSplitConfigPanel';
import ProjectSegmentationConfigPanel from '../features/projects/components/ProjectSegmentationConfigPanel';
import ProjectTaskTypesPanel from '../features/projects/components/ProjectTaskTypesPanel';
import ProjectAccessPanel from '../features/projects/components/ProjectAccessPanel';
import { hasTaskType } from '../utils/projectTaskTypes';

export default function ProjectManagement() {
  const state = useProjectManagement();

  return (
    <div className="flex min-h-screen bg-gray-50">
      <Navigation />

      <main className="flex-1 p-6 animate-fade-in">
        <div className="flex justify-between items-start gap-4 mb-6">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <ShieldCheck className="w-6 h-6 text-blue-600" />
              Quản lý dự án và phân quyền theo phần
            </h1>
            <p className="text-sm text-gray-600 mt-1">
              Admin tự cấu hình tỉ lệ từng phần (ví dụ 20/80) rồi cấp user vào từng phần tương ứng.
            </p>
          </div>
        </div>

        <CreateProjectCard
          newDatasetName={state.newDatasetName}
          onChangeName={state.setNewDatasetName}
          newTaskTypes={state.newTaskTypes}
          onChangeTaskTypes={state.setNewTaskTypes}
          newMinSegmentationRaters={state.newMinSegmentationRaters}
          onChangeMinSegmentationRaters={state.setNewMinSegmentationRaters}
          onAddDataset={state.handleAddDataset}
          isLoading={state.isLoading}
        />

        <div className="grid grid-cols-1 xl:grid-cols-[1.1fr_1fr] gap-6">
          <ProjectListPanel
            datasets={state.datasets}
            taskTypeFilter={state.taskTypeFilter}
            onChangeTaskTypeFilter={state.setTaskTypeFilter}
            selectedProjectId={state.selectedProjectId}
            editingId={state.editingId}
            editName={state.editName}
            savingEditId={state.savingEditId}
            deletingProjectId={state.deletingProjectId}
            onSelectProject={state.handleSelectProject}
            onStartEditing={state.startEditing}
            onCancelEditing={state.cancelEditing}
            onChangeEditName={state.setEditName}
            onSaveEdit={state.handleEditDataset}
            onDeleteDataset={state.handleDeleteDataset}
          />

          <div className="space-y-6">
            <ProjectSplitConfigPanel
              selectedProject={state.selectedProject}
              splitMode={state.splitMode}
              onChangeSplitMode={state.setSplitMode}
              imagesPerPart={state.imagesPerPart}
              onChangeImagesPerPart={state.handleChangeImageCountMode}
              evenPartCount={state.evenPartCount}
              onChangeEvenPartCount={state.handleChangeEvenPartCount}
              splitRatiosDraft={state.splitRatiosDraft}
              ratiosAreValid={state.ratiosAreValid}
              previewParts={state.previewParts}
              savedParts={state.savedParts}
              splitHasEmptyParts={state.splitHasEmptyParts}
              isSplitConfigChanged={state.isSplitConfigChanged}
              savedDiffersFromPreview={state.savedDiffersFromPreview}
              isLoading={state.isLoading}
              isSavingSplit={state.isSavingSplit}
              isSavingAccess={state.isSavingAccess}
              onChangeRatio={state.handleChangeRatio}
              onRemoveRatioPart={state.handleRemoveRatioPart}
              onAddRatioPart={state.handleAddRatioPart}
              onEvenSplit={state.handleEvenSplit}
              onSaveSplit={state.handleSaveSplit}
            />

            <ProjectTaskTypesPanel
              key={`task-types:${state.selectedProject?._id || 'none'}:${(state.selectedProject?.taskTypes || []).join(',')}`}
              selectedProject={state.selectedProject}
              isSaving={state.isSavingTaskTypes}
              onSaveTaskTypes={state.handleSaveTaskTypes}
            />

            {state.selectedProject && hasTaskType(state.selectedProject, 'segmentation') && (
              <ProjectSegmentationConfigPanel
                key={`${state.selectedProject._id}:${state.selectedProject.minSegmentationRaters ?? 1}`}
                selectedProject={state.selectedProject}
                isSaving={state.isSavingMinRaters}
                onSaveMinRaters={state.handleSaveMinRaters}
              />
            )}

            <ProjectAccessPanel
              selectedProject={state.selectedProject}
              users={state.users}
              selectedUserId={state.selectedUserId}
              selectedUser={state.selectedUser}
              savedParts={state.savedParts}
              selectedPartIds={state.selectedPartIds}
              isSavingAccess={state.isSavingAccess}
              isSavingSplit={state.isSavingSplit}
              onSelectUserId={state.setSelectedUserId}
              onTogglePart={state.handleTogglePart}
              onSaveAccess={state.handleSaveAccess}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
