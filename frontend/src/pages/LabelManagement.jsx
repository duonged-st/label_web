import { useState } from 'react';
import { requestJson, useSelectableList } from '../utils/api';
import Navigation from '../components/Navigation';
import ProjectTaskBadges from '../components/ProjectTaskBadges';
import { Plus, Trash2, Edit2, Check, X, Loader2 } from 'lucide-react';
import { toast } from '../utils/toast';
export default function LabelManagement() {
  const [datasets, selectedDatasetId, setSelectedDatasetId, fetchProjects] = useSelectableList('/projects');
  const [newLabelName, setNewLabelName] = useState('');
  const [editingLabelIndex, setEditingLabelIndex] = useState(null);
  const [editingLabelName, setEditingLabelName] = useState('');
  const [pendingAction, setPendingAction] = useState(null);

  const selectedDataset = datasets.find((dataset) => dataset._id === selectedDatasetId);

  const saveLabels = async (action, labels, labelChange, loading, success) => {
    if (pendingAction) return;
    setPendingAction(action);
    const toastId = toast.loading(loading);
    try {
      await requestJson(`/projects/${selectedDatasetId}`, {
        method: 'PUT',
        body: JSON.stringify({ labels, labelChange })
      });
      if (action === 'add') setNewLabelName('');
      if (action === 'edit') handleCancelEdit();
      toast.update(toastId, { type: 'success', message: success });
      await fetchProjects();
    } catch (error) {
      toast.update(toastId, { type: 'error', message: error.status ? error.message : 'Không thể kết nối đến máy chủ!' });
    } finally {
      setPendingAction(null);
    }
  };

  const validName = (name) => {
    if (!name) toast.warning('Vui lòng nhập tên nhãn');
    else if (selectedDataset.labels.includes(name)) toast.warning('Nhãn này đã tồn tại trong dự án!');
    else return true;
    return false;
  };

  const handleAddLabel = () => {
    const name = newLabelName.trim();
    if (!validName(name)) return;
    return saveLabels('add', [...selectedDataset.labels, name], undefined,
      `Đang thêm nhãn "${name}"...`, `Đã thêm nhãn "${name}".`);
  };

  const handleDeleteLabel = (index) => {
    if (!window.confirm('Xóa nhãn này khỏi dự án và mọi kết quả gán nhãn trước đó?')) return;
    const labels = selectedDataset.labels.filter((_, i) => i !== index);
    return saveLabels('delete', labels, { type: 'delete', from: selectedDataset.labels[index] },
      'Đang xóa nhãn và cập nhật dữ liệu...', 'Đã xóa nhãn thành công!');
  };

  const startEditing = (index, currentName) => {
    setEditingLabelIndex(index);
    setEditingLabelName(currentName);
  };

  const handleSaveLabel = () => {
    const from = selectedDataset.labels[editingLabelIndex];
    const to = editingLabelName.trim();
    if (to === from) return handleCancelEdit();
    if (!validName(to)) return;
    const labels = selectedDataset.labels.map((label, i) => i === editingLabelIndex ? to : label);
    return saveLabels('edit', labels, { type: 'rename', from, to },
      `Đang cập nhật nhãn "${to}"...`, `Đã đổi tên nhãn thành "${to}".`);
  };

  const handleCancelEdit = () => {
    setEditingLabelIndex(null);
    setEditingLabelName('');
  };

  return (
    <div className="flex min-h-screen bg-gray-50">
      <Navigation />

      <main className="flex-1 p-6 animate-fade-in">
        <h1 className="text-2xl font-bold mb-6">Quản lý nhãn</h1>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">

          <div className="bg-white border border-gray-200 rounded p-4">
            <h2 className="font-bold mb-3 text-gray-800">Dự án của bạn</h2>
            <div className="space-y-2">
              {datasets.length === 0 ? (
                <p className="text-sm text-gray-500 italic">Chưa có dự án nào.</p>
              ) : (
                datasets.map(dataset => (
                  <button
                    key={dataset._id}
                    onClick={() => setSelectedDatasetId(dataset._id)}
                    className={`w-full flex justify-between items-center p-3 rounded cursor-pointer transition-colors ${
                      selectedDatasetId === dataset._id
                        ? 'bg-blue-50 border-l-4 border-blue-600 text-blue-700'
                        : 'hover:bg-gray-100 border-l-4 border-transparent text-gray-700'
                    }`}
                  >
                    <div className="text-left min-w-0 flex-1">
                      <div className="font-medium text-sm truncate">{dataset.name}</div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-gray-500 mt-0.5">
                        <span>{dataset.labels ? dataset.labels.length : 0} nhãn</span>
                        <ProjectTaskBadges project={dataset} compact />
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="md:col-span-2 bg-white border border-gray-200 rounded p-4">
            {selectedDataset ? (
              <>
                <h2 className="font-bold mb-4 text-gray-800 flex flex-wrap items-center gap-2">
                  <span>Bộ nhãn của dự án: <span className="text-blue-600">{selectedDataset.name}</span></span>
                  <ProjectTaskBadges project={selectedDataset} />
                </h2>

                {/* Form thêm nhãn */}
                <div className="flex gap-2 mb-6">
                  <input
                    type="text"
                    value={newLabelName}
                    onChange={e => setNewLabelName(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && handleAddLabel()}
                    placeholder="Nhập tên nhãn mới (VD: Chó, Mèo...)"
                    className="flex-1 px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
                  />
                  <button
                    onClick={handleAddLabel}
                    disabled={Boolean(pendingAction)}
                    className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-60 transition-colors"
                  >
                    {pendingAction === 'add' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                    {pendingAction === 'add' ? 'Đang thêm...' : 'Thêm'}
                  </button>
                </div>

                {/* Danh sách các nhãn hiện có */}
                <div className="space-y-2">
                  {!selectedDataset.labels || selectedDataset.labels.length === 0 ? (
                    <div />
                  ) : (
                    selectedDataset.labels.map((label, index) => (
                      <div
                        key={index}
                        className="flex justify-between items-center p-3 border border-gray-200 rounded hover:bg-gray-50"
                      >
                        {editingLabelIndex === index ? (
                          <div className="flex items-center gap-2 flex-1">
                            <input
                              type="text"
                              value={editingLabelName}
                              onChange={e => setEditingLabelName(e.target.value)}
                              onKeyDown={e => e.key === 'Enter' && handleSaveLabel()}
                              className="flex-1 px-3 py-1.5 border border-blue-500 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
                              autoFocus
                            />
                            <button
                              onClick={handleSaveLabel}
                              className="flex items-center gap-1 px-3 py-1.5 bg-green-500 hover:bg-green-600 text-white rounded"
                            >
                              <Check className="w-4 h-4" /> Lưu
                            </button>
                            <button
                              onClick={handleCancelEdit}
                              className="flex items-center gap-1 px-3 py-1.5 bg-gray-200 hover:bg-gray-300 text-gray-700 rounded"
                            >
                              <X className="w-4 h-4" /> Hủy
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="font-medium text-gray-700 flex-1">{label}</span>
                            <div className="flex gap-2">
                              <button
                                onClick={() => startEditing(index, label)}
                                className="p-2 text-blue-600 hover:bg-blue-100 rounded transition-colors"
                                title="Sửa tên nhãn"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => handleDeleteLabel(index)}
                                className="p-2 text-red-600 hover:bg-red-100 rounded transition-colors"
                                title="Xóa nhãn"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="flex items-center justify-center h-full text-gray-400 py-20">
                <p>Hãy chọn một dự án ở danh sách bên trái để quản lý nhãn.</p>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
