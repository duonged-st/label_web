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
const { resetMedSamQueueCache, markImageCached, getMedSamQueueStats } = require('../services/segmentation/medsamQueue');

async function listen(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function setup(t, predict) {
  resetMedSamQueueCache();
  t.after(() => resetMedSamQueueCache());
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
  // Wait for loopback TCP FIN to propagate abort to the server before releasing head.
  const abortDeadline = Date.now() + 1000;
  while (getMedSamQueueStats().precomputeWaiting > 2 && Date.now() < abortDeadline) {
    await new Promise(r => setTimeout(r, 5));
  }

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

test('1 cold image does not block 6 cached segments; cached lane runs 1 at a time', { timeout: 15000 }, async t => {
  const coldGate = Promise.withResolvers();
  const coldStarted = Promise.withResolvers();
  const finished = [];
  let activeCached = 0;
  let peakCached = 0;

  const { baseUrl } = await setup(t, async (req, res) => {
    const key = req.body.image_key;
    if (key === 'cold.png') {
      coldStarted.resolve();
      await coldGate.promise;
      finished.push('cold');
      return res.json({ box: req.body.box, runs: [0, 2], embeddingCached: false, cacheEpoch: 'e1' });
    }
    peakCached = Math.max(peakCached, ++activeCached);
    await new Promise(r => setTimeout(r, 15));
    activeCached -= 1;
    finished.push(`cached:${req.body.box.x}`);
    return res.json({ box: req.body.box, runs: [0, 2], embeddingCached: true, cacheEpoch: 'e1' });
  });

  t.mock.method(Image, 'findById', id => ({
    select: async () => ({
      _id: id,
      projectId: 'project',
      storageKey: id === '111111111111111111111111' ? 'cold.png' : 'cached.png'
    })
  }));
  // Prime cache mirror with cached.png
  markImageCached('cached.png', 'e1');

  const send = (actor, id) => fetch(`${baseUrl}/segmentation/images/${id}/sam`, {
    method: 'POST',
    headers: { Actor: String(actor), Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: 32, height: 32, box: { x: actor, y: 1, width: 8, height: 8 } })
  });

  const coldReq = send(0, '111111111111111111111111');
  await coldStarted.promise;

  // Duplicate segment by same actor 0 on cold lane must still return 409
  const dupRes = await send(0, '222222222222222222222222');
  assert.equal(dupRes.status, 409);

  // Fire 6 cached segments while cold image is still blocked
  const cachedReqs = [];
  for (let i = 1; i <= 6; i++) {
    cachedReqs.push(send(i, '222222222222222222222222'));
  }
  const cachedRes = await Promise.all(cachedReqs);
  for (const res of cachedRes) {
    const stream = await events(res);
    assert.equal(stream.at(-1).state, 'done');
  }
  assert.equal(peakCached, 1);
  assert.deepEqual(finished, ['cached:1', 'cached:2', 'cached:3', 'cached:4', 'cached:5', 'cached:6']);

  coldGate.resolve();
  const coldStream = await events(await coldReq);
  assert.equal(coldStream.at(-1).state, 'done');
  assert.equal(finished.at(-1), 'cold');
});

test('2 distinct cold images run concurrently, 3rd waits, and same cold image coalesces without duplicate AI call', { timeout: 15000 }, async t => {
  const prevConc = process.env.MEDSAM_PREPROCESS_CONCURRENCY;
  process.env.MEDSAM_PREPROCESS_CONCURRENCY = '2';
  t.after(() => {
    if (prevConc === undefined) delete process.env.MEDSAM_PREPROCESS_CONCURRENCY;
    else process.env.MEDSAM_PREPROCESS_CONCURRENCY = prevConc;
  });

  const gates = {
    'a.png': Promise.withResolvers(),
    'b.png': Promise.withResolvers(),
    'c.png': Promise.withResolvers()
  };
  const bothStarted = Promise.withResolvers();
  const started = [];
  let active = 0;
  let peak = 0;

  const { baseUrl } = await setup(t, async (req, res) => {
    const key = req.body.image_key;
    started.push(key);
    peak = Math.max(peak, ++active);
    if (active === 2 && started.includes('a.png') && started.includes('b.png')) bothStarted.resolve();
    await gates[key].promise;
    active -= 1;
    res.json({ box: req.body.box, runs: [0, 2], embeddingCached: false, cacheEpoch: 'e2' });
  });

  const idToKey = {
    'aaaaaaaaaaaaaaaaaaaaaaaa': 'a.png',
    'bbbbbbbbbbbbbbbbbbbbbbbb': 'b.png',
    'cccccccccccccccccccccccc': 'c.png'
  };
  t.mock.method(Image, 'findById', id => ({
    select: async () => ({ _id: id, projectId: 'project', storageKey: idToKey[id] })
  }));

  const send = (actor, id) => fetch(`${baseUrl}/segmentation/images/${id}/sam`, {
    method: 'POST',
    headers: { Actor: String(actor), Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: 32, height: 32, box: { x: actor, y: 1, width: 8, height: 8 } })
  });

  const rA1 = send(1, 'aaaaaaaaaaaaaaaaaaaaaaaa');
  const rB = send(2, 'bbbbbbbbbbbbbbbbbbbbbbbb');
  await bothStarted.promise;
  assert.equal(peak, 2);

  // Same cold image 'a.png' from actor 3 waits behind rA1; distinct 'c.png' from actor 4 waits for a cold slot.
  const rA2 = send(3, 'aaaaaaaaaaaaaaaaaaaaaaaa');
  const rC = send(4, 'cccccccccccccccccccccccc');
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(started.slice().sort(), ['a.png', 'b.png']);
  assert.equal(getMedSamQueueStats().runningCold, 2);

  gates['a.png'].resolve();
  gates['b.png'].resolve();
  gates['c.png'].resolve();

  for (const req of [rA1, rB, rA2, rC]) {
    assert.equal((await events(await req)).at(-1).state, 'done');
  }
  assert.equal(peak, 2);
});

