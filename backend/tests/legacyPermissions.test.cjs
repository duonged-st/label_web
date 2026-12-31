'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || randomBytes(32).toString('hex');
process.env.MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || '127.0.0.1';
process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'local-test';
process.env.MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || randomBytes(16).toString('hex');

const User = require('../models/User');
const Project = require('../models/Project');
const Image = require('../models/Image');
const Evaluation = require('../models/Evaluation');
const Segmentation = require('../models/Segmentation');
const FinalMask = require('../models/FinalMask');
const AnnotationJob = require('../models/AnnotationJob');
const AiModel = require('../models/AiModel');

const { verifyToken } = require('../middleware/authmiddleware');
const { getEffectiveProjectAccess, normalizeId } = require('../utils/projectAccess');
const { getProjectSegmentationSummary } = require('../services/segmentation/annotation');
const { getProjectReviewQueue } = require('../services/segmentation/review');
const imageService = require('../services/image/imageService');
const projectService = require('../services/project/projectService');
const aiModelService = require('../services/aiModel/aiModelService');

const ADMIN_ID = '607f1f77bcf86cd799439001';
const LEGACY_USER_ID = '607f1f77bcf86cd799439002';
const REVIEWER_ID = '607f1f77bcf86cd799439003';
const REVOKED_USER_ID = '607f1f77bcf86cd799439004';
const PART1_USER_ID = '607f1f77bcf86cd799439005';
const STALE_USER_ID = '607f1f77bcf86cd799439006';

const PROJ_SINGLE_ID = '607f1f77bcf86cd799439101';
const PROJ_SPLIT_ID = '607f1f77bcf86cd799439102';
const PROJ_PENDING_ID = '607f1f77bcf86cd799439103';
const PROJ_OTHER_ID = '607f1f77bcf86cd799439104';
const MODEL_ID = '607f1f77bcf86cd799439201';

const IMG_S1 = '607f1f77bcf86cd799439301';
const IMG_P1_A = '607f1f77bcf86cd799439311';
const IMG_P1_B = '607f1f77bcf86cd799439312';
const IMG_P2_A = '607f1f77bcf86cd799439313';
const IMG_P2_B = '607f1f77bcf86cd799439314';
const IMG_OTHER = '607f1f77bcf86cd799439399';
const IMG_DEL = '607f1f77bcf86cd799439398';

const PROJECTS = [
  {
    _id: PROJ_SINGLE_ID,
    name: 'Legacy Single',
    description: 'single',
    labels: ['A'],
    splitPercent: 100,
    splitRatios: [100],
    imagesPerPart: null,
    partSequence: 0,
    aiModelId: MODEL_ID
  },
  {
    _id: PROJ_SPLIT_ID,
    name: 'Legacy Split',
    description: 'split',
    labels: ['A', 'B'],
    splitPercent: 50,
    splitRatios: [50, 50],
    imagesPerPart: null,
    partSequence: 2,
    aiModelId: MODEL_ID
  },
  {
    _id: PROJ_PENDING_ID,
    name: 'Pending Split',
    description: 'pending',
    labels: ['A'],
    splitPercent: 100,
    splitRatios: [100],
    imagesPerPart: null,
    partSequence: 1,
    splitPending: true
  },
  {
    _id: PROJ_OTHER_ID,
    name: 'Other Project',
    description: 'other',
    labels: ['X'],
    splitPercent: 100,
    splitRatios: [100],
    imagesPerPart: null,
    partSequence: 1
  }
];

function makeProjectDoc(proj) {
  return {
    ...proj,
    toObject() {
      return { ...proj };
    }
  };
}

function makeQuery(resultFn) {
  const query = {
    select() { return query; },
    sort() { return query; },
    skip() { return query; },
    limit() { return query; },
    populate() { return query; },
    lean: async () => resultFn(),
    then(resolve, reject) {
      return Promise.resolve(resultFn()).then(resolve, reject);
    }
  };
  return query;
}

