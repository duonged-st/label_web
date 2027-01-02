const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { startStorage, stopStorage } = require('./containers.cjs');

const containers = [];
let server, origin, png, storage;
let Project, User, Image, Evaluation, Segmentation, FinalMask;
let admin;

before(async () => {
  await startStorage(containers);
  storage = require('../../config/minio');
  Project = require('../../models/Project');
  User = require('../../models/User');
  Image = require('../../models/Image');
  Evaluation = require('../../models/Evaluation');
  Segmentation = require('../../models/Segmentation');
  FinalMask = require('../../models/FinalMask');
  const { verifyToken } = require('../../middleware/authmiddleware');
  const app = express();
  app.use(express.json());
  app.use('/api', require('../../controllers/auth'), verifyToken, require('../../utils/activity').trackActivity,
    require('../../controllers/user'),
    require('../../controllers/upload'), require('../../controllers/image'),
    require('../../controllers/evaluate'), require('../../controllers/jobs'),
    require('../../controllers/project'), require('../../controllers/segmentation'));
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port + '/api';
  png = await require('sharp')({ create: { width: 6, height: 4, channels: 3, background: '#abc' } }).png().toBuffer();
  admin = await actor('admin');
});

after(async () => {
  try {
    if (server) await new Promise(resolve => server.close(resolve));
    if (storage) await require('../../workers/maskWorkerPool').shutdownMaskWorkerPool();
  } finally {
    try { await mongoose.disconnect(); } finally { stopStorage(containers); }
  }
});

async function actor(role, projectId, partIds = ['1']) {
  const user = await User.create({
    username: randomUUID(), password: randomUUID(), role,
    allowedProjects: projectId ? [projectId] : [],
    projectPermissions: projectId ? [{ projectId, partIds }] : []
  });
  const id = String(user._id);
  return { id, token: jwt.sign({ userId: id }, process.env.JWT_SECRET, { expiresIn: '5m' }) };
}

async function api(actor, method, path, body, expected = 200) {
  const form = body instanceof FormData;
  const response = await fetch(origin + path, {
    method, signal: AbortSignal.timeout(30_000),
    headers: { Authorization: 'Bearer ' + actor.token, ...(!form && { 'Content-Type': 'application/json' }) },
    body: form ? body : JSON.stringify(body)
  });
  const data = response.headers.get('content-type')?.includes('application/json')
    ? await response.json() : Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, expected, method + ' ' + path + ' ' + (data.message || ''));
  return data;
}

async function newProject() {
  return String((await Project.create({ name: randomUUID(), labels: ['A', 'B'], splitRatios: [100] }))._id);
}

function upload(projectId, count = 1, status = 200) {
  const form = new FormData();
  form.append('projectId', projectId);
  for (let i = 0; i < count; i++) form.append('images', new Blob([png], { type: 'image/png' }), 'sample.png');
  return api(admin, 'POST', '/upload', form, status);
}

async function fixture(count = 1) {
  const projectId = await newProject();
  const images = (await upload(projectId, count)).data;
  const owner = await actor('user', projectId);
  return { projectId, images, imageId: images[0]._id, owner };
}

async function objectKeys(bucket) {
  const keys = [];
  for await (const obj of storage.minioClient.listObjectsV2(bucket, '', true)) keys.push(obj.name);
  return keys.sort();
}

function vote(user, projectId, imageId, label, expected) {
  return api(user, 'POST', '/evaluate', { projectId, imageId, finalLabels: [label] }, expected);
}

function annotation(revision, classId = 1) {
  return {
    revision, width: 6, height: 4, annotationState: 'annotated',
    regions: [{ id: 'poly', type: 'polygon', classId, strokes: [],
      points: [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 3 }, { x: 1, y: 3 }] }]
  };
}

test('Same filename uploads have separate objects and deleting one leaves the other readable', async () => {
  const { images: [a, b], owner } = await fixture(2);
  const rows = await Image.find({ _id: { $in: [a._id, b._id] } }).lean();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.filename === 'sample.png'));
  assert.notEqual(rows[0].storageKey, rows[1].storageKey);
  assert.deepEqual(await api(owner, 'GET', '/images/' + a._id + '/file'), png);
  await api(admin, 'DELETE', '/images/' + a._id);
  assert.equal(await Image.exists({ _id: a._id }), null);
  const keys = await objectKeys(storage.BUCKET_NAME);
  for (const row of rows) assert.equal(keys.includes(row.storageKey), String(row._id) === b._id);
  assert.deepEqual(await api(owner, 'GET', '/images/' + b._id + '/file'), png);
});

