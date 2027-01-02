const mongoose = require('mongoose');
const projectSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true }, 
  description: { type: String },
  labels: [{ type: String }], 
  taskTypes: {
    type: [{ type: String, enum: ['classification', 'segmentation'] }],
    default: undefined
  },
  segmentationClasses: [{ _id: false, id: Number, name: String, color: String, active: Boolean }],
  aiModelId: { type: mongoose.Schema.Types.ObjectId, ref: 'AiModel', default: null },
  splitPercent: { type: Number, default: 100, min: 10, max: 100 },
  splitRatios: [{ type: Number }],
  imagesPerPart: { type: Number, default: null },
  evenPartCount: { type: Number, default: null },
  minSegmentationRaters: { type: Number, default: 1, min: 1, max: 50 },
  partSequence: { type: Number, default: 0 },
  splitPending: { type: Boolean, select: false },
  createdAt: { type: Date, default: Date.now }
});
module.exports = mongoose.model('Project', projectSchema);
