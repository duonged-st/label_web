import { useEffect, useState } from 'react';
import { reportIssue } from './activity.js';

const MAX_CACHED_IMAGES = 120;
const MAX_CACHED_BYTES = 64 * 1024 * 1024;
let cachedBytes = 0;

const cache = new Map();
const inflight = new Map();
let activeToken = '';

function currentToken() {
  try {
    return typeof localStorage !== 'undefined' ? (localStorage.getItem('token') || '') : '';
  } catch {
    return '';
  }
}

export function clearAuthImageCache() {
  for (const entry of cache.values()) {
    try {
      URL.revokeObjectURL(entry.url);
    } catch {
      // Ignore revoke errors
    }
  }
  cache.clear();
  cachedBytes = 0;
  for (const job of inflight.values()) job.controller.abort();
  inflight.clear();
  activeToken = '';
}

function ensureTokenSession() {
  const token = currentToken();
  if (token !== activeToken) {
    clearAuthImageCache();
    activeToken = token;
  }
  return token;
}

function trimCache() {
  for (const [key, entry] of cache) {
    if (cache.size <= MAX_CACHED_IMAGES && cachedBytes <= MAX_CACHED_BYTES) break;
    if (entry.refCount > 0) continue;
    cache.delete(key);
    cachedBytes -= entry.size;
    URL.revokeObjectURL(entry.url);
  }
}

export function naturalSize(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error('Không tải được ảnh. Hãy kiểm tra kết nối và định dạng ảnh. Cần chuyển DICOM sang ảnh 2D trước.'));
    image.src = url;
  });
}

function imageFilePath(imageOrId, variant = 'original') {
  const id = typeof imageOrId === 'string' ? imageOrId : imageOrId?._id;
  const query = variant === 'original' ? '' : `?variant=${variant}`;
  return id ? `/api/images/${id}/file${query}` : '';
}

function touchAndAcquireEntry(key, entry) {
  // Refresh LRU order
  cache.delete(key);
  entry.refCount += 1;
  cache.set(key, entry);

  let released = false;
  return {
    url: entry.url,
    release: () => {
      if (released) return;
      released = true;
      const current = cache.get(key);
      if (current === entry && current.refCount > 0) {
        current.refCount -= 1;
        trimCache();
      }
    }
  };
}

async function fetchImage(imageId, variant, token, signal, priority) {
  const options = { headers: { Authorization: `Bearer ${token}` }, signal, priority };
  const load = path => fetch(path, options).catch(error => {
    if (!signal.aborted && error.name !== 'AbortError') reportIssue('image');
    throw error;
  });
  let response = await load(imageFilePath(imageId, variant));
  if (response.status === 415 && variant !== 'original') {
    response = await load(imageFilePath(imageId));
  }
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.message || `Không tải được ảnh (${response.status}).`);
  }
  return response.blob();
}

export async function acquireImageBlobUrl(imageId, signal, variant = 'original', priority = 'auto') {
  if (!imageId) throw new Error('Thiếu mã ảnh để tải.');
  signal?.throwIfAborted();
  const token = ensureTokenSession();
  if (!token) throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  const key = imageFilePath(String(imageId), variant);
  const existing = cache.get(key);
  if (existing) return touchAndAcquireEntry(key, existing);

  let job = inflight.get(key);
  if (!job) {
    const controller = new AbortController();
    job = { controller, consumers: 0, promise: fetchImage(imageId, variant, token, controller.signal, priority) };
    inflight.set(key, job);
  }

  // A thumbnail, an open editor or a prefetch may have multiple subscribers.
  job.consumers++;
  let cancel;
  try {
    const blob = await new Promise((resolve, reject) => {
      cancel = () => reject(new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', cancel, { once: true });
      job.promise.then(resolve, reject);
    });
    signal?.throwIfAborted();
    job.controller.signal.throwIfAborted();
    if (currentToken() !== token) throw new Error('Phiên đăng nhập đã thay đổi.');
    let entry = cache.get(key);
    if (!entry) {
      entry = { url: URL.createObjectURL(blob), refCount: 0, size: blob.size };
      cachedBytes += blob.size;
    }
    const asset = touchAndAcquireEntry(key, entry);
    trimCache();
    return asset;
  } finally {
    signal?.removeEventListener('abort', cancel);
    job.consumers--;
    if (!job.consumers && inflight.get(key) === job) {
      inflight.delete(key);
      if (signal?.aborted) job.controller.abort();
    }
  }
}

export function usePrefetchImage(imageId) {
  useEffect(() => {
    if (!imageId || navigator.connection?.saveData) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (document.hidden) return;
      acquireImageBlobUrl(imageId, controller.signal, 'original', 'low')
        .then(({ release }) => release())
        .catch(() => {}); // The viewer retries normally if this speculative request fails.
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [imageId]);
}

export function useAuthImageUrl(imageId, enabled = true, variant = 'original') {
  const key = imageFilePath(imageId, variant);
  const [state, setState] = useState({ key: '', url: '', error: '' });

  useEffect(() => {
    if (!enabled || !imageId) return undefined;
    const controller = new AbortController();
    let releaseFn = null;

    acquireImageBlobUrl(imageId, controller.signal, variant, variant === 'original' ? 'high' : 'auto')
      .then(({ url, release }) => {
        if (controller.signal.aborted) {
          release();
          return;
        }
        releaseFn = release;
        setState({ key, url, error: '' });
      })
      .catch((err) => {
        if (err.name !== 'AbortError' && !controller.signal.aborted) {
          setState({ key, url: '', error: err.message || 'Không tải được ảnh.' });
        }
      });

    return () => {
      controller.abort();
      if (releaseFn) releaseFn();
    };
  }, [imageId, enabled, variant, key]);

  const active = Boolean(enabled && imageId && state.key === key);
  return {
    url: active ? state.url : '',
    loading: Boolean(enabled && imageId && !active),
    error: active ? state.error : ''
  };
}
