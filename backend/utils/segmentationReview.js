const { createHash } = require('node:crypto');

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

module.exports = { reviewFor };
