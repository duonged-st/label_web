const express = require('express');
const { z } = require('zod');
const { verifyAdmin } = require('../middleware/authmiddleware');
const ActivityLog = require('../models/ActivityLog');
const Presence = require('../models/ActivityPresence');
const Project = require('../models/Project');
const User = require('../models/User');
const { actions, errors, dayStart, heartbeat } = require('../utils/activity');

const router = express.Router();
const id = z.string().regex(/^[a-f\d]{24}$/i);
const date = z.iso.date();
const filters = z.strictObject({
  userId: id.optional(), projectId: id.optional(),
  action: z.enum([...Object.keys(actions), 'errors']).optional(),
  from: date.optional(), to: date.optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1)
});
const clientIssue = z.strictObject({
  issue: z.enum(['script', 'promise', 'image', 'network', 'save']),
  page: z.enum(['labeling', 'segmentation-review', 'overview', 'my-work', 'projects', 'image-management',
    'dashboard', 'label-management', 'project-management', 'model-management', 'user-management', 'statistics', 'activity', 'other']),
  line: z.int().min(0).max(10000000).optional(), column: z.int().min(0).max(10000000).optional()
});
const issueLimits = new Map();
function allowIssue(userId) {
  const minute = Math.floor(Date.now() / 60000);
  const prev = issueLimits.get(userId);
  if (!prev || prev.minute !== minute) {
    if (issueLimits.size >= 5000) issueLimits.delete(issueLimits.keys().next().value);
    issueLimits.set(userId, { minute, count: 1 });
    return true;
  }
  return ++prev.count <= 10;
}

router.post('/activity/heartbeat', async (req, res) => {
  try {
    await heartbeat(req.user);
    res.sendStatus(204);
  } catch { res.sendStatus(503); }
});

router.post('/activity/errors', async (req, res) => {
  const result = clientIssue.safeParse(req.body);
  if (!result.success) return res.sendStatus(400);
  if (!allowIssue(String(req.user.userId))) return res.sendStatus(429);
  const logged = await req.audit('client_error', { source: 'browser', ...result.data });
  res.sendStatus(logged ? 204 : 503);
});

const midnight = day => new Date(day + 'T00:00:00+07:00');
const pageSize = 30;

router.get('/activity', verifyAdmin, async (req, res) => {
  const parsed = filters.safeParse(req.query);
  if (!parsed.success || (parsed.data.from && parsed.data.to && parsed.data.from > parsed.data.to)) {
    return res.status(400).json({ message: 'Bộ lọc nhật ký không hợp lệ.' });
  }
  const { userId, projectId, action, from, to, page } = parsed.data;
  const query = {};
  if (userId) query.userId = userId;
  if (projectId) query.projectId = projectId;
  if (action) query.action = action === 'errors' ? { $in: errors } : action;
  if (from || to) {
    query.at = {};
    if (from) query.at.$gte = midnight(from);
    if (to) query.at.$lt = new Date(+midnight(to) + 86400000);
  }
  try {
    const [items, total] = await Promise.all([
      ActivityLog.find(query).sort({ at: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
      ActivityLog.countDocuments(query)
    ]);
    res.json({ items, total, pageSize });
  } catch { res.status(500).json({ message: 'Không tải được nhật ký.' }); }
});

router.get('/activity/summary', verifyAdmin, async (req, res) => {
  try {
    const now = new Date();
    const day = dayStart(now);
    const cutoff = new Date(+now - 120000);
    const today = { at: { $gte: day } };
    const [users, projects, presence, counts] = await Promise.all([
      User.find().select('username').sort({ username: 1 }).lean(),
      Project.find().select('name').sort({ name: 1 }).lean(),
      Presence.find({ $or: [{ day }, { lastSeen: { $gte: cutoff } }] }).sort({ lastSeen: -1 }).lean(),
      ActivityLog.aggregate([
        { $match: today },
        { $facet: {
          actors: [{ $group: { _id: '$userId' } }],
          labeled: [{ $match: { $or: [
            { action: { $in: ['classify', 'reclassify'] } },
            { action: { $in: ['mask_create', 'mask_edit'] }, state: { $in: ['annotated', 'negative'] } }
          ] } }, { $group: { _id: '$imageId' } }, { $count: 'n' }],
          failures: [{ $match: { action: { $in: errors } } }, { $count: 'n' }]
        } }
      ])
    ]);
    const stats = counts[0] || {};
    const actors = new Set((stats.actors || []).map(row => String(row._id)));
    const people = new Map();
    for (const row of presence) {
      const key = String(row.userId);
      const sameDay = +row.day === +day;
      if (sameDay) actors.add(key);
      if (!people.has(key)) people.set(key, {
        userId: key, username: row.username, role: row.role, lastSeen: row.lastSeen,
        online: !row.loggedOut && row.lastSeen >= cutoff, minutes: sameDay ? row.minutes.length : 0
      });
    }
    res.json({ users, projects, actions, errors, presence: [...people.values()],
      today: { users: actors.size, labeled: stats.labeled?.[0]?.n || 0, errors: stats.failures?.[0]?.n || 0 } });
  } catch { res.status(500).json({ message: 'Không tải được tổng quan hoạt động.' }); }
});

module.exports = router;
