/**
 * Chạy trong môi trường đã cấu hình MongoDB và MinIO của backend.
 * node scripts/cleanup-minio-orphans.js --dry-run   Chỉ liệt kê
 * node scripts/cleanup-minio-orphans.js             Xóa tệp không được tham chiếu
 */
'use strict';

const { getImageObjectName } = require('../utils/imageFile');

async function findOrphans(images, objects) {
  const orphans = new Set();
  for await (const { name } of objects) {
    if (name) orphans.add(name);
  }
  for await (const image of images) orphans.delete(getImageObjectName(image));
  return [...orphans];
}

async function main() {
  const mongoose = require('mongoose');
  const Image = require('../models/Image');
  const { minioClient, BUCKET_NAME } = require('../config/minio');
  if (!process.env.MONGO_URI) throw new Error('Thiếu cấu hình MONGO_URI.');

  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
  try {
    const images = Image.find({}).select('filename storageKey path').lean().cursor();
    const objects = minioClient.listObjectsV2(BUCKET_NAME, '', true);
    const orphans = await findOrphans(images, objects);
    console.log(`Bucket "${BUCKET_NAME}" có ${orphans.length} tệp không được tham chiếu.`);
    for (const name of orphans.slice(0, 10)) console.log(`  - ${name}`);
    if (process.argv.includes('--dry-run') || !orphans.length) return;

    let failed = 0;
    const batchSize = 25;
    for (let i = 0; i < orphans.length; i += batchSize) {
      const batch = orphans.slice(i, i + batchSize);
      const results = await Promise.allSettled(batch.map((name) => minioClient.removeObject(BUCKET_NAME, name)));
      failed += results.filter((result) => result.status === 'rejected').length;
    }
    console.log(`Đã xóa ${orphans.length - failed} tệp. Có ${failed} tệp bị lỗi.`);
    if (failed) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { findOrphans };