function matchesFilter(doc, filter = {}) {
  if (!filter || Object.keys(filter).length === 0) return true;
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$or') {
      if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    const val = doc[key];
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('$in' in cond) {
        const list = cond.$in.map((v) => (v === null ? null : normalizeId(v)));
        const target = val === null || val === undefined ? null : normalizeId(val);
        if (!list.includes(target)) return false;
      }
      if ('$ne' in cond) {
        if (cond.$ne === true && val === true) return false;
        if (cond.$ne !== true && val === cond.$ne) return false;
      }
      continue;
    }
    if (cond === null) {
      if (val !== null && val !== undefined) return false;
    } else if (normalizeId(val) !== normalizeId(cond)) {
      return false;
    }
  }
  return true;
}

let server;
let origin;

function tokenFor(userId, role = 'user') {
  return jwt.sign({ userId, role }, process.env.JWT_SECRET, { expiresIn: '5m' });
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    verifyToken,
    require('../controllers/jobs'),
    require('../controllers/evaluate'),
    require('../controllers/user')
  );
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
});

after(() => server?.close());

async function request(method, path, token, body = undefined) {
  return fetch(origin + '/api' + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
}

function buildSplitLegacyImages() {
  // PROJ_SPLIT_ID has 4 active legacy images (50/50 split):
  // Part 1: IMG_P1_A (4000), IMG_P1_B (3000)
  // Part 2: IMG_P2_A (2000), IMG_P2_B (1000)
  // IMG_DEL is deletionPending in PROJ_SINGLE_ID so it does not skew the 4-image split test.
  return [
    { _id: IMG_S1, filename: 's1.png', projectId: PROJ_SINGLE_ID, partId: null, uploadDate: new Date(5000), deletionPending: false },
    { _id: IMG_P1_A, filename: 'p1a.png', projectId: PROJ_SPLIT_ID, partId: null, uploadDate: new Date(4000), deletionPending: false },
    { _id: IMG_P1_B, filename: 'p1b.png', projectId: PROJ_SPLIT_ID, partId: null, uploadDate: new Date(3000), deletionPending: false },
    { _id: IMG_P2_A, filename: 'p2a.png', projectId: PROJ_SPLIT_ID, partId: null, uploadDate: new Date(2000), deletionPending: false },
    { _id: IMG_P2_B, filename: 'p2b.png', projectId: PROJ_SPLIT_ID, partId: null, uploadDate: new Date(1000), deletionPending: false },
    { _id: IMG_DEL, filename: 'del.png', projectId: PROJ_SINGLE_ID, partId: null, uploadDate: new Date(500), deletionPending: true },
    { _id: IMG_OTHER, filename: 'other.png', projectId: PROJ_OTHER_ID, partId: '1', uploadDate: new Date(6000), deletionPending: false }
  ];
}

function setupCommonMocks(t, { users, images, projects = PROJECTS }) {
  const userMap = new Map(users.map((u) => [normalizeId(u._id), u]));
  const projectMap = new Map(projects.map((p) => [normalizeId(p._id), p]));

  const bulkWriteMock = t.mock.method(Image, 'bulkWrite', async () => {
    throw new Error('Image.bulkWrite must never be called on read or PUT /users/:id paths');
  });
  t.mock.method(User, 'findById', (id) => makeQuery(() => userMap.get(normalizeId(id)) || null));
  t.mock.method(User, 'find', (filter = {}) => makeQuery(() => users.filter((u) => matchesFilter(u, filter))));
  t.mock.method(Project, 'find', (filter = {}) => makeQuery(() => projects.filter((p) => matchesFilter(p, filter)).map(makeProjectDoc)));
  t.mock.method(Project, 'findById', (id) => {
    const doc = projectMap.get(normalizeId(id)) || null;
    return makeQuery(() => (doc ? makeProjectDoc(doc) : null));
  });
  t.mock.method(Project, 'findOne', (filter = {}) => makeQuery(() => {
    const found = projects.find((p) => matchesFilter(p, filter));
    return found ? makeProjectDoc(found) : null;
  }));
  t.mock.method(Project, 'updateOne', async () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }));
  const imageFindMock = t.mock.method(Image, 'find', (filter = {}) => makeQuery(() => images.filter((img) => matchesFilter(img, filter))));
  t.mock.method(Image, 'findById', (id) => makeQuery(() => images.find((img) => normalizeId(img._id) === normalizeId(id)) || null));
  t.mock.method(Image, 'distinct', async (field, filter = {}) => {
    const matched = images.filter((img) => matchesFilter(img, filter));
    return Array.from(new Set(matched.map((img) => img[field])));
  });
  t.mock.method(Image, 'countDocuments', async (filter = {}) => images.filter((img) => matchesFilter(img, filter)).length);
  t.mock.method(Evaluation, 'distinct', async () => []);
  t.mock.method(Evaluation, 'find', () => makeQuery(() => []));
  t.mock.method(Evaluation, 'aggregate', async () => []);
  t.mock.method(Segmentation, 'find', () => makeQuery(() => []));
  t.mock.method(Segmentation, 'aggregate', async () => []);
  t.mock.method(Segmentation, 'distinct', async () => []);
  t.mock.method(FinalMask, 'find', () => makeQuery(() => []));
  t.mock.method(FinalMask, 'distinct', async () => []);
  t.mock.method(AnnotationJob, 'distinct', async () => []);

  return { bulkWriteMock, imageFindMock };
}

