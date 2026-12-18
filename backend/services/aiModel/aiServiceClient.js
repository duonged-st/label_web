const { setTimeout: delay } = require('node:timers/promises');
const { formatSafeError } = require('../../utils/safeLog');

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://ai-service:5001';
const AI_SERVICE_TOKEN = String(process.env.AI_SERVICE_TOKEN || '').trim();

function resolveTimeoutMs(endpoint, options = {}) {
  if (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
    return options.timeoutMs;
  }
  if (endpoint === '/health') return Number(process.env.AI_HEALTH_TIMEOUT_MS) || 10_000;
  if (endpoint === '/predict') return Number(process.env.AI_PREDICT_TIMEOUT_MS) || 60_000;
  if (endpoint === '/load-model' || endpoint === '/unload-model') {
    return Number(process.env.AI_LOAD_TIMEOUT_MS) || 180_000;
  }
  return 30_000;
}

function isTimeoutError(error) {
  return Boolean(error && (error.name === 'TimeoutError' || error.name === 'AbortError' || error.code === 'UND_ERR_CONNECT_TIMEOUT'));
}

const callAiService = async (endpoint, payload, options = {}) => {
  const token = String(process.env.AI_SERVICE_TOKEN || AI_SERVICE_TOKEN || '').trim();
  if (token.length < 32) {
    return {
      ok: false,
      status: 503,
      data: { message: 'AI service chưa được cấu hình khóa truy cập an toàn.' }
    };
  }
  const method = String(options.method || 'POST').toUpperCase();
  const baseUrl = process.env.AI_SERVICE_URL || AI_SERVICE_URL;
  const timeoutMs = resolveTimeoutMs(endpoint, options);
  const maxAttempts = method === 'GET' ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    try {
      const requestOptions = {
        method,
        signal,
        headers: {
          'Content-Type': 'application/json',
          'X-AI-Service-Token': token
        }
      };

      if (method !== 'GET') {
        requestOptions.body = JSON.stringify(payload);
      }

      const response = await fetch(`${baseUrl}${endpoint}`, requestOptions);
      const data = await response.json().catch(() => ({ message: 'AI service response is not valid JSON' }));

      return { ok: response.ok, status: response.status, data };
    } catch (error) {
      if (attempt < maxAttempts && !options.signal?.aborted) {
        await delay(300);
        continue;
      }
      if (isTimeoutError(error)) {
        console.warn(`AI service timeout (${endpoint}):`, formatSafeError(error));
        return {
          ok: false,
          status: 504,
          data: { message: 'AI service phản hồi quá thời gian chờ. Bạn vẫn có thể gán nhãn thủ công.' }
        };
      }
      console.error(`Lỗi gọi AI service (${endpoint}):`, formatSafeError(error));
      return {
        ok: false,
        status: 503,
        data: { message: 'AI service hiện không khả dụng. Bạn vẫn có thể gán nhãn thủ công.' }
      };
    }
  }
};

module.exports = {
  AI_SERVICE_URL,
  AI_SERVICE_TOKEN,
  callAiService
};
