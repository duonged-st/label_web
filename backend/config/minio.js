const minio = require('minio');
const { resolveMinioConfig } = require('../utils/securityConfig');

const {
  MINIO_ENDPOINT,
  MINIO_PORT,
  MINIO_ACCESS_KEY,
  MINIO_SECRET_KEY,
  MINIO_USE_SSL,
  BUCKET_NAME,
  FINAL_MASK_BUCKET
} = resolveMinioConfig(process.env);

const minioClient = new minio.Client({
  endPoint: MINIO_ENDPOINT,
  port: MINIO_PORT,
  useSSL: MINIO_USE_SSL,
  accessKey: MINIO_ACCESS_KEY,
  secretKey: MINIO_SECRET_KEY
});

let originalBucketPromise = null;
let finalMaskBucketPromise = null;

async function ensurePrivateBucket(bucketName) {
  const exists = await minioClient.bucketExists(bucketName);
  if (!exists) {
    await minioClient.makeBucket(bucketName);
    console.log(`Đã tạo bucket "${bucketName}" trên MinIO`);
  }
  try {
    await minioClient.setBucketPolicy(bucketName, '');
  } catch (policyErr) {
    const code = policyErr?.code || '';
    if (code !== 'NoSuchBucketPolicy' && policyErr?.statusCode !== 404) {
      console.warn(`Không thể đặt bucket policy private cho ${bucketName}:`, policyErr.message);
    }
  }
  return bucketName;
}

async function ensureOriginalBucket() {
  if (!originalBucketPromise) {
    originalBucketPromise = ensurePrivateBucket(BUCKET_NAME).catch((err) => {
      originalBucketPromise = null;
      throw err;
    });
  }
  return originalBucketPromise;
}

async function ensureFinalMaskBucket() {
  if (!finalMaskBucketPromise) {
    finalMaskBucketPromise = ensurePrivateBucket(FINAL_MASK_BUCKET).catch((err) => {
      finalMaskBucketPromise = null;
      throw err;
    });
  }
  return finalMaskBucketPromise;
}

async function checkMinioHealth(timeoutMs = 3000) {
  let timer;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('MinIO health timeout')), timeoutMs);
      timer.unref?.();
    });
    await Promise.race([minioClient.bucketExists(BUCKET_NAME), timeoutPromise]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const isMinioNotFoundError = (error) =>
  Boolean(error && (error.code === 'NotFound' || error.code === 'NoSuchKey' || error.statusCode === 404));

async function removeMinioObjectSafe(bucketName, objectName, { throwOnError = false, onError = null } = {}) {
  if (!objectName) return;
  try {
    await minioClient.removeObject(bucketName, objectName);
  } catch (error) {
    if (isMinioNotFoundError(error)) return;
    if (throwOnError) throw error;
    if (typeof onError === 'function') onError(error);
  }
}

module.exports = {
  minioClient,
  BUCKET_NAME,
  FINAL_MASK_BUCKET,
  ensureOriginalBucket,
  ensureFinalMaskBucket,
  checkMinioHealth,
  isMinioNotFoundError,
  removeMinioObjectSafe
};
