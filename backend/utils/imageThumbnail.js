const sharp = require('sharp');

const sizes = new Map([['grid', 480], ['list', 96]]);
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_INPUT_BYTES = 48 * 1024 * 1024;
const MAX_JOBS = 3;
const cache = new Map();
const pending = new Map();
const waiting = [];
let cacheBytes = 0;
let running = 0;

async function renderThumbnail(openStream, size) {
  const stream = await openStream();
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > MAX_INPUT_BYTES) return null;
    chunks.push(chunk);
  }
  const source = Buffer.concat(chunks, length);
  // Only pass known raster formats to the decoder. Other formats use the original route.
  const signature = source.toString('hex', 0, 4);
  if (!signature.startsWith('ffd8ff') && !['89504e47', '47494638', '49492a00', '4d4d002a', '52494646'].includes(signature)) return null;
  try {
    return await sharp(source, { limitInputPixels: 64 * 1024 * 1024 })
      .autoOrient()
      .resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82, effort: 1 })
      .toBuffer();
  } catch {
    return null;
  }
}

// Call only after checking access. Uploads have immutable, unique MinIO object names.
function getThumbnail(objectName, variant, openStream) {
  const size = sizes.get(variant);
  if (!size) return null;
  const key = `${size}:${objectName}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  if (pending.has(key)) return pending.get(key);
  if (waiting.length >= 64) return null;

  const task = (async () => {
    if (running >= MAX_JOBS) await new Promise((resolve) => waiting.push(resolve));
    else running++;
    try {
      const result = await renderThumbnail(openStream, size);
      if (!result) return null;
      while (cache.size >= 2000 || cacheBytes + result.length > MAX_BYTES) {
        const oldest = cache.keys().next().value;
        cacheBytes -= cache.get(oldest).length;
        cache.delete(oldest);
      }
      cache.set(key, result);
      cacheBytes += result.length;
      return result;
    } finally {
      pending.delete(key);
      if (waiting.length) waiting.shift()();
      else running--;
    }
  })();
  pending.set(key, task);
  return task;
}

module.exports = { getThumbnail, isThumbnailVariant: (variant) => sizes.has(variant) };
