const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || randomBytes(32).toString('hex');
process.env.MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || '127.0.0.1';
process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'test-key';
process.env.MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || randomBytes(16).toString('hex');

const User = require('../models/User');
const Image = require('../models/Image');
const Project = require('../models/Project');
const Evaluation = require('../models/Evaluation');
const Segmentation = require('../models/Segmentation');
const FinalMask = require('../models/FinalMask');
const activity = require('../utils/activity');
const { minioClient } = require('../config/minio');
const { createApp, buildAllowedOrigins } = require('../app');
const { createAuthRouter } = require('../controllers/auth');
const { createLoginRateLimiter, createRegisterRateLimiter } = require('../middleware/rateLimit');
const { sanitizeLogText, formatSafeError } = require('../utils/safeLog');
const { sanitizeUploadFilename } = require('../utils/uploadSecurity');
const { callAiService } = require('../services/aiModel/aiServiceClient');
const { shutdownMaskWorkerPool } = require('../workers/maskWorkerPool');

async function startTestApp(t, appOptions = {}) {
  t.mock.method(minioClient, 'bucketExists', async () => true);
  t.mock.method(minioClient, 'setBucketPolicy', async () => {});
  t.mock.method(activity, 'record', async () => {});
  const app = createApp(appOptions);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('Helmet sets HTTP-safe security headers without HSTS or upgrade-insecure-requests', async (t) => {
  const origin = await startTestApp(t, {
    checkMongo: () => true,
    checkMinio: async () => true,
    checkAiService: async () => 'up'
  });

  const res = await fetch(`${origin}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(res.headers.get('strict-transport-security'), null);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /upgrade-insecure-requests/);
});

test('CORS allows configured origins and rejects untrusted external origins and wildcard', async (t) => {
  const parsed = buildAllowedOrigins('*, https://lab.example.local');
  assert.equal(parsed.has('*'), false);
  assert.equal(parsed.has('https://lab.example.local'), true);

  const origin = await startTestApp(t, {
    corsOrigins: '*, https://lab.example.local',
    checkMongo: () => true,
    checkMinio: async () => true,
    checkAiService: async () => 'unconfigured'
  });

  const allowedRes = await fetch(`${origin}/api/health`, {
    headers: { Origin: 'https://lab.example.local' }
  });
  assert.equal(allowedRes.headers.get('access-control-allow-origin'), 'https://lab.example.local');
  assert.equal(allowedRes.headers.get('access-control-allow-credentials'), 'true');

  const deniedRes = await fetch(`${origin}/api/health`, {
    headers: { Origin: 'https://evil.example.com' }
  });
  assert.equal(deniedRes.headers.get('access-control-allow-origin'), null);
});

test('Login rate limiter ignores successful logins and throttles repeated failures with 429', async (t) => {
  const password = 'ValidLabPassword123';
  const passwordHash = await bcrypt.hash(password, 4);
  t.mock.method(User, 'findOne', async ({ username }) =>
    username === 'alice' ? { _id: 'alice', username: 'alice', role: 'user', password: passwordHash } : null
  );
  t.mock.method(fs.promises, 'mkdir', async () => {});
  t.mock.method(fs.promises, 'stat', async () => null);
  t.mock.method(fs.promises, 'appendFile', async () => {});

  const authRouter = createAuthRouter({
    loginLimiter: createLoginRateLimiter({ limit: 3, windowMs: 60_000 }),
    registerLimiter: createRegisterRateLimiter({ limit: 2, windowMs: 60_000 })
  });

  const origin = await startTestApp(t, { authRouter });

  for (let i = 0; i < 5; i++) {
    const okRes = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password })
    });
    assert.equal(okRes.status, 200);
  }

  for (let i = 0; i < 3; i++) {
    const failRes = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'wrong-password' })
    });
    assert.equal(failRes.status, 400);
  }

  const throttledRes = await fetch(`${origin}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: 'wrong-password' })
  });
  assert.equal(throttledRes.status, 429);
  assert.ok(throttledRes.headers.get('ratelimit'));
});

