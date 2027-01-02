import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeProjectId,
  sortPartIds,
  isSinglePartProject,
  isValidEvenPartCount,
  buildParts,
  buildSavedParts,
  isSplitConfigChanged,
  doesSavedDifferFromPreview,
  getProjectPartIds,
  getUserValidPartsByProject,
  getEffectiveUserProjectIds
} from '../src/features/projects/utils/projectSplit.js';
import { requestJson } from '../src/utils/api.js';

test('projectSplit helpers normalize IDs, detect single-part projects, and resolve valid user parts', () => {
  const pidA = '507F1F77BCF86CD799439011';
  const pidB = '507f1f77bcf86cd799439022';
  const pidC = '507f1f77bcf86cd799439033';
  const pidD = '507f1f77bcf86cd799439044';

  assert.equal(normalizeProjectId({ _id: pidA }), pidA.toLowerCase());
  assert.equal(normalizeProjectId(pidA), pidA.toLowerCase());
  assert.deepEqual(sortPartIds(['10', '2', '2', '1']), ['1', '2', '10']);

  const singleProj = { _id: pidA, splitPercent: 100, splitRatios: [100], partSequence: 1 };
  const splitProj = { _id: pidB, splitRatios: [60, 40], partCounts: { 1: 6, 2: 4 } };
  const countProj = { _id: pidC, imagesPerPart: 50, partSequence: 3 };
  const evenProj = { _id: pidD, evenPartCount: 7, partSequence: 7 };
  const pendingProj = { _id: '507f1f77bcf86cd799439055', splitRatios: [100], splitPending: true };

  assert.equal(isSinglePartProject(singleProj), true);
  assert.equal(isSinglePartProject(splitProj), false);
  assert.equal(isSinglePartProject(countProj), false);
  assert.equal(isSinglePartProject(evenProj), false);
  assert.equal(isSinglePartProject({ _id: pidD, evenPartCount: 1, partSequence: 1 }), true);
  assert.equal(isSinglePartProject(pendingProj), false);

  assert.deepEqual(getProjectPartIds(singleProj), ['1']);
  assert.deepEqual(getProjectPartIds(splitProj), ['1', '2']);
  assert.deepEqual(getProjectPartIds(countProj), ['1', '2', '3']);
  assert.deepEqual(getProjectPartIds(evenProj), ['1', '2', '3', '4', '5', '6', '7']);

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

test('evenParts splits 1,000 images into 7 parts with max difference of 1 and tracks actual vs projected mismatch', () => {
  assert.equal(isValidEvenPartCount(7), true);
  assert.equal(isValidEvenPartCount('7'), true);
  for (const invalid of [0, -2, 1.5, 101, '', 'abc', null, undefined, true, []]) {
    assert.equal(isValidEvenPartCount(invalid), false);
  }

  const project1000 = {
    _id: '507f1f77bcf86cd799439099',
    imageCount: 1000,
    evenPartCount: 7,
    partCounts: { 1: 143, 2: 143, 3: 143, 4: 143, 5: 143, 6: 143, 7: 142 }
  };

  const evenPreview = buildParts(project1000, [100], 'evenParts', 100, 7);
  assert.deepEqual(evenPreview.map((p) => p.count), [143, 143, 143, 143, 143, 143, 142]);
  assert.equal(evenPreview[0].start, 1);
  assert.equal(evenPreview[6].end, 1000);

  const pctPreview = buildParts({ imageCount: 10 }, [30, 70], 'percentage');
  assert.deepEqual(pctPreview.map((p) => p.count), [3, 7]);

  const savedParts = buildSavedParts(project1000);
  assert.equal(doesSavedDifferFromPreview(savedParts, evenPreview), false);
  assert.equal(isSplitConfigChanged(project1000, 'evenParts', [100], 100, 7), false);
  assert.equal(isSplitConfigChanged(project1000, 'evenParts', [100], 100, 6), true);

  const skewedProject = {
    ...project1000,
    partCounts: { 1: 150, 2: 143, 3: 143, 4: 143, 5: 143, 6: 143, 7: 135 }
  };
  assert.equal(doesSavedDifferFromPreview(buildSavedParts(skewedProject), evenPreview), true);
});

test('requestJson handles success, HTTP error metadata, network errors, and AbortSignal', async () => {
  const prevFetch = globalThis.fetch;
  const prevStorage = globalThis.localStorage;
  const calls = [];
  globalThis.localStorage = { getItem: (k) => (k === 'token' ? 'tok-123' : null) };

  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const okData = await requestJson('/users');
    assert.deepEqual(okData, { ok: true });
    assert.equal(calls[0].url, '/api/users');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-123');

    globalThis.fetch = async () => new Response(JSON.stringify({ message: 'Sai quyền' }), { status: 403 });
    await assert.rejects(
      () => requestJson('/users'),
      (err) => err.status === 403 && err.serverMessage === 'Sai quyền' && err.message === 'Sai quyền'
    );

    globalThis.fetch = async () => new Response('{}', { status: 500 });
    await assert.rejects(
      () => requestJson('/users'),
      (err) => err.status === 500 && err.serverMessage === '' && err.message.includes('500')
    );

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