test('Anti-starvation promotes waiting cold segment and precompute after threshold', { timeout: 15000 }, async t => {
  const prevLimit = process.env.MEDSAM_QUEUE_STARVATION_LIMIT;
  const prevConc = process.env.MEDSAM_PREPROCESS_CONCURRENCY;
  process.env.MEDSAM_QUEUE_STARVATION_LIMIT = '2';
  process.env.MEDSAM_PREPROCESS_CONCURRENCY = '1';
  t.after(() => {
    if (prevLimit === undefined) delete process.env.MEDSAM_QUEUE_STARVATION_LIMIT;
    else process.env.MEDSAM_QUEUE_STARVATION_LIMIT = prevLimit;
    if (prevConc === undefined) delete process.env.MEDSAM_PREPROCESS_CONCURRENCY;
    else process.env.MEDSAM_PREPROCESS_CONCURRENCY = prevConc;
  });

  const order = [];
  const blockFirstCold = Promise.withResolvers();
  const handler = async (req, res) => {
    const key = req.body.image_key;
    order.push(`seg:${key}`);
    if (key === 'c0.png') await blockFirstCold.promise;
    await new Promise(r => setTimeout(r, 10));
    res.json({ box: req.body.box, runs: [0, 2], embeddingCached: key === 'cached.png', cacheEpoch: 'e3' });
  };
  handler.precompute = async (req, res) => {
    order.push(`pre:${req.body.image_key}`);
    res.json({ ready: true, embeddingCached: false, cacheEpoch: 'e3' });
  };

  const { baseUrl } = await setup(t, handler);
  const idToKey = {
    '000000000000000000000001': 'c0.png',
    '000000000000000000000002': 'c1.png',
    '000000000000000000000003': 'p1.png',
    '000000000000000000000004': 'cached.png'
  };
  t.mock.method(Image, 'findById', id => ({
    select: async () => ({ _id: id, projectId: 'project', storageKey: idToKey[id] })
  }));
  markImageCached('cached.png', 'e3');

  const sendSeg = (actor, id) => fetch(`${baseUrl}/segmentation/images/${id}/sam`, {
    method: 'POST',
    headers: { Actor: String(actor), Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: 32, height: 32, box: { x: actor, y: 1, width: 8, height: 8 } })
  });
  const sendPre = (actor, id) => fetch(`${baseUrl}/segmentation/images/${id}/sam/precompute`, {
    method: 'POST',
    headers: { Actor: String(actor) }
  });

  // Occupy single cold slot with c0.png
  const r0 = sendSeg(0, '000000000000000000000001');
  await new Promise(r => setTimeout(r, 15));
  // Queue a cold segment (c1.png) and a background precompute (p1.png)
  const rCold = sendSeg(1, '000000000000000000000002');
  const rPre = sendPre(2, '000000000000000000000003');
  // Run 3 cached segments (exceeds starvation limit=2) while c0 is still blocked -> bumps bypassCount on pre/cold
  const rCached1 = sendSeg(3, '000000000000000000000004');
  const rCached2 = sendSeg(4, '000000000000000000000004');
  const rCached3 = sendSeg(5, '000000000000000000000004');
  await Promise.all([rCached1, rCached2, rCached3].map(async p => events(await p)));

  blockFirstCold.resolve();
  assert.equal((await events(await r0)).at(-1).state, 'done');
  assert.equal((await events(await rCold)).at(-1).state, 'done');
  assert.equal((await rPre).status, 200);
  // Promoted precompute and waiting cold segment must both complete without starvation.
  assert.ok(order.includes('pre:p1.png'));
  assert.ok(order.includes('seg:c1.png'));
});