test('getEffectiveProjectAccess enforces fail-closed rules for legacy allowedProjects and empty permissions', () => {
  const legacyUser = { _id: LEGACY_USER_ID, role: 'user', allowedProjects: [PROJ_SINGLE_ID, PROJ_SPLIT_ID, PROJ_PENDING_ID], projectPermissions: [] };
  const revokedUser = {
    _id: REVOKED_USER_ID,
    role: 'user',
    allowedProjects: [PROJ_SINGLE_ID],
    projectPermissions: [{ projectId: PROJ_SINGLE_ID, partIds: [] }]
  };
  const scopedUser = {
    _id: PART1_USER_ID,
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID],
    projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['1'] }]
  };

  assert.deepEqual(getEffectiveProjectAccess(legacyUser, PROJECTS[0]), {
    hasAccess: true, allParts: false, partIds: ['1'], source: 'legacy_single_part'
  });
  // Split project, pending split project, and raw ID without project config MUST be denied.
  assert.equal(getEffectiveProjectAccess(legacyUser, PROJECTS[1]).hasAccess, false);
  assert.equal(getEffectiveProjectAccess(legacyUser, PROJECTS[2]).hasAccess, false);
  assert.equal(getEffectiveProjectAccess(legacyUser, PROJ_SINGLE_ID).hasAccess, false);
  // Revoked empty partIds must NEVER fall back to allowedProjects.
  assert.equal(getEffectiveProjectAccess(revokedUser, PROJECTS[0]).hasAccess, false);
  assert.equal(getEffectiveProjectAccess(revokedUser, PROJECTS[0]).source, 'empty_permission');
  // Valid explicit permission remains intact.
  assert.deepEqual(getEffectiveProjectAccess(scopedUser, PROJECTS[1]), {
    hasAccess: true, allParts: false, partIds: ['1'], source: 'projectPermissions'
  });
  // Cross-project denied.
  assert.equal(getEffectiveProjectAccess(scopedUser, PROJECTS[3]).hasAccess, false);
});

