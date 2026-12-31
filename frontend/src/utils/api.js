import { useCallback, useEffect, useState } from 'react';
import { toast } from './toast.js';
import { reportIssue } from './activity.js';

export async function requestJson(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${localStorage.getItem('token')}`,
      ...options.headers
    }
  }).catch(error => {
    if (error.name !== 'AbortError' && !options.signal?.aborted && !path.startsWith('/activity')) {
      reportIssue(options.method && options.method !== 'GET' ? 'save' : 'network');
    }
    throw error;
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.message || `Yêu cầu thất bại (${response.status}).`), {
      status: response.status,
      serverMessage: data.message || ''
    });
  }
  return data;
}

// Preserve the selection on refresh unless the item was removed.
export function useSelectableList(path, onError = toast.error, initialId = '') {
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const reload = useCallback(async (signal) => {
    try {
      const list = await requestJson(path, { signal });
      if (signal?.aborted) return;
      if (!Array.isArray(list)) throw new Error('Dữ liệu danh sách không hợp lệ.');
      setItems(list);
      setSelectedId((id) => {
        const target = id || initialId;
        return list.some((item) => item._id === target) ? target : (list[0]?._id || '');
      });
    } catch (error) {
      if (!signal?.aborted) onError(error.message);
    }
  }, [path, onError, initialId]);

  useEffect(() => {
    const controller = new AbortController();
    reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  return [items, selectedId, setSelectedId, reload];
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadCsv(path, filename) {
  const response = await fetch(`/api/export/${path}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token')}` }
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.message || 'Lỗi khi xuất file CSV!');
  }
  downloadBlob(await response.blob(), filename);
}
