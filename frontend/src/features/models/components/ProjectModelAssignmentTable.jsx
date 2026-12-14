import { CheckCircle2 } from 'lucide-react';

export default function ProjectModelAssignmentTable({
  projects,
  models,
  assignmentDraft,
  onChangeProjectModel
}) {
  return (
    <div className="overflow-x-auto border border-gray-200 rounded-lg">
      <table className="w-full min-w-[680px]">
        <thead className="bg-gray-50 border-b border-gray-200">
          <tr>
            <th className="px-4 py-3 text-left text-sm font-medium">Dự án</th>
            <th className="px-4 py-3 text-left text-sm font-medium">Model đang dùng</th>
            <th className="px-4 py-3 text-left text-sm font-medium">Gán model</th>
          </tr>
        </thead>
        <tbody>
          {projects.length === 0 ? (
            <tr>
              <td colSpan={3} className="px-4 py-6 text-center text-gray-500">
                Chưa có dự án nào để gán model.
              </td>
            </tr>
          ) : (
            projects.map((project) => {
              const projectId = String(project._id);
              const currentModelName = project?.aiModelId?.name || 'Chưa gán';
              const currentModelId = String(project?.aiModelId?._id || project?.aiModelId || '');
              const draftModelId = String(assignmentDraft[projectId] || '');
              const changed = currentModelId !== draftModelId;

              return (
                <tr key={projectId} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <div className="font-medium text-gray-800">{project.name}</div>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-700">{currentModelName}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <select
                        value={draftModelId}
                        onChange={(e) => onChangeProjectModel(projectId, e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
                      >
                        <option value="">Không dùng model</option>
                        {models.map((model) => (
                          <option key={model._id} value={model._id}>
                            {model.name} (dbVersion: {model.dbVersion})
                          </option>
                        ))}
                      </select>
                      {changed && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" title="Đã thay đổi" />}
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