test('Failed batch after the first MongoDB insert rolls back records and MinIO objects', async t => {
  const projectId = await newProject();
  const keys = await objectKeys(storage.BUCKET_NAME);
  const insert = Image.insertMany.bind(Image);
  let partialCount;
  const write = t.mock.method(Image, 'insertMany', async docs => {
    await insert(docs.slice(0, 1));
    partialCount = await Image.countDocuments({ projectId });
    throw new Error('Injected failure after partial batch insert');
  });
  await upload(projectId, 2, 500);
  assert.equal(write.mock.callCount(), 1);
  assert.equal(partialCount, 1);
  assert.equal(await Image.countDocuments({ projectId }), 0);
  assert.deepEqual(await objectKeys(storage.BUCKET_NAME), keys);
});

test('MinIO deletion failure leaves image and labels intact for a safe retry', async t => {
  const { projectId, imageId, owner } = await fixture();
  await vote(owner, projectId, imageId, 'A');
  const remove = t.mock.method(storage.minioClient, 'removeObject', async () => {
    throw new Error('Injected storage interruption');
  });
  await api(admin, 'DELETE', '/images/' + imageId, undefined, 500);
  remove.mock.restore();
  assert.deepEqual(await api(owner, 'GET', '/images/' + imageId + '/file'), png);
  assert.equal(await Evaluation.countDocuments({ imageId }), 1);
  await api(admin, 'DELETE', '/images/' + imageId);
  assert.equal(await Evaluation.countDocuments({ imageId }), 0);
});

test('Two simultaneous classification votes remain independent across edits and resets', async () => {
  const { projectId, imageId, owner } = await fixture();
  const other = await actor('user', projectId);
  await Promise.all([vote(owner, projectId, imageId, 'A'), vote(other, projectId, imageId, 'B')]);
  assert.equal(await Evaluation.countDocuments({ imageId }), 2);
  assert.deepEqual((await Evaluation.findOne({ imageId, userId: owner.id }).lean()).finalLabels, ['A']);
  await vote(owner, projectId, imageId, 'B');
  assert.deepEqual((await Evaluation.findOne({ imageId, userId: owner.id }).lean()).finalLabels, ['B']);
  await api(owner, 'DELETE', '/evaluate/' + imageId);
  const left = await Evaluation.find({ imageId }).lean();
  assert.equal(left.length, 1);
  assert.equal(String(left[0].userId), other.id);
  assert.deepEqual(left[0].finalLabels, ['B']);
});

test('Part assignment limits image downloads, classification and segmentation with an existing token', async () => {
  const { projectId, images, owner } = await fixture(2);
  await api(admin, 'PUT', '/projects/' + projectId, { splitPercent: 50 });
  await api(admin, 'PUT', '/projects/' + projectId + '/access', { userId: owner.id, partIds: ['1'] });
  const blocked = await Image.findOne({ projectId, partId: '2' }).lean();
  const allowed = images.find(img => img._id !== String(blocked._id));
  assert.deepEqual(await api(owner, 'GET', '/images/' + allowed._id + '/file'), png);
  await api(owner, 'GET', '/images/' + blocked._id + '/file', undefined, 403);
  await vote(owner, projectId, blocked._id, 'A', 403);
  await api(owner, 'PUT', '/segmentation/images/' + blocked._id, annotation(0), 403);
  assert.equal(await Evaluation.countDocuments({ projectId }), 0);
  assert.equal(await Segmentation.countDocuments({ projectId }), 0);
});

