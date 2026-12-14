import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requestJson } from '../../../utils/api';
import { toast } from '../../../utils/toast';
import { uploadFormDataWithProgress } from '../../../utils/uploadWithProgress';
import {
  EMPTY_UPLOAD_FORM,
  computeAssignmentDraft,
  computeModelUsage,
  getChangedProjectAssignments,
  isJsonLabelFile,
  parseLabelMapInput,
  validateModelFileExtension
} from '../utils/modelValidation';

export function useModelManagement() {
  const [models, setModels] = useState([]);
  const [projects, setProjects] = useState([]);
  const [uploadForm, setUploadForm] = useState(EMPTY_UPLOAD_FORM);
  const [selectedFile, setSelectedFile] = useState(null);
  const [selectedLabelFile, setSelectedLabelFile] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [deletingModelId, setDeletingModelId] = useState(null);
  const [isSavingAssignments, setIsSavingAssignments] = useState(false);
  const [assignmentDraft, setAssignmentDraft] = useState({});
  const [loadingModelId, setLoadingModelId] = useState(null);
  const [loadedModels, setLoadedModels] = useState(new Set());
  const [fileError, setFileError] = useState('');
  const [editingModelId, setEditingModelId] = useState(null);
  const [editModelForm, setEditModelForm] = useState({ name: '', dbVersion: '', description: '', labelMapStr: '' });
  const [isSavingModelEdit, setIsSavingModelEdit] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [hasLoadedData, setHasLoadedData] = useState(false);

  const modelFileInputRef = useRef(null);
  const labelFileInputRef = useRef(null);
  const fetchControllerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  const modelUsage = useMemo(() => computeModelUsage(models, projects), [models, projects]);

  const fetchData = useCallback(async () => {
    fetchControllerRef.current?.abort();
    const controller = new AbortController();
    fetchControllerRef.current = controller;
    const requestSeq = ++requestSeqRef.current;

    setIsLoading(true);
    setLoadError('');
    try {
      const [modelData, projectData] = await Promise.all([
        requestJson('/ai-models', { signal: controller.signal }),
        requestJson('/projects', { signal: controller.signal })
      ]);

      if (controller.signal.aborted || !isMountedRef.current || requestSeq !== requestSeqRef.current) return;

      if (!Array.isArray(modelData) || !Array.isArray(projectData)) {
        throw new Error('Dữ liệu model hoặc dự án không hợp lệ.');
      }

      setModels(modelData);
      setProjects(projectData);
      setAssignmentDraft(computeAssignmentDraft(projectData));
      setHasLoadedData(true);
      setLoadError('');
    } catch (error) {
      if (error.name === 'AbortError' || controller.signal.aborted || !isMountedRef.current || requestSeq !== requestSeqRef.current) {
        return;
      }
      const message = error.status
        ? (error.message || 'Không thể tải dữ liệu model và dự án.')
        : 'Không thể tải dữ liệu model và dự án.';
      console.error('Lỗi tải dữ liệu model management:', error);
      setLoadError(message);
      toast.error(message);
    } finally {
      if (!controller.signal.aborted && isMountedRef.current && requestSeq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    fetchData();
    return () => {
      isMountedRef.current = false;
      fetchControllerRef.current?.abort();
    };
  }, [fetchData]);

  const handleUploadInputChange = (key, value) => {
    setUploadForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleFileSelect = (e) => {
    const file = e.target.files?.[0] || null;
    const validation = validateModelFileExtension(file);
    setFileError(validation.error);
    if (file && !validation.valid) {
      setSelectedFile(null);
      e.target.value = '';
      return;
    }
    setSelectedFile(file);
  };

  const handleLabelFileSelect = (e) => {
    const file = e.target.files?.[0] || null;
    if (file && !isJsonLabelFile(file)) {
      toast.warning('Chỉ chấp nhận file nhãn định dạng .json');
      e.target.value = '';
      setSelectedLabelFile(null);
      return;
    }
    setSelectedLabelFile(file);
  };

  const loadModel = async (modelId, minioPath) => {
    setLoadingModelId(modelId);
    const toastId = toast.loading('Đang nạp model vào bộ nhớ AI service...');
    try {
      await requestJson(`/ai-models/${modelId}/load`, {
        method: 'POST',
        body: JSON.stringify({ minio_path: minioPath })
      });

      setLoadedModels((prev) => new Set([...prev, String(modelId)]));
      toast.update(toastId, { type: 'success', message: 'Model đã load thành công!' });
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: `Lỗi load model: ${error.message || 'Không biết lý do'}` });
      } else {
        console.error('Lỗi load model:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể load model. Kiểm tra AI service có chạy không.' });
      }
    } finally {
      setLoadingModelId(null);
    }
  };

  const unloadModel = async (modelId, minioPath) => {
    setLoadingModelId(modelId);
    const toastId = toast.loading('Đang nạp model vào bộ nhớ AI service...');
    try {
      await requestJson(`/ai-models/${modelId}/unload`, {
        method: 'POST',
        body: JSON.stringify({ minio_path: minioPath })
      });

      setLoadedModels((prev) => {
        const newSet = new Set(prev);
        newSet.delete(String(modelId));
        return newSet;
      });
      toast.update(toastId, { type: 'success', message: 'Model đã giải phóng khỏi bộ nhớ!' });
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: `Lỗi unload model: ${error.message || 'Không biết lý do'}` });
      } else {
        console.error('Lỗi unload model:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể unload model.' });
      }
    } finally {
      setLoadingModelId(null);
    }
  };

  const handleUploadModel = async (event) => {
    event.preventDefault();

    if (!uploadForm.name.trim() || !uploadForm.dbVersion.trim()) {
      toast.warning('Vui lòng nhập tên model và phiên bản dbVersion.');
      return;
    }

    if (!selectedFile) {
      toast.warning('Vui lòng chọn file model để upload.');
      return;
    }

    const validation = validateModelFileExtension(selectedFile);
    setFileError(validation.error);
    if (!validation.valid) {
      toast.error('Loại file không được phép. ' + validation.error);
      return;
    }

    setIsUploading(true);
    setUploadProgress({ phase: 'uploading', percent: 0 });
    const toastId = toast.loading(`Đang tải model "${uploadForm.name.trim()}" lên máy chủ...`);
    try {
      const token = localStorage.getItem('token');
      const formData = new FormData();
      formData.append('name', uploadForm.name.trim());
      formData.append('dbVersion', uploadForm.dbVersion.trim());
      formData.append('description', uploadForm.description.trim());
      formData.append('modelFile', selectedFile);
      if (selectedLabelFile) {
        formData.append('labelFile', selectedLabelFile);
      }

      const { ok, data } = await uploadFormDataWithProgress('/api/ai-models/upload', formData, {
        token,
        onProgress: (progress) => {
          setUploadProgress(progress);
          toast.update(toastId, {
            type: 'loading',
            message: progress.phase === 'processing'
              ? 'Đã gửi file model — Đang chờ máy chủ lưu vào kho lưu trữ...'
              : `Đang tải model lên máy chủ (${progress.percent}%)...`
          });
        }
      });

      if (!ok) {
        toast.update(toastId, { type: 'error', message: data?.message || 'Upload model thất bại.' });
        return;
      }

      toast.update(toastId, { type: 'success', message: 'Upload model thành công!' });
      setUploadForm(EMPTY_UPLOAD_FORM);
      setSelectedFile(null);
      setSelectedLabelFile(null);
      if (modelFileInputRef.current) modelFileInputRef.current.value = '';
      if (labelFileInputRef.current) labelFileInputRef.current.value = '';
      await fetchData();
    } catch (error) {
      console.error('Lỗi upload model:', error);
      toast.update(toastId, { type: 'error', message: 'Không thể upload model. Vui lòng thử lại.' });
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const handleStartEditModel = (model) => {
    setEditingModelId(model._id);
    setEditModelForm({
      name: model.name,
      dbVersion: model.dbVersion,
      description: model.description || '',
      labelMapStr: model.labelMap ? JSON.stringify(model.labelMap, null, 2) : ''
    });
  };

  const handleCancelEditModel = () => {
    setEditingModelId(null);
  };

  const handleSaveModelEdit = async (modelId) => {
    if (!editModelForm.name.trim() || !editModelForm.dbVersion.trim()) {
      toast.warning('Tên model và dbVersion không được để trống.');
      return;
    }

    let labelMap = null;
    try {
      labelMap = parseLabelMapInput(editModelForm.labelMapStr);
    } catch (err) {
      toast.error('Cú pháp JSON cấu hình nhãn không hợp lệ: ' + err.message);
      return;
    }

    setIsSavingModelEdit(true);
    const toastId = toast.loading('Đang cập nhật thông tin model...');
    try {
      await requestJson(`/ai-models/${modelId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editModelForm.name.trim(),
          dbVersion: editModelForm.dbVersion.trim(),
          description: editModelForm.description.trim(),
          labelMap
        })
      });

      toast.update(toastId, { type: 'success', message: 'Cập nhật model thành công!' });
      setEditingModelId(null);
      await fetchData();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Cập nhật model thất bại.' });
      } else {
        console.error('Lỗi cập nhật model:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server.' });
      }
    } finally {
      setIsSavingModelEdit(false);
    }
  };

  const handleDeleteModel = async (modelId, modelName) => {
    if (!window.confirm(`Bạn có chắc muốn xóa model "${modelName}"? Thao tác này sẽ gỡ gán model khỏi tất cả dự án đang liên kết.`)) {
      return;
    }

    setDeletingModelId(modelId);
    const toastId = toast.loading(`Đang xóa model "${modelName}"...`);

    try {
      await requestJson(`/ai-models/${modelId}`, { method: 'DELETE' });

      toast.update(toastId, { type: 'success', message: 'Đã xóa model thành công!' });
      setLoadedModels((prev) => {
        const next = new Set(prev);
        next.delete(String(modelId));
        return next;
      });
      await fetchData();
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Xóa model thất bại.' });
      } else {
        console.error('Lỗi xóa model:', error);
        toast.update(toastId, { type: 'error', message: 'Không thể kết nối đến server.' });
      }
    } finally {
      setDeletingModelId(null);
    }
  };

  const handleChangeProjectModel = (projectId, modelId) => {
    setAssignmentDraft((prev) => ({ ...prev, [projectId]: modelId }));
  };

  const changedProjects = useMemo(
    () => getChangedProjectAssignments(projects, assignmentDraft),
    [projects, assignmentDraft]
  );
  const hasAssignmentChanges = changedProjects.length > 0;

  const saveAssignments = async () => {
    if (!hasAssignmentChanges) {
      toast.info('Chưa có thay đổi để lưu.');
      return;
    }

    setIsSavingAssignments(true);
    const toastId = toast.loading('Đang lưu gán model cho các dự án...');
    try {
      for (const project of changedProjects) {
        const projectId = String(project._id);
        const aiModelId = assignmentDraft[projectId] || null;
        try {
          await requestJson(`/projects/${projectId}/ai-model`, {
            method: 'PUT',
            body: JSON.stringify({ aiModelId })
          });
        } catch (error) {
          if (error.status) {
            throw new Error(error.message || `Lưu gán model thất bại cho dự án ${project.name}`);
          }
          throw error;
        }
      }

      toast.update(toastId, { type: 'success', message: 'Đã cập nhật gán model cho dự án thành công!' });
      await fetchData();
    } catch (error) {
      console.error('Lỗi lưu gán model:', error);
      toast.update(toastId, { type: 'error', message: error.message || 'Lỗi khi lưu gán model cho dự án.' });
    } finally {
      setIsSavingAssignments(false);
    }
  };

  return {
    models,
    projects,
    uploadForm,
    selectedFile,
    selectedLabelFile,
    fileError,
    isLoading,
    loadError,
    hasLoadedData,
    isUploading,
    uploadProgress,
    deletingModelId,
    isSavingAssignments,
    assignmentDraft,
    hasAssignmentChanges,
    loadingModelId,
    loadedModels,
    editingModelId,
    editModelForm,
    setEditModelForm,
    isSavingModelEdit,
    modelUsage,
    modelFileInputRef,
    labelFileInputRef,
    handleUploadInputChange,
    handleFileSelect,
    handleLabelFileSelect,
    handleUploadModel,
    loadModel,
    unloadModel,
    handleStartEditModel,
    handleCancelEditModel,
    handleSaveModelEdit,
    handleDeleteModel,
    handleChangeProjectModel,
    saveAssignments,
    retryFetch: fetchData
  };
}