test('Legacy partId: null images work in-memory across Review Queue, Workspace, and Jobs without bulkWrite', async (t) => {
  const users = [
    { _id: ADMIN_ID, username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] },
    { _id: PART1_USER_ID, username: 'u1', role: 'user', allowedProjects: [PROJ_SPLIT_ID], projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['1'] }] },
    { _id: REVIEWER_ID, username: 'rev', role: 'reviewer', allowedProjects: [PROJ_SPLIT_ID], projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['1'] }] }
  ];
  const images = buildSplitLegacyImages();
  const createdJobs = [];
  t.mock.method(AnnotationJob, 'create', async (payload) => {
    const doc = { _id: '607f1f77bcf86cd799439501', version: 0, status: 'assigned', ...payload, updatedAt: new Date() };
    createdJobs.push(doc);
    return doc;
  });
  t.mock.method(AnnotationJob, 'find', () => makeQuery(() => createdJobs));

  const { bulkWriteMock } = setupCommonMocks(t, { users, images });

  // 1. Segmentation Review Queue resolves partId: null in memory and restricts to Part 1 only
  const reviewer = { userId: REVIEWER_ID, username: 'rev', role: 'reviewer', allowedProjects: [PROJ_SPLIT_ID], projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['1'] }] };
  const queue = await getProjectReviewQueue(reviewer, PROJ_SPLIT_ID);
  assert.deepEqual(
    queue.images.map((img) => String(img._id)).sort(),
    [IMG_P1_A, IMG_P1_B].sort()
  );

  // 2. Workspace counts only Part 1 legacy images and hides split fields
  const wsRes = await request('GET', '/workspace', tokenFor(PART1_USER_ID, 'user'));
  assert.equal(wsRes.status, 200);
  const ws = await wsRes.json();
  assert.equal(ws.projects.length, 1);
  assert.equal(ws.projects[0].total, 2);
  assert.equal(ws.projects[0].splitRatios, undefined);
  assert.equal(ws.projects[0].splitPending, undefined);

  // 3. POST /api/jobs succeeds for Part 1 legacy image and rejects Part 2 legacy image
  const okJobRes = await request('POST', '/jobs', tokenFor(ADMIN_ID, 'admin'), {
    title: 'Legacy Job P1',
    projectId: PROJ_SPLIT_ID,
    assigneeId: PART1_USER_ID,
    reviewerId: REVIEWER_ID,
    mode: 'segmentation',
    imageIds: [IMG_P1_A]
  });
  assert.equal(okJobRes.status, 200);

  const badJobRes = await request('POST', '/jobs', tokenFor(ADMIN_ID, 'admin'), {
    title: 'Legacy Job P2',
    projectId: PROJ_SPLIT_ID,
    assigneeId: PART1_USER_ID,
    reviewerId: REVIEWER_ID,
    mode: 'segmentation',
    imageIds: [IMG_P2_A]
  });
  assert.equal(badJobRes.status, 400);

  // 4. GET /api/jobs shows the created job as unblocked for reviewer
  const listJobsRes = await request('GET', '/jobs', tokenFor(REVIEWER_ID, 'reviewer'));
  assert.equal(listJobsRes.status, 200);
  const jobs = await listJobsRes.json();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].blocked, false);

  assert.equal(bulkWriteMock.mock.callCount(), 0);
});

test('getProjectSegmentationSummary eliminates N+1 queries for legacy partId: null images', async (t) => {
  const manyImages = Array.from({ length: 20 }, (_, i) => ({
    _id: `607f1f77bcf86cd799439${String(400 + i).padStart(3, '0')}`,
    filename: `scan_${i}.png`,
    projectId: PROJ_SPLIT_ID,
    partId: null,
    uploadDate: new Date(10000 - i * 10),
    deletionPending: false
  }));
  const users = [
    { _id: PART1_USER_ID, username: 'u1', role: 'user', allowedProjects: [PROJ_SPLIT_ID], projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['1'] }] }
  ];
  const { bulkWriteMock, imageFindMock } = setupCommonMocks(t, { users, images: manyImages });

  const user = { userId: PART1_USER_ID, role: 'user', allowedProjects: [PROJ_SPLIT_ID], projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['1'] }] };
  await getProjectSegmentationSummary(user, PROJ_SPLIT_ID);

  // 1 query to load candidate images + 1 query inside resolveProjectImagePartIds = 2 total (NOT 20+).
  assert.equal(imageFindMock.mock.callCount(), 2);
  assert.equal(bulkWriteMock.mock.callCount(), 0);
});

