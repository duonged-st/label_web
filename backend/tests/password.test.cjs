const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Types } = require('mongoose');
process.env.JWT_SECRET = randomBytes(32).toString('hex');
const User = require('../models/User');
const { verifyToken } = require('../middleware/authmiddleware');

let server, origin;
const target = new Types.ObjectId().toString();
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', verifyToken, require('../controllers/user'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port + '/api/users/';
});
after(() => server.close());

async function session(t, role = 'admin', passwordVersion = 0) {
  const _id = new Types.ObjectId();
  const user = { _id, role, passwordVersion, password: await bcrypt.hash('manager-password', 4) };
  const other = { _id: new Types.ObjectId(target), role: 'user', password: await bcrypt.hash('member-password', 4) };
  t.mock.method(User, 'findById', id => ({ select: async () =>
    _id.equals(id) ? user : other._id.equals(id) ? other : null
  }));
  const update = t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  // Authorize from the database role, even if the session used to be an admin.
  const token = jwt.sign({ userId: _id, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '5m' });
  return { token, update };
}

async function change(token, expected, body = {}, id = target) {
  const result = await fetch(origin + id + '/password', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify({ currentPassword: 'manager-password', newPassword: 'replacement-1', ...body })
  });
  assert.equal(result.status, expected);
  const response = await result.text();
  assert.doesNotMatch(response, /manager-password|replacement-1|member-password/);
  return JSON.parse(response);
}

test('Password changes require a current admin session', async t => {
  await change(null, 401);
  for (const [role, version, status] of [['user', 0, 403], ['reviewer', 0, 403], ['admin', 1, 401]]) {
    await t.test(role, async sub => {
      const { token, update } = await session(sub, role, version);
      await change(token, status);
      assert.equal(update.mock.callCount(), 0);
    });
  }
});

test('Reject malformed or truncated passwords, including multibyte input', async t => {
  const { token, update } = await session(t);
  for (const newPassword of ['short', '        ', null, 'ế'.repeat(25)]) {
    await change(token, 400, { newPassword });
  }
  await change(token, 200, { newPassword: 'ế'.repeat(24) });
  assert.equal(update.mock.callCount(), 1);
  const [filter, patch] = update.mock.calls[0].arguments;
  assert.equal(String(filter._id), target);
  assert.ok(await bcrypt.compare('member-password', filter.password));
  assert.ok(await bcrypt.compare('ế'.repeat(24), patch.$set.password));
  assert.equal(patch.$inc.passwordVersion, 1);
});

test('Password reset rejects missing accounts, bad input and concurrent writes', async t => {
  const { token, update } = await session(t);
  await change(token, 400, {}, 'invalid');
  await change(token, 400, { currentPassword: null });
  await change(token, 404, {}, new Types.ObjectId().toString());
  update.mock.mockImplementationOnce(async () => ({ modifiedCount: 0 }));
  await change(token, 409);
  assert.equal(update.mock.callCount(), 1);
});

test('Repeated incorrect admin confirmations are throttled before any update', async t => {
  const { token, update } = await session(t);
  for (let i = 0; i < 5; i++) await change(token, 403, { currentPassword: 'incorrect' });
  await change(token, 429);
  assert.equal(update.mock.callCount(), 0);
});