test('Cancellation and permission revocation race across two lanes', { timeout: 15000 }, async t => {
  const coldGate = Promise.withResolvers();
  const coldStarted = Promise.withResolvers();
  const { baseUrl, revoked } = await setup(t, async (req, res) => {
    if (req.body.image_key === 'cold.png') {
      coldStarted.resolve();
      await coldGate.promise;
    }
    res.json({ box: req.body.box, runs: [0, 2], embeddingCached: req.body.image_key === 'cached.png', cacheEpoch: 'e4' });
  });

  t.mock.method(Image, 'findById', id => ({
    select: async () => ({
      _id: id,
      projectId: 'project',
      storageKey: id === '111111111111111111111111' ? 'cold.png' : 'cached.png'
    })
  }));
  markImageCached('cached.png', 'e4');

  const send = (actor, id, signal) => fetch(`${baseUrl}/segmentation/images/${id}/sam`, {
    method: 'POST', signal,
    headers: { Actor: String(actor), Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: 32, height: 32, box: { x: actor, y: 1, width: 8, height: 8 } })
  });

  const cCancel = new AbortController();
  const rCold = send(1, '111111111111111111111111');
  await coldStarted.promise;
  // Duplicate check on cached lane for actor 1 while actor 1 runs cold -> 409
  assert.equal((await send(1, '222222222222222222222222')).status, 409);

  // Revoke actor 2 while queued behind cold image -> must receive 403 once cold finishes
  const rRevoked = send(2, '111111111111111111111111');
  const rAborted = send(3, '111111111111111111111111', cCancel.signal);
  revoked.add('2');
  cCancel.abort();
  await assert.rejects(rAborted, { name: 'AbortError' });

  coldGate.resolve();
  assert.equal((await events(await rCold)).at(-1).state, 'done');
  assert.equal((await events(await rRevoked)).at(-1).status, 403);
});