test('Lost split acknowledgement restores original permissions and a successful retry splits the images', async t => {
  const { projectId, imageId, owner } = await fixture(4);
  const repo = require('../../services/project/projectRepository');
  const save = repo.updateProjectById;
  const interrupted = t.mock.method(repo, 'updateProjectById', async (...args) => {
    await save(...args);
    throw new Error('Injected disconnect after project write');
  });
  const path = '/projects/' + projectId;
  await api(admin, 'PUT', path, { splitPercent: 50 }, 500);
  interrupted.mock.restore();
  assert.deepEqual((await Project.findById(projectId).lean()).splitRatios, [100]);
  assert.equal(await Image.countDocuments({ projectId, partId: '1' }), 4);
  assert.deepEqual(await api(owner, 'GET', '/images/' + imageId + '/file'), png);

  await api(admin, 'PUT', path, { splitPercent: 50 });
  assert.equal(await Image.countDocuments({ projectId, partId: '2' }), 2);
  await api(owner, 'GET', '/images/' + imageId + '/file', undefined, 403);
  await api(admin, 'PUT', path + '/access', { userId: owner.id, partIds: ['1'] });
  const before = await Image.find({ projectId }).select('partId').sort('_id').lean();
  const result = await api(admin, 'PUT', path, { splitPercent: 60 });
  assert.equal(result.permissionsRevoked, false);
  assert.deepEqual(await Image.find({ projectId }).select('partId').sort('_id').lean(), before);
  const assigned = before.find(row => row.partId === '1');
  assert.deepEqual(await api(owner, 'GET', '/images/' + assigned._id + '/file'), png);
});

test('A failed rollback blocks grants until the pending split is successfully retried', async t => {
  const { projectId, imageId, owner } = await fixture(4);
  const repo = require('../../services/project/projectRepository');
  const save = repo.updateProjectById;
  const interrupted = t.mock.method(repo, 'updateProjectById', async (...args) => {
    await save(...args);
    throw new Error('Injected disconnect before image reassignment');
  });
  const restore = t.mock.method(repo, 'restoreProjectSnapshot', async () => ({ confirmed: false }));
  const path = '/projects/' + projectId;
  await api(admin, 'PUT', path, { splitPercent: 50 }, 500);
  interrupted.mock.restore();
  restore.mock.restore();
  assert.equal((await Project.findById(projectId).select('+splitPending')).splitPending, true);
  await api(owner, 'GET', '/images/' + imageId + '/file', undefined, 403);
  const grant = { userId: owner.id, partIds: ['1'] };
  await api(admin, 'PUT', path + '/access', grant, 409);
  await api(admin, 'PUT', path, { splitRatios: [50, 50] });
  assert.equal(await Image.countDocuments({ projectId, partId: '1' }), 2);
  assert.equal(await Image.countDocuments({ projectId, partId: '2' }), 2);
  await api(admin, 'PUT', path + '/access', grant);
});

test('Job review requires completed work and rejects stale decisions and changed labels', async () => {
  const { projectId, imageId, owner } = await fixture();
  const reviewer = await actor('reviewer', projectId);
  const job = await api(admin, 'POST', '/jobs', {
    title: 'Test assignment', mode: 'classification', projectId,
    assigneeId: owner.id, reviewerId: reviewer.id, imageIds: [imageId]
  });
  async function step(person, action, version, expected, note = '') {
    const result = await api(person, 'PATCH', '/jobs/' + job._id, { action, version, note },
      typeof expected === 'number' ? expected : 200);
    if (typeof expected === 'string') assert.deepEqual(result, { status: expected, version: version + 1 });
  }
  await step(owner, 'submit', 0, 409);
  await vote(owner, projectId, imageId, 'A');
  await step(owner, 'submit', 0, 'submitted');
  await step(owner, 'approve', 1, 403);
  await step(reviewer, 'return', 1, 400);
  await step(reviewer, 'return', 1, 'changes_requested', 'Check label');
  await step(owner, 'submit', 1, 409);
  await vote(owner, projectId, imageId, 'B');
  await step(owner, 'submit', 2, 'submitted');
  await vote(owner, projectId, imageId, 'A');
  await step(reviewer, 'approve', 3, 409);
  await step(owner, 'submit', 3, 'submitted');
  await step(reviewer, 'approve', 4, 'approved');
});

