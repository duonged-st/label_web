const mongoose = require('mongoose');
const { Schema } = mongoose;
const id = Schema.Types.ObjectId;

// Deliberately no arbitrary request, response, stack, filename or free-text note fields.
const schema = new Schema({
  at: { type: Date, default: Date.now, expires: 90 * 86400 },
  userId: { type: id, required: true }, username: String, role: String,
  action: { type: String, required: true },
  source: { type: String, enum: ['server', 'browser'], default: 'server' },
  projectId: id, imageId: id, jobId: id, targetUserId: id, reviewerId: id,
  before: { type: [String], default: undefined }, after: { type: [String], default: undefined },
  revision: Number, count: Number, state: String, mode: String, status: Number,
  route: String, method: String, page: String, issue: String, line: Number, column: Number
}, { versionKey: false, bufferCommands: false });

schema.index({ at: -1, _id: -1 });
for (const key of ['userId', 'action', 'projectId']) schema.index({ [key]: 1, at: -1, _id: -1 });

module.exports = mongoose.model('ActivityLog', schema);
