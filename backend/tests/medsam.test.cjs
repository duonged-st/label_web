const { test } = require('node:test');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const express = require('express');

process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.AI_SERVICE_TOKEN = randomBytes(32).toString('hex');
process.env.MINIO_ENDPOINT = '127.0.0.1';
process.env.MINIO_ACCESS_KEY = 'test';
process.env.MINIO_SECRET_KEY = randomBytes(16).toString('hex');
const Image = require('../models/Image');
const Project = require('../models/Project');
const User = require('../models/User');
const router = require('../controllers/segmentation/annotations.routes');

async function listen(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function setup(t, predict) {
  const revoked = new Set();
  t.mock.method(User, 'findById', id => ({ select: async () => revoked.has(id) ? null : { role: 'admin' } }));
  t.mock.method(Image, 'findById', id => ({
    select: async () => ({ _id: id, projectId: 'project', storageKey: 'image.png' })
  }));
  t.mock.method(Project, 'findById', async () => ({ _id: 'project' }));
  const ai = express();
  ai.use(express.json());
  ai.post('/segment', predict);
  if (typeof predict.precompute === 'function') {
    ai.post('/precompute', predict.precompute);
  } else {
    ai.post('/precompute', (req, res) => res.json({ ready: true, embeddingCached: false }));
  }
  process.env.AI_SERVICE_URL = await listen(t, ai);
  const app = express();
  app.use(express.json(), (req, res, next) => {
    req.user = {
      userId: req.get('Actor'),
      role: req.get('Role') || 'admin',
      allowedProjects: ['project'],
      projectPermissions: [{ projectId: 'project', partIds: ['p2'] }]
    };
    next();
  }, router);
  const baseUrl = await listen(t, app);
  const url = baseUrl + '/segmentation/images/012345678901234567890123/sam';
  const submit = (i, signal, accept = 'application/x-ndjson') => fetch(url, {
    method: 'POST', signal,
    headers: { Actor: String(i), Accept: accept, 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: 32, height: 32, box: { x: i, y: 1, width: 8, height: 8 } })
  });
  const precompute = (actor, imageId = '012345678901234567890123', signal, role = 'admin') => fetch(
    `${baseUrl}/segmentation/images/${imageId}/sam/precompute`,
    { method: 'POST', signal, headers: { Actor: String(actor), Role: role } }
  );
  return { submit, precompute, revoked, baseUrl };
}

const events = async response => (await response.text()).trim().split('\n').filter(Boolean).map(JSON.parse);

test('Seven MedSAM clients progress in FIFO order and each receives its own mask', { timeout: 15000 }, async t => {
  const first = Promise.withResolvers();
  const calls = [];
  let active = 0;
  let peak = 0;
  const { submit } = await setup(t, async (req, res) => {
    const { box } = req.body;
    calls.push(box.x);
    peak = Math.max(peak, ++active);
    if (box.x === 0) await first.promise;
    active--;
    res.json({ box, runs: [0, 2] });
  });
  const responses = [];
  for (let i = 0; i < 7; i++) {
    const response = await submit(i);
    assert.equal(response.headers.get('x-accel-buffering'), 'no');
    responses.push(response);
  }
  assert.equal((await submit(1)).status, 409);
  first.resolve();
  for (const [i, response] of responses.entries()) {
    const stream = await events(response);
    assert.deepEqual(stream.slice(0, -2), Array.from({ length: i }, (_, j) => ({ state: 'queued', position: i - j })));
    assert.equal(stream.at(-2).state, 'processing');
    assert.equal(stream.at(-1).state, 'done');
    assert.equal(stream.at(-1).result.baseShape.box.x, i);
  }
  assert.equal(peak, 1);
  assert.deepEqual(calls, [0, 1, 2, 3, 4, 5, 6]);
});

test('Cancelled and revoked jobs leave the queue, a failed job does not block the next', { timeout: 15000 }, async t => {
  const first = Promise.withResolvers();
  const calls = [];
  const { submit, revoked } = await setup(t, async (req, res) => {
    const i = req.body.box.x;
    calls.push(i);
    if (i === 0) await first.promise;
    if (i === 3) return res.status(503).json({ message: 'offline' });
    res.json({ runs: [] });
  });
  const head = await submit(0);
  const cancel = new AbortController();
  await submit(1, cancel.signal);
  const removed = await submit(2);
  const failed = await submit(3);
  const last = await submit(4);
  revoked.add('2');
  cancel.abort();
  // Position must change before the running task completes.
  const reader = last.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (!buffer.includes('"position":3')) buffer += (await reader.read()).value;
  first.resolve();
  assert.equal((await events(head)).at(-1).state, 'done');
  assert.equal((await events(removed)).at(-1).status, 403);
  assert.equal((await events(failed)).at(-1).status, 503);
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
  }
  assert.equal(JSON.parse(buffer.trim().split('\n').at(-1)).state, 'done');
  assert.deepEqual(calls, [0, 3, 4]);
});