test('Segment joins actively running precompute immediately to trigger AI priority upgrade without blocking cached lane', { timeout: 15000 }, async t => {
  const preGate = Promise.withResolvers();
  const preStarted = Promise.withResolvers();
  const joinArrivedWhilePreRunning = Promise.withResolvers();
  let preStillRunning = false;
  const aiCalls = [];

  const handler = async (req, res) => {
    const key = req.body.image_key;
    aiCalls.push({ kind: 'segment', key, actor: req.body.box.x, preRunning: preStillRunning });
    if (key === 'cold.png' && req.body.box.x === 1) {
      if (preStillRunning) joinArrivedWhilePreRunning.resolve();
      await preGate.promise;
    }
    res.json({ box: req.body.box, runs: [0, 2], embeddingCached: key === 'cached.png', cacheEpoch: 'e5' });
  };
  handler.precompute = async (req, res) => {
    preStillRunning = true;
    aiCalls.push({ kind: 'precompute', key: req.body.image_key });
    preStarted.resolve();
    await preGate.promise;
    preStillRunning = false;
    res.json({ ready: true, embeddingCached: false, cacheEpoch: 'e5' });
  };

  const { baseUrl, revoked } = await setup(t, handler);
  t.mock.method(Image, 'findById', id => ({
    select: async () => ({
      _id: id,
      projectId: 'project',
      storageKey: id === '111111111111111111111111' ? 'cold.png' : 'cached.png'
    })
  }));
  markImageCached('cached.png', 'e5');

  const sendSeg = (actor, id, signal) => fetch(`${baseUrl}/segmentation/images/${id}/sam`, {
    method: 'POST', signal,
    headers: { Actor: String(actor), Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: 32, height: 32, box: { x: actor, y: 1, width: 8, height: 8 } })
  });
  const sendPre = (actor, id) => fetch(`${baseUrl}/segmentation/images/${id}/sam/precompute`, {
    method: 'POST', headers: { Actor: String(actor) }
  });

  // 1) Start background precompute for cold.png
  const preReq = sendPre(10, '111111111111111111111111');
  await preStarted.promise;

  // 2) User 1 sends /segment(cold.png) -> must join immediately BEFORE preGate resolves!
  const joinReq = sendSeg(1, '111111111111111111111111');
  await joinArrivedWhilePreRunning.promise;
  assert.equal(getMedSamQueueStats().runningJoining, 1);

  // 3) Duplicate segment by user 1 must still return 409
  assert.equal((await sendSeg(1, '222222222222222222222222')).status, 409);

  // 4) Cached segment by user 2 must complete IMMEDIATELY without being blocked by joining segment!
  const cachedRes = await sendSeg(2, '222222222222222222222222');
  assert.equal((await events(cachedRes)).at(-1).state, 'done');

  // 5) 2nd segment on same cold.png by user 3 waits in FIFO behind user 1's joining segment
  //    Revoked user 4 on cold.png receives 403 once released.
  const secondColdSeg = sendSeg(3, '111111111111111111111111');
  const revokedColdSeg = sendSeg(4, '111111111111111111111111');
  revoked.add('4');
  await new Promise(r => setTimeout(r, 25));
  assert.equal(aiCalls.filter(c => c.kind === 'segment' && c.key === 'cold.png').length, 1);

  // 6) Release preGate -> precompute, joining seg, and 2nd seg all complete cleanly; revoked gets 403.
  preGate.resolve();
  assert.equal((await preReq).status, 200);
  assert.equal((await events(await joinReq)).at(-1).state, 'done');
  assert.equal((await events(await secondColdSeg)).at(-1).state, 'done');
  assert.equal((await events(await revokedColdSeg)).at(-1).status, 403);
  assert.equal(getMedSamQueueStats().runningJoining, 0);
});

