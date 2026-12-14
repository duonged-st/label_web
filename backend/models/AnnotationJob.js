const mongoose = require('mongoose');
const ref = model => ({ type: mongoose.Schema.Types.ObjectId, ref: model, required: true });

const schema = new mongoose.Schema({
  title: { type: String, required: true, maxlength: 140 },
  projectId: ref('Project'),
  imageIds: [ref('Image')],
  mode: { type: String, enum: ['classification', 'segmentation'], required: true },
  assigneeId: ref('User'),
  reviewerId: ref('User'),
  createdBy: ref('User'),
  status: { type: String, enum: ['assigned', 'submitted', 'changes_requested', 'approved', 'cancelled'], default: 'assigned' },
  note: { type: String, default: '', maxlength: 1000 },
  submittedHash: String,
  submittedAt: Date,
  reviewedAt: Date,
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  version: { type: Number, default: 0 }
}, { timestamps: true });

schema.index({ assigneeId: 1, updatedAt: -1 });
schema.index({ reviewerId: 1, updatedAt: -1 });
schema.index({ projectId: 1, updatedAt: -1 });
module.exports = mongoose.model('AnnotationJob', schema);
