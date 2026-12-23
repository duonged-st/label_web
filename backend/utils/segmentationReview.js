const { createHash } = require('node:crypto');
const { normalizeMinSegmentationRaters } = require('../services/project/projectValidation');

function reviewFor(decision, annotations) {
  const revisions = annotations.map(({ _id, revision }) => `${_id}:${revision}`).sort().join(',');
  const snapshot = createHash('sha256').update(revisions).digest('hex');
  const current = decision?.snapshot === snapshot;
  return {
    status: !annotations.length ? 'unlabeled' : current ? decision.status : 'pending',
    snapshot,
    version: decision?.version || 0,
    decision: decision || null
  };
}

function summarizeAnnotationRaterCounts(completed = [], incomplete = []) {
  const raterIds = [];
  const completedUserIds = new Set();
  for (const item of completed || []) {
    if (!item || item.userId === undefined || item.userId === null) continue;
    const uid = String(item.userId);
    if (completedUserIds.has(uid)) continue;
    completedUserIds.add(uid);
    raterIds.push(item.userId);
  }
  const incompleteUserIds = new Set();
  for (const item of incomplete || []) {
    if (!item || item.userId === undefined || item.userId === null) continue;
    const uid = String(item.userId);
    if (completedUserIds.has(uid)) continue;
    incompleteUserIds.add(uid);
  }
  return {
    raterIds,
    validRaterCount: completedUserIds.size,
    incompleteRaterCount: incompleteUserIds.size
  };
}

function assertMinSegmentationRatersForApproval(completed, project) {
  const minRaters = normalizeMinSegmentationRaters(project?.minSegmentationRaters);
  const { validRaterCount } = summarizeAnnotationRaterCounts(completed, []);
  if (validRaterCount < minRaters) {
    const err = new Error(`Cần tối thiểu ${minRaters} người gán hợp lệ trước khi duyệt (hiện có ${validRaterCount}/${minRaters}).`);
    err.status = 400;
    throw err;
  }
  return { minRaters, validRaterCount };
}

module.exports = {
  reviewFor,
  summarizeAnnotationRaterCounts,
  assertMinSegmentationRatersForApproval
};