test('Register rate limiter throttles excessive registration attempts with 429', async (t) => {
  t.mock.method(User, 'findOne', () => ({ select: async () => ({ _id: 'existing' }) }));
  const authRouter = createAuthRouter({
    loginLimiter: createLoginRateLimiter({ limit: 15, windowMs: 60_000 }),
    registerLimiter: createRegisterRateLimiter({ limit: 2, windowMs: 60_000 })
  });
  const origin = await startTestApp(t, { authRouter });

  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${origin}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'new_user_1', password: 'StrongPassword123' })
    });
    assert.equal(res.status, 400);
  }

  const throttled = await fetch(`${origin}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'new_user_2', password: 'StrongPassword123' })
  });
  assert.equal(throttled.status, 429);
});

test('JWT verification rejects unsupported algorithms and malformed Bearer headers', async (t) => {
  const origin = await startTestApp(t);
  const hs512Token = jwt.sign({ userId: 'alice', role: 'admin' }, process.env.JWT_SECRET, { algorithm: 'HS512', expiresIn: '5m' });

  const rejectedAlg = await fetch(`${origin}/api/projects`, {
    headers: { Authorization: `Bearer ${hs512Token}` }
  });
  assert.equal(rejectedAlg.status, 403);

  const missingBearer = await fetch(`${origin}/api/projects`, {
    headers: { Authorization: hs512Token }
  });
  assert.equal(missingBearer.status, 401);
});

test('Upload security sanitizes filenames and rejects disallowed file extensions or MIME types', async (t) => {
  assert.equal(sanitizeUploadFilename('../../evil\r\n<script>.png'), 'evil_script_.png');
  assert.equal(sanitizeUploadFilename('..', 'fallback.png'), 'fallback.png');

  t.mock.method(User, 'findById', () => ({
    select: async () => ({ _id: 'admin1', username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] })
  }));
  const token = jwt.sign({ userId: 'admin1', role: 'admin' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });
  const origin = await startTestApp(t);

  const form = new FormData();
  form.append('projectId', '507f1f77bcf86cd799439011');
  form.append('images', new Blob(['<svg onload=alert(1)/>'], { type: 'image/svg+xml' }), 'payload.svg');

  const res = await fetch(`${origin}/api/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.message, /ảnh hợp lệ/i);
});

test('Log sanitization redacts secrets, URIs, base64 images, and strips newlines', () => {
  const dirty = 'user1\r\n[AUTH] Bearer eyJabc.def.ghi mongodb://admin:SuperSecretPass@mongo:27017/db password=MySecret123 data:image/png;base64,iVBORw0KGgoAAA==';
  const cleaned = sanitizeLogText(dirty);
  assert.doesNotMatch(cleaned, /\r|\n/);
  assert.doesNotMatch(cleaned, /eyJabc/);
  assert.doesNotMatch(cleaned, /SuperSecretPass/);
  assert.doesNotMatch(cleaned, /MySecret123/);
  assert.doesNotMatch(cleaned, /iVBORw0KGgo/);
  assert.match(cleaned, /Bearer \[REDACTED\]/);
  assert.match(cleaned, /mongodb:\/\/admin:\[REDACTED\]@mongo:27017\/db/);
  assert.match(cleaned, /\[IMAGE_DATA_REDACTED\]/);

  const errText = formatSafeError(new Error('fail token=abc123456'));
  assert.doesNotMatch(errText, /abc123456/);
});

test('Export route validates ObjectIds before querying MongoDB', async (t) => {
  t.mock.method(User, 'findById', () => ({
    select: async () => ({ _id: 'admin1', username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] })
  }));
  const token = jwt.sign({ userId: 'admin1', role: 'admin' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });
  const origin = await startTestApp(t);

  const res = await fetch(`${origin}/api/export/not-an-object-id`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(res.status, 400);
});

