import { decodeMaskPng16 } from '../utils/png16.js';

export function parseFilenameFromDisposition(header, fallback) {
  const match = /filename="?([^";]+)"?/i.exec(header || '');
  return match?.[1] || fallback;
}

export async function fetchDecodedFinalMaskPng({
  imageId,
  version,
  kind = null,
  token,
  signal,
  errorMessage = 'Không tải được Final Mask.',
  fetchImpl = fetch
}) {
  const kindParam = kind ? `&kind=${encodeURIComponent(kind)}` : '';
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetchImpl(
    `/api/segmentation/review/images/${imageId}/final-mask/raw?version=${version}${kindParam}`,
    { headers, signal }
  );
  if (!response.ok) {
    throw new Error(errorMessage);
  }
  const buffer = await response.arrayBuffer();
  return await decodeMaskPng16(buffer);
}

export async function fetchApprovedExportFile({
  imageId,
  kind,
  pinnedVersion,
  filename,
  token,
  fetchImpl = fetch
}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetchImpl(
    `/api/segmentation/review/images/${imageId}/final-mask/export/${kind}?version=${pinnedVersion}`,
    { headers }
  );
  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw Object.assign(new Error(errData.message || 'Không thể xuất bản đã duyệt.'), {
      status: response.status,
      code: errData.code
    });
  }
  const blob = await response.blob();
  const headerVersion = Number(response.headers.get('X-Final-Mask-Version') || pinnedVersion);
  const headerSha256 = response.headers.get('X-Final-Mask-Sha256') || '';
  const baseName = (filename || 'image').replace(/\.[^/.]+$/, '');
  const fallbackName = kind === 'png'
    ? `${baseName}_approved_v${pinnedVersion}_ids_16bit.png`
    : `${baseName}_approved_v${pinnedVersion}_metadata.json`;
  const resolvedName = parseFilenameFromDisposition(response.headers.get('Content-Disposition'), fallbackName);
  return { blob, filename: resolvedName, version: headerVersion, sha256: headerSha256 };
}
