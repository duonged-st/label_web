/**
 * Tiện ích tùy chọn để backfill metadata cho Segmentation cũ (KHÔNG tự động chạy).
 *   node --env-file=.env scripts/backfill-segmentation-metadata.js           (--dry-run mặc định, không sửa DB)
 *   node --env-file=.env scripts/backfill-segmentation-metadata.js --apply   (cập nhật annotationState, maskClassIds, maskPixelCount, metadataVersion: 2)
 */
'use strict';

const mongoose = require('mongoose');
const Segmentation = require('../models/Segmentation');
const { ANNOTATION_STATES, SEGMENTATION_METADATA_VERSION } = require('../utils/segmentationState');
const { evaluateRegionsOffThread, shutdownMaskWorkerPool } = require('../workers/maskWorkerPool');

async function main() {
  const apply = process.argv.includes('--apply');
  const uri = String(process.env.MONGO_URI || '').trim();
  if (!uri) throw new Error('Thiếu cấu hình MONGO_URI.');

  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  try {
    const cursor = Segmentation.find({ metadataVersion: { $ne: SEGMENTATION_METADATA_VERSION } })
      .select('_id width height regions annotationState revision')
      .lean()
      .cursor();

    let total = 0;
    let annotatedCount = 0;
    let negativeCount = 0;
    let unannotatedCount = 0;
    const bulkOps = [];

    const flush = async () => {
      if (!apply || bulkOps.length === 0) {
        bulkOps.length = 0;
        return;
      }
      await Segmentation.bulkWrite(bulkOps, { ordered: false });
      bulkOps.length = 0;
    };

    for await (const doc of cursor) {
      total += 1;
      const evalResult = await evaluateRegionsOffThread(doc.regions || [], doc.width, doc.height);
      let annotationState = ANNOTATION_STATES.UNANNOTATED;
      if (evalResult.maskPixelCount > 0) {
        annotationState = ANNOTATION_STATES.ANNOTATED;
        annotatedCount += 1;
      } else if (doc.annotationState === ANNOTATION_STATES.NEGATIVE && (!doc.regions || doc.regions.length === 0)) {
        annotationState = ANNOTATION_STATES.NEGATIVE;
        negativeCount += 1;
      } else {
        unannotatedCount += 1;
      }

      if (apply) {
        bulkOps.push({
          updateOne: {
            filter: { _id: doc._id, revision: doc.revision },
            update: {
              $set: {
                annotationState,
                maskClassIds: evalResult.maskClassIds,
                maskPixelCount: evalResult.maskPixelCount,
                metadataVersion: SEGMENTATION_METADATA_VERSION
              }
            }
          }
        });
        if (bulkOps.length >= 200) await flush();
      }
    }

    await flush();
    console.log(
      `${apply ? '[APPLIED]' : '[DRY-RUN]'} Đã kiểm tra ${total} bản ghi Segmentation cũ: ` +
      `annotated=${annotatedCount}, negative=${negativeCount}, unannotated=${unannotatedCount}.`
    );
  } finally {
    await shutdownMaskWorkerPool();
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