test('Health returns 200 degraded when AI Service is down and 503 when MongoDB/MinIO is down; manual labeling keeps working', async (t) => {
  // Find an unused closed local port to simulate offline AI Service
  const probeSrv = http.createServer();
  await new Promise((resolve) => probeSrv.listen(0, '127.0.0.1', resolve));
  const deadPort = probeSrv.address().port;
  await new Promise((resolve) => probeSrv.close(resolve));

  process.env.AI_SERVICE_URL = `http://127.0.0.1:${deadPort}`;
  process.env.AI_SERVICE_TOKEN = randomBytes(24).toString('hex');

  const degradedRes = await callAiService('/predict', { minio_path: 'm.onnx', image_key: 'img.png' });
  assert.equal(degradedRes.ok, false);
  assert.equal(degradedRes.status, 503);

  const degradedOrigin = await startTestApp(t, {
    checkMongo: () => true,
    checkMinio: async () => true,
    checkAiService: async () => 'down'
  });

  const healthDegraded = await fetch(`${degradedOrigin}/api/health`);
  assert.equal(healthDegraded.status, 200);
  const healthBody = await healthDegraded.json();
  assert.equal(healthBody.status, 'degraded');
  assert.equal(healthBody.dependencies.aiService, 'down');

  // Manual Classification & Segmentation still succeed while AI Service is down
  const userId = '507f1f77bcf86cd799439021';
  const projectId = '507f1f77bcf86cd799439022';
  const imageId = '507f1f77bcf86cd799439023';
  t.mock.method(User, 'findById', () => ({
    select: async () => ({ _id: userId, username: 'alice', role: 'admin', allowedProjects: [projectId], projectPermissions: [] })
  }));
  t.mock.method(Image, 'findById', () => ({
    select: async () => ({ _id: imageId, projectId, filename: 'test.png', partId: '1', deletionPending: false })
  }));
  const projectDoc = {
    _id: projectId,
    name: 'Study',
    labels: ['Normal'],
    segmentationClasses: [{ id: 1, name: 'Normal', active: true }]
  };
  t.mock.method(Project, 'findById', () => {
    const query = Promise.resolve(projectDoc);
    query.select = async () => projectDoc;
    return query;
  });
  t.mock.method(Project, 'updateOne', async () => ({ acknowledged: true }));
  t.mock.method(Evaluation, 'findOneAndUpdate', async () => null);
  t.mock.method(Segmentation, 'findOne', () => ({ lean: async () => null }));
  t.mock.method(Segmentation, 'create', async (doc) => ({ toObject: () => ({ ...doc, _id: 'seg1', updatedAt: new Date() }) }));
  t.mock.method(Segmentation, 'aggregate', async () => []);
  t.mock.method(FinalMask, 'updateMany', async () => ({ modifiedCount: 0 }));
  t.after(async () => { await shutdownMaskWorkerPool(); });

  const token = jwt.sign({ userId, role: 'admin' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });

  const evalRes = await fetch(`${degradedOrigin}/api/evaluate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ imageId, projectId, finalLabels: ['Normal'] })
  });
  assert.equal(evalRes.status, 200);

  const segRes = await fetch(`${degradedOrigin}/api/segmentation/images/${imageId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      width: 16,
      height: 16,
      revision: 0,
      annotationState: 'annotated',
      regions: [{
        id: 'r1',
        type: 'polygon',
        classId: 1,
        points: [{ x: 1, y: 1 }, { x: 8, y: 1 }, { x: 8, y: 8 }],
        strokes: []
      }]
    })
  });
  assert.equal(segRes.status, 200);

  const unhealthyOrigin = await startTestApp(t, {
    checkMongo: () => false,
    checkMinio: async () => true,
    checkAiService: async () => 'up'
  });
  const healthDown = await fetch(`${unhealthyOrigin}/api/health`);
  assert.equal(healthDown.status, 503);
  assert.equal((await healthDown.json()).status, 'unhealthy');
});

test('Prometheus /metrics exposes HTTP, dependency and MedSAM queue metrics and honors optional METRICS_TOKEN', async (t) => {
  const origin = await startTestApp(t, {
    checkMongo: () => true,
    checkMinio: async () => true,
    checkAiService: async () => 'up'
  });

  await fetch(`${origin}/api/health`);
  const metricsRes = await fetch(`${origin}/metrics`);
  assert.equal(metricsRes.status, 200);
  const body = await metricsRes.text();
  assert.match(body, /labelweb_http_requests_total/);
  assert.match(body, /labelweb_http_request_duration_seconds/);
  assert.match(body, /labelweb_medsam_queue_waiting/);
  assert.match(body, /labelweb_medsam_queue_running/);
  assert.match(body, /labelweb_dependency_up\{dependency="mongodb"\} 1/);

  process.env.METRICS_TOKEN = 'secret-metrics-token-32chars-minimum';
  t.after(() => { delete process.env.METRICS_TOKEN; });
  assert.equal((await fetch(`${origin}/metrics`)).status, 401);
  assert.equal((await fetch(`${origin}/metrics`, {
    headers: { Authorization: 'Bearer secret-metrics-token-32chars-minimum' }
  })).status, 200);
});
