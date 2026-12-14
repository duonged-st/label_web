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

let finalMaskBucketPromise = null;

async function ensureFinalMaskBucket() {
  if (!finalMaskBucketPromise) {
    finalMaskBucketPromise = (async () => {
      const exists = await minioClient.bucketExists(FINAL_MASK_BUCKET);
      if (!exists) {
        await minioClient.makeBucket(FINAL_MASK_BUCKET);
      }
      try {
        await minioClient.setBucketPolicy(FINAL_MASK_BUCKET, '');
      } catch (policyErr) {
        const code = policyErr?.code || '';
        if (code !== 'NoSuchBucketPolicy' && policyErr?.statusCode !== 404) {
          console.warn('Không thể đặt bucket policy private cho final-masks:', policyErr.message);
        }
      }
      return FINAL_MASK_BUCKET;
    })().catch((err) => {
      finalMaskBucketPromise = null;
      throw err;
    });
  }
  return finalMaskBucketPromise;
}

module.exports = { minioClient, BUCKET_NAME, FINAL_MASK_BUCKET, ensureFinalMaskBucket };
