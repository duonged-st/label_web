const mongoose = require('mongoose');
const User = require('../models/User');
const bcrypt = require('bcryptjs');
const { setTimeout: delay } = require('node:timers/promises');
const { PLACEHOLDER_PASSWORDS } = require('../utils/securityConfig');
const { formatSafeError } = require('../utils/safeLog');

let listenersRegistered = false;

function registerConnectionListeners() {
  if (listenersRegistered) return;
  listenersRegistered = true;
  mongoose.connection.on('disconnected', () => {
    console.warn('⚠️ Kết nối MongoDB bị ngắt. Mongoose sẽ tự động thử kết nối lại.');
  });
  mongoose.connection.on('error', (err) => {
    console.error('⚠️ Lỗi kết nối MongoDB:', formatSafeError(err));
  });
}

function isTransientMongoStartupError(error) {
  if (!error) return false;
  return (
    error.name === 'MongooseServerSelectionError' ||
    ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(error.code)
  );
}

async function seedDefaultAdmin() {
  const adminUsername = String(process.env.ADMIN_USERNAME || '').trim();
  const adminPassword = String(process.env.ADMIN_PASSWORD || '').trim();

  if (!adminUsername || !adminPassword || adminPassword.length < 12 || PLACEHOLDER_PASSWORDS.has(adminPassword)) {
    const existingAdmin = await User.exists({ role: 'admin' });
    if (!existingAdmin) {
      console.warn(
        '⚠️ [BẢO MẬT] Chưa có tài khoản admin trong cơ sở dữ liệu. Hãy cấu hình ADMIN_USERNAME và ADMIN_PASSWORD (tối thiểu 12 ký tự) trong backend/.env để tạo tài khoản quản trị ban đầu.'
      );
    }
    return;
  }

  try {
    const adminExists = await User.findOne({ username: adminUsername });
    if (!adminExists) {
      const salt = await bcrypt.genSalt(12);
      const hashedPassword = await bcrypt.hash(adminPassword, salt);
      await User.create({
        username: adminUsername,
        password: hashedPassword,
        role: 'admin',
        allowedProjects: []
      });
      console.log(`✅ Đã khởi tạo tài khoản quản trị: '${adminUsername}'`);
    } else {
      console.log(`ℹ️ Tài khoản quản trị '${adminUsername}' đã có sẵn trong cơ sở dữ liệu.`);
    }
  } catch (err) {
    console.error('⚠️ Lỗi khi khởi tạo tài khoản admin:', formatSafeError(err));
  }
}

const connectDB = async () => {
  const uri = String(process.env.MONGO_URI || '').trim();
  if (!uri) {
    throw new Error('Thiếu cấu hình MONGO_URI trong backend/.env.');
  }
  registerConnectionListeners();

  const maxAttempts = Number(process.env.MONGO_CONNECT_MAX_ATTEMPTS) || 10;
  const baseDelayMs = Number(process.env.MONGO_CONNECT_RETRY_MS) || 1000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let connection;
    try {
      connection = await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000
      });
    } catch (error) {
      if (attempt === maxAttempts || !isTransientMongoStartupError(error)) throw error;
      const waitMs = Math.min(Math.round(baseDelayMs * Math.pow(1.5, attempt - 1)), 5000);
      console.warn(`MongoDB chưa sẵn sàng (${attempt}/${maxAttempts}). Thử lại sau ${waitMs}ms.`);
      await delay(waitMs);
      continue;
    }
    console.log(`MongoDB đã kết nối: ${connection.connection.host}`);
    await seedDefaultAdmin();
    return;
  }
};

module.exports = connectDB;