test('1 account opening 5 tabs on the same image coalesces precompute with 0 HTTP 500, replaces other-image precompute with 409, and keeps 409 on duplicate mask', { timeout: 15000 }, async t => {
  const errLogs = [];
  t.mock.method(console, 'error', (...args) => errLogs.push(args));

  const runningGate = Promise.withResolvers();
  const runningStarted = Promise.withResolvers();
  const queuedBlockGate = Promise.withResolvers();
  const queuedBlockStarted = Promise.withResolvers();
  const precomputeCalls = [];

  const handler = async (req, res) => {
    const key = req.body.image_key;
    if (key === 'blocker.png') {
      queuedBlockStarted.resolve();
      await queuedBlockGate.promise;
    }
    res.json({ box: req.body.box, runs: [0, 2], embeddingCached: false, cacheEpoch: 'e6' });
  };
  handler.precompute = async (req, res) => {
    const key = req.body.image_key;
    precomputeCalls.push(key);
    if (key === 'same-running.png') {
      runningStarted.resolve();
      await runningGate.promise;
    }
    res.json({ ready: true, embeddingCached: false, cacheEpoch: 'e6' });
  };

  const { baseUrl } = await setup(t, handler);
  const idToKey = {
    '100000000000000000000001': 'same-running.png',
    '100000000000000000000002': 'same-queued.png',
    '100000000000000000000003': 'other-image.png',
    '100000000000000000000004': 'blocker.png'
  };
  t.mock.method(Image, 'findById', id => ({
    select: async () => ({ _id: id, projectId: 'project', storageKey: idToKey[id] })
  }));

  const sendPre = (actor, id) => fetch(`${baseUrl}/segmentation/images/${id}/sam/precompute`, {
    method: 'POST', headers: { Actor: String(actor) }
  });
  const sendSeg = (actor, id) => fetch(`${baseUrl}/segmentation/images/${id}/sam`, {
    method: 'POST',
    headers: { Actor: String(actor), Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: 32, height: 32, box: { x: actor, y: 1, width: 8, height: 8 } })
  });

  // Case A: 5 tabs from same account (user 7) while precompute is actively running
  const runTab1 = sendPre(7, '100000000000000000000001');
  await runningStarted.promise;
  const runTabs2to5 = [2, 3, 4, 5].map(() => sendPre(7, '100000000000000000000001'));
  await new Promise(r => setTimeout(r, 30));
  runningGate.resolve();
  const runResponses = await Promise.all([runTab1, ...runTabs2to5]);
  for (const res of runResponses) {
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ready, true);
  }
  assert.equal(precomputeCalls.filter(k => k === 'same-running.png').length, 1);

  // Case B: 5 tabs from same account while precompute is queued behind a cold segment,
  // plus switching to another image replaces the queued precompute with 409 (NOT 500)
  const blocker = sendSeg(12, '100000000000000000000004');
  await queuedBlockStarted.promise;
  // Duplicate interactive mask request by same account must STILL return 409
  assert.equal((await sendSeg(12, '100000000000000000000004')).status, 409);

  const queuedTabs = Array.from({ length: 5 }, () => sendPre(7, '100000000000000000000002'));
  await new Promise(r => setTimeout(r, 30));
  // Keep only 1 queued precompute job for all 5 tabs on same-queued.png
  assert.equal(getMedSamQueueStats().precomputeWaiting, 1);

  // Switch user 7 to other-image.png -> queued same-queued.png tabs get 409 PRECOMPUTE_SUPERSEDED (never 500)
  const switchedReq = sendPre(7, '100000000000000000000003');
  const supersededResponses = await Promise.all(queuedTabs);
  for (const res of supersededResponses) {
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.code, 'PRECOMPUTE_SUPERSEDED');
  }

  queuedBlockGate.resolve();
  assert.equal((await events(await blocker)).at(-1).state, 'done');
  assert.equal((await switchedReq).status, 200);
  assert.equal(precomputeCalls.filter(k => k === 'same-queued.png').length, 0);
  assert.equal(precomputeCalls.filter(k => k === 'other-image.png').length, 1);
  assert.equal(errLogs.length, 0);
  const stats = getMedSamQueueStats();
  assert.equal(stats.running, 0);
  assert.equal(stats.waiting, 0);
  assert.equal(stats.precomputeWaiting, 0);
});

test('5 distinct accounts on the same image coalesce precompute once and receive their own exact masks', { timeout: 15000 }, async t => {
  const errLogs = [];
  t.mock.method(console, 'error', (...args) => errLogs.push(args));

  const preGate = Promise.withResolvers();
  const preStarted = Promise.withResolvers();
  const precomputeCalls = [];

  const handler = async (req, res) => {
    const actor = req.body.box.x;
    res.json({ box: req.body.box, runs: [0, actor], embeddingCached: true, cacheEpoch: 'e7' });
  };
  handler.precompute = async (req, res) => {
    precomputeCalls.push(req.body.image_key);
    preStarted.resolve();
    await preGate.promise;
    res.json({ ready: true, embeddingCached: false, cacheEpoch: 'e7' });
  };

  const { baseUrl, revoked } = await setup(t, handler);
  t.mock.method(Image, 'findById', id => ({
    select: async () => ({ _id: id, projectId: 'project', storageKey: 'shared-5.png' })
  }));

  const sendPre = actor => fetch(`${baseUrl}/segmentation/images/200000000000000000000001/sam/precompute`, {
    method: 'POST', headers: { Actor: String(actor) }
  });
  const sendSeg = actor => fetch(`${baseUrl}/segmentation/images/200000000000000000000001/sam`, {
    method: 'POST',
    headers: { Actor: String(actor), Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: 32, height: 32, box: { x: actor, y: 2, width: 6, height: 6 } })
  });

  const pFirst = sendPre(1);
  await preStarted.promise;
  const pOthers = [2, 3, 4, 5].map(sendPre);
  await new Promise(r => setTimeout(r, 30));
  // Revoke account 4 while waiting
  revoked.add('4');
  preGate.resolve();

  const preResponses = await Promise.all([pFirst, ...pOthers]);
  for (const [idx, res] of preResponses.entries()) {
    const actor = idx + 1;
    if (actor === 4) assert.equal(res.status, 403);
    else {
      assert.equal(res.status, 200);
      assert.equal((await res.json()).ready, true);
    }
  }
  assert.deepEqual(precomputeCalls, ['shared-5.png']);

  // All 4 remaining accounts create masks concurrently and receive their exact own box & runs
  const segResponses = await Promise.all([1, 2, 3, 5].map(sendSeg));
  for (const [idx, res] of segResponses.entries()) {
    const actor = [1, 2, 3, 5][idx];
    const done = (await events(res)).at(-1);
    assert.equal(done.state, 'done');
    assert.equal(done.result.baseShape.box.x, actor);
    assert.deepEqual(done.result.baseShape.runs, [0, actor]);
  }
  assert.equal(errLogs.length, 0);
  const stats = getMedSamQueueStats();
  assert.equal(stats.running, 0);
  assert.equal(stats.waiting, 0);
  assert.equal(stats.precomputeWaiting, 0);
});