test('A stale editor cannot overwrite a saved mask, and another user has an independent revision', async () => {
  const { projectId, imageId, owner } = await fixture();
  const other = await actor('user', projectId);
  const path = '/segmentation/images/' + imageId;
  await api(owner, 'PUT', path, annotation(0));
  await api(other, 'PUT', path, annotation(0, 2));
  await api(owner, 'PUT', path, annotation(0, 2), 409);
  const saved = await api(owner, 'GET', path);
  assert.equal(saved.revision, 1);
  assert.equal(saved.regions[0].classId, 1);
  const second = await api(other, 'GET', path);
  assert.equal(second.revision, 1);
  assert.equal(second.regions[0].classId, 2);
  assert.equal(await Segmentation.countDocuments({ imageId }), 2);
});

async function approve(reviewer, imageId, raterIds) {
  const path = '/segmentation/review/images/' + imageId;
  const { review } = await api(reviewer, 'GET', path);
  const result = await api(reviewer, 'PUT', path, {
    status: 'approved', snapshot: review.snapshot, version: review.version, raterIds
  });
  return result.finalMask.version;
}

test('Approved PNG and JSON match MinIO, class IDs and SHA-256; edits invalidate the old export', async () => {
  const { decodeMaskPng16 } = require('../../utils/maskRaster');
  const { projectId, imageId, owner } = await fixture();
  const reviewer = await actor('reviewer', projectId);
  const path = '/segmentation/images/' + imageId;
  const review = '/segmentation/review/images/' + imageId;
  const download = review + '/final-mask/export/';
  await api(owner, 'PUT', path, annotation(0));
  await api(owner, 'GET', review, undefined, 403);
  const version = await approve(reviewer, imageId, [owner.id]);
  const mask = await api(reviewer, 'GET', download + 'png?version=' + version);
  const metadata = await api(reviewer, 'GET', download + 'json?version=' + version);
  const { width, height, bitDepth, pixels } = decodeMaskPng16(mask);
  assert.deepEqual([width, height, bitDepth], [6, 4, 16]);
  assert.deepEqual([...pixels.slice(6, 12)], [0, 1, 1, 1, 0, 0]);
  assert.equal(metadata.finalMask.version, version);
  assert.equal(metadata.finalMask.maskFile.sha256, createHash('sha256').update(mask).digest('hex'));
  const record = await FinalMask.findOne({ imageId, version, status: 'approved' }).lean();
  assert.equal(record.maskBucket, storage.FINAL_MASK_BUCKET);
  const object = await storage.minioClient.getObject(record.maskBucket, record.maskStorageKey);
  assert.deepEqual(Buffer.concat(await object.toArray()), mask);

  await api(owner, 'PUT', path, annotation(1, 2));
  const stale = await api(reviewer, 'GET', download + 'png?version=' + version, undefined, 409);
  assert.equal(stale.code, 'NOT_CURRENTLY_APPROVED');
  const next = await approve(reviewer, imageId, [owner.id]);
  assert.ok(next > version);
  for (const ext of ['png', 'json']) {
    const old = await api(reviewer, 'GET', download + ext + '?version=' + version, undefined, 409);
    assert.equal(old.code, 'VERSION_SUPERSEDED');
  }
  const updated = await api(reviewer, 'GET', download + 'png?version=' + next);
  assert.equal(decodeMaskPng16(updated).pixels[7], 2);
});

test('A failed second approval cleans up the new object and keeps the previous approved PNG', async t => {
  const { imageId, owner } = await fixture();
  const path = '/segmentation/review/images/' + imageId;
  await api(owner, 'PUT', '/segmentation/images/' + imageId, annotation(0));
  const version = await approve(admin, imageId, [owner.id]);
  const download = path + '/final-mask/export/png?version=' + version;
  const before = await api(admin, 'GET', download);
  const keys = await objectKeys(storage.FINAL_MASK_BUCKET);
  const { review } = await api(admin, 'GET', path);
  let stagedKey;
  const create = t.mock.method(FinalMask, 'create', async doc => {
    await storage.minioClient.statObject(doc.maskBucket, doc.maskStorageKey);
    stagedKey = doc.maskStorageKey;
    throw new Error('Injected MongoDB failure after mask upload');
  });
  await api(admin, 'PUT', path, {
    status: 'approved', snapshot: review.snapshot, version: review.version, raterIds: [owner.id]
  }, 500);
  create.mock.restore();
  assert.ok(stagedKey && !keys.includes(stagedKey));
  assert.deepEqual(await objectKeys(storage.FINAL_MASK_BUCKET), keys);
  assert.deepEqual(await api(admin, 'GET', download), before);
  assert.equal(await FinalMask.countDocuments({ imageId }), 1);
});

