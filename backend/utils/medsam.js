const { getImageObjectName } = require('./imageFile');
const { validateAnnotation } = require('./segmentationValidation');

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function predictMedSAM(image, input, clientSignal) {
  const { box, width, height } = input || {};
  if (!box || ![width, height, box.x, box.y, box.width, box.height].every(Number.isSafeInteger) ||
      width < 1 || height < 1 || width > 32768 || height > 32768 || width * height > 32 * 1024 * 1024 ||
      box.x < 0 || box.y < 0 || Math.min(box.width, box.height) < 1 ||
      box.x + box.width > width || box.y + box.height > height) {
    fail(400, 'Box SAM cần nằm trong ảnh và có kích thước ít nhất 1 × 1 px. Ảnh tối đa 32 Mi pixel.');
  }
  const token = String(process.env.AI_SERVICE_TOKEN || '').trim();
  if (token.length < 32) fail(503, 'Chưa cấu hình kết nối AI service.');
  const signal = AbortSignal.any([clientSignal, AbortSignal.timeout(180000)]);
  try {
    const response = await fetch(new URL('/segment', process.env.AI_SERVICE_URL || 'http://ai-service:5001'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': token },
      body: JSON.stringify({ image_key: getImageObjectName(image), box, width, height }),
      signal
    });
    const data = await response.json();
    if (!response.ok) {
      const status = [400, 409, 422, 429, 503].includes(response.status) ? response.status : 502;
      fail(status, data.message || 'AI service chưa tạo được mask MedSAM.');
    }
    if (!Array.isArray(data.runs)) fail(502, 'AI service trả mask không hợp lệ.');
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

module.exports = { predictMedSAM };
