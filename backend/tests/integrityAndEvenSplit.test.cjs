const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.MINIO_ENDPOINT = '127.0.0.1';
process.env.MINIO_ACCESS_KEY = 'local-test';
process.env.MINIO_SECRET_KEY = randomBytes(16).toString('hex');

const User = require('../models/User');
const Project = require('../models/Project');
const Image = require('../models/Image');
const Evaluation = require('../models/Evaluation');
const Segmentation = require('../models/Segmentation');
const FinalMask = require('../models/FinalMask');
const AnnotationJob = require('../models/AnnotationJob');
const AiModel = require('../models/AiModel');
const activity = require('../utils/activity');
const { minioClient } = require('../config/minio');
const { verifyToken } = require('../middleware/authmiddleware');
const {
  normalizeLockKey,
  withProjectWriteLock,
  withProjectWriteLocks,
  isProjectWriteLocked
} = require('../utils/projectWriteLock');
const {
  SPLIT_PENDING_MESSAGE,
  getEffectiveProjectAccess,
  hasProjectAccess,
  buildProjectParts,
  assignNewImagePartIds,
  isSinglePartProject,
  normalizeId
} = require('../utils/projectAccess');
const { computeProjectPartCounts, getProjectValidPartIds } = require('../utils/imageParts');
const projectRepository = require('../services/project/projectRepository');
const projectService = require('../services/project/projectService');
const projectValidation = require('../services/project/projectValidation');
const imageService = require('../services/image/imageService');
const aiModelService = require('../services/aiModel/aiModelService');
const { saveImageSegmentation } = require('../services/segmentation/annotation');
const { submitReviewDecision } = require('../services/segmentation/review');
const { saveFinalMaskDraft } = require('../services/segmentation/finalMask');
const { resolveApprovedFinalMaskForExport } = require('../services/segmentation/export');
const segAccess = require('../services/segmentation/access');
const { reviewFor } = require('../utils/segmentationReview');

const ADMIN_ID = '607f1f77bcf86cd799439801';
const USER_ID = '607f1f77bcf86cd799439802';
const REVIEWER_ID = '607f1f77bcf86cd799439803';
const PROJ_A = '607f1f77bcf86cd799439901';
const PROJ_B = '607f1f77bcf86cd799439902';
const PROJ_C = '607f1f77bcf86cd799439903';
const IMG_1 = '607f1f77bcf86cd799439701';
const IMG_2 = '607f1f77bcf86cd799439702';
const JOB_1 = '607f1f77bcf86cd799439601';
const MODEL_1 = '607f1f77bcf86cd799439501';

let server;
let origin;

function makeQuery(resolveValue) {
  const exec = async () => resolveValue();
  const query = {
    select() { return query; },
    populate() { return query; },
    sort() { return query; },
    limit() { return query; },
    skip() { return query; },
    lean: exec,
    then(onFulfilled, onRejected) { return exec().then(onFulfilled, onRejected); },
    catch(onRejected) { return exec().catch(onRejected); }
  };
  return query;
}

function makeProjectDoc(raw) {
  return {
    ...raw,
    toObject() {
      const copy = { ...raw };
      return copy;
    }
  };
}

function tokenFor(userId, role = 'user') {
  return jwt.sign({ userId, role }, process.env.JWT_SECRET, { expiresIn: '5m' });
}