test('A tied vote with an explicit negative exports background, not the positive mask', async () => {
  const { decodeMaskPng16 } = require('../../utils/maskRaster');
  const { projectId, imageId, owner } = await fixture();
  const other = await actor('user', projectId);
  const path = '/segmentation/images/' + imageId;
  await api(owner, 'PUT', path, annotation(0));
  await api(other, 'PUT', path, { ...annotation(0), regions: [], annotationState: 'negative' });
  const version = await approve(admin, imageId, [owner.id, other.id]);
  const mask = await api(admin, 'GET',
    '/segmentation/review/images/' + imageId + '/final-mask/export/png?version=' + version);
  assert.deepEqual([...decodeMaskPng16(mask).pixels], Array(24).fill(0));
});

test('Admin changes a reviewer password without changing roles, assignments or other sessions', async () => {
  const bcrypt = require('bcryptjs');
  const projectId = await newProject();
  const currentPassword = randomUUID();
  const oldPassword = randomUUID();
  const newPassword = randomUUID();
  const manager = await User.create({ username: randomUUID(), password: await bcrypt.hash(currentPassword, 4), role: 'admin' });
  const member = await User.create({
    username: randomUUID(), password: await bcrypt.hash(oldPassword, 4), role: 'reviewer',
    allowedProjects: [projectId], projectPermissions: [{ projectId, partIds: ['1'] }]
  });
  const login = (user, password, status) => api(admin, 'POST', '/login', { username: user.username, password }, status);
  const path = '/users/' + member.id + '/password';
  const managerSession = await login(manager, currentPassword);
  const oldSession = await login(member, oldPassword);
  const legacySession = { token: jwt.sign({ userId: member.id }, process.env.JWT_SECRET, { expiresIn: '5m' }) };
  const payload = { currentPassword, newPassword, role: 'admin', allowedProjects: [] };
  const profile = '/users/me/shuffle-seed';
  await api(legacySession, 'GET', profile);
  await api(oldSession, 'PUT', path, payload, 403);
  await api(managerSession, 'PUT', path, { ...payload, currentPassword: oldPassword }, 403);
  await api(oldSession, 'GET', profile);
  const before = await User.findById(member.id).lean();
  const updated = await api(managerSession, 'PUT', path, payload);
  assert.equal(updated.self, false);
  const after = await User.findById(member.id).lean();
  assert.ok(await bcrypt.compare(newPassword, after.password));
  assert.deepEqual({ ...after, password: null }, { ...before, password: null });
  await api(oldSession, 'GET', profile, undefined, 401);
  await api(legacySession, 'GET', profile, undefined, 401);
  await login(member, oldPassword, 400);
  const fresh = await login(member, newPassword);
  assert.equal(fresh.role, 'reviewer');
  await api(fresh, 'GET', profile);
  const users = await api(managerSession, 'GET', '/users');
  assert.ok(users.every(u => !('password' in u) && !('passwordVersion' in u)));
  const audit = await require('../../models/ActivityLog').findOne({
    action: 'password_change', userId: manager.id, targetUserId: member.id
  }).lean();
  assert.ok(audit);
  const output = JSON.stringify([audit, updated, users]);
  for (const value of [newPassword, oldPassword, currentPassword, after.password]) {
    assert.equal(output.includes(value), false);
  }

  const ownPath = '/users/' + manager.id + '/password';
  await api(managerSession, 'PUT', ownPath, { currentPassword, newPassword: currentPassword }, 400);
  const nextPassword = randomUUID();
  const self = await api(managerSession, 'PUT', ownPath, { currentPassword, newPassword: nextPassword });
  assert.equal(self.self, true);
  await api(managerSession, 'GET', '/users', undefined, 401);
  await login(manager, currentPassword, 400);
  await api(await login(manager, nextPassword), 'GET', '/users');
  await api(fresh, 'GET', profile);
});

