const { randomUUID } = require('node:crypto');
const { minioClient, FINAL_MASK_BUCKET, ensureFinalMaskBucket } = require('../../config/minio');

const isMissingStorageError = (err) =>
  Boolean(err && (err.code === 'NotFound' || err.code === 'NoSuchKey' || err.statusCode === 404));

async function putBufferToFinalMaskBucket(key, buffer, contentType) {
  const bucket = await ensureFinalMaskBucket();
  await minioClient.putObject(bucket, key, buffer, buffer.length, { 'Content-Type': contentType });
  return bucket;
}

async function getBufferFromFinalMaskBucket(bucket, key) {
  const stream = await minioClient.getObject(bucket || FINAL_MASK_BUCKET, key);
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function removeFinalMaskObjectSafe(bucket, key) {
  if (!key) return;
  try {
    await minioClient.removeObject(bucket || FINAL_MASK_BUCKET, key);
  } catch (err) {
    if (!isMissingStorageError(err)) {
      console.warn(`Không thể dọn object MinIO ${key}:`, err.message);
    }
  }
}

async function cleanupUploadedKeys(bucket, keys) {
  await Promise.allSettled((keys || []).filter(Boolean).map((k) => removeFinalMaskObjectSafe(bucket, k)));
}

function buildFinalMaskArtifactKeys({ projectId, imageId, version, hasEditableState = false, hasBaseRaster = false }) {
  const prefix = `${projectId}/${imageId}/v${version}-${randomUUID()}`;
  return {
    maskStorageKey: `${prefix}_mask_16bit.png`,
    editableStateKey: hasEditableState ? `${prefix}_editable.json` : null,
    baseMaskKey: hasBaseRaster ? `${prefix}_base_16bit.png` : null
  };
}

async function uploadFinalMaskArtifacts({
  keys,
  maskBuffer,
  editableState = null,
  basePngBuffer = null,
  uploadedKeys = []
}) {
  await putBufferToFinalMaskBucket(keys.maskStorageKey, maskBuffer, 'image/png');
  uploadedKeys.push(keys.maskStorageKey);

  if (keys.editableStateKey && editableState) {
    const editableBuf = Buffer.from(JSON.stringify(editableState));
    await putBufferToFinalMaskBucket(keys.editableStateKey, editableBuf, 'application/json');
    uploadedKeys.push(keys.editableStateKey);
  }

  if (keys.baseMaskKey && basePngBuffer) {
    await putBufferToFinalMaskBucket(keys.baseMaskKey, basePngBuffer, 'image/png');
    uploadedKeys.push(keys.baseMaskKey);
  }

  return uploadedKeys;
}

module.exports = {
  isMissingStorageError,
  putBufferToFinalMaskBucket,
  getBufferFromFinalMaskBucket,
  removeFinalMaskObjectSafe,
  cleanupUploadedKeys,
  buildFinalMaskArtifactKeys,
  uploadFinalMaskArtifacts
};