async function reqJson(method, path, token, body) {
  const res = await fetch(origin + '/api' + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

before(async () => {
  minioClient.bucketExists = async () => true;
  minioClient.setBucketPolicy = async () => {};
  activity.record = async () => {};
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    verifyToken,
    require('../controllers/user'),
    require('../controllers/evaluate'),
    require('../controllers/jobs'),
    require('../controllers/project')
  );
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
});

after(() => server?.close());

test('Bug 1: projectWriteLock normalizes ObjectId casing and avoids deadlock across reversed project arrays', async () => {
  assert.equal(normalizeLockKey(PROJ_A.toUpperCase()), PROJ_A);

  const events = [];
  const p1 = withProjectWriteLock(PROJ_A.toUpperCase(), async () => {
    assert.equal(isProjectWriteLocked(PROJ_A.toLowerCase()), true);
    events.push('p1:start');
    await new Promise((r) => setTimeout(r, 25));
    events.push('p1:end');
  });
  const p2 = withProjectWriteLock(PROJ_A.toLowerCase(), async () => {
    events.push('p2:start');
    events.push('p2:end');
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(events, ['p1:start', 'p1:end', 'p2:start', 'p2:end']);
  assert.equal(isProjectWriteLocked(PROJ_A), false);

  const multiOrder = [];
  await Promise.all([
    withProjectWriteLocks([PROJ_B, PROJ_A.toUpperCase(), PROJ_A], async () => {
      multiOrder.push('a:start');
      await new Promise((r) => setTimeout(r, 20));
      multiOrder.push('a:end');
    }),
    withProjectWriteLocks([PROJ_A, PROJ_B], async () => {
      multiOrder.push('b:start');
      multiOrder.push('b:end');
    })
  ]);
  assert.deepEqual(multiOrder, ['a:start', 'a:end', 'b:start', 'b:end']);
});

test('Bug 1: concurrent PUT /users/:id waits on project lock and returns 409 instead of resurrecting revoked grant', async (t) => {
  const userState = {
    _id: USER_ID,
    username: 'worker',
    role: 'user',
    allowedProjects: [PROJ_A],
    projectPermissions: [{ projectId: PROJ_A, partIds: ['1'] }]
  };
  const projectState = {
    _id: PROJ_A,
    name: 'Proj A',
    labels: ['A'],
    splitRatios: [100],
    splitPercent: 100,
    imagesPerPart: null,
    evenPartCount: null,
    partSequence: 1
  };
  const images = [
    { _id: IMG_1, projectId: PROJ_A, partId: '1', uploadDate: new Date(1000) },
    { _id: IMG_2, projectId: PROJ_A, partId: '1', uploadDate: new Date(2000) }
  ];

  let releaseHold;
  const holdReady = new Promise((resolve) => { releaseHold = resolve; });
  let preLockReadDone;
  const preLockSeen = new Promise((resolve) => { preLockReadDone = resolve; });
  let userFindCount = 0;

  t.mock.method(User, 'findById', (id) => {
    const key = normalizeId(id);
    if (key === ADMIN_ID) {
      return makeQuery(() => ({ _id: ADMIN_ID, username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] }));
    }
    if (key === USER_ID) {
      userFindCount += 1;
      // Call 1 = pre-lock read (sees PROJ_A granted); Call 2+ = in-lock re-read (sees revoked state)
      const snapshot = {
        ...userState,
        allowedProjects: [...userState.allowedProjects],
        projectPermissions: userState.projectPermissions.map((e) => ({ ...e, partIds: [...e.partIds] }))
      };
      if (userFindCount === 1) preLockReadDone();
      return makeQuery(() => snapshot);
    }
    return makeQuery(() => null);
  });
  const updateUserMock = t.mock.method(User, 'findByIdAndUpdate', () => {
    throw new Error('Must not overwrite user when project grant was concurrently revoked');
  });
  t.mock.method(Project, 'find', () => makeQuery(() => [makeProjectDoc(projectState)]));
  t.mock.method(Image, 'find', () => makeQuery(() => images));

  // Simulate projectService.updateProject holding the lock while revoking PROJ_A.
  const splitTask = withProjectWriteLock(PROJ_A, async () => {
    await preLockSeen;
    userState.allowedProjects = [];
    userState.projectPermissions = [];
    projectState.splitRatios = [50, 50];
    await holdReady;
  });

  const userPutPromise = reqJson('PUT', `/users/${USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'reviewer',
    allowedProjects: [PROJ_A]
  });

  await preLockSeen;
  releaseHold();
  await splitTask;

  const res = await userPutPromise;
  assert.equal(res.status, 409);
  assert.equal(updateUserMock.mock.callCount(), 0);
});

test('Bug 1: stale PUT /users/:id on a newly single-part revoked project does NOT resurrect grant; lock-set expansion retries', async (t) => {
  const userState = {
    _id: USER_ID,
    username: 'worker',
    role: 'user',
    allowedProjects: [],
    projectPermissions: []
  };
  const projectA = {
    _id: PROJ_A,
    name: 'Proj A Single',
    splitRatios: [100],
    splitPercent: 100,
    imagesPerPart: null,
    evenPartCount: null,
    partSequence: 1
  };
  const images = [{ _id: IMG_1, projectId: PROJ_A, partId: '1', uploadDate: new Date(1000) }];
  let lastUpdate = null;

  t.mock.method(User, 'findById', (id) => {
    const key = normalizeId(id);
    if (key === ADMIN_ID) {
      return makeQuery(() => ({ _id: ADMIN_ID, username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] }));
    }
    return makeQuery(() => ({
      ...userState,
      allowedProjects: [...userState.allowedProjects],
      projectPermissions: userState.projectPermissions.map((e) => ({ ...e, partIds: [...e.partIds] }))
    }));
  });
  t.mock.method(User, 'findByIdAndUpdate', (id, update) => {
    lastUpdate = update;
    return makeQuery(() => ({
      _id: id,
      username: 'worker',
      role: update.role,
      allowedProjects: update.allowedProjects,
      projectPermissions: update.projectPermissions
    }));
  });
  t.mock.method(Project, 'find', () => makeQuery(() => [makeProjectDoc(projectA)]));
  t.mock.method(Image, 'find', () => makeQuery(() => images));

  // No confirmedProjectIds / explicit projectPermissions / confirmAllPartsProjectIds -> stays revoked!
  const staleRes = await reqJson('PUT', `/users/${USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'reviewer',
    allowedProjects: [PROJ_A]
  });
  assert.equal(staleRes.status, 200);
  assert.deepEqual(lastUpdate.allowedProjects, []);
  assert.deepEqual(lastUpdate.projectPermissions, []);

  // Lock-set expansion retry: user gains unlocked PROJ_C while waiting on PROJ_A lock -> detects change & returns 409.
  let userReads = 0;
  let preDone;
  const preReady = new Promise((resolve) => { preDone = resolve; });
  User.findById.mock.mockImplementation((id) => {
    const key = normalizeId(id);
    if (key === ADMIN_ID) {
      return makeQuery(() => ({ _id: ADMIN_ID, username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] }));
    }
    userReads += 1;
    if (userReads === 1) {
      preDone();
      return makeQuery(() => ({ _id: USER_ID, username: 'worker', role: 'user', allowedProjects: [PROJ_A], projectPermissions: [{ projectId: PROJ_A, partIds: ['1'] }] }));
    }
    return makeQuery(() => ({
      _id: USER_ID,
      username: 'worker',
      role: 'user',
      allowedProjects: [PROJ_A, PROJ_C],
      projectPermissions: [
        { projectId: PROJ_A, partIds: ['1'] },
        { projectId: PROJ_C, partIds: ['1'] }
      ]
    }));
  });
  const expandLock = withProjectWriteLock(PROJ_A, async () => {
    await preReady;
    await new Promise((r) => setTimeout(r, 15));
  });
  const expandRes = await reqJson('PUT', `/users/${USER_ID}`, tokenFor(ADMIN_ID, 'admin'), {
    role: 'reviewer',
    allowedProjects: [PROJ_A]
  });
  await expandLock;
  assert.equal(expandRes.status, 409);
});

test('Bug 2: fresh DB permission re-check after acquiring lock blocks evaluate, delete, segmentation, review, finalMask, export, jobs, and aiModel', async (t) => {
  const proj = {
    _id: PROJ_A,
    name: 'Proj A',
    labels: ['A'],
    segmentationClasses: [{ id: 1, name: 'A', color: '#ff0000', active: true }],
    splitRatios: [100],
    splitPercent: 100,
    imagesPerPart: null,
    evenPartCount: null,
    partSequence: 1,
    aiModelId: MODEL_1
  };
  const img = { _id: IMG_1, filename: 'a.png', projectId: PROJ_A, partId: '1', storageKey: 'a.png', deletionPending: false };

  let revoked = false;
  const userObj = (role = 'user') => ({
    _id: USER_ID,
    userId: USER_ID,
    username: 'actor',
    role,
    allowedProjects: revoked ? [] : [PROJ_A],
    projectPermissions: revoked ? [] : [{ projectId: PROJ_A, partIds: ['1'] }]
  });

  // 1. POST /evaluate & DELETE /evaluate/:imageId: verifyToken sees allowed, in-lock loadFreshUser sees revoked.
  t.mock.method(User, 'findById', () => {
    const snap = userObj('user');
    return makeQuery(() => snap);
  });
  t.mock.method(Image, 'findById', () => makeQuery(() => img));
  t.mock.method(Image, 'findOne', () => makeQuery(() => img));
  t.mock.method(Project, 'findById', () => makeQuery(() => makeProjectDoc(proj)));
  t.mock.method(Project, 'findOne', () => makeQuery(() => makeProjectDoc(proj)));
  const evalWrite = t.mock.method(Evaluation, 'findOneAndUpdate', async () => null);
  const evalDelete = t.mock.method(Evaluation, 'findOneAndDelete', async () => null);

  let holdDone;
  const evalGate = new Promise((r) => { holdDone = r; });
  const evalLock = withProjectWriteLock(PROJ_A, async () => {
    await evalGate;
    revoked = true;
  });
  const evalReq = reqJson('POST', '/evaluate', tokenFor(USER_ID, 'user'), {
    imageId: IMG_1, projectId: PROJ_A, finalLabels: ['A']
  });
  setTimeout(holdDone, 10);
  await evalLock;
  const evalRes = await evalReq;
  assert.equal(evalRes.status, 403);
  assert.equal(evalWrite.mock.callCount(), 0);

  // DELETE /evaluate: auth sees allowed, fresh DB read inside lock sees revoked.
  revoked = false;
  let verifyCalls = 0;
  User.findById.mock.mockImplementation(() => {
    verifyCalls += 1;
    const isFreshCheck = verifyCalls >= 2;
    return makeQuery(() => ({
      _id: USER_ID,
      username: 'actor',
      role: 'user',
      allowedProjects: isFreshCheck ? [] : [PROJ_A],
      projectPermissions: isFreshCheck ? [] : [{ projectId: PROJ_A, partIds: ['1'] }]
    }));
  });
  const delRes = await reqJson('DELETE', `/evaluate/${IMG_1}`, tokenFor(USER_ID, 'user'));
  assert.equal(delRes.status, 403);
  assert.equal(evalDelete.mock.callCount(), 0);

  // 2. Segmentation PUT: initial access passes, in-lock fresh check fails -> zero writes.
  const segCreate = t.mock.method(Segmentation, 'create', async () => { throw new Error('Should not create'); });
  const segUpdate = t.mock.method(Segmentation, 'findOneAndUpdate', async () => { throw new Error('Should not update'); });
  let segCalls = 0;
  User.findById.mock.mockImplementation(() => {
    segCalls += 1;
    return makeQuery(() => ({
      _id: USER_ID,
      username: 'actor',
      role: 'user',
      allowedProjects: [],
      projectPermissions: []
    }));
  });
  const staleUser = { userId: USER_ID, username: 'actor', role: 'user', allowedProjects: [PROJ_A], projectPermissions: [{ projectId: PROJ_A, partIds: ['1'] }] };
  await assert.rejects(
    () => saveImageSegmentation(staleUser, IMG_1, { width: 4, height: 4, revision: 0, regions: [], annotationState: 'negative' }),
    { status: 403 }
  );
  assert.ok(segCalls >= 1);
  assert.equal(segCreate.mock.callCount(), 0);
  assert.equal(segUpdate.mock.callCount(), 0);

  // 3. Review submit, FinalMask draft, Export: stale reviewer loses role/permission inside lock -> zero writes.
  const imgUpdateOne = t.mock.method(Image, 'updateOne', async () => { throw new Error('Should not update Image'); });
  const fmCreate = t.mock.method(FinalMask, 'create', async () => { throw new Error('Should not create FinalMask'); });
  User.findById.mock.mockImplementation(() => makeQuery(() => ({
    _id: REVIEWER_ID,
    username: 'rev',
    role: 'user', // demoted!
    allowedProjects: [PROJ_A],
    projectPermissions: [{ projectId: PROJ_A, partIds: ['1'] }]
  })));
  const staleReviewer = {
    userId: REVIEWER_ID,
    username: 'rev',
    role: 'reviewer',
    allowedProjects: [PROJ_A],
    projectPermissions: [{ projectId: PROJ_A, partIds: ['1'] }]
  };
  const snap = reviewFor(null, []).snapshot;
  await assert.rejects(
    () => submitReviewDecision(staleReviewer, IMG_1, {
      status: 'changes_requested', note: 'fix', snapshot: snap, version: 0, raterIds: [USER_ID]
    }),
    { status: 403 }
  );
  await assert.rejects(
    () => saveFinalMaskDraft(staleReviewer, IMG_1, {
      snapshot: snap, reviewVersion: 0, sourceType: 'edited_consensus', raterIds: [USER_ID]
    }),
    { status: 403 }
  );
  await assert.rejects(
    () => resolveApprovedFinalMaskForExport(staleReviewer, IMG_1),
    { status: 403 }
  );
  assert.equal(imgUpdateOne.mock.callCount(), 0);
  assert.equal(fmCreate.mock.callCount(), 0);

  // 4. PATCH /jobs/:id: auth sees allowed, fresh DB read inside lock sees revoked -> zero job update.
  const job = {
    _id: JOB_1,
    projectId: PROJ_A,
    assigneeId: USER_ID,
    reviewerId: REVIEWER_ID,
    mode: 'classification',
    status: 'assigned',
    version: 0,
    imageIds: [IMG_1]
  };
  t.mock.method(AnnotationJob, 'findById', () => makeQuery(() => job));
  t.mock.method(Image, 'find', () => makeQuery(() => [img]));
  t.mock.method(Project, 'find', () => makeQuery(() => [makeProjectDoc(proj)]));
  t.mock.method(User, 'find', () => makeQuery(() => [
    { _id: USER_ID, username: 'actor', role: 'user', allowedProjects: [], projectPermissions: [] },
    { _id: REVIEWER_ID, username: 'rev', role: 'reviewer', allowedProjects: [PROJ_A], projectPermissions: [{ projectId: PROJ_A, partIds: ['1'] }] }
  ]));
  const jobUpdate = t.mock.method(AnnotationJob, 'findOneAndUpdate', async () => { throw new Error('Should not update job'); });
  let jobUserCalls = 0;
  User.findById.mock.mockImplementation(() => {
    jobUserCalls += 1;
    return makeQuery(() => ({
      _id: USER_ID,
      username: 'actor',
      role: 'user',
      allowedProjects: jobUserCalls >= 2 ? [] : [PROJ_A],
      projectPermissions: jobUserCalls >= 2 ? [] : [{ projectId: PROJ_A, partIds: ['1'] }]
    }));
  });
  const jobRes = await reqJson('PATCH', `/jobs/${JOB_1}`, tokenFor(USER_ID, 'user'), { version: 0, action: 'submit', note: '' });
  assert.equal(jobRes.status, 403);
  assert.equal(jobUpdate.mock.callCount(), 0);

  // 5. aiModelService.predictWithAiModel rejects revoked user even when stale user arg had access.
  t.mock.method(AiModel, 'findById', () => makeQuery(() => ({ _id: MODEL_1, minioPath: 'm.pt' })));
  User.findById.mock.mockImplementation(() => makeQuery(() => ({
    _id: USER_ID, username: 'actor', role: 'user', allowedProjects: [], projectPermissions: []
  })));
  await assert.rejects(() => aiModelService.predictWithAiModel(MODEL_1, IMG_1, staleUser), { status: 403 });
});

test('Bug 3: splitPending blocks User/Reviewer with explicit projectPermissions across endpoints while preserving Admin recovery', async (t) => {
  const pendingProject = {
    _id: PROJ_B,
    name: 'Pending Split',
    labels: ['A'],
    splitRatios: [50, 50],
    splitPercent: 50,
    imagesPerPart: null,
    evenPartCount: null,
    partSequence: 2,
    splitPending: true,
    aiModelId: MODEL_1
  };
  const explicitUser = {
    _id: USER_ID,
    userId: USER_ID,
    username: 'explicit',
    role: 'user',
    allowedProjects: [PROJ_B],
    projectPermissions: [{ projectId: PROJ_B, partIds: ['1'] }]
  };
  const explicitReviewer = {
    _id: REVIEWER_ID,
    userId: REVIEWER_ID,
    username: 'rev',
    role: 'reviewer',
    allowedProjects: [PROJ_B],
    projectPermissions: [{ projectId: PROJ_B, partIds: ['1'] }]
  };
  const admin = { _id: ADMIN_ID, userId: ADMIN_ID, username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] };
  const img = { _id: IMG_1, filename: 'p.png', projectId: PROJ_B, partId: '1', storageKey: 'p.png', deletionPending: false };

  // Direct access helpers block explicit User & Reviewer, allow Admin
  assert.equal(getEffectiveProjectAccess(explicitUser, pendingProject).source, 'split_pending');
  assert.equal(getEffectiveProjectAccess(explicitReviewer, pendingProject).hasAccess, false);
  assert.equal(hasProjectAccess(explicitReviewer, pendingProject), false);
  assert.equal(getEffectiveProjectAccess(admin, pendingProject).hasAccess, true);

  t.mock.method(Project, 'find', () => makeQuery(() => [makeProjectDoc(pendingProject)]));
  t.mock.method(Project, 'findById', () => makeQuery(() => makeProjectDoc(pendingProject)));
  t.mock.method(Project, 'findOne', () => makeQuery(() => makeProjectDoc(pendingProject)));
  t.mock.method(Image, 'find', () => makeQuery(() => [img]));
  t.mock.method(Image, 'findById', () => makeQuery(() => img));
  t.mock.method(Image, 'findOne', () => makeQuery(() => img));
  t.mock.method(Image, 'aggregate', async () => [{ _id: { projectId: PROJ_B, partId: '1' }, count: 1 }]);
  t.mock.method(AnnotationJob, 'distinct', async () => []);
  t.mock.method(Segmentation, 'distinct', async () => []);
  t.mock.method(FinalMask, 'distinct', async () => []);
  t.mock.method(Evaluation, 'distinct', async () => []);
  t.mock.method(AiModel, 'findById', () => makeQuery(() => ({ _id: MODEL_1, minioPath: 'm.pt' })));
  t.mock.method(User, 'findById', (id) => {
    const key = normalizeId(id);
    if (key === ADMIN_ID) return makeQuery(() => admin);
    if (key === REVIEWER_ID) return makeQuery(() => explicitReviewer);
    return makeQuery(() => explicitUser);
  });

  // listProjects: non-admin sees [], Admin sees splitPending: true for recovery
  assert.deepEqual(await projectService.listProjects(explicitUser), []);
  assert.deepEqual(await projectService.listProjects(explicitReviewer), []);
  const adminProjects = await projectService.listProjects(admin);
  assert.equal(adminProjects.length, 1);
  assert.equal(adminProjects[0].splitPending, true);

  // imageService listImages & resolveImageFileAccess return 403 with clear message
  await assert.rejects(
    () => imageService.listImages(explicitUser, { projectId: PROJ_B }),
    (err) => err.status === 403 && err.message === SPLIT_PENDING_MESSAGE
  );
  await assert.rejects(
    () => imageService.resolveImageFileAccess(explicitReviewer, IMG_1),
    (err) => err.status === 403 && err.message === SPLIT_PENDING_MESSAGE
  );

  // evaluate POST / DELETE blocked with 403
  const evalPost = await reqJson('POST', '/evaluate', tokenFor(USER_ID, 'user'), {
    imageId: IMG_1, projectId: PROJ_B, finalLabels: ['A']
  });
  assert.equal(evalPost.status, 403);
  assert.equal(evalPost.data.message, SPLIT_PENDING_MESSAGE);

  // segmentation access helpers block non-admin, allow admin
  await assert.rejects(
    () => segAccess.projectAccess(explicitReviewer, PROJ_B),
    (err) => err.status === 403 && err.message === SPLIT_PENDING_MESSAGE
  );
  await assert.rejects(
    () => segAccess.reviewImage(explicitReviewer, IMG_1),
    (err) => err.status === 403 && err.message === SPLIT_PENDING_MESSAGE
  );
  await assert.doesNotReject(() => segAccess.projectAccess(admin, PROJ_B));

  // aiModel status & predict blocked
  await assert.rejects(
    () => aiModelService.getAiModelStatus(MODEL_1, explicitUser),
    (err) => err.status === 403 && err.message === SPLIT_PENDING_MESSAGE
  );
  await assert.rejects(
    () => aiModelService.predictWithAiModel(MODEL_1, IMG_1, explicitUser),
    (err) => err.status === 403 && err.message === SPLIT_PENDING_MESSAGE
  );

  // workspace hides pending project from non-admin
  const ws = await reqJson('GET', '/workspace', tokenFor(USER_ID, 'user'));
  assert.equal(ws.status, 200);
  assert.equal(ws.data.projects.length, 0);
});