test('Legacy allowedProjects behaves consistently across listProjects, listImages, file access, evaluate, and aiModel', async (t) => {
  const legacyAccount = {
    _id: LEGACY_USER_ID,
    userId: LEGACY_USER_ID,
    username: 'legacy',
    role: 'user',
    allowedProjects: [PROJ_SINGLE_ID, PROJ_SPLIT_ID, PROJ_PENDING_ID],
    projectPermissions: []
  };
  const revokedAccount = {
    _id: REVOKED_USER_ID,
    userId: REVOKED_USER_ID,
    username: 'revoked',
    role: 'user',
    allowedProjects: [PROJ_SINGLE_ID],
    projectPermissions: [{ projectId: PROJ_SINGLE_ID, partIds: [] }]
  };
  const images = buildSplitLegacyImages();
  const { bulkWriteMock } = setupCommonMocks(t, { users: [legacyAccount, revokedAccount], images });
  t.mock.method(Evaluation, 'findOneAndUpdate', async () => null);
  t.mock.method(AiModel, 'findById', async () => ({ _id: MODEL_ID, minioPath: 'm.pt' }));

  // listProjects: legacy user sees ONLY single unsplit project; revoked user sees none.
  const legacyProjects = await projectService.listProjects(legacyAccount);
  assert.deepEqual(legacyProjects.map((p) => String(p._id)), [PROJ_SINGLE_ID]);
  assert.equal(legacyProjects[0].splitPending, undefined);
  assert.deepEqual(await projectService.listProjects(revokedAccount), []);

  // listImages: legacy user sees only IMG_S1; split/pending/other denied 403.
  const legacyList = await imageService.listImages(legacyAccount, {});
  assert.deepEqual(legacyList.images.map((i) => String(i._id)), [IMG_S1]);
  await assert.rejects(() => imageService.listImages(legacyAccount, { projectId: PROJ_SPLIT_ID }), { status: 403 });
  await assert.rejects(() => imageService.listImages(legacyAccount, { projectId: PROJ_PENDING_ID }), { status: 403 });
  await assert.rejects(() => imageService.listImages(legacyAccount, { projectId: PROJ_OTHER_ID }), { status: 403 });

  // resolveImageFileAccess
  await assert.doesNotReject(() => imageService.resolveImageFileAccess(legacyAccount, IMG_S1));
  await assert.rejects(() => imageService.resolveImageFileAccess(legacyAccount, IMG_P1_A), { status: 403 });
  await assert.rejects(() => imageService.resolveImageFileAccess(revokedAccount, IMG_S1), { status: 403 });

  // evaluate endpoint
  const okEval = await request('POST', '/evaluate', tokenFor(LEGACY_USER_ID), {
    imageId: IMG_S1, projectId: PROJ_SINGLE_ID, finalLabels: ['A']
  });
  assert.equal(okEval.status, 200);
  const splitEval = await request('POST', '/evaluate', tokenFor(LEGACY_USER_ID), {
    imageId: IMG_P1_A, projectId: PROJ_SPLIT_ID, finalLabels: ['A']
  });
  assert.equal(splitEval.status, 403);
  const revokedEval = await request('POST', '/evaluate', tokenFor(REVOKED_USER_ID), {
    imageId: IMG_S1, projectId: PROJ_SINGLE_ID, finalLabels: ['A']
  });
  assert.equal(revokedEval.status, 403);

  // aiModelService.getAiModelStatus respects unified rules (split-only user denied on split project; legacy single-part allowed)
  const splitOnlyLegacy = { ...legacyAccount, allowedProjects: [PROJ_SPLIT_ID] };
  await assert.rejects(() => aiModelService.getAiModelStatus(MODEL_ID, splitOnlyLegacy), { status: 403 });

  assert.equal(bulkWriteMock.mock.callCount(), 0);
});

