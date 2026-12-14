// One backend process serves the shared MedSAM model in docker-compose.
// Positions count requests ahead, including the one already running.
const waiting = [];
const MAX_WAITING = 16;
let running = null;

function updatePositions() {
  waiting.forEach((job, index) => {
    const position = index + 1;
    if (job.position === position) return;
    job.position = position;
    job.progress({ state: 'queued', position });
  });
}

async function runNext() {
  if (running || !waiting.length) return;
  const job = waiting.shift();
  running = job;
  job.signal.removeEventListener('abort', job.cancel);
  try {
    updatePositions();
    job.signal.throwIfAborted();
    job.progress({ state: 'processing' });
    job.resolve(await job.execute());
  } catch (error) {
    job.reject(error);
  } finally {
    running = null;
    runNext();
  }
}

function enqueueMedSam({ userId, signal, progress = () => {}, execute }) {
  signal.throwIfAborted();
  const owner = String(userId);
  if ((running?.owner === owner && !running.signal.aborted) || waiting.some(job => job.owner === owner)) {
    throw Object.assign(new Error('Bạn đã có yêu cầu MedSAM. Hãy chờ hoặc hủy yêu cầu trước.'), { status: 409 });
  }
  if (waiting.length >= MAX_WAITING) {
    throw Object.assign(new Error('Hàng đợi MedSAM đã đầy. Vui lòng thử lại sau.'), { status: 429 });
  }
  return new Promise((resolve, reject) => {
    const job = { owner, signal, progress, execute, resolve, reject };
    job.cancel = () => {
      const index = waiting.indexOf(job);
      if (index < 0) return;
      waiting.splice(index, 1);
      reject(signal.reason);
      updatePositions();
    };
    signal.addEventListener('abort', job.cancel, { once: true });
    waiting.push(job);
    if (running) updatePositions();
    else runNext();
  });
}

module.exports = { enqueueMedSam };
