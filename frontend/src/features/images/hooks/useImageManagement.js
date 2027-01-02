import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { watchDraftImages } from '../../segmentation/utils/segmentationDraft';
import { requestJson, useSelectableList } from '../../../utils/api';
import { getProjectTaskTypes } from '../../../utils/projectTaskTypes';
import { toast } from '../../../utils/toast';
import {
  buildImagesQueryString,
  collectLabelOptions,
  collectPartOptions,
  readCurrentRole
} from '../utils/imageStatus';

export function useImageManagement() {
  const [images, setImages] = useState([]);
  const [projects] = useSelectableList('/projects');
  const [isLoading, setIsLoading] = useState(false);
  const [currentRole] = useState(readCurrentRole);
  const [stats, setStats] = useState({ total: 0 });
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterAnnotationType, setFilterAnnotationType] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [searchParams] = useSearchParams();
  const [filterCategory, setFilterCategory] = useState(searchParams.get('project') || 'all');
  const [filterPart, setFilterPart] = useState(() => (
    searchParams.get('project') ? (searchParams.get('part') || 'all') : 'all'
  ));
  const [drafts, setDrafts] = useState(new Set());
  const [assignment, setAssignment] = useState(null);
  const [filterLabel, setFilterLabel] = useState('all');
  const [selectedImages, setSelectedImages] = useState([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);
  const [loadError, setLoadError] = useState('');
  const requestSeqRef = useRef(0);
  const isAdmin = currentRole === 'admin';

  useEffect(() => {
    if (!images.length) {
      setDrafts(new Set());
      return undefined;
    }
    let active = true;
    const stop = watchDraftImages(images, (ids) => {
      if (active) setDrafts(ids);
    }).catch(() => null);
    return () => {
      active = false;
      stop.then((dispose) => dispose?.());
    };
  }, [images]);

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [String(project._id), project])),
    [projects]
  );

  const labelOptions = useMemo(
    () => collectLabelOptions(projects, filterCategory, filterAnnotationType),
    [projects, filterCategory, filterAnnotationType]
  );

  const partOptions = useMemo(
    () => collectPartOptions(projects, filterCategory, isAdmin),
    [projects, filterCategory, isAdmin]
  );

  // Debounce 350ms for server-side search and reset to page 1 on change
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed === debouncedSearch) return undefined;
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchQuery, debouncedSearch]);

  useEffect(() => {
    const controller = new AbortController();
    const requestSeq = ++requestSeqRef.current;

    const loadImages = async () => {
      setIsLoading(true);
      setLoadError('');
      try {
        const queryString = buildImagesQueryString({
          page,
          filterAnnotationType,
          filterStatus,
          filterCategory,
          filterPart,
          filterLabel,
          debouncedSearch,
          isAdmin
        });

        const data = await requestJson(`/images?${queryString}`, {
          signal: controller.signal
        });
        if (controller.signal.aborted || requestSeq !== requestSeqRef.current) return;

        const nextTotalPages = Math.max(1, data.totalPages || 0);
        if (page > nextTotalPages) {
          setPage(nextTotalPages);
          return;
        }
        setImages(data.images || []);
        setTotalPages(nextTotalPages);
        setStats({ total: data.totalImages || 0 });
        setLoadError('');
      } catch (error) {
        if (error.name === 'AbortError' || controller.signal.aborted || requestSeq !== requestSeqRef.current) {
          return;
        }
        console.error('Lỗi tải danh sách ảnh:', error);
        setImages([]);
        setSelectedImages([]);
        setAssignment(null);
        setDrafts(new Set());
        setTotalPages(1);
        setStats({ total: 0 });
        setLoadError(
          error.status
            ? (error.message || 'Không thể tải danh sách ảnh.')
            : 'Không thể kết nối đến server để tải danh sách ảnh.'
        );
      } finally {
        if (!controller.signal.aborted && requestSeq === requestSeqRef.current) {
          setIsLoading(false);
        }
      }
    };

    loadImages();
    setSelectedImages([]);
    return () => controller.abort();
  }, [page, filterAnnotationType, filterStatus, filterCategory, filterPart, filterLabel, debouncedSearch, isAdmin, reloadTick]);

  const handleRetryLoad = () => {
    setReloadTick((v) => v + 1);
  };

  const handleClearSearch = () => {
    setSearchQuery('');
    if (debouncedSearch !== '') {
      setDebouncedSearch('');
    }
    setPage(1);
  };

  const handleAnnotationTypeChange = (value) => {
    setFilterAnnotationType(value);
    setFilterStatus('all');
    setFilterLabel('all');
    setPage(1);
  };

  const handleStatusChange = (value) => {
    setFilterStatus(value);
    setPage(1);
  };

  const handleCategoryChange = (value) => {
    setFilterCategory(value);
    setFilterPart('all');
    setFilterLabel('all');
    if (value !== 'all') {
      const targetProject = projectsById.get(String(value));
      if (targetProject) {
        const types = getProjectTaskTypes(targetProject);
        if (filterAnnotationType !== 'all' && !types.includes(filterAnnotationType)) {
          setFilterAnnotationType('all');
          setFilterStatus('all');
        }
      }
    }
    setPage(1);
  };

  const handlePartChange = (value) => {
    setFilterPart(value);
    setPage(1);
  };

  const handleLabelChange = (value) => {
    setFilterLabel(value);
    setPage(1);
  };

  const toggleImageSelection = (id) => {
    setSelectedImages((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const handleOpenAssignment = () => {
    const rows = images.filter((image) => selectedImages.includes(image._id));
    const project = rows[0]?.projectId;
    if (!project?._id || rows.some((row) => row.deletionPending || row.projectId?._id !== project._id)) {
      toast.warning('Chọn ảnh cùng dự án và không nằm trong hàng chờ xóa.');
      return;
    }
    const fullProject = projectsById.get(String(project._id)) || project;
    setAssignment({
      projectId: project._id,
      projectName: project.name,
      taskTypes: getProjectTaskTypes(fullProject),
      imageIds: selectedImages
    });
  };

  const handleCloseAssignment = () => {
    setAssignment(null);
  };

  const handleAssignmentCreated = () => {
    setSelectedImages([]);
    setAssignment(null);
  };

  const handleDeleteSelected = async () => {
    if (!window.confirm(`Bạn có chắc chắn muốn xóa vĩnh viễn ${selectedImages.length} ảnh này khỏi hệ thống?`)) return;
    const toastId = toast.loading(`Đang xóa ${selectedImages.length} ảnh...`);

    setIsLoading(true);
    try {
      const results = await Promise.allSettled(
        selectedImages.map((id) => requestJson(`/images/${id}`, { method: 'DELETE' }))
      );
      const failedCount = results.filter((result) => result.status === 'rejected').length;
      if (failedCount > 0) {
        toast.update(toastId, { type: 'warning', message: `${failedCount} ảnh chưa xóa được. Vui lòng thử lại.` });
      } else {
        toast.update(toastId, { type: 'success', message: 'Đã xóa ảnh thành công!' });
      }
      setSelectedImages([]);
      setReloadTick((v) => v + 1);
    } catch (error) {
      console.error('Lỗi khi xóa ảnh:', error);
      toast.update(toastId, { type: 'error', message: 'Có lỗi xảy ra khi xóa ảnh.' });
      setIsLoading(false);
    }
  };

  const handleDeleteAllByProject = async () => {
    if (filterCategory === 'all') {
      toast.warning('Vui lòng chọn một dự án cụ thể trước khi xóa tất cả ảnh.');
      return;
    }
    const selectedProject = projects.find((p) => p._id === filterCategory);
    const projectName = selectedProject?.name || 'dự án đã chọn';
    if (!window.confirm(`Bạn có chắc chắn muốn xóa TOÀN BỘ ảnh của ${projectName}?`)) return;
    const toastId = toast.loading(`Đang xóa toàn bộ ảnh của ${projectName}...`);

    setIsLoading(true);
    try {
      const data = await requestJson(`/images/project/${filterCategory}`, { method: 'DELETE' });
      toast.update(toastId, { type: 'success', message: data.message || 'Đã xóa toàn bộ ảnh của dự án.' });
      setSelectedImages([]);
      setPage(1);
      setReloadTick((v) => v + 1);
    } catch (error) {
      if (error.status) {
        toast.update(toastId, { type: 'error', message: error.message || 'Không thể xóa toàn bộ ảnh của dự án này.' });
        setReloadTick((v) => v + 1);
        return;
      }
      console.error('Lỗi khi xóa toàn bộ ảnh theo dự án:', error);
      toast.update(toastId, { type: 'error', message: 'Có lỗi xảy ra khi xóa toàn bộ ảnh theo dự án.' });
      setIsLoading(false);
    }
  };

  return {
    images,
    projects,
    projectsById,
    isLoading,
    currentRole,
    isAdmin,
    stats,
    searchQuery,
    setSearchQuery,
    filterAnnotationType,
    filterStatus,
    filterCategory,
    filterPart,
    filterLabel,
    labelOptions,
    partOptions,
    drafts,
    assignment,
    selectedImages,
    page,
    totalPages,
    loadError,
    setPage,
    handleRetryLoad,
    handleClearSearch,
    handleAnnotationTypeChange,
    handleStatusChange,
    handleCategoryChange,
    handlePartChange,
    handleLabelChange,
    toggleImageSelection,
    handleOpenAssignment,
    handleCloseAssignment,
    handleAssignmentCreated,
    handleDeleteSelected,
    handleDeleteAllByProject
  };
}