test('Legacy JSON clients automatically retry a busy AI service', { timeout: 10000 }, async t => {
  let calls = 0;
  const { submit } = await setup(t, (req, res) => {
    if (++calls === 1) return res.status(429).json({ message: 'busy' });
    res.json({ runs: [] });
  });
  const response = await submit(0, undefined, 'application/json');
  assert.deepEqual(await response.json(), { empty: true });
  assert.equal(calls, 2);
});

test('Priority queue runs segment ahead of waiting precompute and avoids 409 for same user', { timeout: 15000 }, async t => {
  const firstSegment = Promise.withResolvers();
  const order = [];
  const handler = async (req, res) => {
    order.push(`segment:${req.body.box.x}`);
    if (req.body.box.x === 0) await firstSegment.promise;
    res.json({ box: req.body.box, runs: [0, 2] });
  };
  handler.precompute = (req, res) => {
    order.push(`precompute:${req.body.image_key}`);
    res.json({ ready: true, embeddingCached: false });
  };
  const { submit, precompute } = await setup(t, handler);

  const head = await submit(0);
  const preReq = precompute(1);
  // Same user 1 sends an actual box while their precompute is waiting -> must jump ahead and not get 409.
  const segBySameUser = await submit(1);
  assert.equal(segBySameUser.status, 200);
  firstSegment.resolve();

  assert.equal((await events(head)).at(-1).state, 'done');
  assert.equal((await events(segBySameUser)).at(-1).state, 'done');
  const preRes = await preReq;
  assert.equal(preRes.status, 200);
  // Because user 1's segment completed for the same image, waiting precompute resolves without redundant AI call.
  assert.equal((await preRes.json()).reusedInFlight, true);
  assert.deepEqual(order, ['segment:0', 'segment:1']);
});

test('Coalesced precompute handles partial cancel, full cancel before execution, and revoked access', { timeout: 15000 }, async t => {
  const blockHead = Promise.withResolvers();
  const precomputeCalls = [];
  const handler = async (req, res) => {
    await blockHead.promise;
    res.json({ runs: [] });
  };
  handler.precompute = (req, res) => {
    precomputeCalls.push(req.body.image_key);
    res.json({ ready: true, embeddingCached: false });
  };
  const { submit, precompute, revoked, baseUrl } = await setup(t, handler);

  t.mock.method(Image, 'findById', id => ({
    select: async () => ({ _id: id, projectId: 'project', storageKey: `${id}.png` })
  }));

  const head = await submit(9);
  assert.equal(head.status, 200);
  const c1 = new AbortController();
  const c2 = new AbortController();
  const c3 = new AbortController();
  const c4 = new AbortController();

  // Two users precompute the same image (different from head) -> coalesced. User 1 aborts; user 2 stays.
  const p1 = precompute(10, 'dddddddddddddddddddddddd', c1.signal);
  const p2 = precompute(11, 'dddddddddddddddddddddddd', c2.signal);
  // User 12 requests different image, then gets revoked while waiting.
  const pRevoked = precompute(12, 'aaaaaaaaaaaaaaaaaaaaaaaa', c3.signal);
  revoked.add('12');

  // User 13 requests another image and aborts before queue drains -> AI service never called for it.
  const pCancelled = precompute(13, 'bbbbbbbbbbbbbbbbbbbbbbbb', c4.signal);
  await new Promise(r => setTimeout(r, 25));
  c1.abort();
  c4.abort();
  await assert.rejects(p1, { name: 'AbortError' });
  await assert.rejects(pCancelled, { name: 'AbortError' });

  blockHead.resolve();
  assert.equal((await events(head)).at(-1).state, 'done');
  assert.equal((await p2).status, 200);
  assert.equal((await pRevoked).status, 403);
  assert.deepEqual(precomputeCalls, ['dddddddddddddddddddddddd.png']);

  // Missing/invalid image id rejected before entering queue
  const badIdRes = await fetch(`${baseUrl}/segmentation/images/not-an-object-id/sam/precompute`, {
    method: 'POST', headers: { Actor: '10' }
  });
  assert.equal(badIdRes.status, 400);

  // Project part restriction returns 403 for non-admin assigned to a different part
  t.mock.method(Image, 'findById', id => ({
    select: async () => ({ _id: id, projectId: 'project', partId: 'p1', storageKey: 'restricted.png' })
  }));
  const deniedRes = await precompute(10, 'cccccccccccccccccccccccc', undefined, 'annotator');
  assert.equal(deniedRes.status, 403);
});

test('Running precompute notifies waiting segment on same image as processing without 409', { timeout: 15000 }, async t => {
  const preGate = Promise.withResolvers();
  const preStarted = Promise.withResolvers();
  const handler = async (req, res) => {
    res.json({ box: req.body.box, runs: [0, 4] });
  };
  handler.precompute = async (req, res) => {
    preStarted.resolve();
    await preGate.promise;
    res.json({ ready: true, embeddingCached: false });
  };
  const { submit, precompute } = await setup(t, handler);

  const preReq = precompute(5);
  await preStarted.promise;
  const segReq = await submit(5);
  preGate.resolve();

  assert.equal((await preReq).status, 200);
  const stream = await events(segReq);
  assert.equal(stream[0].state, 'processing');
  assert.equal(stream.at(-1).state, 'done');
});
