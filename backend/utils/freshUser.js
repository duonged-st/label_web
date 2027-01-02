const { sessionValid } = require('./sessions');
const User = require('../models/User');
const { normalizeRole } = require('./projectAccess');

const FRESH_USER_SELECT = 'username role allowedProjects projectPermissions locked +passwordVersion +revokedSessions';

async function loadFreshUser(userOrId) {
  const userId = userOrId?.userId ?? userOrId?._id ?? userOrId;
  if (!userId) return null;
  const doc = await User.findById(userId).select(FRESH_USER_SELECT);
  if (!sessionValid(doc, userOrId?.session)) return null;
  return {
    _id: doc._id,
    userId: doc._id,
    username: doc.username,
    role: normalizeRole(doc.role),
    allowedProjects: doc.allowedProjects || [],
    projectPermissions: doc.projectPermissions || []
  };
}

module.exports = { FRESH_USER_SELECT, loadFreshUser };
