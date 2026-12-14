const MIN_JWT_SECRET_LENGTH = 32;

const WEAK_JWT_SECRETS = new Set([
  'default_jwt_secret_image_annotation_dev_key_32chars_min',
  'replace-with-at-least-32-random-characters'
]);

const PLACEHOLDER_PASSWORDS = new Set([
  'replace-with-a-strong-password',
  'replace-with-minio-access-key',
  'replace-with-minio-secret-key',
  'replace-me'
]);

const normalizeMinioEndpoint = (value) => {
  const raw = String(value || 'minio').trim();
  try {
    const parsedUrl = new URL(raw.startsWith('http://') || raw.startsWith('https://') ? raw : `http://${raw}`);
    const hostname = parsedUrl.hostname || 'minio';
    const port = parsedUrl.port || '';
    return {
      endPoint: hostname,
      port: port ? Number(port) : undefined,
      useSSL: parsedUrl.protocol === 'https:'
    };
  } catch {
    const hostOnly = raw.split('/')[0].split(':')[0] || 'minio';
    return {
      endPoint: hostOnly,
      port: undefined,
      useSSL: false
    };
  }
};

function resolveJwtSecret(env = process.env) {
  const rawSecret = String(env?.JWT_SECRET || '').trim();
  if (rawSecret.length < MIN_JWT_SECRET_LENGTH || WEAK_JWT_SECRETS.has(rawSecret)) {
    throw new Error(
      'Cấu hình bảo mật không hợp lệ: JWT_SECRET phải được đặt trong backend/.env bằng chuỗi ngẫu nhiên tối thiểu 32 ký tự (không dùng giá trị mẫu/mặc định).'
    );
  }
  return rawSecret;
}

function resolveMinioConfig(env = process.env) {
  const endpointConfig = normalizeMinioEndpoint(env?.MINIO_ENDPOINT || 'minio');
  const endPoint = endpointConfig.endPoint;
  const port = Number(env?.MINIO_PORT || endpointConfig.port || 9000);
  const accessKey = String(env?.MINIO_ACCESS_KEY || '').trim();
  const secretKey = String(env?.MINIO_SECRET_KEY || '').trim();
  const useSSL =
    String(env?.MINIO_USE_SSL || env?.MINIO_SECURE || endpointConfig.useSSL || false).toLowerCase() === 'true' ||
    Boolean(endpointConfig.useSSL);
  const bucketName = String(env?.MINIO_BUCKET_NAME || 'originals').trim() || 'originals';
  const finalMaskBucket = String(env?.FINAL_MASK_BUCKET || 'final-masks').trim() || 'final-masks';

  if (!accessKey || !secretKey || PLACEHOLDER_PASSWORDS.has(accessKey) || PLACEHOLDER_PASSWORDS.has(secretKey)) {
    throw new Error(
      'Cấu hình MinIO không hợp lệ: MINIO_ACCESS_KEY và MINIO_SECRET_KEY phải được cấu hình trong backend/.env.'
    );
  }

  return {
    MINIO_ENDPOINT: endPoint,
    MINIO_PORT: port,
    MINIO_ACCESS_KEY: accessKey,
    MINIO_SECRET_KEY: secretKey,
    MINIO_USE_SSL: useSSL,
    BUCKET_NAME: bucketName,
    FINAL_MASK_BUCKET: finalMaskBucket
  };
}

module.exports = {
  MIN_JWT_SECRET_LENGTH,
  WEAK_JWT_SECRETS,
  PLACEHOLDER_PASSWORDS,
  resolveJwtSecret,
  resolveMinioConfig
};
