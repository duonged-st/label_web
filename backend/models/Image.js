const mongoose = require('mongoose');

const segmentationReviewSchema = new mongoose.Schema({
  status: { type: String, enum: ['approved', 'changes_requested'], required: true },
  note: { type: String, maxlength: 1000, default: '' },
  snapshot: { type: String, required: true },
  raters: [{
    _id: false,
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    revision: { type: Number, required: true }
  }],
  reviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  reviewerName: { type: String, required: true },
  reviewedAt: { type: Date, required: true },
  version: { type: Number, required: true },
  finalMaskId: { type: mongoose.Schema.Types.ObjectId, ref: 'FinalMask', default: null },
  finalMaskVersion: { type: Number, default: null },
  sourceType: {
    type: String,
    enum: ['consensus', 'single_rater', 'edited_consensus', 'edited_single_rater', 'edited_final'],
    default: undefined
  }
}, { _id: false });

const imageSchema = new mongoose.Schema({
  filename: { type: String, required: true },
  storageKey: { type: String },
  path: { type: String, required: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  partId: { type: String, default: null },
  deletionPending: { type: Boolean, default: false },
  segmentationReview: { type: segmentationReviewSchema, select: false },
  // Written atomically with a change request. Only this exact mask may be retired on retry.
  pendingMaskInvalidation: { type: mongoose.Schema.Types.ObjectId, ref: 'FinalMask', select: false },
  finalMaskVersionSeq: { type: Number, default: 0 },
  status: { type: String, default: 'Chưa gán' },
  uploadDate: { type: Date, default: Date.now }
});
imageSchema.index({ partId: 1, projectId: 1 });
imageSchema.index({ projectId: 1, partId: 1, uploadDate: -1, _id: -1 });
imageSchema.index({ projectId: 1, uploadDate: -1, _id: -1 });
imageSchema.index({ uploadDate: -1, _id: -1 });
module.exports = mongoose.model('Image', imageSchema);
