import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeProjectId,
  sortPartIds,
  isSinglePartProject,
  getProjectPartIds,
  getUserValidPartsByProject,
  getEffectiveUserProjectIds
} from '../src/features/projects/utils/projectSplit.js';
import { requestJson } from '../src/utils/api.js';

test('projectSplit helpers normalize IDs, detect single-part projects, and resolve valid user parts', () => {
  const pidA = '507F1F77BCF86CD799439011';
  const pidB = '507f1f77bcf86cd799439022';
  const pidC = '507f1f77bcf86cd799439033';

  assert.equal(normalizeProjectId({ _id: pidA }), pidA.toLowerCase());
  assert.equal(normalizeProjectId(pidA), pidA.toLowerCase());
  assert.deepEqual(sortPartIds(['10', '2', '2', '1']), ['1', '2', '10']);

  const singleProj = { _id: pidA, splitPercent: 100, splitRatios: [100], partSequence: 1 };
  const splitProj = { _id: pidB, splitRatios: [60, 40], partCounts: { 1: 6, 2: 4 } };
  const countProj = { _id: pidC, imagesPerPart: 50, partSequence: 3 };
  const pendingProj = { _id: '507f1f77bcf86cd799439044', splitRatios: [100], splitPending: true };

  assert.equal(isSinglePartProject(singleProj), true);
  assert.equal(isSinglePartProject(splitProj), false);
  assert.equal(isSinglePartProject(countProj), false);
  assert.equal(isSinglePartProject(pendingProj), false);

  assert.deepEqual(getProjectPartIds(singleProj), ['1']);
  assert.deepEqual(getProjectPartIds(splitProj), ['1', '2']);
  assert.deepEqual(getProjectPartIds(countProj), ['1', '2', '3']);

  const user = {
    allowedProjects: [pidA, pidB, pidC],
    projectPermissions: [
      { projectId: pidB, partIds: ['2', '99'] },
      { projectId: pidC, partIds: [] }
    ]
  };
  const validParts = getUserValidPartsByProject(user, [singleProj, splitProj, countProj]);
  assert.deepEqual(validParts, {
    [pidA.toLowerCase()]: ['1'],
    [pidB]: ['2']
  });
  assert.deepEqual(getEffectiveUserProjectIds(user, [singleProj, splitProj, countProj]), [
    pidA.toLowerCase(),
    pidB
  ]);
});

test('requestJson handles success, HTTP error metadata, network errors, and AbortSignal', async () => {
  const prevFetch = globalThis.fetch;
  const prevStorage = globalThis.localStorage;
  const calls = [];
  globalThis.localStorage = { getItem: (k) => (k === 'token' ? 'tok-123' : null) };

  try {
    // Success
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const okData = await requestJson('/users');
    assert.deepEqual(okData, { ok: true });
    assert.equal(calls[0].url, '/api/users');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-123');

    // HTTP error with server message
    globalThis.fetch = async () => new Response(JSON.stringify({ message: 'Sai quyền' }), { status: 403 });
    await assert.rejects(
      () => requestJson('/users'),
      (err) => err.status === 403 && err.serverMessage === 'Sai quyền' && err.message === 'Sai quyền'
    );

    // HTTP error without server message keeps serverMessage empty
    globalThis.fetch = async () => new Response('{}', { status: 500 });
    await assert.rejects(
      () => requestJson('/users'),
      (err) => err.status === 500 && err.serverMessage === '' && err.message.includes('500')
    );

    // AbortError does not call /api/activity/errors
    const activityCalls = [];
    const controller = new AbortController();
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('/api/activity')) {
        activityCalls.push(url);
        return new Response(null, { status: 204 });
      }
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    controller.abort();
    await assert.rejects(() => requestJson('/users', { signal: controller.signal }), (e) => e.name === 'AbortError');
    assert.equal(activityCalls.length, 0);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.localStorage = prevStorage;
  }
});