test('7 distinct accounts on 7 different images precompute and segment with no deadlock or mask mix-up', { timeout: 15000 }, async t => {
  const errLogs = [];
  t.mock.method(console, 'error', (...args) => errLogs.push(args));

  const prevConc = process.env.MEDSAM_PREPROCESS_CONCURRENCY;
  process.env.MEDSAM_PREPROCESS_CONCURRENCY = '2';
  t.after(() => {
    if (prevConc === undefined) delete process.env.MEDSAM_PREPROCESS_CONCURRENCY;
    else process.env.MEDSAM_PREPROCESS_CONCURRENCY = prevConc;
  });

  const precomputeCalls = [];
  let activePre = 0;
  let peakPre = 0;

  const handler = async (req, res) => {
    const key = req.body.image_key;
    const imgNum = Number(key.match(/img-(\d+)\.png/)[1]);
    await new Promise(r => setTimeout(r, (8 - imgNum) * 3));
    res.json({ box: req.body.box, runs: [0, imgNum], embeddingCached: true, cacheEpoch: 'e8' });
  };
  handler.precompute = async (req, res) => {
    peakPre = Math.max(peakPre, ++activePre);
    precomputeCalls.push(req.body.image_key);
    await new Promise(r => setTimeout(r, 15));
    activePre -= 1;
    res.json({ ready: true, embeddingCached: false, cacheEpoch: 'e8' });
  };

  const { baseUrl } = await setup(t, handler);
  const ids = Array.from({ length: 7 }, (_, i) => `30000000000000000000000${i + 1}`);
  t.mock.method(Image, 'findById', id => ({
    select: async () => ({
      _id: id,
      projectId: 'project',
      storageKey: `img-${Number(id.slice(-1))}.png`
    })
  }));

  const preResponses = await Promise.all(ids.map((id, i) => fetch(
    `${baseUrl}/segmentation/images/${id}/sam/precompute`,
    { method: 'POST', headers: { Actor: String(i + 1) } }
  )));
  for (const res of preResponses) {
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ready, true);
  }
  assert.ok(peakPre <= 2, `Expected max cold concurrency <= 2, got ${peakPre}`);
  assert.deepEqual(precomputeCalls.slice().sort(), Array.from({ length: 7 }, (_, i) => `img-${i + 1}.png`));

  const segResponses = await Promise.all(ids.map((id, i) => fetch(
    `${baseUrl}/segmentation/images/${id}/sam`,
    {
      method: 'POST',
      headers: { Actor: String(i + 1), Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
      body: JSON.stringify({ width: 32, height: 32, box: { x: i + 1, y: 1, width: 8, height: 6 } })
    }
  )));
  for (const [i, res] of segResponses.entries()) {
    const done = (await events(res)).at(-1);
    assert.equal(done.state, 'done');
    assert.equal(done.result.baseShape.box.x, i + 1);
    assert.deepEqual(done.result.baseShape.runs, [0, i + 1]);
  }
  assert.equal(errLogs.length, 0);
  const stats = getMedSamQueueStats();
  assert.equal(stats.running, 0);
  assert.equal(stats.waiting, 0);
  assert.equal(stats.precomputeWaiting, 0);
});