test('PUT /api/users/:id preserves revoked/empty partIds unless Admin explicitly confirms or specifies partIds', async (t) => {
  const users = [
    { _id: ADMIN_ID, username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] },
    {
      _id: STALE_USER_ID,
      username: 'stale',
      role: 'user',
      allowedProjects: [PROJ_SPLIT_ID, PROJ_SINGLE_ID],
      projectPermissions: [
        { projectId: PROJ_SPLIT_ID, partIds: ['1'] },
        { projectId: PROJ_SINGLE_ID, partIds: [] }
      ]
    },
    {
      _id: REVOKED_USER_ID,
      username: 'badpart',
      role: 'user',
      allowedProjects: [PROJ_SPLIT_ID],
      projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['99'] }]
    }
  ];
  const images = buildSplitLegacyImages();
  const { bulkWriteMock } = setupCommonMocks(t, { users, images });

  let lastUpdate = null;
  t.mock.method(User, 'findByIdAndUpdate', (id, update) => {
    lastUpdate = { id: normalizeId(id), update };
    return makeQuery(() => ({
      _id: id,
      username: 'updated',
      role: update.role,
      allowedProjects: update.allowedProjects.map((pid) => ({ _id: pid, name: pid })),
      projectPermissions: update.projectPermissions
    }));
  });

  // 1. Role change without confirming revoked PROJ_SINGLE_ID: keeps ['1'] on SPLIT, drops empty SINGLE (no silent re-grant).
  const res1 = await request('PUT', `/users/${STALE_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'reviewer',
    allowedProjects: [PROJ_SPLIT_ID, PROJ_SINGLE_ID]
  });
  assert.equal(res1.status, 200);
  assert.deepEqual(lastUpdate.update.allowedProjects, [PROJ_SPLIT_ID]);
  assert.deepEqual(lastUpdate.update.projectPermissions, [
    { projectId: PROJ_SPLIT_ID, partIds: ['1'] }
  ]);

  // 2. Stale invalid partId ['99'] without Admin confirmation stays revoked (NOT widened to ['1','2']).
  const res2 = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'reviewer',
    allowedProjects: [PROJ_SPLIT_ID]
  });
  assert.equal(res2.status, 200);
  assert.deepEqual(lastUpdate.update.allowedProjects, []);
  assert.deepEqual(lastUpdate.update.projectPermissions, []);

  // 3. Explicit projectPermissions re-grants ONLY the specified part ['2'].
  const res3 = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID],
    projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['2'] }]
  });
  assert.equal(res3.status, 200);
  assert.deepEqual(lastUpdate.update.allowedProjects, [PROJ_SPLIT_ID]);
  assert.deepEqual(lastUpdate.update.projectPermissions, [
    { projectId: PROJ_SPLIT_ID, partIds: ['2'] }
  ]);

  // 4. Explicit confirmedProjectIds re-grants validPartIds in memory.
  const res4 = await request('PUT', `/users/${STALE_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID, PROJ_SINGLE_ID],
    confirmedProjectIds: [PROJ_SINGLE_ID]
  });
  assert.equal(res4.status, 200);
  assert.deepEqual(lastUpdate.update.allowedProjects, [PROJ_SPLIT_ID, PROJ_SINGLE_ID]);
  assert.deepEqual(lastUpdate.update.projectPermissions, [
    { projectId: PROJ_SPLIT_ID, partIds: ['1'] },
    { projectId: PROJ_SINGLE_ID, partIds: ['1'] }
  ]);

  // 5. Invalid/empty explicit projectPermissions returns 400.
  const badEmpty = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID],
    projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: [] }]
  });
  assert.equal(badEmpty.status, 400);

  const badPart = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID],
    projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['99'] }]
  });
  assert.equal(badPart.status, 400);

  assert.equal(bulkWriteMock.mock.callCount(), 0);
});

