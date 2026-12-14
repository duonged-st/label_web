import { createClientId } from './segmentation.js';
import { isValidDraftRecord } from './segmentationSchemas.js';

const TAB_ID_STORAGE_KEY = 'labelweb:segmentation:tabId';
const DRAFT_DB_NAME = 'labelweb-segmentation-drafts';

const keyQueues = new Map();
let defaultDbPromise = null;

export async function createDraftDb(name = DRAFT_DB_NAME) {
  const { default: Dexie } = await import('dexie');
  const db = new Dexie(name);
  db.version(1).stores({
    drafts: 'key, [userId+projectId+imageId], updatedAt'
  });
  return db;
}

async function getDefaultDraftDb() {
  if (!defaultDbPromise) {
    defaultDbPromise = createDraftDb(DRAFT_DB_NAME);
  }
  return defaultDbPromise;
}

function enqueueKeyOp(key, task) {
  const prev = keyQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  const tracked = next.finally(() => {
    if (keyQueues.get(key) === tracked) {
      keyQueues.delete(key);
    }
  });
  keyQueues.set(key, tracked);
  return tracked;
}

export function getDraftUserId(storage) {
  try {
    const token = storage?.getItem('token');
    if (token) {
      const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const parsed = JSON.parse(atob(payload));
      if (parsed?.userId) return String(parsed.userId);
    }
  } catch {
    // Fall back to stored user object
  }
  try {
    const user = JSON.parse(storage?.getItem('user') || '{}');
    if (user?.username) return String(user.username);
  } catch {
    // Ignore malformed user JSON
  }
  return 'unknown';
}

