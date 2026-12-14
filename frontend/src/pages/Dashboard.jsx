import { useEffect, useRef, useState } from 'react';
import { useSelectableList } from '../utils/api';
import { useSearchParams } from 'react-router-dom';
import Navigation from '../components/Navigation';
import { Upload, X, Folder, Loader2, CheckCircle2, Trash2 } from 'lucide-react';
import { toast } from '../utils/toast';
import { uploadFormDataWithProgress } from '../utils/uploadWithProgress';

function UploadPreview({ file }) {
  const imageRef = useRef(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    imageRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return <img ref={imageRef} alt={file.name} loading="lazy" className="w-full h-32 object-cover rounded mb-2" />;
}

export default function Dashboard() {
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [params] = useSearchParams();
  const [projects, selectedProjectId, setSelectedProjectId] = useSelectableList('/projects', undefined, params.get('project') || '');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [uploadSuccess, setUploadSuccess] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const addImageFiles = (fileList) => {
    const imageFiles = Array.from(fileList || []).filter((file) =>
      file.type ? file.type.startsWith('image/') : /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(file.name)
    );
    if (!imageFiles.length) {
      toast.warning('Không tìm thấy tệp ảnh hợp lệ.');
      return;
    }
    setSelectedFiles((prev) => [...prev, ...imageFiles]);
    setUploadSuccess('');
    setUploadError('');
  };

  const handleFileSelect = (e) => {
    if (e.target.files?.length) {
      addImageFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleFolderSelect = (e) => {
    if (e.target.files?.length) {
      addImageFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (isUploading) return;
    if (e.dataTransfer?.files?.length) {
      addImageFiles(e.dataTransfer.files);
    }
  };

  const removeFile = (index) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleUpload = async () => {
    if (isUploading || selectedFiles.length === 0) return;
    setUploadSuccess('');
    if (!selectedProjectId) {
      const msg = 'Vui lòng chọn dự án.';
      setUploadError(msg);
      toast.warning(msg);
      return;
    }

    const totalFiles = selectedFiles.length;
    setUploadError('');
    setIsUploading(true);
    setUploadProgress({ phase: 'uploading', percent: 0 });
    const toastId = toast.loading(`Đang chuẩn bị tải ${totalFiles} ảnh lên máy chủ...`);

    try {
      const formData = new FormData();
      selectedFiles.forEach((file) => {
        formData.append('images', file);
      });
      formData.append('projectId', selectedProjectId);
      const token = localStorage.getItem('token');

      const { ok, data } = await uploadFormDataWithProgress('/api/upload', formData, {
        token,
        onProgress: (progress) => {
          setUploadProgress(progress);
          if (progress.phase === 'processing') {
            toast.update(toastId, {
              type: 'loading',
              message: `Đã gửi ${totalFiles} ảnh — Đang chờ máy chủ lưu vào kho lưu trữ...`
            });
          } else {
            toast.update(toastId, {
              type: 'loading',
              message: `Đang tải ${totalFiles} ảnh lên máy chủ (${progress.percent}%)...`
            });
          }
        }
      });

      if (ok && data) {
        const projectName = projects.find((project) => project._id === selectedProjectId)?.name;
        const msg = `Đã tải ${totalFiles} ảnh vào dự án${projectName ? ` ${projectName}` : ''}.`;
        setUploadSuccess(msg);
        setSelectedFiles([]);
        toast.update(toastId, { type: 'success', message: msg });
      } else {
        const errMsg = data?.message || 'Không thể tải ảnh lên. Hãy thử lại.';
        setUploadError(errMsg);
        toast.update(toastId, { type: 'error', message: errMsg });
      }
    } catch (error) {
      console.error('Lỗi kết nối:', error);
      const errMsg = 'Không thể kết nối đến máy chủ.';
      setUploadError(errMsg);
      toast.update(toastId, { type: 'error', message: errMsg });
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  return (
    <div className="flex min-h-screen bg-gray-50">
      <Navigation />
      <main className="flex-1 p-6 animate-fade-in">
        <h1 className="text-2xl font-bold mb-6 text-gray-800">Upload ảnh</h1>

        <div className="bg-white border border-gray-200 rounded-lg p-6 mb-6 shadow-sm">
          <label className="block mb-4">
            <span className="text-sm font-medium mb-2 block text-gray-700">Chọn dự án</span>
            <select
              value={selectedProjectId}
              disabled={isUploading}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="w-full md:w-72 px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:border-blue-500 transition-colors disabled:bg-gray-100"
            >
              <option value="">-- Chọn dự án --</option>
              {projects.map((project) => (
                <option key={project._id} value={project._id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isUploading) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-lg p-12 text-center mb-2 transition-all duration-200 ${
              isDragging
                ? 'border-blue-500 bg-blue-50/70 scale-[1.01]'
                : 'border-gray-300 hover:border-gray-400'
            }`}
          >
            <Upload className={`w-12 h-12 mx-auto mb-4 transition-transform duration-200 ${isDragging ? 'text-blue-500 -translate-y-1' : 'text-gray-400'}`} />
            <p className="text-gray-600 mb-4">
              {isDragging ? 'Thả ảnh vào đây để thêm' : 'Kéo thả ảnh vào đây hoặc nhấn để chọn'}
            </p>
            <div className={`flex flex-wrap gap-3 justify-center ${isUploading ? 'opacity-50 pointer-events-none' : ''}`}>
              <input
                type="file"
                multiple
                accept="image/*"
                onChange={handleFileSelect}
                disabled={isUploading}
                className="hidden"
                id="file-upload"
              />
              <label
                htmlFor="file-upload"
                className="inline-block px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-md cursor-pointer transition-colors shadow-sm"
              >
                Chọn ảnh
              </label>
              <input
                type="file"
                multiple
                accept="image/*"
                onChange={handleFolderSelect}
                disabled={isUploading}
                className="hidden"
                id="folder-upload"
                webkitdirectory=""
                directory=""
              />
              <label
                htmlFor="folder-upload"
                className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-md cursor-pointer transition-colors shadow-sm"
              >
                <Folder className="w-4 h-4" />
                Chọn thư mục
              </label>
            </div>
          </div>
        </div>

        {isUploading && (
          <div
            role="status"
            aria-live="polite"
            className="mb-6 rounded-lg border border-blue-200 bg-blue-50 px-5 py-4 shadow-sm animate-fade-up"
          >
            <div className="flex items-center justify-between gap-3 mb-2">
              <div className="flex items-center gap-2.5 text-sm font-semibold text-blue-900">
                <Loader2 aria-hidden="true" className="w-5 h-5 text-blue-600 motion-safe:animate-spin shrink-0" />
                <span>
                  {uploadProgress?.phase === 'processing'
                    ? `Đã gửi ${selectedFiles.length} ảnh — Đang chờ máy chủ lưu vào bộ lưu trữ và cơ sở dữ liệu...`
                    : `Đang tải ${selectedFiles.length} ảnh lên máy chủ (${uploadProgress?.percent ?? 0}%) — Vui lòng chờ...`}
                </span>
              </div>
              <span className="text-xs font-mono font-semibold text-blue-700 shrink-0">
                {uploadProgress?.phase === 'processing' ? 'Đang xử lý' : `${uploadProgress?.percent ?? 0}%`}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-blue-200/80">
              {uploadProgress?.phase === 'processing' ? (
                <div className="h-full rounded-full bg-blue-600 animate-indeterminate" />
              ) : (
                <div
                  className="h-full rounded-full bg-blue-600 transition-all duration-200"
                  style={{ width: `${Math.max(4, uploadProgress?.percent ?? 0)}%` }}
                />
              )}
            </div>
          </div>
        )}

        <div role="status">
          {uploadSuccess && (
            <p className="mb-4 flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 animate-fade-up">
              <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0" />
              <span>{uploadSuccess}</span>
            </p>
          )}
        </div>
        {uploadError && (
          <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 animate-fade-up">
            {uploadError}
          </p>
        )}

        {selectedFiles.length > 0 && (
          <div className="bg-white border border-gray-200 rounded-lg p-6 mb-6 shadow-sm animate-fade-up">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <h2 className="font-bold text-gray-800">Đã chọn {selectedFiles.length} ảnh</h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedFiles([])}
                  disabled={isUploading}
                  className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-600 hover:bg-gray-100 disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                  Bỏ chọn hết
                </button>
                <button
                  type="button"
                  onClick={handleUpload}
                  disabled={isUploading}
                  className="inline-flex items-center gap-2 rounded-md bg-green-600 hover:bg-green-700 px-6 py-2 text-sm font-medium text-white disabled:cursor-wait disabled:bg-green-700/80 transition-all shadow-sm"
                >
                  {isUploading && <Loader2 aria-hidden="true" className="w-4 h-4 motion-safe:animate-spin" />}
                  {isUploading ? 'Đang tải và chờ lưu…' : `Upload ${selectedFiles.length} ảnh`}
                </button>
              </div>
            </div>
            <div aria-busy={isUploading} className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {selectedFiles.map((file, index) => (
                <div
                  key={`${file.name}-${file.size}-${index}`}
                  className="relative border border-gray-200 rounded-md p-2 bg-white hover:shadow-sm transition-shadow"
                >
                  <UploadPreview file={file} />
                  <p className="text-xs truncate text-gray-700" title={file.name}>{file.name}</p>
                  <button
                    type="button"
                    aria-label={`Bỏ ảnh ${file.name}`}
                    onClick={() => removeFile(index)}
                    disabled={isUploading}
                    className="absolute top-1.5 right-1.5 p-1 bg-red-500/90 hover:bg-red-600 text-white rounded-md disabled:opacity-50 transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
