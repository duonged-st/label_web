import { useEffect, useMemo, useState } from 'react';
import { requestJson, useSelectableList } from '../../../utils/api';
import { toast } from '../../../utils/toast';
import {
  buildParts,
  buildSavedParts,
  computeEvenSplit,
  doesSavedDifferFromPreview,
  getProjectSplitConfig,
  getUserProjectPermission,
  isSplitConfigChanged as checkSplitConfigChanged,
  isValidEvenPartCount,
  isValidRatios,
  normalizeRatiosFromProject
} from '../utils/projectSplit';

export function useProjectManagement() {
  const [datasets, selectedProjectId, setSelectedProjectId, fetchProjects] = useSelectableList('/projects');
  const [users, selectedUserId, setSelectedUserId, fetchUsers] = useSelectableList('/users');
  const [newDatasetName, setNewDatasetName] = useState('');
  const [newTaskTypes, setNewTaskTypes] = useState(['classification']);
  const [taskTypeFilter, setTaskTypeFilter] = useState('all');
  const [newMinSegmentationRaters, setNewMinSegmentationRaters] = useState('1');
  const [isLoading, setIsLoading] = useState(false);
  const [isSavingTaskTypes, setIsSavingTaskTypes] = useState(false);
  const [isSavingMinRaters, setIsSavingMinRaters] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState('');
  const [splitRatiosDraft, setSplitRatiosDraft] = useState([100]);
  const [selectedPartIds, setSelectedPartIds] = useState([]);
  const [isSavingSplit, setIsSavingSplit] = useState(false);
  const [isSavingAccess, setIsSavingAccess] = useState(false);
  const [deletingProjectId, setDeletingProjectId] = useState(null);
  const [savingEditId, setSavingEditId] = useState(null);
  const [splitMode, setSplitMode] = useState('percentage'); // 'percentage' | 'imageCount' | 'evenParts'
  const [imagesPerPart, setImagesPerPart] = useState(100);
  const [evenPartCount, setEvenPartCount] = useState(2);

  const selectedProject = datasets.find((dataset) => dataset._id === selectedProjectId) || null;
  const selectedUser = users.find((user) => user._id === selectedUserId) || null;
  const ratiosAreValid = splitMode === 'percentage'
    ? isValidRatios(splitRatiosDraft)
    : splitMode === 'evenParts'
      ? isValidEvenPartCount(evenPartCount)
      : Number.isInteger(Number(imagesPerPart)) && Number(imagesPerPart) > 0;

  // Preview ranges belong to the draft. Permissions refer to persistent part IDs.
  const previewParts = useMemo(
    () => (ratiosAreValid ? buildParts(selectedProject, splitRatiosDraft, splitMode, imagesPerPart, evenPartCount) : []),
    [selectedProject, splitRatiosDraft, splitMode, imagesPerPart, evenPartCount, ratiosAreValid]
  );

  const savedParts = useMemo(() => buildSavedParts(selectedProject), [selectedProject]);

  const splitHasEmptyParts = (splitMode === 'percentage' && ratiosAreValid && previewParts.length < splitRatiosDraft.length)
    || (splitMode === 'evenParts' && ratiosAreValid && Number(evenPartCount) > Number(selectedProject?.imageCount || 0));

  const isSplitConfigChanged = useMemo(
    () => checkSplitConfigChanged(selectedProject, splitMode, splitRatiosDraft, imagesPerPart, evenPartCount),
    [selectedProject, splitMode, splitRatiosDraft, imagesPerPart, evenPartCount]
  );

  const savedDiffersFromPreview = useMemo(
    () => doesSavedDifferFromPreview(savedParts, previewParts),
    [savedParts, previewParts]
  );

  useEffect(() => {
    if (!selectedProject) {
      setSplitRatiosDraft([100]);
      setSplitMode('percentage');
      setImagesPerPart(100);
      setEvenPartCount(2);
      return;
    }

    const config = getProjectSplitConfig(selectedProject);
    setSplitRatiosDraft(normalizeRatiosFromProject(selectedProject));
    setSplitMode(config.mode);
    setImagesPerPart(config.imagesPerPart);
    setEvenPartCount(config.evenPartCount);
  }, [selectedProject]);

  useEffect(() => {
    if (!selectedProject || !selectedUser) {
      setSelectedPartIds([]);
      return;
    }

    const currentPermission = getUserProjectPermission(selectedUser, selectedProject._id);
    const currentPartIds = Array.isArray(currentPermission?.partIds) ? currentPermission.partIds.map(String) : [];

    const validIds = new Set(savedParts.map((part) => part.partId));
    setSelectedPartIds(currentPartIds.filter((id) => validIds.has(id)));
  }, [selectedProject, selectedUser, savedParts]);

  const startEditing = (dataset) => {
    setEditingId(dataset._id);
    setEditName(dataset.name);
  };

  const cancelEditing = () => {
    setEditingId(null);
  };

  const handleSelectProject = (project) => {
    setSelectedProjectId(project._id);
  };

  const handleAddDataset = async () => {
    if (!newDatasetName.trim()) {
      toast.warning('Vui lòng nhập tên dự án');
      return;
    }

    const trimmedName = newDatasetName.trim();
    const resolvedTaskTypes = Array.isArray(newTaskTypes) && newTaskTypes.length > 0 ? newTaskTypes : [];
    if (resolvedTaskTypes.length === 0) {
      toast.warning('Vui lòng chọn ít nhất một loại bài toán cho dự án.');
      return;
    }
    const includesSeg = resolvedTaskTypes.includes('segmentation');
    const parsedMinRaters = includesSeg ? Number(newMinSegmentationRaters) : 1;
    if (includesSeg && (!/^\s*\d+\s*$/.test(String(newMinSegmentationRaters)) || !Number.isInteger(parsedMinRaters) || parsedMinRaters < 1 || parsedMinRaters > 50)) {
      toast.warning('Số người gán Segmentation tối thiểu phải là số nguyên từ 1 đến 50.');
      return;
    }
    setIsLoading(true);
    const toastId = toast.loading('Đang tạo dự án mới...');
    try {
      await requestJson('/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: trimmedName,
          description: '',
          labels: [],
          taskTypes: resolvedTaskTypes,
          splitRatios: [100],
          minSegmentationRaters: parsedMinRaters
        })
      });
      setNewDatasetName('');
      setNewTaskTypes(['classification']);
      setNewMinSegmentationRaters('1');
      toast.update(toastId, { type: 'success', message: `Đã tạo dự án "${trimmedName}".` });
      fetchProjects();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Lỗi khi tạo bộ dữ liệu!' });
      } else {
        console.error('Lỗi:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server!' });
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteDataset = async (datasetId) => {
    if (!window.confirm('Bạn có chắc muốn xóa bộ dữ liệu này? Tất cả ảnh và nhãn sẽ bị xóa!')) return;
    setDeletingProjectId(datasetId);
    const toastId = toast.loading('Đang xóa dự án và dọn dữ liệu...');
    try {
      await requestJson(`/projects/${datasetId}`, { method: 'DELETE' });
      toast.update(toastId, { type: 'success', message: 'Đã xóa dự án thành công!' });
      await fetchProjects();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Lỗi khi xóa dự án!' });
      } else {
        console.error('Lỗi:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server!' });
      }
    } finally {
      setDeletingProjectId(null);
    }
  };

  const handleEditDataset = async (datasetId) => {
    if (!editName.trim()) {
      toast.warning('Tên dự án không được để trống!');
      return;
    }

    const trimmedName = editName.trim();
    setSavingEditId(datasetId);
    const toastId = toast.loading('Đang cập nhật tên dự án...');
    try {
      await requestJson(`/projects/${datasetId}`, {
        method: 'PUT',
        body: JSON.stringify({ name: trimmedName })
      });
      setEditingId(null);
      toast.update(toastId, { type: 'success', message: `Đã đổi tên dự án thành "${trimmedName}".` });
      fetchProjects();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Lỗi khi cập nhật dự án!' });
      } else {
        console.error('Lỗi:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server!' });
      }
    } finally {
      setSavingEditId(null);
    }
  };

  const handleAddRatioPart = () => {
    if (splitRatiosDraft.length >= 10) {
      toast.warning('Số phần quá nhiều, vui lòng gộp lại để dễ quản lý.');
      return;
    }
    setSplitRatiosDraft((prev) => [...prev, 10]);
  };

  const handleEvenSplit = () => {
    const n = splitRatiosDraft.length || 1;
    setSplitRatiosDraft(computeEvenSplit(n));
  };

  const handleRemoveRatioPart = (index) => {
    if (splitRatiosDraft.length <= 1) {
      toast.warning('Phải có ít nhất một phần.');
      return;
    }
    setSplitRatiosDraft((prev) => prev.filter((_, itemIndex) => itemIndex !== index));
  };

  const handleChangeRatio = (index, value) => {
    const nextValue = Number(value);
    setSplitRatiosDraft((prev) => prev.map((ratio, itemIndex) => (itemIndex === index ? nextValue : Number(ratio))));
  };

  const handleChangeImageCountMode = (e) => {
    const newIpp = Math.max(1, Number(e.target.value) || 100);
    setImagesPerPart(newIpp);
  };

  const handleChangeEvenPartCount = (e) => {
    setEvenPartCount(e.target.value);
  };

  const handleSaveSplit = async () => {
    if (!selectedProject) return;

    if (!ratiosAreValid) {
      const msg = splitMode === 'percentage'
        ? 'Tỉ lệ chưa hợp lệ. Mỗi phần phải là bội số 10 và tổng phải bằng 100%.'
        : splitMode === 'evenParts'
          ? 'Số phần chia đều phải là số nguyên từ 1 đến 100.'
          : 'Số ảnh/phần phải là số nguyên dương.';
      toast.warning(msg);
      return;
    }

    if (splitHasEmptyParts) {
      toast.warning('Không đủ ảnh để chia theo cấu hình phần hiện tại. Vui lòng giảm số phần.');
      return;
    }

    setIsSavingSplit(true);
    const toastId = toast.loading('Đang cập nhật cấu hình chia phần...');
    try {
      const payload = splitMode === 'imageCount'
        ? { imagesPerPart: Number(imagesPerPart), evenPartCount: null }
        : splitMode === 'evenParts'
          ? { evenPartCount: Number(evenPartCount), imagesPerPart: null, splitRatios: [] }
          : { splitRatios: splitRatiosDraft, imagesPerPart: null, evenPartCount: null };
      const data = await requestJson(`/projects/${selectedProject._id}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });

      toast.update(toastId, {
        type: data.permissionsRevoked ? 'warning' : 'info',
        message: data.permissionsRevoked
          ? 'Đã cập nhật cách chia ảnh. Quyền phần cũ đã được thu hồi; hãy cấp lại quyền cho người dùng.'
          : 'Đã lưu cấu hình chia phần. Quyền hiện tại được giữ nguyên.'
      });
      await fetchProjects();
      await fetchUsers();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Không thể cập nhật tỉ lệ chia dự án.' });
      } else {
        console.error('Lỗi cập nhật chia dự án:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server!' });
      }
    } finally {
      setIsSavingSplit(false);
    }
  };

  const handleTogglePart = (partId) => {
    setSelectedPartIds((prev) => (
      prev.includes(partId)
        ? prev.filter((id) => id !== partId)
        : [...prev, partId]
    ));
  };

  const handleSaveTaskTypes = async (projectId, nextTaskTypes) => {
    if (!Array.isArray(nextTaskTypes) || nextTaskTypes.length === 0) {
      toast.warning('Vui lòng chọn ít nhất một loại bài toán cho dự án.');
      return;
    }
    setIsSavingTaskTypes(true);
    const toastId = toast.loading('Đang cập nhật loại bài toán dự án...');
    try {
      await requestJson(`/projects/${projectId}`, {
        method: 'PUT',
        body: JSON.stringify({ taskTypes: nextTaskTypes })
      });
      toast.update(toastId, {
        type: 'success',
        message: 'Đã cập nhật loại bài toán dự án.'
      });
      await fetchProjects();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Không thể cập nhật loại bài toán dự án.' });
      } else {
        console.error('Lỗi cập nhật taskTypes:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server!' });
      }
    } finally {
      setIsSavingTaskTypes(false);
    }
  };

  const handleSaveMinRaters = async (projectId, value) => {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
      toast.warning('Số người gán Segmentation tối thiểu phải là số nguyên từ 1 đến 50.');
      return;
    }
    setIsSavingMinRaters(true);
    const toastId = toast.loading('Đang cập nhật số người gán Segmentation tối thiểu...');
    try {
      await requestJson(`/projects/${projectId}`, {
        method: 'PUT',
        body: JSON.stringify({ minSegmentationRaters: parsed })
      });
      toast.update(toastId, {
        type: 'success',
        message: `Đã lưu ngưỡng duyệt Segmentation: tối thiểu ${parsed} người gán.`
      });
      await fetchProjects();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Không thể cập nhật ngưỡng duyệt Segmentation.' });
      } else {
        console.error('Lỗi cập nhật minSegmentationRaters:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server!' });
      }
    } finally {
      setIsSavingMinRaters(false);
    }
  };

  const handleSaveAccess = async () => {
    if (!selectedProject || !selectedUser) {
      toast.warning('Vui lòng chọn dự án và người dùng.');
      return;
    }

    if (savedParts.length === 0) {
      toast.warning('Dự án này chưa có ảnh để chia phần.');
      return;
    }

    if (selectedPartIds.length === 0) {
      toast.warning('Vui lòng chọn ít nhất một phần của dự án.');
      return;
    }

    setIsSavingAccess(true);
    const toastId = toast.loading('Đang cập nhật quyền theo phần...');
    try {
      await requestJson(`/projects/${selectedProject._id}/access`, {
        method: 'PUT',
        body: JSON.stringify({
          userId: selectedUser._id,
          partIds: selectedPartIds
        })
      });

      toast.update(toastId, { type: 'success', message: 'Đã cập nhật quyền theo phần cho người dùng.' });
      await fetchUsers();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Không thể cập nhật quyền theo phần.' });
      } else {
        console.error('Lỗi cập nhật quyền theo phần:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server!' });
      }
    } finally {
      setIsSavingAccess(false);
    }
  };

  return {
    datasets,
    users,
    selectedProjectId,
    setSelectedProjectId,
    selectedProject,
    selectedUserId,
    setSelectedUserId,
    selectedUser,
    newDatasetName,
    setNewDatasetName,
    newTaskTypes,
    setNewTaskTypes,
    taskTypeFilter,
    setTaskTypeFilter,
    newMinSegmentationRaters,
    setNewMinSegmentationRaters,
    isLoading,
    isSavingTaskTypes,
    isSavingMinRaters,
    editingId,
    editName,
    setEditName,
    savingEditId,
    deletingProjectId,
    splitMode,
    setSplitMode,
    imagesPerPart,
    evenPartCount,
    splitRatiosDraft,
    ratiosAreValid,
    previewParts,
    savedParts,
    splitHasEmptyParts,
    isSplitConfigChanged,
    savedDiffersFromPreview,
    selectedPartIds,
    isSavingSplit,
    isSavingAccess,
    startEditing,
    cancelEditing,
    handleSelectProject,
    handleAddDataset,
    handleEditDataset,
    handleDeleteDataset,
    handleAddRatioPart,
    handleEvenSplit,
    handleRemoveRatioPart,
    handleChangeRatio,
    handleChangeImageCountMode,
    handleChangeEvenPartCount,
    handleSaveSplit,
    handleSaveTaskTypes,
    handleSaveMinRaters,
    handleTogglePart,
    handleSaveAccess
  };
}