test('Bug 1 & Bug 2: legacy single-part keeps access on role change; multi-part requires explicit parts or confirmAllPartsProjectIds', async (t) => {
  const LEGACY_ROLE_USER_ID = '607f1f77bcf86cd799439007';
  const users = [
    { _id: ADMIN_ID, username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] },
    {
      _id: LEGACY_ROLE_USER_ID,
      username: 'legacyRoleUser',
      role: 'user',
      allowedProjects: [PROJ_SINGLE_ID, PROJ_SPLIT_ID],
      projectPermissions: []
    },
    {
      _id: REVOKED_USER_ID,
      username: 'revokedMulti',
      role: 'user',
      allowedProjects: [PROJ_SPLIT_ID],
      projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: [] }]
    }
  ];
  const images = buildSplitLegacyImages();
  const { bulkWriteMock } = setupCommonMocks(t, { users, images });
  t.mock.method(User, 'findOne', () => makeQuery(() => null));

  let lastUpdate = null;
  t.mock.method(User, 'findByIdAndUpdate', (id, update) => {
    lastUpdate = { id: normalizeId(id), update };
    return makeQuery(() => ({
      _id: id,
      username: 'updated',
      role: update.role,
      allowedProjects: update.allowedProjects.map((pid) => ({ _id: pid, name: pid })),
      projectPermissions: update.projectPermissions
    }));
  });

  // Bug 1: Changing role on legacy account preserves unsplit single-part project and does NOT widen split project.
  const roleRes = await request('PUT', `/users/${LEGACY_ROLE_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'reviewer',
    allowedProjects: [PROJ_SINGLE_ID, PROJ_SPLIT_ID]
  });
  assert.equal(roleRes.status, 200);
  assert.deepEqual(lastUpdate.update.allowedProjects, [PROJ_SINGLE_ID]);
  assert.deepEqual(lastUpdate.update.projectPermissions, [
    { projectId: PROJ_SINGLE_ID, partIds: ['1'] }
  ]);

  // Bug 2a: Re-ticking multi-part project via confirmedProjectIds WITHOUT parts or confirmAllPartsProjectIds returns 400.
  const missingPartsRes = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID],
    confirmedProjectIds: [PROJ_SPLIT_ID]
  });
  assert.equal(missingPartsRes.status, 400);

  // Bug 2b: POST /users with multi-part project WITHOUT parts or confirmAllPartsProjectIds returns 400.
  const createMissingParts = await request('POST', '/users', tokenFor(ADMIN_ID, 'admin'), {
    username: 'newuser_multipart',
    password: 'StrongPassword123!',
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID]
  });
  assert.equal(createMissingParts.status, 400);

  // Bug 2c: Invalid confirmAllPartsProjectIds returns 400.
  const badConfirmAll = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID],
    confirmAllPartsProjectIds: ['not-an-id']
  });
  assert.equal(badConfirmAll.status, 400);

  // Bug 2d: Explicit part selection grants ONLY part 2.
  const pickPart2 = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID],
    projectPermissions: [{ projectId: PROJ_SPLIT_ID, partIds: ['2'] }]
  });
  assert.equal(pickPart2.status, 200);
  assert.deepEqual(lastUpdate.update.projectPermissions, [
    { projectId: PROJ_SPLIT_ID, partIds: ['2'] }
  ]);

  // Bug 2e: Explicit confirmAllPartsProjectIds grants all valid parts ['1', '2'].
  const confirmAll = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'user',
    allowedProjects: [PROJ_SPLIT_ID],
    confirmAllPartsProjectIds: [PROJ_SPLIT_ID]
  });
  assert.equal(confirmAll.status, 200);
  assert.deepEqual(lastUpdate.update.projectPermissions, [
    { projectId: PROJ_SPLIT_ID, partIds: ['1', '2'] }
  ]);

  // Bug 2f: Role edit on revoked multi-part project without confirming keeps it revoked (200, []).
  const keepRevoked = await request('PUT', `/users/${REVOKED_USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'reviewer',
    allowedProjects: [PROJ_SPLIT_ID]
  });
  assert.equal(keepRevoked.status, 200);
  assert.deepEqual(lastUpdate.update.allowedProjects, []);
  assert.deepEqual(lastUpdate.update.projectPermissions, []);

  assert.equal(bulkWriteMock.mock.callCount(), 0);
});