test('GET /projects stays read-only for legacy partId: null images; PUT /users/:id protects legacy and multi-part grants', async () => {
  const singleProjId = await newProject();
  await upload(singleProjId, 2);

  const splitProjId = String((await Project.create({
    name: randomUUID(), labels: ['A', 'B'], splitPercent: 50, splitRatios: [50, 50], partSequence: 2
  }))._id);
  await upload(splitProjId, 4);
  // Simulate legacy images whose partId is null in MongoDB.
  await Image.updateMany({ projectId: splitProjId }, { $set: { partId: null } });

  const list = await api(admin, 'GET', '/projects');
  const splitProj = list.find(p => String(p._id) === splitProjId);
  assert.ok(splitProj);
  assert.equal(splitProj.imageCount, 4);
  assert.deepEqual(splitProj.partCounts, { 1: 2, 2: 2 });
  assert.equal(await Image.countDocuments({ projectId: splitProjId, partId: null }), 4);

  // Genuine legacy user with allowedProjects only and empty projectPermissions.
  const legacyUser = await User.create({
    username: randomUUID(),
    password: randomUUID(),
    role: 'user',
    allowedProjects: [singleProjId, splitProjId],
    projectPermissions: []
  });
  const legacyId = String(legacyUser._id);

  // Changing role preserves singleProjId access and does NOT auto-grant splitProjId.
  const roleRes = await api(admin, 'PUT', '/users/' + legacyId, {
    role: 'reviewer',
    allowedProjects: [singleProjId, splitProjId]
  });
  assert.equal(roleRes.user.role, 'reviewer');
  assert.deepEqual(roleRes.user.allowedProjects.map(p => String(p._id)), [singleProjId]);
  assert.deepEqual(
    roleRes.user.projectPermissions.map(e => ({ projectId: String(e.projectId._id), partIds: e.partIds })),
    [{ projectId: singleProjId, partIds: ['1'] }]
  );

  // Re-granting multi-part splitProjId without explicit parts or confirmAllPartsProjectIds fails with 400.
  await api(admin, 'PUT', '/users/' + legacyId, {
    role: 'reviewer',
    allowedProjects: [singleProjId, splitProjId],
    confirmedProjectIds: [splitProjId]
  }, 400);

  // Explicit part selection grants ONLY part 2.
  const part2Res = await api(admin, 'PUT', '/users/' + legacyId, {
    role: 'reviewer',
    allowedProjects: [singleProjId, splitProjId],
    projectPermissions: [{ projectId: splitProjId, partIds: ['2'] }]
  });
  assert.deepEqual(
    part2Res.user.projectPermissions.map(e => ({ projectId: String(e.projectId._id), partIds: e.partIds })),
    [
      { projectId: singleProjId, partIds: ['1'] },
      { projectId: splitProjId, partIds: ['2'] }
    ]
  );

  // Explicit confirmAllPartsProjectIds grants all valid parts ['1', '2'].
  const allRes = await api(admin, 'PUT', '/users/' + legacyId, {
    role: 'reviewer',
    allowedProjects: [singleProjId, splitProjId],
    confirmAllPartsProjectIds: [splitProjId]
  });
  assert.deepEqual(
    allRes.user.projectPermissions.map(e => ({ projectId: String(e.projectId._id), partIds: e.partIds })),
    [
      { projectId: singleProjId, partIds: ['1'] },
      { projectId: splitProjId, partIds: ['1', '2'] }
    ]
  );
  // Still zero DB writes on legacy images from GET /projects or PUT /users/:id.
  assert.equal(await Image.countDocuments({ projectId: splitProjId, partId: null }), 4);
});

test('Deleting a project removes its AnnotationJob records when all images delete cleanly', async () => {
  const AnnotationJob = require('../../models/AnnotationJob');
  const { projectId, imageId, owner } = await fixture(1);
  const reviewer = await actor('reviewer', projectId);

  const created = await api(admin, 'POST', '/jobs', {
    title: 'Cleanup test job',
    projectId,
    imageIds: [imageId],
    mode: 'classification',
    assigneeId: owner.id,
    reviewerId: reviewer.id
  });
  assert.ok(created._id);
  assert.equal(await AnnotationJob.countDocuments({ projectId }), 1);

  await api(admin, 'DELETE', '/projects/' + projectId);
  assert.equal(await Project.exists({ _id: projectId }), null);
  assert.equal(await Image.countDocuments({ projectId }), 0);
  assert.equal(await AnnotationJob.countDocuments({ projectId }), 0);
});

