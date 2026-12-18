const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

function sanitizeLogText(input, maxLen = 500) {
  if (input === undefined || input === null) return '';
  let text = typeof input === 'string' ? input : String(input);
  text = text
    .replace(/\r?\n/g, ' ')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(mongodb(?:\+srv)?:\/\/)([^:\s/@]+):([^@\s]+)@/gi, '$1$2:[REDACTED]@')
    .replace(/(x-ai-service-token\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]')
    .replace(/((?:password|passwd|pwd|secret|token|jwt_secret|minio_secret_key|ai_service_token)\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]')
    .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, '[IMAGE_DATA_REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length > maxLen) {
    return `${text.slice(0, maxLen)}...[truncated]`;
  }
  return text;
}

function formatSafeError(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return sanitizeLogText(error);
  const name = sanitizeLogText(error.name || 'Error', 60);
  const code = error.code ? ` code=${sanitizeLogText(error.code, 40)}` : '';
  const msg = sanitizeLogText(error.message || 'Unknown error', 400);
  return `[${name}]${code} ${msg}`.trim();
}

module.exports = {
  sanitizeLogText,
  formatSafeError
};
