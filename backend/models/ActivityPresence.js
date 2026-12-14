const mongoose = require('mongoose');

// One record per user per local day. Multiple tabs share a minute.
const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  day: { type: Date, required: true, expires: 3 * 86400 },
  username: String, role: String, lastSeen: Date, loggedOut: Boolean, minutes: [Number]
}, { versionKey: false, bufferCommands: false });
schema.index({ userId: 1, day: 1 }, { unique: true });
schema.index({ lastSeen: -1 });
module.exports = mongoose.model('ActivityPresence', schema);
