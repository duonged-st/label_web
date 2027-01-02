const locks = new Map();
const OBJECT_ID_HEX_REGEX = /^[a-f0-9]{24}$/i;

const normalizeLockKey = (projectId) => {
  const text = String(projectId ?? '').trim();
  if (!text) return '';
  return OBJECT_ID_HEX_REGEX.test(text) ? text.toLowerCase() : text;
};

const withProjectWriteLock = async (projectId, operation) => {
  const key = normalizeLockKey(projectId);
  const previous = locks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  locks.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (locks.get(key) === current) locks.delete(key);
  }
};

const withProjectWriteLocks = async (projectIds, operation) => {
  const orderedKeys = Array.from(new Set(
    (Array.isArray(projectIds) ? projectIds : [projectIds])
      .map(normalizeLockKey)
      .filter(Boolean)
  )).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const runAt = (index) => {
    if (index >= orderedKeys.length) return operation();
    return withProjectWriteLock(orderedKeys[index], () => runAt(index + 1));
  };
  return runAt(0);
};

const isProjectWriteLocked = (projectId) => locks.has(normalizeLockKey(projectId));

module.exports = { normalizeLockKey, withProjectWriteLock, withProjectWriteLocks, isProjectWriteLocked };