export function getOrCreateTabId(sessionStorageObj, idFactory = createClientId) {
  try {
    const existing = sessionStorageObj?.getItem(TAB_ID_STORAGE_KEY);
    if (existing) return existing;
    const created = idFactory();
    sessionStorageObj?.setItem(TAB_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return idFactory();
  }
}

export function setTabId(sessionStorageObj, tabId) {
  try {
    sessionStorageObj?.setItem(TAB_ID_STORAGE_KEY, tabId);
  } catch {
    // Ignore sessionStorage restrictions
  }
}

export const draftKeyV1 = (userId, projectId, imageId) =>
  `labelweb:segmentation:v1:${userId}:${projectId}:${imageId}`;

const draftPrefixV2 = (userId, projectId, imageId) =>
  `labelweb:segmentation:v2:${userId}:${projectId}:${imageId}:`;

const draftKeyV2 = (userId, projectId, imageId, tabId) =>
  `${draftPrefixV2(userId, projectId, imageId)}${tabId}`;

function isValidDraftForImage(draft, imageId) {
  return isValidDraftRecord(draft, imageId);
}

function buildDraftPayload(key, userId, projectId, imageId, tabId, value) {
  const clearingPixelMeta = Boolean(value?.dirty && value?.annotationState !== 'negative');
  return {
    key,
    userId: String(userId),
    projectId: String(projectId),
    imageId: String(imageId),
    tabId: String(tabId || value?.tabId || 'legacy'),
    width: value.width,
    height: value.height,
    revision: value.revision ?? 0,
    regions: value.regions || [],
    annotationState: value.annotationState,
    maskPixelCount: clearingPixelMeta ? null : (value.maskPixelCount ?? null),
    maskClassIds: clearingPixelMeta ? [] : (value.maskClassIds || []),
    dirty: Boolean(value?.dirty),
    updatedAt: Number(value?.updatedAt) || Date.now()
  };
}

export async function saveTabDraft(userId, projectId, imageId, tabId, value, { db = null } = {}) {
  const targetDb = db || await getDefaultDraftDb();
  const key = draftKeyV2(userId, projectId, imageId, tabId);
  const payload = buildDraftPayload(key, userId, projectId, imageId, tabId, { ...value, updatedAt: Date.now() });
  await enqueueKeyOp(key, () => targetDb.drafts.put(payload));
  return key;
}

export async function removeTabDraft(
  userId,
  projectId,
  imageId,
  tabId,
  extraKey = null,
  { db = null, legacyStorage = typeof localStorage !== 'undefined' ? localStorage : null } = {}
) {
  const targetDb = db || await getDefaultDraftDb();
  const ownKey = tabId ? draftKeyV2(userId, projectId, imageId, tabId) : null;
  if (ownKey) {
    await enqueueKeyOp(ownKey, () => targetDb.drafts.delete(ownKey));
  }
  if (extraKey && extraKey !== ownKey) {
    await enqueueKeyOp(extraKey, async () => {
      await targetDb.drafts.delete(extraKey);
      try {
        legacyStorage?.removeItem(extraKey);
      } catch {
        // Ignore legacy storage cleanup errors
      }
    });
  }
}

async function migrateLegacyDrafts(userId, projectId, imageId, db, legacyStorage) {
  if (!legacyStorage) return;
  const legacyKeys = [];
  const v1Key = draftKeyV1(userId, projectId, imageId);
  const v2Prefix = draftPrefixV2(userId, projectId, imageId);
  const length = typeof legacyStorage.length === 'number' ? legacyStorage.length : 0;

  for (let i = 0; i < length; i++) {
    const key = legacyStorage.key(i);
    if (key && (key === v1Key || key.startsWith(v2Prefix))) {
      legacyKeys.push(key);
    }
  }
  if (length === 0) {
    legacyKeys.push(v1Key);
  }

  for (const oldKey of legacyKeys) {
    let parsed = null;
    let raw;
    try {
      raw = legacyStorage.getItem(oldKey);
      parsed = JSON.parse(raw || 'null');
    } catch {
      parsed = null;
    }
    if (!isValidDraftForImage(parsed, imageId)) continue;

    await enqueueKeyOp(oldKey, async () => {
      // The JS queue only serializes this tab. Compare and write atomically across tabs.
      const verified = await db.transaction('rw', db.drafts, async () => {
        if (legacyStorage.getItem(oldKey) !== raw) return false;
        const current = await db.drafts.get(oldKey);
        const updatedAt = parsed.updatedAt ?? 0;
        if (isValidDraftForImage(current, imageId) && (current.updatedAt ?? 0) >= updatedAt) return true;
        const payload = buildDraftPayload(oldKey, userId, projectId, imageId, parsed.tabId, parsed);
        payload.updatedAt = updatedAt;
        await db.drafts.put(payload);
        const stored = await db.drafts.get(oldKey);
        return isValidDraftForImage(stored, imageId) && stored.updatedAt === updatedAt;
      });
      if (verified && legacyStorage.getItem(oldKey) === raw) {
        legacyStorage.removeItem(oldKey);
      }
    });
  }
}

export async function readDraftForTab(
  userId,
  projectId,
  imageId,
  tabId,
  { db = null, legacyStorage = typeof localStorage !== 'undefined' ? localStorage : null } = {}
) {
  const targetDb = db || await getDefaultDraftDb();
  try {
    await migrateLegacyDrafts(userId, projectId, imageId, targetDb, legacyStorage);
  } catch {
    // Migration failure should never prevent reading existing IndexedDB drafts
  }

  const ownKey = draftKeyV2(userId, projectId, imageId, tabId);
  const ownDraft = await enqueueKeyOp(ownKey, () => targetDb.drafts.get(ownKey));
  if (isValidDraftForImage(ownDraft, imageId)) {
    return { draft: ownDraft, sourceKey: ownKey, fromOtherTab: false };
  }

  const allMatches = await targetDb.drafts
    .where('[userId+projectId+imageId]')
    .equals([String(userId), String(projectId), String(imageId)])
    .toArray();

  const candidates = allMatches
    .filter((entry) => entry.key !== ownKey && isValidDraftForImage(entry, imageId))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));

  if (!candidates.length) return null;
  return { draft: candidates[0], sourceKey: candidates[0].key, fromOtherTab: true };
}

// Look up only keys for the visible page. Do not hydrate masks or migrate drafts on a list view.
export async function watchDraftImages(images, onChange) {
  const userId = getDraftUserId(localStorage);
  const entries = images.map(image => [userId, String(image.projectId?._id || image.projectId), String(image._id)]);
  const legacy = new Set();
  const keys = Object.keys(localStorage).filter(key => key.startsWith('labelweb:segmentation:'));
  for (const entry of entries) {
    if (keys.some(key => key === draftKeyV1(...entry) || key.startsWith(draftPrefixV2(...entry)))) legacy.add(entry[2]);
  }
  onChange(legacy);
  const { liveQuery } = await import('dexie');
  const db = await getDefaultDraftDb();
  const subscription = liveQuery(() => db.drafts.where('[userId+projectId+imageId]').anyOf(entries).uniqueKeys())
    .subscribe({
      next: ids => onChange(new Set([...legacy, ...ids.map(entry => entry[2])])),
      error: () => onChange(legacy)
    });
  return () => subscription.unsubscribe();
}

export function parseTabSavedBroadcast(data, userId, projectId, imageId, currentTabId) {
  if (!data || data.type !== 'saved') return null;
  if (
    String(data.userId) !== String(userId) ||
    String(data.projectId) !== String(projectId) ||
    String(data.imageId) !== String(imageId) ||
    data.tabId === currentTabId
  ) {
    return null;
  }
  return data;
}
