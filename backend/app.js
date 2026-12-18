const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const mongoose = require('mongoose');

const { checkMinioHealth } = require('./config/minio');
const { callAiService } = require('./services/aiModel/aiServiceClient');
const { getMedSamQueueStats } = require('./services/segmentation/medsamQueue');
const { metricsMiddleware, metricsHandler, setDependencyStatus } = require('./utils/metrics');
const { verifyToken } = require('./middleware/authmiddleware');

const DEFAULT_LOCAL_ORIGINS = [
  'http://localhost',
  'http://localhost:80',
  'http://localhost:3000',
  'http://localhost:5000',
  'http://localhost:5173',
  'http://127.0.0.1',
  'http://127.0.0.1:80',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173'
];

function buildAllowedOrigins(rawOrigins) {
  const configured = String(rawOrigins || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (configured.includes('*')) {
    console.warn('⚠️ [BẢO MẬT] CORS_ORIGINS chứa "*" không được phép đi kèm credentials=true; ký tự "*" đã bị bỏ qua.');
  }

  const filtered = configured.filter((origin) => origin !== '*');
  return new Set(filtered.length > 0 ? filtered : DEFAULT_LOCAL_ORIGINS);
}

function createApp(options = {}) {
  const app = express();
  const allowedOrigins = buildAllowedOrigins(options.corsOrigins ?? process.env.CORS_ORIGINS);

  const checkMongo = options.checkMongo || (() => mongoose.connection.readyState === 1);
  const checkMinio = options.checkMinio || (() => checkMinioHealth(3000));
  const checkAiService = options.checkAiService || (async () => {
    const token = String(process.env.AI_SERVICE_TOKEN || '').trim();
    if (token.length < 32) return 'unconfigured';
    const result = await callAiService('/health', undefined, { method: 'GET', timeoutMs: 2500 });
    return result.ok ? 'up' : 'down';
  });

  let aiHealthCache = { checkedAt: 0, status: 'unconfigured' };
  const getCachedAiStatus = async () => {
    const now = Date.now();
    if (now - aiHealthCache.checkedAt < 5000) {
      return aiHealthCache.status;
    }
    const status = await checkAiService();
    aiHealthCache = { checkedAt: now, status };
    return status;
  };

  app.set('etag', false);
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));
  app.disable('x-powered-by');

  app.use(helmet({
    // HTTPS is configured separately; avoid HSTS/COOP/upgrade-insecure-requests on HTTP LAN deployments.
    hsts: false,
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'none'"],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'none'"]
      }
    }
  }));

  app.use(metricsMiddleware);

  // Prometheus metrics endpoint (internal Docker network only; not under /api so Nginx does not expose it)
  app.get('/metrics', metricsHandler);

  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true
  }));

  const healthHandler = async (req, res) => {
    const mongodbUp = Boolean(await Promise.resolve(checkMongo()));
    const [minioUp, aiServiceStatus] = await Promise.all([
      Promise.resolve(checkMinio()).catch(() => false),
      getCachedAiStatus().catch(() => 'down')
    ]);

    setDependencyStatus({
      mongodb: mongodbUp,
      minio: minioUp,
      aiService: aiServiceStatus === 'up'
    });

    const coreReady = mongodbUp && minioUp;
    const statusText = !coreReady ? 'unhealthy' : aiServiceStatus === 'down' ? 'degraded' : 'ok';

    return res.status(coreReady ? 200 : 503).json({
      status: statusText,
      uptimeSeconds: Math.round(process.uptime()),
      dependencies: {
        mongodb: mongodbUp ? 'up' : 'down',
        minio: minioUp ? 'up' : 'down',
        aiService: aiServiceStatus
      },
      medsamQueue: getMedSamQueueStats()
    });
  };

  app.get('/healthz', healthHandler);
  app.get('/api/health', healthHandler);

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
  });

  const authRoutes = options.authRouter || require('./controllers/auth');
  app.use('/api', authRoutes);
  app.use('/api', verifyToken);
  app.use('/api', require('./utils/activity').trackActivity);
  app.use('/api', require('./controllers/activity'));
  app.use('/api', require('./controllers/jobs'));
  app.use('/api', require('./controllers/image'));
  app.use('/api', require('./controllers/project'));
  app.use('/api', require('./controllers/upload'));
  app.use('/api', require('./controllers/aiModel'));
  app.use('/api', require('./controllers/evaluate'));
  app.use('/api', require('./controllers/segmentation'));
  app.use('/api', require('./controllers/statistics'));
  app.use('/api', require('./controllers/user'));
  app.use('/api', require('./controllers/export'));

  return app;
}

module.exports = {
  createApp,
  buildAllowedOrigins,
  DEFAULT_LOCAL_ORIGINS
};
