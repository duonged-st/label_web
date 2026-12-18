const { timingSafeEqual } = require('node:crypto');
const client = require('prom-client');
const { getMedSamQueueStats, setMedSamQueueObserver } = require('../services/segmentation/medsamQueue');

const register = new client.Registry();

client.collectDefaultMetrics({
  register,
  prefix: 'labelweb_backend_'
});

const httpRequestsTotal = new client.Counter({
  name: 'labelweb_http_requests_total',
  help: 'Total HTTP requests handled by LabelWeb backend',
  labelNames: ['method', 'route', 'status_class'],
  registers: [register]
});

const httpRequestDurationSeconds = new client.Histogram({
  name: 'labelweb_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_class'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [register]
});

const medsamQueueWaiting = new client.Gauge({
  name: 'labelweb_medsam_queue_waiting',
  help: 'Current number of requests waiting in the MedSAM queue',
  registers: [register]
});

const medsamQueueRunning = new client.Gauge({
  name: 'labelweb_medsam_queue_running',
  help: 'Current number of running MedSAM requests (0 or 1)',
  registers: [register]
});

const medsamRequestsTotal = new client.Counter({
  name: 'labelweb_medsam_requests_total',
  help: 'Total MedSAM requests processed by outcome',
  labelNames: ['outcome'],
  registers: [register]
});

const medsamDurationSeconds = new client.Histogram({
  name: 'labelweb_medsam_duration_seconds',
  help: 'Duration in seconds of MedSAM execution',
  buckets: [0.5, 1, 2, 5, 10, 20, 45, 90, 180],
  registers: [register]
});

const dependencyUp = new client.Gauge({
  name: 'labelweb_dependency_up',
  help: 'Dependency availability status (1 = up, 0 = down)',
  labelNames: ['dependency'],
  registers: [register]
});

function syncMedSamQueueMetrics(stats = getMedSamQueueStats()) {
  medsamQueueWaiting.set(Number(stats.waiting) || 0);
  medsamQueueRunning.set(Number(stats.running) || 0);
}

setMedSamQueueObserver({
  onQueueChange(stats) {
    syncMedSamQueueMetrics(stats);
  },
  onFinished(outcome, durationSeconds) {
    medsamRequestsTotal.labels(String(outcome || 'unknown')).inc();
    if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds >= 0) {
      medsamDurationSeconds.observe(durationSeconds);
    }
  },
  onRejected(reason) {
    medsamRequestsTotal.labels(String(reason || 'rejected')).inc();
  }
});
syncMedSamQueueMetrics();

function setDependencyStatus({ mongodb, minio, aiService }) {
  if (typeof mongodb === 'boolean') dependencyUp.labels('mongodb').set(mongodb ? 1 : 0);
  if (typeof minio === 'boolean') dependencyUp.labels('minio').set(minio ? 1 : 0);
  if (aiService !== undefined) {
    dependencyUp.labels('ai_service').set(aiService === true || aiService === 'up' ? 1 : 0);
  }
}

function normalizeRouteLabel(req) {
  if (req.route?.path) {
    const base = req.baseUrl || '';
    const path = typeof req.route.path === 'string' ? req.route.path : String(req.route.path);
    return `${base}${path}` || '/';
  }
  return '/unmatched';
}

function metricsMiddleware(req, res, next) {
  if (req.path === '/metrics') {
    return next();
  }
  const startNs = process.hrtime.bigint();
  res.once('finish', () => {
    const durationSec = Number(process.hrtime.bigint() - startNs) / 1e9;
    const statusClass = `${Math.floor(res.statusCode / 100)}xx`;
    const route = normalizeRouteLabel(req);
    const method = String(req.method || 'GET').toUpperCase();
    httpRequestsTotal.labels(method, route, statusClass).inc();
    httpRequestDurationSeconds.labels(method, route, statusClass).observe(durationSec);
  });
  return next();
}

function isAuthorizedMetricsRequest(req) {
  const configuredToken = String(process.env.METRICS_TOKEN || '').trim();
  if (!configuredToken) return true;
  const auth = String(req.get('Authorization') || '');
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match) return false;
  const suppliedBuf = Buffer.from(match[1], 'utf8');
  const expectedBuf = Buffer.from(configuredToken, 'utf8');
  return suppliedBuf.length === expectedBuf.length && timingSafeEqual(suppliedBuf, expectedBuf);
}

async function metricsHandler(req, res) {
  if (!isAuthorizedMetricsRequest(req)) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  try {
    syncMedSamQueueMetrics();
    res.set('Content-Type', register.contentType);
    return res.end(await register.metrics());
  } catch {
    return res.status(500).end();
  }
}

module.exports = {
  register,
  metricsMiddleware,
  metricsHandler,
  setDependencyStatus,
  syncMedSamQueueMetrics
};