test('Bug 4 & Bug 5: evenPartCount splits 1,000 images into 7 parts [143x6, 142x1], preserves existing partIds on upload, separates actual vs projected, and supports rollback', async (t) => {
  // 1. Exact distribution for 1,000 images / 7 parts
  const parts = buildProjectParts(1000, [], 100, null, 7);
  const sizes = parts.map((p) => p.endIndex - p.startIndex);
  assert.deepEqual(sizes, [143, 143, 143, 143, 143, 143, 142]);
  assert.equal(Math.max(...sizes) - Math.min(...sizes), 1);
  assert.equal(sizes.reduce((s, n) => s + n, 0), 1000);

  // 2. Strict validation & feasibility
  for (const invalid of [0, -1, 1.5, 101, true, false, [], {}, '7.0', 'abc']) {
    assert.throws(() => projectValidation.validateEvenPartCount(invalid), { status: 400 });
  }
  assert.equal(projectValidation.validateEvenPartCount('7'), 7);
  assert.throws(() => projectValidation.assertSplitFeasible(5, { evenPartCount: 7 }, {}), { status: 400 });
  assert.doesNotThrow(() => projectValidation.assertSplitFeasible(1000, { evenPartCount: 7 }, {}));

  // 3. Mode switching clears stale fields cleanly & legacy project remains single-part compatible
  assert.equal(isSinglePartProject({ _id: PROJ_A, splitRatios: [100], splitPercent: 100, partSequence: 1 }), true);
  assert.equal(isSinglePartProject({ _id: PROJ_A, evenPartCount: 7, partSequence: 7 }), false);
  assert.equal(isSinglePartProject({ _id: PROJ_A, evenPartCount: 1, partSequence: 1 }), true);

  const toEven = projectValidation.resolveUpdateSplitConfig({ evenPartCount: 7 }, { imagesPerPart: 50, splitRatios: [] });
  assert.deepEqual(toEven.effective.mode, 'evenParts');
  assert.equal(toEven.persistFields.imagesPerPart, null);
  assert.equal(toEven.persistFields.evenPartCount, 7);

  const toPct = projectValidation.resolveUpdateSplitConfig({ splitRatios: [40, 60] }, { evenPartCount: 7, splitRatios: [] });
  assert.equal(toPct.effective.mode, 'percentage');
  assert.equal(toPct.persistFields.evenPartCount, null);
  assert.equal(toPct.persistFields.imagesPerPart, null);

  // 4. Incremental upload preserves existing partIds and balances evenParts additions
  const existing1000 = parts.flatMap((part) =>
    Array.from({ length: part.endIndex - part.startIndex }, (_, i) => ({
      _id: `${part.partId}-${i}`,
      partId: part.partId,
      uploadDate: new Date(1000 + i)
    }))
  );
  const existingCopy = existing1000.map((item) => ({ ...item }));
  const added = assignNewImagePartIds({ evenPartCount: 7, partSequence: 7 }, existing1000, 3);
  // Part 7 starts at 142 so 1st goes to Part 7 (143), 2nd to Part 1 (144), 3rd to Part 2 (144).
  assert.deepEqual(added.partIds, ['7', '1', '2']);
  assert.deepEqual(existing1000, existingCopy);

  // Skewed saved partCounts differ from theoretical spans (Bug 4)
  const skewedImages = [
    { _id: '1', partId: '1', uploadDate: new Date(4000) },
    { _id: '2', partId: '1', uploadDate: new Date(3000) },
    { _id: '3', partId: '1', uploadDate: new Date(2000) },
    { _id: '4', partId: '2', uploadDate: new Date(1000) }
  ];
  assert.deepEqual(computeProjectPartCounts({ evenPartCount: 2 }, skewedImages), { 1: 3, 2: 1 });
  assert.deepEqual(getProjectValidPartIds({ evenPartCount: 2 }, skewedImages), ['1', '2']);

  // 5. Rollback restores evenPartCount when reassignment fails
  const existing = {
    _id: PROJ_A,
    name: 'Proj Even',
    splitPercent: 100,
    splitRatios: [],
    imagesPerPart: null,
    evenPartCount: 3,
    partSequence: 3
  };
  const imgs = Array.from({ length: 7 }, (_, i) => ({
    _id: `607f1f77bcf86cd79943920${i}`,
    partId: String((i % 3) + 1),
    uploadDate: new Date(10000 - i)
  }));
  let capturedPatch = null;
  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => imgs.length);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => imgs);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => []);
  t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true }));
  t.mock.method(projectRepository, 'updateProjectById', async () => ({ ...existing, evenPartCount: 2, splitPending: true }));
  t.mock.method(Image, 'bulkWrite', async () => { throw new Error('Simulated reassignment failure'); });
  t.mock.method(projectRepository, 'restoreProjectImageParts', async () => ({ confirmed: true }));
  t.mock.method(projectRepository, 'restoreProjectSnapshot', async (pid, patch) => {
    capturedPatch = patch;
    return { confirmed: true };
  });
  t.mock.method(projectRepository, 'restoreNonAdminProjectAccess', async () => ({ confirmed: true }));

  await assert.rejects(
    projectService.updateProject(PROJ_A, { evenPartCount: 2, imagesPerPart: null }),
    /Simulated reassignment failure/
  );
  assert.equal(capturedPatch.setFields.evenPartCount, 3);
});
