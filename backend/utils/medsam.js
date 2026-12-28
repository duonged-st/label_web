const { getImageObjectName } = require('./imageFile');
const { validateAnnotation } = require('./segmentationValidation');
const { setTimeout: delay } = require('node:timers/promises');

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

function validateSamInput(input) {
  const { box, width, height } = input || {};
  if (!box || ![width, height, box.x, box.y, box.width, box.height].every(Number.isSafeInteger) ||
      width < 1 || height < 1 || width > 32768 || height > 32768 || width * height > 32 * 1024 * 1024 ||
      box.x < 0 || box.y < 0 || Math.min(box.width, box.height) < 1 ||
      box.x + box.width > width || box.y + box.height > height) {
    fail(400, 'Box SAM cần nằm trong ảnh và có kích thước ít nhất 1 × 1 px. Ảnh tối đa 32 Mi pixel.');
  }
  return { width, height, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
}

async function predictMedSAM(image, { box, width, height }, clientSignal, { onMeta } = {}) {
  const token = String(process.env.AI_SERVICE_TOKEN || '').trim();
  if (token.length < 32) fail(503, 'Chưa cấu hình kết nối AI service.');
  // Aborting fetch does not stop Python inference. Drain an active request
  // before releasing its slot, even if the browser has already left.
  const signal = AbortSignal.timeout(180000);
  try {
    const url = new URL('/segment', process.env.AI_SERVICE_URL || 'http://ai-service:5001');
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': token },
      body: JSON.stringify({ image_key: getImageObjectName(image), box, width, height }),
      signal
    };
    let response, data;
    // The AI process may still hold its semaphore after a backend restart or timeout.
    do {
      clientSignal.throwIfAborted();
      response = await fetch(url, options);
      data = await response.json();
      if (response.status === 429) await delay(1000, undefined, { signal });
    } while (response.status === 429);
    if (!response.ok) {
      const status = [400, 409, 422, 429, 503].includes(response.status) ? response.status : 502;
      fail(status, data.message || 'AI service chưa tạo được mask MedSAM.');
    }
    if (!Array.isArray(data.runs)) fail(502, 'AI service trả mask không hợp lệ.');
    onMeta?.({
      embeddingCached: Boolean(data.embeddingCached),
      cacheEpoch: data.cacheEpoch || null,
      timingsMs: data.timingsMs || null
    });
    if (!data.runs.length) return { empty: true };
    // Apply exactly the same validation as a saved Brush mask.
    let annotation;
    try {
      annotation = validateAnnotation({
        width, height, revision: 0,
        regions: [{ id: 'sam', type: 'brush', classId: 1, baseShape: { type: 'rle', box: data.box, runs: data.runs }, strokes: [] }]
      }, [{ id: 1, active: true }]);
    } catch {
      fail(502, 'AI service trả tọa độ mask không hợp lệ.');
    }
    return { empty: false, baseShape: annotation.regions[0].baseShape };
  } catch (error) {
    if (signal.aborted) fail(504, 'MedSAM đã hết thời gian chờ hoặc yêu cầu bị hủy. Hãy thử lại.');
    if (error.status) throw error;
    fail(502, 'Không thể kết nối MedSAM. Hãy kiểm tra AI service.');
  }
}

async function precomputeMedSAM(image, clientSignal, { onMeta } = {}) {
  const token = String(process.env.AI_SERVICE_TOKEN || '').trim();
  if (token.length < 32) fail(503, 'Chưa cấu hình kết nối AI service.');
  // Aborting fetch does not stop Python inference; drain active call cleanly to avoid 429 slot contention.
  const signal = AbortSignal.timeout(120000);
  try {
    const url = new URL('/precompute', process.env.AI_SERVICE_URL || 'http://ai-service:5001');
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': token },
      body: JSON.stringify({ image_key: getImageObjectName(image) }),
      signal
    };
    let response, data;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      clientSignal?.throwIfAborted();
      response = await fetch(url, options);
      data = await response.json().catch(() => ({}));
      if (response.status !== 429 || attempt === 5) break;
      await delay(500, undefined, { signal });
    }
    if (!response.ok) {
      const status = [400, 409, 422, 429, 503].includes(response.status) ? response.status : 502;
      fail(status, data.message || 'AI service chưa thể chuẩn bị embedding MedSAM.');
    }
    onMeta?.({
      embeddingCached: Boolean(data.embeddingCached),
      cacheEpoch: data.cacheEpoch || null,
      timingsMs: data.timingsMs || null
    });
    return {
      ready: Boolean(data.ready ?? true),
      embeddingCached: Boolean(data.embeddingCached),
      reusedInFlight: Boolean(data.reusedInFlight)
    };
  } catch (error) {
    if (error?.name === 'AbortError' && clientSignal?.aborted) throw error;
    if (signal.aborted) fail(504, 'Chuẩn bị MedSAM hết thời gian chờ.');
    if (error.status) throw error;
    fail(502, 'Không thể kết nối MedSAM. Hãy kiểm tra AI service.');
  }
}

module.exports = { predictMedSAM, precomputeMedSAM, validateSamInput };