test('splitPending blocks explicit-permission User/Reviewer while Admin recovers; evenPartCount splits 1,000 images into 7 parts and preserves existing partIds', async t => {
  const { projectId, imageId, owner } = await fixture(4);
  const reviewer = await actor('reviewer', projectId);
  await api(admin, 'PUT', '/projects/' + projectId + '/access', { userId: owner.id, partIds: ['1'] });
  await api(admin, 'PUT', '/projects/' + projectId + '/access', { userId: reviewer.id, partIds: ['1'] });

  // Force splitPending: true directly to verify explicit projectPermissions cannot bypass it.
  await Project.updateOne({ _id: projectId }, { $set: { splitPending: true } });
  const adminList = await api(admin, 'GET', '/projects');
  assert.equal(adminList.find(p => p._id === projectId).splitPending, true);
  assert.equal((await api(owner, 'GET', '/projects')).some(p => p._id === projectId), false);
  await api(owner, 'GET', '/images?projectId=' + projectId, undefined, 403);
  await api(owner, 'GET', '/images/' + imageId + '/file', undefined, 403);
  await vote(owner, projectId, imageId, 'A', 403);
  await api(reviewer, 'GET', '/segmentation/review/projects/' + projectId, undefined, 403);
  await api(reviewer, 'GET', '/segmentation/review/images/' + imageId + '/final-mask/export/json', undefined, 403);

  // Admin recovers by saving a split config.
  await api(admin, 'PUT', '/projects/' + projectId, { splitRatios: [50, 50], imagesPerPart: null });
  assert.equal((await Project.findById(projectId).select('+splitPending')).splitPending, undefined);

  // Concurrent PUT /users/:id vs PUT /projects/:id must not resurrect a revoked grant.
  await api(admin, 'PUT', '/projects/' + projectId + '/access', { userId: owner.id, partIds: ['1'] });
  const unchanged = await api(admin, 'PUT', '/projects/' + projectId, { evenPartCount: 2, imagesPerPart: null });
  assert.equal(unchanged.permissionsRevoked, false);
  assert.deepEqual((await User.findById(owner.id).lean()).projectPermissions[0].partIds, ['1']);
  const [splitRes, userRes] = await Promise.all([
    api(admin, 'PUT', '/projects/' + projectId, { evenPartCount: 3, imagesPerPart: null }, 200),
    fetch(origin + '/users/' + owner.id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + admin.token },
      body: JSON.stringify({ role: 'reviewer', allowedProjects: [projectId] })
    })
  ]);
  assert.equal(splitRes.permissionsRevoked, true);
  assert.ok([200, 400, 409].includes(userRes.status));
  const afterUser = await User.findById(owner.id).lean();
  const hasPerm = afterUser.projectPermissions.some(e => String(e.projectId) === projectId && e.partIds.length > 0);
  const hasAllowed = afterUser.allowedProjects.some(id => String(id) === projectId);
  assert.equal(hasPerm || hasAllowed, false);

  // Even split of 1,000 images into 7 parts -> exact [143 x 6, 142 x 1] and incremental upload keeps old partIds.
  const evenProjectId = await newProject();
  const baseKey = (await Image.findById(imageId).lean()).storageKey;
  const bulkImages = Array.from({ length: 1000 }, (_, i) => ({
    filename: `even_${i}.png`,
    storageKey: baseKey,
    path: '/api/images/placeholder',
    projectId: evenProjectId,
    partId: '1',
    uploadDate: new Date(Date.now() - i * 1000)
  }));
  await Image.insertMany(bulkImages);
  await api(admin, 'PUT', '/projects/' + evenProjectId, { evenPartCount: 7, imagesPerPart: null });
  const counts = await Image.aggregate([
    { $match: { projectId: (await Project.findById(evenProjectId))._id } },
    { $group: { _id: '$partId', count: { $sum: 1 } } }
  ]);
  const byPart = Object.fromEntries(counts.map(row => [row._id, row.count]));
  assert.deepEqual(
    ['1', '2', '3', '4', '5', '6', '7'].map(id => byPart[id]),
    [143, 143, 143, 143, 143, 143, 142]
  );

  // Snapshot old image partIds, upload 1 more image, confirm ALL 1,000 old partIds stay identical and new image lands in part 7.
  const beforeUpload = await Image.find({ projectId: evenProjectId }).select('_id partId').sort('_id').lean();
  const form = new FormData();
  form.append('projectId', evenProjectId);
  form.append('images', new Blob([png], { type: 'image/png' }), 'extra.png');
  const upRes = await fetch(origin + '/upload', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + admin.token },
    body: form
  });
  assert.equal(upRes.status, 200);
  const uploaded = (await upRes.json()).data[0];
  assert.equal(uploaded.partId, '7');
  const afterOld = await Image.find({ _id: { $in: beforeUpload.map(d => d._id) } }).select('_id partId').sort('_id').lean();
  assert.deepEqual(afterOld, beforeUpload);
});

