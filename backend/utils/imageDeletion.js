const Image = require('../models/Image');
const Evaluation = require('../models/Evaluation');
const Segmentation = require('../models/Segmentation');
const FinalMask = require('../models/FinalMask');
const { minioClient, BUCKET_NAME, FINAL_MASK_BUCKET } = require('../config/minio');
const { getImageObjectName } = require('./imageFile');

const isObjectMissing = (error) =>
  error && (error.code === 'NotFound' || error.code === 'NoSuchKey' || error.statusCode === 404);

const removeObjectSafe = async (objectName, bucket = BUCKET_NAME) => {
  if (!objectName) return;
  try {
    await minioClient.removeObject(bucket, objectName);
  } catch (error) {
    if (isObjectMissing(error)) return;
    throw error;
  }
};

const cleanupFinalMaskObjects = async (imageId) => {
  const finalMasks = await FinalMask.find({ imageId })
    .select('maskBucket maskStorageKey editableStateKey baseMaskKey')
    .lean();
  for (const fm of finalMasks) {
    const bucket = fm.maskBucket || FINAL_MASK_BUCKET;
    await removeObjectSafe(fm.maskStorageKey, bucket);
    if (fm.editableStateKey) await removeObjectSafe(fm.editableStateKey, bucket);
    if (fm.baseMaskKey) await removeObjectSafe(fm.baseMaskKey, bucket);
  }
  await FinalMask.deleteMany({ imageId });
};

const deleteImageWithStorage = async (image) => {
  const imageId = image._id;
  const wasPending = Boolean(image.deletionPending);
  const marked = await Image.updateOne({ _id: imageId }, { $set: { deletionPending: true } });
  if (marked.matchedCount === 0) return false;

  let storageRemoved = false;
  let storageConfirmedPresent = false;
  try {
    const objectName = getImageObjectName(image);
    if (objectName) {
      try {
        await removeObjectSafe(objectName, BUCKET_NAME);
      } catch (removeError) {
        try {
          await minioClient.statObject(BUCKET_NAME, objectName);
          storageConfirmedPresent = true;
        } catch (statError) {
          if (!isObjectMissing(statError)) throw removeError;
        }
        if (storageConfirmedPresent) throw removeError;
      }
    }
    storageRemoved = true;
    await cleanupFinalMaskObjects(imageId);
    await Evaluation.deleteMany({ imageId });
    await Segmentation.deleteMany({ imageId });
    await Image.deleteOne({ _id: imageId, deletionPending: true });
    return true;
  } catch (error) {
    if (!storageRemoved && storageConfirmedPresent && !wasPending) {
      try {
        await Image.updateOne({ _id: imageId }, { $set: { deletionPending: false } });
      } catch (resetError) {
        console.error('Không thể khôi phục trạng thái ảnh sau lỗi MinIO:', resetError);
      }
    }
    throw error;
  }
};

const processProjectImageBatch = async (images) => {
  const results = await Promise.allSettled(images.map(deleteImageWithStorage));
  const deletedCount = results.filter((result) => result.status === 'fulfilled' && result.value).length;
  const failedCount = results.filter((result) => result.status === 'rejected').length;
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      console.error(`Không thể xóa ảnh ${images[index]._id}:`, result.reason);
    }
  });
  return { deletedCount, failedCount };
};

const deleteProjectImagesInBatches = async (projectId, batchSize = 250) => {
  const cursor = Image.find({ projectId }).select('_id filename storageKey path deletionPending').lean().cursor();
  let batch = [];
  const totals = { deletedCount: 0, failedCount: 0 };

  const flush = async () => {
    const result = await processProjectImageBatch(batch);
    totals.deletedCount += result.deletedCount;
    totals.failedCount += result.failedCount;
    batch = [];
  };

  for await (const image of cursor) {
    batch.push(image);
    if (batch.length >= batchSize) await flush();
  }
  if (batch.length > 0) await flush();
  return totals;
};

module.exports = { deleteImageWithStorage, deleteProjectImagesInBatches };
