const mongoose = require('mongoose');
const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  role: { type: String, default: 'user' , enum: ['user', 'reviewer', 'admin']},
  locked: { type: Boolean, default: false },
  revokedSessions: {
    type: [{ _id: false, key: String, expiresAt: Date }],
    default: undefined, select: false
  },
  passwordVersion: { type: Number, default: 0, select: false },
  labelingShuffleSeed: { type: String, default: null },
  allowedProjects: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Project' }],
  projectPermissions: [{
    projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
    partIds: [{ type: String, required: true }]
  }]
});
module.exports = mongoose.model('User', userSchema);
