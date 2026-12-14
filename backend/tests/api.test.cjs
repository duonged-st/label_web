const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// Private process per test file. No application .env, database or storage connection.
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.MINIO_ENDPOINT = '127.0.0.1';
process.env.MINIO_ACCESS_KEY = 'local-test';
process.env.MINIO_SECRET_KEY = randomBytes(16).toString('hex');
const User = require('../models/User');
const Image = require('../models/Image');
const Project = require('../models/Project');
const Evaluation = require('../models/Evaluation');
const { verifyToken } = require('../middleware/authmiddleware');
const activity = require('../utils/activity');
const account = { _id: 'alice', username: 'alice', role: 'admin' };
const evaluation = { imageId: 'img', projectId: 'project', finalLabels: ['A'] };
let server;
let origin;

before(async t => {
  // upload.js checks the bucket immediately on import.
  const { minioClient } = require('../config/minio');
  t.mock.method(minioClient, 'bucketExists', async () => true);
  t.mock.method(minioClient, 'setBucketPolicy', async () => {});
  // Keep the controller's activity logger out of MongoDB.
  t.mock.method(activity, 'record', async () => {});
  const auth = require('../controllers/auth');
  const app = express();
  app.use(express.json());
  app.use('/api', auth, verifyToken, require('../controllers/upload'), require('../controllers/evaluate'), require('../controllers/user'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
});

after(() => server?.close());

async function post(path, body, token) {
  return fetch(origin + '/api/' + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    body: JSON.stringify(body)
  });
}

function signIn(t, user = account) {
  t.mock.method(User, 'findById', id => ({ select: async () => user?._id === id ? user : null }));
  return jwt.sign({ userId: account._id, role: account.role }, process.env.JWT_SECRET, { expiresIn: '1m' });
}

test('Login issues a usable token without exposing the password', async t => {
  const password = 'demo-password';
  const hash = await bcrypt.hash(password, 4);
  t.mock.method(User, 'findOne', async ({ username }) => username === account.username ? { ...account, password: hash } : null);
  t.mock.method(fs.promises, 'mkdir', async () => {});
  t.mock.method(fs.promises, 'appendFile', async () => {});
  const result = await post('login', { username: 'alice', password });
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.password, undefined);
  assert.equal(jwt.verify(body.token, process.env.JWT_SECRET).userId, account._id);
});

test('Wrong password returns no token', async t => {
  t.mock.method(User, 'findOne', async () => ({ ...account, password: await bcrypt.hash('correct', 4) }));
  const result = await post('login', { username: 'alice', password: 'wrong' });
  assert.equal(result.status, 400);
  assert.equal((await result.json()).token, undefined);
});

test('Upload needs authentication', async () => {
  assert.equal((await post('upload', {})).status, 401);
});

test('Current user role overrides an older admin token on upload', async t => {
  const token = signIn(t, { ...account, role: 'user' });
  assert.equal((await post('upload', {}, token)).status, 403);
});

test('Admin reaches upload file validation', async t => {
  const res = await post('upload', {}, signIn(t));
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /ảnh/);
});

test('Account management cannot grant access to a project pending split recovery', async t => {
  const projectId = '507f1f77bcf86cd799439012';
  t.mock.method(Project, 'find', () => ({
    select: fields => {
      assert.match(fields, /splitPending/);
      return { lean: async () => [{ _id: projectId, splitPending: true }] };
    }
  }));
  const res = await post('users', {
    username: 'test-annotator', password: randomBytes(16).toString('hex'), role: 'user', allowedProjects: [projectId]
  }, signIn(t));
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /chia phần/);
});

test('An annotator cannot label a project without access', async t => {
  const token = signIn(t, { ...account, role: 'user', allowedProjects: ['other'] });
  assert.equal((await post('evaluate', evaluation, token)).status, 403);
});

function mockProject(t, image = {}) {
  t.mock.method(Image, 'findById', () => ({
    select: async () => ({ _id: 'img', projectId: 'project', ...image })
  }));
  t.mock.method(Project, 'findById', () => ({ select: async () => ({ labels: ['A', 'B'] }) }));
  return t.mock.method(Evaluation, 'findOneAndUpdate', async () => null);
}

test('Classification updates a single vote per image and authenticated user', async t => {
  const write = mockProject(t);
  const res = await post('evaluate', { ...evaluation, userId: 'other' }, signIn(t));
  assert.equal(res.status, 200);
  assert.equal(write.mock.callCount(), 1);
  const [filter, update, options] = write.mock.calls[0].arguments;
  assert.deepEqual(filter, { imageId: 'img', userId: 'alice' });
  assert.deepEqual(update.finalLabels, ['A']);
  assert.equal(update.projectId, 'project');
  assert.equal(options.upsert, true);
});

for (const [scenario, image, finalLabels, status] of [
  ['empty selection', {}, [], 400],
  ['duplicate label', {}, ['A', 'A'], 400],
  ['unknown label', {}, ['other'], 400],
  ['image in a different project', { projectId: 'other' }, ['A'], 400],
  ['image pending deletion', { deletionPending: true }, ['A'], 409]
]) {
  test('Classification rejects ' + scenario + ' before writing', async t => {
    const write = mockProject(t, image);
    const res = await post('evaluate', { ...evaluation, finalLabels }, signIn(t));
    assert.equal(res.status, status);
    assert.equal(write.mock.callCount(), 0);
  });
}
