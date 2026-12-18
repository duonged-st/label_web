const path = require('node:path');
const multer = require('multer');

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff'
]);

const BLOCKED_MIME_PREFIXES = ['text/html', 'application/javascript', 'text/javascript', 'image/svg+xml'];
const BLOCKED_MIME_TYPES = new Set([
  'application/x-msdownload',
  'application/x-executable',
  'application/x-sh',
  'application/x-httpd-php'
]);

function sanitizeUploadFilename(originalName, fallback = 'file') {
  const base = path.basename(String(originalName || '').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[^a-zA-Z0-9._\-\u00C0-\u024F\u1E00-\u1EFF ]+/g, '_')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  return cleaned.slice(0, 180);
}

function createSafeTempStorage(tempDir, fallbackName = 'file') {
  return multer.diskStorage({
    destination: (req, file, cb) => cb(null, tempDir),
    filename: (req, file, cb) => {
      const uniquePrefix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
      cb(null, `${uniquePrefix}-${sanitizeUploadFilename(file.originalname, fallbackName)}`);
    }
  });
}

function isAllowedImageUpload(file) {
  const safeName = sanitizeUploadFilename(file?.originalname || '', '');
  const ext = path.extname(safeName).toLowerCase();
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return false;
  }
  const mime = String(file?.mimetype || '').split(';')[0].trim().toLowerCase();
  if (!mime || mime === 'application/octet-stream') {
    return true;
  }
  if (BLOCKED_MIME_TYPES.has(mime) || BLOCKED_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) {
    return false;
  }
  return mime.startsWith('image/');
}

function handleMulterUpload(middleware) {
  return (req, res, next) => {
    middleware(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ message: 'Tệp tải lên vượt quá dung lượng cho phép.' });
        }
        if (err.code === 'LIMIT_FILE_COUNT') {
          return res.status(400).json({ message: 'Số lượng tệp tải lên vượt quá giới hạn cho phép.' });
        }
        return res.status(400).json({ message: 'Dữ liệu tải lên không hợp lệ.' });
      }
      if (err.status) {
        return res.status(err.status).json({ message: err.message });
      }
      return res.status(400).json({ message: err.message || 'Tệp tải lên không hợp lệ.' });
    });
  };
}

module.exports = {
  ALLOWED_IMAGE_EXTENSIONS,
  sanitizeUploadFilename,
  createSafeTempStorage,
  isAllowedImageUpload,
  handleMulterUpload
};