test('Session logout, forced logout and reversible lock preserve both annotation types', async () => {
  const { owner, projectId, imageId } = await fixture();
  await vote(owner, projectId, imageId, 'A');
  await api(owner, 'PUT', '/segmentation/images/' + imageId, annotation(0));
  const history = () => Promise.all([Evaluation, Segmentation].map(model => model.find({ imageId }).lean()));
  const before = await history();
  assert.deepEqual(before.map(rows => rows.length), [1, 1]);
  const password = randomUUID();
  const { username } = await User.findByIdAndUpdate(owner.id, { password: await require('bcryptjs').hash(password, 4) });
  const login = status => api(admin, 'POST', '/login', { username, password }, status);
  const profile = (session, status) => api(session, 'GET', '/users/me/shuffle-seed', undefined, status);
  const path = '/users/' + owner.id;
  const first = await login(), second = await login();
  assert.notEqual(first.token, second.token);
  await api(first, 'POST', '/auth-activity', { event: 'BROWSER_CLOSE' }, 204);
  await profile(first);
  await api(first, 'POST', '/auth-activity', { event: 'LOGOUT_CLICK' }, 204);
  await profile(first, 401);
  await profile(second);
  const users = await api(admin, 'GET', '/users');
  assert.ok(users.every(u => !('password' in u || 'passwordVersion' in u || 'revokedSessions' in u)));
  await api(second, 'PATCH', path + '/lock', { locked: true }, 403);
  await api(admin, 'POST', path + '/revoke-sessions');
  await profile(second, 401);
  await profile(owner, 401);
  const third = await login();
  await api(admin, 'PATCH', path + '/lock', { locked: 'false' }, 400);
  await api(admin, 'PATCH', path + '/lock', { locked: true });
  await login(400);
  await profile(third, 401);
  await api(admin, 'PATCH', path + '/lock', { locked: false });
  await profile(third, 401);
  await profile(await login());
  await api(admin, 'DELETE', path);
  assert.equal((await User.findById(owner.id)).locked, true);
  assert.deepEqual(await history(), before);
});

test('Admins cannot disable themselves or simultaneously disable each other', async () => {
  for (const lock of [true, false]) {
    const a = await actor('admin'), b = await actor('admin');
    const path = id => '/users/' + id.toUpperCase() + (lock ? '/lock' : '');
    const method = lock ? 'PATCH' : 'PUT';
    const body = lock ? { locked: true } : { role: 'user', allowedProjects: [] };
    await api(a, method, path(a.id), body, 409);
    const change = (from, to) => fetch(origin + path(to.id), {
      method, headers: { Authorization: 'Bearer ' + from.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(r => r.status);
    const statuses = (await Promise.all([change(a,b), change(b,a)])).sort();
    assert.equal(statuses[0], 200);
    assert.ok([401,403].includes(statuses[1]));
    assert.equal(await User.countDocuments({ _id: { $in: [a.id,b.id] }, role: 'admin', locked: false }), 1);
  }
});
