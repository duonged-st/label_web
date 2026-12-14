const mongoose = require('mongoose');

const commitMetaSchema = new mongoose.Schema({
  operation: { type: String, enum: ['approval', 'draft'] },
  previousApprovedId: { type: mongoose.Schema.Types.ObjectId, ref: 'FinalMask', default: null },
  previousDraftIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'FinalMask' }],
  previousReview: { type: mongoose.Schema.Types.Mixed, default: null }
}, { _id: false });

const finalMaskSchema = new mongoose.Schema({
  imageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Image', required: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  reviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  reviewerName: { type: String, required: true },
  status: {
    type: String,
    enum: ['staging', 'draft', 'approved', 'superseded', 'stale'],
    required: true
  },
  sourceType: {
    type: String,
    enum: ['consensus', 'single_rater', 'edited_consensus', 'edited_single_rater', 'edited_final'],
    required: true
  },
  sourceRaterIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  sourceAnnotationRevisions: [{
    _id: false,
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    username: { type: String, default: '' },
    revision: { type: Number, required: true },
    annotationState: { type: String, enum: ['unannotated', 'annotated', 'negative'], default: 'annotated' }
  }],
  annotationSnapshot: { type: String, required: true },
  reviewVersion: { type: Number, required: true },
  basedOnFinalMaskVersion: { type: Number, default: null },
  classCatalog: [{
    _id: false,
    id: { type: Number, required: true },
    name: { type: String, required: true },
    color: { type: String, default: '' },
    active: { type: Boolean, default: true }
  }],
  classCatalogHash: { type: String, required: true },
  width: { type: Number, required: true },
  height: { type: Number, required: true },
  version: { type: Number, required: true },
  isEmpty: { type: Boolean, default: false },
  nonZeroPixelCount: { type: Number, default: 0 },
  presentClassIds: [{ type: Number }],
  maskBucket: { type: String, required: true },
  maskStorageKey: { type: String, required: true },
  maskSha256: { type: String, required: true },
  maskSizeBytes: { type: Number, required: true },
  editableStateKey: { type: String, default: null },
  baseMaskKey: { type: String, default: null },
  commitMeta: { type: commitMetaSchema, default: undefined },
  note: { type: String, maxlength: 1000, default: '' },
  approvedAt: { type: Date, default: null }
}, { timestamps: true });

finalMaskSchema.index(
  { imageId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'approved' },
    name: 'unique_active_approved_final_mask_per_image'
  }
);
finalMaskSchema.index({ imageId: 1, version: 1 }, { unique: true });
finalMaskSchema.index({ imageId: 1, status: 1, version: -1 });
finalMaskSchema.index({ projectId: 1, status: 1 });
finalMaskSchema.index({ status: 1, updatedAt: 1 });

module.exports = mongoose.model('FinalMask', finalMaskSchema);
