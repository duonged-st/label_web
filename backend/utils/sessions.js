const { createHash } = require('node:crypto');
const User = require('../models/User');

const sessionKey = token => createHash('sha256').update(token).digest('hex');
const invalidateAll = { $inc: { passwordVersion: 1 }, $unset: { revokedSessions: 1 } };

function sessionValid(user, session) {
  if (!user || user.locked) return false;
  if (!session) return true;
  return (user.passwordVersion ?? 0) === session.version &&
    !user.revokedSessions?.some(item => item.key === session.key);
}

async function revokeSession(userId, session) {
  // Keep concurrent logouts atomic. Discard expired entries and duplicate logouts.
  const { key, expiresAt } = session;
  await User.updateOne({ _id: userId }, [{
    $set: { revokedSessions: { $concatArrays: [
      { $filter: {
        input: { $ifNull: ['$revokedSessions', []] },
        cond: { $and: [
          { $gt: ['$$this.expiresAt', '$$NOW'] },
          { $ne: ['$$this.key', key] }
        ] }
      } },
      [{ key, expiresAt }]
    ] } }
  }], { updatePipeline: true });
}

module.exports = { sessionKey, sessionValid, revokeSession, invalidateAll };
