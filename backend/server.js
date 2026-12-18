const mongoose = require('mongoose');
const connectDB = require('./config/db');
const { createApp } = require('./app');
const { reconcileInterruptedApprovals, recoverPendingImages } = require('./utils/finalMaskRecovery');
const { shutdownMaskWorkerPool } = require('./workers/maskWorkerPool');
const { formatSafeError } = require('./utils/safeLog');

const app = createApp();
const PORT = Number(process.env.PORT) || 5000;

mongoose.connection.on('reconnected', async () => {
  try {
    await recoverPendingImages();
  } catch (err) {
    console.error('Lỗi đối soát Final Mask sau khi kết nối lại MongoDB:', formatSafeError(err));
  }
});

let server;
let shuttingDown = false;

async function gracefulShutdown(signalName) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Nhận tín hiệu ${signalName}, đang đóng server backend an toàn...`);

  const forceExitTimer = setTimeout(() => {
    console.warn('Buộc thoát backend sau thời gian chờ graceful shutdown.');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref?.();

  try {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await shutdownMaskWorkerPool().catch(() => {});
    await mongoose.disconnect().catch(() => {});
  } finally {
    clearTimeout(forceExitTimer);
    process.exit(0);
  }
}

process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.once('SIGINT', () => gracefulShutdown('SIGINT'));

connectDB().then(async () => {
  try {
    const recovered = await reconcileInterruptedApprovals({ minAgeMs: 0 });
    if (recovered.length > 0) {
      console.log(`Đã đối soát ${recovered.length} thao tác duyệt Final Mask bị gián đoạn khi khởi động.`);
    }
  } catch (recoveryErr) {
    console.error('Lỗi đối soát Final Mask khi khởi động:', formatSafeError(recoveryErr));
  }
  server = app.listen(PORT, () => {
    console.log(`Server backend đang chạy ở http://localhost:${PORT}`);
  });
}).catch((error) => {
  console.error('Lỗi kết nối MongoDB:', formatSafeError(error));
  process.exit(1);
});
