// One backend process serves the shared MedSAM model in docker-compose.
// Positions count requests ahead, including the one already running.
const waiting = [];
const MAX_WAITING = 16;
let running = null;
let queueObserver = null;

function getMedSamQueueStats() {
  return {
    waiting: waiting.length,
    running: running ? 1 : 0,
    maxWaiting: MAX_WAITING
  };
}

function setMedSamQueueObserver(observer) {
  queueObserver = observer || null;
}

function notifyQueueChange() {
  try {
    queueObserver?.onQueueChange?.(getMedSamQueueStats());
  } catch {
    // Metrics hooks must never interfere with MedSAM queue execution.
  }
}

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
  notifyQueueChange();
  const startedAt = Date.now();
  let outcome = 'success';
  try {
    updatePositions();
    job.signal.throwIfAborted();
    job.progress({ state: 'processing' });
    job.resolve(await job.execute());
  } catch (error) {
    outcome = job.signal.aborted ? 'aborted' : 'error';
    job.reject(error);
  } finally {
    running = null;
    notifyQueueChange();
    try {
      queueObserver?.onFinished?.(outcome, (Date.now() - startedAt) / 1000);
    } catch {
      // Ignore observer errors
    }
    runNext();
  }
}

function enqueueMedSam({ userId, signal, progress = () => {}, execute }) {
  signal.throwIfAborted();
  const owner = String(userId);
  if ((running?.owner === owner && !running.signal.aborted) || waiting.some(job => job.owner === owner)) {
    try { queueObserver?.onRejected?.('duplicate'); } catch {}
    throw Object.assign(new Error('Bạn đã có yêu cầu MedSAM. Hãy chờ hoặc hủy yêu cầu trước.'), { status: 409 });
  }
  if (waiting.length >= MAX_WAITING) {
    try { queueObserver?.onRejected?.('full'); } catch {}
    throw Object.assign(new Error('Hàng đợi MedSAM đã đầy. Vui lòng thử lại sau.'), { status: 429 });
  }
  return new Promise((resolve, reject) => {
    const job = { owner, signal, progress, execute, resolve, reject };
    job.cancel = () => {
      const index = waiting.indexOf(job);
      if (index < 0) return;
      waiting.splice(index, 1);
      notifyQueueChange();
      try { queueObserver?.onRejected?.('cancelled'); } catch {}
      reject(signal.reason);
      updatePositions();
    };
    signal.addEventListener('abort', job.cancel, { once: true });
    waiting.push(job);
    notifyQueueChange();
    if (running) updatePositions();
    else runNext();
  });
}

module.exports = { enqueueMedSam, getMedSamQueueStats, setMedSamQueueObserver };
