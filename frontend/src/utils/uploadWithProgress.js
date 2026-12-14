export function uploadFormDataWithProgress(url, formData, { token, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Aborted', 'AbortError'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable) {
          onProgress({ phase: 'uploading', loaded: event.loaded || 0, total: 0, percent: 0 });
          return;
        }
        const percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress({ phase: 'uploading', loaded: event.loaded, total: event.total, percent });
      };
      xhr.upload.onload = () => {
        onProgress({ phase: 'processing', loaded: 1, total: 1, percent: 100 });
      };
    }

    xhr.onload = () => {
      cleanup();
      let data = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        data
      });
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Không thể kết nối đến máy chủ.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };

    xhr.send(formData);
  });
}
