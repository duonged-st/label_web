import { Loader2, UploadCloud } from 'lucide-react';
import { ACCEPTED_FILE_TYPES } from '../utils/modelValidation';

export default function ModelUploadForm({
  uploadForm,
  selectedFile,
  selectedLabelFile,
  fileError,
  isUploading,
  uploadProgress,
  modelFileInputRef,
  labelFileInputRef,
  onInputChange,
  onFileSelect,
  onLabelFileSelect,
  onSubmit
}) {
  return (
    <section className="xl:col-span-1 bg-white border border-gray-200 rounded-lg p-4 shadow-sm">
      <h2 className="font-bold text-gray-800 mb-4 flex items-center gap-2">
        <UploadCloud className="w-5 h-5 text-blue-600" />
        Upload model mới
      </h2>

      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Tên model *</label>
          <input
            type="text"
            value={uploadForm.name}
            onChange={(e) => onInputChange('name', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
            placeholder="VD: YOLOv8-seg"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">dbVersion *</label>
          <input
            type="text"
            value={uploadForm.dbVersion}
            onChange={(e) => onInputChange('dbVersion', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
            placeholder="VD: 1.0.0"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Mô tả</label>
          <textarea
            value={uploadForm.description}
            onChange={(e) => onInputChange('description', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
            rows={3}
            placeholder="Mô tả ngắn về model"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">File model *</label>
          <input
            ref={modelFileInputRef}
            type="file"
            onChange={onFileSelect}
            accept={ACCEPTED_FILE_TYPES}
            className="w-full text-sm text-gray-700 file:mr-3 file:px-3 file:py-2 file:rounded file:border-0 file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
          />
          {fileError && <p className="text-xs text-red-600 mt-1">{fileError}</p>}
          {selectedFile && !fileError && (
            <p className="text-xs text-green-600 mt-1 truncate">✓ Đã chọn: {selectedFile.name}</p>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">File nhãn (label.json - Tùy chọn)</label>
          <input
            ref={labelFileInputRef}
            type="file"
            onChange={onLabelFileSelect}
            accept=".json"
            className="w-full text-sm text-gray-700 file:mr-3 file:px-3 file:py-2 file:rounded file:border-0 file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
          />
          {selectedLabelFile && (
            <p className="text-xs text-green-600 mt-1 truncate">✓ Đã chọn file nhãn: {selectedLabelFile.name}</p>
          )}
        </div>

        {isUploading && uploadProgress && (
          <div role="status" className="rounded-md border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900 animate-fade-up">
            <div className="flex items-center justify-between mb-1.5 font-medium">
              <span>
                {uploadProgress.phase === 'processing'
                  ? 'Đã gửi xong — Đang chờ máy chủ lưu model...'
                  : `Đang tải file model (${uploadProgress.percent}%)...`}
              </span>
              <span className="font-mono">
                {uploadProgress.phase === 'processing' ? 'Đang lưu' : `${uploadProgress.percent}%`}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-blue-200">
              {uploadProgress.phase === 'processing' ? (
                <div className="h-full rounded-full bg-blue-600 animate-indeterminate" />
              ) : (
                <div
                  className="h-full rounded-full bg-blue-600 transition-all duration-200"
                  style={{ width: `${Math.max(5, uploadProgress.percent)}%` }}
                />
              )}
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={isUploading}
          className="w-full flex justify-center items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors disabled:opacity-60"
        >
          {isUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
          {isUploading ? 'Đang tải và chờ lưu...' : 'Upload model'}
        </button>
      </form>
    </section>
  );
}
