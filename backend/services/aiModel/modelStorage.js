const path = require('path');
const fs = require('fs');
const { randomUUID } = require('node:crypto');
const { minioClient } = require('../../config/minio');

// Loại file được phép upload cho AI model
const ACCEPTED_MODEL_EXTENSIONS = ['.pt', '.pth', '.onnx', '.pb', '.h5', '.keras', '.safetensors', '.bin'];
const MINIO_BUCKET = String(process.env.AI_MODEL_BUCKET || 'aimodels').trim() || 'aimodels';

const isNotFoundError = (error) =>
  Boolean(error && (error.code === 'NotFound' || error.code === 'NoSuchKey' || error.statusCode === 404));

const normalizeLabelMap = (labels) => {
  const normalized = {};
  for (const [key, value] of Object.entries(labels)) {
    normalized[key] = String(value);
  }
  return normalized;
};

const labelObjectName = (modelPath) => path.parse(modelPath).name + '.json';

const ensureBucket = async (bucketName) => {
  try {
    const exists = await minioClient.bucketExists(bucketName);
    if (!exists) {
      await minioClient.makeBucket(bucketName);
    }
  } catch (error) {
    console.error('Lỗi khởi tạo bucket AI model:', error);
  }
};

const putModelLabels = async (bucketName, modelPath, labels) => {
  const content = Buffer.from(JSON.stringify(labels, null, 2));
  await minioClient.putObject(bucketName, labelObjectName(modelPath), content, content.length);
};

const removeObjectSafe = async (bucketName, objectName, { throwOnError = false, errorMessage = null } = {}) => {
  try {
    await minioClient.removeObject(bucketName, objectName);
  } catch (error) {
    if (isNotFoundError(error)) return;
    if (throwOnError) throw error;
    if (errorMessage) {
      console.error(errorMessage, error);
    }
  }
};

const uploadModelToStorage = async (file, labelMap) => {
  const minioPath = `${randomUUID()}-${file.originalname}`;

  await ensureBucket(MINIO_BUCKET);
  await minioClient.putObject(MINIO_BUCKET, minioPath, fs.createReadStream(file.path), file.size);

  if (labelMap) {
    await putModelLabels(MINIO_BUCKET, minioPath, labelMap);
  }

  return { minioPath, bucketName: MINIO_BUCKET };
};

const unlinkSafe = async (filePath) => {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('Không thể xóa file tạm model:', filePath, error.message);
    }
  }
};

const parseUploadedLabelFile = (labelFile) => {
  if (!labelFile) return null;
  const labelContent = fs.readFileSync(labelFile.path, 'utf8');
  const parsed = JSON.parse(labelContent);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('File label.json phải là dạng Array hoặc Object.');
  }
  return normalizeLabelMap(parsed);
};

module.exports = {
  ACCEPTED_MODEL_EXTENSIONS,
  MINIO_BUCKET,
  normalizeLabelMap,
  labelObjectName,
  ensureBucket,
  putModelLabels,
  removeObjectSafe,
  uploadModelToStorage,
  unlinkSafe,
  parseUploadedLabelFile
};
