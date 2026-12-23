export async function precomputeSam(imageId, signal, fetchImpl = fetch) {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;
  const response = await fetchImpl(`/api/segmentation/images/${imageId}/sam/precompute`, {
    method: 'POST',
    signal,
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(
      new Error(error.message || `Không thể chuẩn bị SAM (${response.status}).`),
      { status: response.status }
    );
  }
  return response.json().catch(() => ({ ready: true }));
}

// Progress and the final mask share one authenticated request. Blank lines
// keep the connection alive while another image is being processed.
export async function requestSam(imageId, payload, signal, onProgress) {
  const response = await fetch(`/api/segmentation/images/${imageId}/sam`, {
    method: 'POST', signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson',
      Authorization: `Bearer ${localStorage.getItem('token')}`
    },
    body: JSON.stringify(payload)
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.message || `Yêu cầu MedSAM thất bại (${response.status}).`);
  }
  // A backend running the previous version returns a single JSON response.
  if (response.headers.get('content-type')?.includes('application/json')) return response.json();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Kết nối MedSAM bị gián đoạn. Hãy thử lại.');
      const lines = (buffer + value).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.state === 'error') throw new Error(event.message);
        if (event.state === 'done') return event.result;
        onProgress(event);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