test('Bug 3: listProjects(admin) computes partCounts in memory with zero DB writes and single batched query', async (t) => {
  const PROJ_MIXED_ID = '607f1f77bcf86cd799439105';
  const projects = [
    PROJECTS[0], // PROJ_SINGLE_ID (legacy partId: null)
    PROJECTS[1], // PROJ_SPLIT_ID (legacy partId: null, 50/50 split)
    {
      _id: PROJ_MIXED_ID,
      name: 'Mixed Saved Parts',
      description: 'saved',
      labels: ['Z'],
      splitPercent: 100,
      splitRatios: [100],
      imagesPerPart: null,
      partSequence: 1
    }
  ];
  const images = [
    { _id: IMG_S1, filename: 's1.png', projectId: PROJ_SINGLE_ID, partId: null, uploadDate: new Date(5000) },
    { _id: IMG_P1_A, filename: 'p1a.png', projectId: PROJ_SPLIT_ID, partId: null, uploadDate: new Date(4000) },
    { _id: IMG_P1_B, filename: 'p1b.png', projectId: PROJ_SPLIT_ID, partId: null, uploadDate: new Date(3000) },
    { _id: IMG_P2_A, filename: 'p2a.png', projectId: PROJ_SPLIT_ID, partId: null, uploadDate: new Date(2000) },
    { _id: IMG_P2_B, filename: 'p2b.png', projectId: PROJ_SPLIT_ID, partId: null, uploadDate: new Date(1000) },
    { _id: IMG_OTHER, filename: 'm1.png', projectId: PROJ_MIXED_ID, partId: '1', uploadDate: new Date(6000) }
  ];

  const { bulkWriteMock, imageFindMock } = setupCommonMocks(t, { users: [], images, projects });
  const projectUpdateMock = t.mock.method(Project, 'updateOne', async () => {
    throw new Error('Project.updateOne must not be called during GET /projects');
  });
  t.mock.method(Image, 'aggregate', async () => [
    { _id: { projectId: PROJ_SINGLE_ID, partId: null }, count: 1 },
    { _id: { projectId: PROJ_SPLIT_ID, partId: null }, count: 4 },
    { _id: { projectId: PROJ_MIXED_ID, partId: '1' }, count: 1 }
  ]);

  const result = await projectService.listProjects({ userId: ADMIN_ID, role: 'admin' });
  const byId = new Map(result.map((p) => [String(p._id), p]));

  assert.deepEqual(byId.get(PROJ_SINGLE_ID).partCounts, { 1: 1 });
  assert.equal(byId.get(PROJ_SINGLE_ID).imageCount, 1);
  assert.deepEqual(byId.get(PROJ_SPLIT_ID).partCounts, { 1: 2, 2: 2 });
  assert.equal(byId.get(PROJ_SPLIT_ID).imageCount, 4);
  assert.equal(Object.prototype.hasOwnProperty.call(byId.get(PROJ_SPLIT_ID).partCounts, 'null'), false);
  assert.deepEqual(byId.get(PROJ_MIXED_ID).partCounts, { 1: 1 });
  assert.equal(byId.get(PROJ_MIXED_ID).imageCount, 1);

  // Single batched Image.find across ALL legacy projects (no N+1) and zero DB writes.
  assert.equal(imageFindMock.mock.callCount(), 1);
  assert.equal(bulkWriteMock.mock.callCount(), 0);
  assert.equal(projectUpdateMock.mock.callCount(), 0);
});
