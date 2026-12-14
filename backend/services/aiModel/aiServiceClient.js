const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://ai-service:5001';
const AI_SERVICE_TOKEN = String(process.env.AI_SERVICE_TOKEN || '').trim();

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

  try {
    const requestOptions = {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-AI-Service-Token': token
      }
    };

    if (method !== 'GET') {
      requestOptions.body = JSON.stringify(payload);
    }

    const baseUrl = process.env.AI_SERVICE_URL || AI_SERVICE_URL;
    const response = await fetch(`${baseUrl}${endpoint}`, requestOptions);
    const data = await response.json().catch(() => ({ message: 'AI service response is not valid JSON' }));

    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    console.error('Lỗi gọi AI service:', error && error.message ? error.message : error);
    return {
      ok: false,
      status: 500,
      data: { message: 'Lỗi khi gọi AI service', error: error ? error.message : String(error) }
    };
  }
};

module.exports = {
  AI_SERVICE_URL,
  AI_SERVICE_TOKEN,
  callAiService
};
