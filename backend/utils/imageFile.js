const path = require('path');

const UUID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(.+)$/i;

const SAFE_IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff'
};

const SAFE_IMAGE_MIME_SET = new Set(Object.values(SAFE_IMAGE_MIME_BY_EXT));

const getSafeImageContentType = (filename, fallbackContentType = '') => {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (SAFE_IMAGE_MIME_BY_EXT[ext]) return SAFE_IMAGE_MIME_BY_EXT[ext];
  const normalizedFallback = String(fallbackContentType || '').split(';')[0].trim().toLowerCase();
  if (SAFE_IMAGE_MIME_SET.has(normalizedFallback)) return normalizedFallback;
  return 'application/octet-stream';
};

const getImageDisplayName = (image) => {
  const name = String(image?.filename || '').trim();
  if (!name) return 'Unknown';
  // Older images stored the MinIO key in filename.
  return !image?.storageKey ? (name.match(UUID_PREFIX)?.[1] || name) : name;
};

const getImageObjectName = (image) => {
  if (image?.storageKey) return image.storageKey;
  if (image?.path) {
    const name = String(image.path).split('/').pop();
    if (name) return name;
  }
  // Fallback for older records without a path.
  return image?.filename || null;
};

module.exports = { getImageDisplayName, getImageObjectName, getSafeImageContentType };
