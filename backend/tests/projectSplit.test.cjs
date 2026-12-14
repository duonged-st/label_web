'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || randomBytes(32).toString('hex');
process.env.MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || '127.0.0.1';
process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'local-test';
process.env.MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || randomBytes(16).toString('hex');

const Image = require('../models/Image');
const Project = require('../models/Project');
const User = require('../models/User');
const projectRepository = require('../services/project/projectRepository');
const projectService = require('../services/project/projectService');
const {
  assertSplitFeasible,
  parseUpdateSplitConfig
} = require('../services/project/projectValidation');

const OID_PROJ = '507f1f77bcf86cd799439012';
const OID_USER_1 = '507f1f77bcf86cd799439021';
const OID_IMG_1 = '507f1f77bcf86cd799439031';
const OID_IMG_2 = '507f1f77bcf86cd799439032';
const OID_IMG_3 = '507f1f77bcf86cd799439033';

// ── Bug 3 Regression Tests: projectValidation.js ─────────────────────────────

test('Bug 3: assertSplitFeasible rejects percentage splits that yield any empty part', () => {
  // 2 images with [10, 90] -> Part 1 rounds to round(0.2)=0 images -> empty part!
  assert.throws(
    () => assertSplitFeasible(2, { splitRatios: [10, 90], imagesPerPart: null }, { splitPercent: 100, splitRatios: [100] }),
    { status: 400 }
  );

  // 1 image with [50, 50] -> Part 1 rounds to round(0.5)=1, Part 2 gets 0 images -> empty part!
  assert.throws(
    () => assertSplitFeasible(1, { splitRatios: [50, 50], imagesPerPart: null }, { splitPercent: 100, splitRatios: [100] }),
    { status: 400 }
  );

  // 3 images with [10, 10, 10, 70] -> Part 1 & 2 collapse to 0 images!
  assert.throws(
    () => assertSplitFeasible(3, { splitRatios: [10, 10, 10, 70], imagesPerPart: null }, { splitPercent: 100, splitRatios: [100] }),
    { status: 400 }
  );

  // 0 images cannot satisfy either percentage or imageCount split
  assert.throws(
    () => assertSplitFeasible(0, { splitRatios: [100], imagesPerPart: null }, { splitPercent: 100, splitRatios: [100] }),
    { status: 400 }
  );
  assert.throws(
    () => assertSplitFeasible(0, { imagesPerPart: 10 }, { splitPercent: 100, splitRatios: [100] }),
    { status: 400 }
  );

  // Empty splitRatios with imagesPerPart=null is rejected
  assert.throws(
    () => assertSplitFeasible(5, { splitRatios: [], imagesPerPart: null }, { splitPercent: 100, splitRatios: [100] }),
    { status: 400 }
  );

  // Legacy splitPercent update without splitRatios checks actual parts too
  assert.throws(
    () => assertSplitFeasible(1, { splitPercent: 50, imagesPerPart: null }, { splitPercent: 100, splitRatios: [100] }),
    { status: 400 }
  );
});

test('Bug 3: assertSplitFeasible accepts valid percentage and imageCount configurations', () => {
  assert.doesNotThrow(() => {
    assertSplitFeasible(2, { splitRatios: [50, 50], imagesPerPart: null }, { splitPercent: 100, splitRatios: [100] });
    assertSplitFeasible(10, { splitRatios: [10, 90], imagesPerPart: null }, { splitPercent: 100, splitRatios: [100] });
    assertSplitFeasible(3, { imagesPerPart: 2 }, { splitPercent: 100, splitRatios: [100] });
  });

  const body = { splitRatios: [20, 80], imagesPerPart: null };
  assert.equal(parseUpdateSplitConfig(body), true);
  assert.deepEqual(body.splitRatios, [20, 80]);
});

// ── Bug 1 Regression Tests: projectService.js ────────────────────────────────

function makeExistingProject(overrides = {}) {
  return {
    _id: OID_PROJ,
    name: 'Test Project',
    labels: ['A'],
    splitPercent: 100,
    splitRatios: [100],
    imagesPerPart: null,
    partSequence: 1,
    ...overrides
  };
}

test('Bug 1: countProjectImages failure aborts updateProject before revoking permissions or updating project', async (t) => {
  const existing = makeExistingProject();
  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => {
    throw new Error('MongoDB connection lost');
  });
  const revokeMock = t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => {});
  const updateMock = t.mock.method(projectRepository, 'updateProjectById', async () => existing);

  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /MongoDB connection lost/
  );
  assert.equal(revokeMock.mock.callCount(), 0);
  assert.equal(updateMock.mock.callCount(), 0);
});

test('Bug 1: failure in updateProjectById rolls back attempted project snapshot and revoked non-admin user permissions', async (t) => {
  const existing = makeExistingProject();
  const userSnapshots = [{
    _id: OID_USER_1,
    allowedProjects: [OID_PROJ],
    projectPermissions: [{ projectId: OID_PROJ, partIds: ['1'] }]
  }];

  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => 2);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => [
    { _id: OID_IMG_1, partId: '1' },
    { _id: OID_IMG_2, partId: '1' }
  ]);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => userSnapshots);
  t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true, modifiedCount: 1 }));
  t.mock.method(projectRepository, 'updateProjectById', async () => {
    throw new Error('Write failed on Project');
  });
  const restoreProjectMock = t.mock.method(projectRepository, 'restoreProjectSnapshot', async () => ({ confirmed: true, matchedCount: 1 }));
  const restoreImagesMock = t.mock.method(projectRepository, 'restoreProjectImageParts', async () => ({ confirmed: true }));
  const restoreAccessMock = t.mock.method(projectRepository, 'restoreNonAdminProjectAccess', async () => ({ confirmed: true, matchedCount: 1 }));

  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /Write failed on Project/
  );

  assert.equal(restoreImagesMock.mock.callCount(), 0);
  assert.equal(restoreProjectMock.mock.callCount(), 1);
  assert.equal(restoreAccessMock.mock.callCount(), 1);
  const [projArg, snapsArg] = restoreAccessMock.mock.calls[0].arguments;
  assert.equal(String(projArg), OID_PROJ);
  assert.equal(snapsArg.length, 1);
  assert.equal(snapsArg[0].hadAllowedProject, true);
  assert.deepEqual(snapsArg[0].permissionEntry, { projectId: OID_PROJ, partIds: ['1'] });
});

test('Bug 1: failure in reassignProjectImageParts rolls back image parts, project config, and user permissions', async (t) => {
  const existing = makeExistingProject();
  const updatedProject = makeExistingProject({ splitPercent: 50, splitRatios: [50, 50], imagesPerPart: null });
  const origImageParts = [
    { _id: OID_IMG_1, partId: '1' },
    { _id: OID_IMG_2, partId: '1' }
  ];
  const userSnapshots = [{
    _id: OID_USER_1,
    allowedProjects: [OID_PROJ],
    projectPermissions: [{ projectId: OID_PROJ, partIds: ['1'] }]
  }];

  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => 2);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => origImageParts);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => userSnapshots);
  t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true, modifiedCount: 1 }));
  t.mock.method(projectRepository, 'updateProjectById', async () => updatedProject);

  t.mock.method(Image, 'bulkWrite', async () => {
    throw new Error('Image bulkWrite failed');
  });

  const restoreImagesMock = t.mock.method(projectRepository, 'restoreProjectImageParts', async () => ({ confirmed: true, matchedCount: 1 }));
  const restoreProjectMock = t.mock.method(projectRepository, 'restoreProjectSnapshot', async () => ({ confirmed: true, matchedCount: 1 }));
  const restoreAccessMock = t.mock.method(projectRepository, 'restoreNonAdminProjectAccess', async () => ({ confirmed: true, matchedCount: 1 }));

  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /Image bulkWrite failed/
  );

  assert.equal(restoreImagesMock.mock.callCount(), 1);
  assert.deepEqual(restoreImagesMock.mock.calls[0].arguments[0], [origImageParts[1]]);
  assert.equal(restoreProjectMock.mock.callCount(), 1);
  assert.equal(restoreProjectMock.mock.calls[0].arguments[1].setFields.splitRatios[0], 100);
  assert.equal(restoreAccessMock.mock.callCount(), 1);
});

test('Bug 1: fail-closed when project rollback fails — old user permissions are NOT restored', async (t) => {
  const existing = makeExistingProject();
  const updatedProject = makeExistingProject({ splitRatios: [50, 50] });

  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => 2);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => [
    { _id: OID_IMG_1, partId: '1' }, { _id: OID_IMG_2, partId: '1' }
  ]);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => [{
    _id: OID_USER_1,
    allowedProjects: [OID_PROJ],
    projectPermissions: [{ projectId: OID_PROJ, partIds: ['1'] }]
  }]);
  t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true, modifiedCount: 1 }));
  t.mock.method(projectRepository, 'updateProjectById', async () => updatedProject);
  t.mock.method(Image, 'bulkWrite', async () => {
    throw new Error('Reassign failed');
  });
  t.mock.method(projectRepository, 'restoreProjectImageParts', async () => ({ confirmed: true, matchedCount: 1 }));
  t.mock.method(projectRepository, 'restoreProjectSnapshot', async () => {
    throw new Error('Project rollback failed');
  });
  const restoreAccessMock = t.mock.method(projectRepository, 'restoreNonAdminProjectAccess', async () => ({ confirmed: true }));

  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /Reassign failed/
  );
  assert.equal(restoreAccessMock.mock.callCount(), 0);
});

test('Bug 1: legacy imagesPerPart=undefined vs null with identical splitRatios does NOT revoke permissions', async (t) => {
  const legacyProject = makeExistingProject({ imagesPerPart: undefined, splitRatios: [100], splitPercent: 100 });
  t.mock.method(projectRepository, 'findProjectById', async () => legacyProject);
  t.mock.method(projectRepository, 'countProjectImages', async () => 3);
  const revokeMock = t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => {});
  t.mock.method(projectRepository, 'updateProjectById', async () => ({ ...legacyProject, imagesPerPart: null }));

  const res = await projectService.updateProject(OID_PROJ, { splitRatios: [100], imagesPerPart: null });
  assert.equal(res.permissionsRevoked, false);
  assert.equal(revokeMock.mock.callCount(), 0);
});

test('Bug 1: concurrent updateProject and updateProjectAccess serialize cleanly via project write lock', async (t) => {
  const events = [];
  let currentProject = makeExistingProject();

  t.mock.method(projectRepository, 'findProjectById', async () => currentProject);
  t.mock.method(projectRepository, 'countProjectImages', async () => 3);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => [
    { _id: OID_IMG_1, partId: '1' },
    { _id: OID_IMG_2, partId: '1' },
    { _id: OID_IMG_3, partId: '1' }
  ]);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => []);
  t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => {
    events.push('split:revoke');
    await new Promise((r) => setTimeout(r, 25));
  });
  t.mock.method(projectRepository, 'updateProjectById', async (id, body) => {
    events.push('split:updateProject');
    currentProject = makeExistingProject({ ...body });
    return currentProject;
  });
  t.mock.method(Image, 'bulkWrite', async (ops) => {
    events.push('split:reassignImages');
    return { acknowledged: true, matchedCount: ops.length };
  });
  t.mock.method(Project, 'updateOne', async () => {
    delete currentProject.splitPending;
    return { acknowledged: true, matchedCount: 1 };
  });
  t.mock.method(Image, 'exists', async () => false);
  t.mock.method(projectRepository, 'findProjectImageParts', async () => {
    events.push('access:readParts');
    return [
      { _id: OID_IMG_1, partId: '1' },
      { _id: OID_IMG_2, partId: '2' },
      { _id: OID_IMG_3, partId: '3' }
    ];
  });
  t.mock.method(projectRepository, 'grantUserProjectAccessAtomic', async () => {
    events.push('access:grant');
    return { projectPermissions: [] };
  });
  t.mock.method(projectRepository, 'findRefreshedUser', async () => ({ _id: OID_USER_1 }));

  const splitPromise = projectService.updateProject(OID_PROJ, { imagesPerPart: 1 });
  const accessPromise = projectService.updateProjectAccess(OID_PROJ, { userId: OID_USER_1, partIds: ['1', '2'] });

  await Promise.all([splitPromise, accessPromise]);
  assert.deepEqual(events, [
    'split:revoke',
    'split:updateProject',
    'split:reassignImages',
    'access:readParts',
    'access:grant'
  ]);
});

// ── Remaining Fixes: Partial-Write Rollback, Fail-Closed & Split Sync ─────────

test('Fix 1a: updateProjectById disconnect after server write rolls back project snapshot; unconfirmed snapshot rollback fails closed', async (t) => {
  const existing = makeExistingProject();
  const userSnapshots = [{
    _id: OID_USER_1,
    allowedProjects: [OID_PROJ],
    projectPermissions: [{ projectId: OID_PROJ, partIds: ['1'] }]
  }];
  let persistedSplitRatios = [100];

  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => 2);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => [
    { _id: OID_IMG_1, partId: '1' },
    { _id: OID_IMG_2, partId: '1' }
  ]);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => userSnapshots);
  t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true, modifiedCount: 1 }));
  t.mock.method(projectRepository, 'updateProjectById', async (id, nextBody) => {
    // Simulate MongoDB applying the update on the server before socket disconnect.
    persistedSplitRatios = [...nextBody.splitRatios];
    throw new Error('MongoNetworkError: connection closed');
  });

  // Case A: rollback cannot confirm matchedCount (e.g. returns confirmed: false) -> fail-closed!
  const restoreProjUnconfirmed = t.mock.method(projectRepository, 'restoreProjectSnapshot', async () => ({
    confirmed: false,
    matchedCount: 0
  }));
  const restoreAccessUnconfirmed = t.mock.method(projectRepository, 'restoreNonAdminProjectAccess', async () => ({ confirmed: true }));

  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /MongoNetworkError/
  );
  assert.deepEqual(persistedSplitRatios, [50, 50]);
  assert.equal(restoreProjUnconfirmed.mock.callCount(), 1);
  assert.equal(restoreAccessUnconfirmed.mock.callCount(), 0);

  // Case B: rollback confirms snapshot restoration -> project config and permissions both restored
  restoreProjUnconfirmed.mock.restore();
  restoreAccessUnconfirmed.mock.restore();
  const restoreProjConfirmed = t.mock.method(projectRepository, 'restoreProjectSnapshot', async (id, patch) => {
    persistedSplitRatios = [...patch.setFields.splitRatios];
    return { confirmed: true, matchedCount: 1 };
  });
  const restoreAccessConfirmed = t.mock.method(projectRepository, 'restoreNonAdminProjectAccess', async () => ({
    confirmed: true,
    matchedCount: 1
  }));

  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /MongoNetworkError/
  );
  assert.equal(restoreProjConfirmed.mock.callCount(), 1);
  assert.deepEqual(persistedSplitRatios, [100]);
  assert.equal(restoreAccessConfirmed.mock.callCount(), 1);
});

test('Fix 1b: unconfirmed image part rollback after partial reassign fails closed without restoring user access', async (t) => {
  const existing = makeExistingProject();
  const updatedProject = makeExistingProject({ splitPercent: 50, splitRatios: [50, 50], imagesPerPart: null });
  const origImageParts = [
    { _id: OID_IMG_1, partId: '1' },
    { _id: OID_IMG_2, partId: '1' }
  ];

  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => 2);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => origImageParts);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => [{
    _id: OID_USER_1,
    allowedProjects: [OID_PROJ],
    projectPermissions: [{ projectId: OID_PROJ, partIds: ['1'] }]
  }]);
  t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true, modifiedCount: 1 }));
  t.mock.method(projectRepository, 'updateProjectById', async () => updatedProject);
  t.mock.method(Image, 'bulkWrite', async () => {
    throw new Error('Partial bulkWrite failure');
  });

  // The only changed image could not be restored.
  const restoreImgMock = t.mock.method(projectRepository, 'restoreProjectImageParts', async () => ({
    confirmed: false,
    matchedCount: 0,
    expectedCount: 1
  }));
  const restoreProjMock = t.mock.method(projectRepository, 'restoreProjectSnapshot', async () => ({
    confirmed: true,
    matchedCount: 1
  }));
  const restoreAccessMock = t.mock.method(projectRepository, 'restoreNonAdminProjectAccess', async () => ({
    confirmed: true,
    matchedCount: 1
  }));

  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /Partial bulkWrite failure/
  );
  assert.equal(restoreImgMock.mock.callCount(), 1);
  assert.equal(restoreProjMock.mock.calls[0].arguments[1].setFields.splitPending, true);
  assert.equal(restoreProjMock.mock.callCount(), 1);
  assert.equal(restoreAccessMock.mock.callCount(), 0);
});

test('Fix 1c: partial failure or unacknowledged revokeNonAdminProjectAccess rolls back revoked users without touching project or images', async (t) => {
  const existing = makeExistingProject();
  const userSnapshots = [{
    _id: OID_USER_1,
    allowedProjects: [OID_PROJ],
    projectPermissions: [{ projectId: OID_PROJ, partIds: ['1'] }]
  }];

  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => 2);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => [
    { _id: OID_IMG_1, partId: '1' }, { _id: OID_IMG_2, partId: '1' }
  ]);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => userSnapshots);
  const revokeMock = t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => {
    throw new Error('Revoke socket timeout');
  });
  const updateProjMock = t.mock.method(projectRepository, 'updateProjectById', async () => existing);
  const restoreProjMock = t.mock.method(projectRepository, 'restoreProjectSnapshot', async () => ({ confirmed: true }));
  const restoreImgMock = t.mock.method(projectRepository, 'restoreProjectImageParts', async () => ({ confirmed: true }));
  const restoreAccessMock = t.mock.method(projectRepository, 'restoreNonAdminProjectAccess', async () => ({
    confirmed: true,
    matchedCount: 1
  }));

  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /Revoke socket timeout/
  );
  assert.equal(updateProjMock.mock.callCount(), 0);
  assert.equal(restoreProjMock.mock.callCount(), 0);
  assert.equal(restoreImgMock.mock.callCount(), 0);
  assert.equal(restoreAccessMock.mock.callCount(), 1);

  // Also abort when revoke returns acknowledged: false
  revokeMock.mock.mockImplementation(async () => ({ acknowledged: false }));
  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitRatios: [50, 50], imagesPerPart: null }),
    /Không xác nhận được việc thu hồi quyền dự án/
  );
  assert.equal(updateProjMock.mock.callCount(), 0);
  assert.equal(restoreAccessMock.mock.callCount(), 2);
});

test('Fix 1d: repository rollback helpers confirm matched writes even with modifiedCount=0 and reject partial/unacknowledged writes', async (t) => {
  t.mock.method(Project, 'updateOne', async () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 0 }));
  assert.deepEqual(
    await projectRepository.restoreProjectSnapshot(OID_PROJ, { setFields: { splitPercent: 100 } }),
    { confirmed: true, matchedCount: 1 }
  );

  Project.updateOne.mock.mockImplementation(async () => ({ acknowledged: false, matchedCount: 0 }));
  assert.deepEqual(
    await projectRepository.restoreProjectSnapshot(OID_PROJ, { setFields: { splitPercent: 100 } }),
    { confirmed: false, matchedCount: 0 }
  );

  t.mock.method(Image, 'bulkWrite', async () => ({ acknowledged: true, matchedCount: 2, modifiedCount: 0 }));
  assert.deepEqual(
    await projectRepository.restoreProjectImageParts([
      { _id: OID_IMG_1, partId: '1' },
      { _id: OID_IMG_2, partId: '2' }
    ]),
    { confirmed: true, matchedCount: 2, expectedCount: 2 }
  );

  Image.bulkWrite.mock.mockImplementation(async () => ({
    acknowledged: true,
    matchedCount: 1,
    writeErrors: [{ index: 1, errmsg: 'write error' }]
  }));
  assert.deepEqual(
    await projectRepository.restoreProjectImageParts([
      { _id: OID_IMG_1, partId: '1' },
      { _id: OID_IMG_2, partId: '2' }
    ]),
    { confirmed: false, matchedCount: 1, expectedCount: 2 }
  );

  t.mock.method(User, 'bulkWrite', async () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }));
  assert.deepEqual(
    await projectRepository.restoreNonAdminProjectAccess(OID_PROJ, [{
      _id: OID_USER_1,
      hadAllowedProject: true,
      permissionEntry: { projectId: OID_PROJ, partIds: ['1'] }
    }]),
    { confirmed: true, matchedCount: 1, expectedCount: 1 }
  );

  User.bulkWrite.mock.mockImplementation(async () => ({ acknowledged: true, matchedCount: 0 }));
  assert.deepEqual(
    await projectRepository.restoreNonAdminProjectAccess(OID_PROJ, [{
      _id: OID_USER_1,
      hadAllowedProject: true,
      permissionEntry: null
    }]),
    { confirmed: false, matchedCount: 0, expectedCount: 1 }
  );
});

test('Fix 2a: legacy splitPercent API syncs splitRatios on persist and uses identical ratios for image assignment', async (t) => {
  const existing = makeExistingProject({ splitPercent: 50, splitRatios: [50, 50], imagesPerPart: null });
  const images10 = Array.from({ length: 10 }, (_, idx) => ({
    _id: `507f1f77bcf86cd7994391${String(idx).padStart(2, '0')}`,
    partId: '1',
    uploadDate: new Date(10000 - idx * 100)
  }));

  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => 10);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => images10);
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => []);
  const revokeMock = t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true }));

  let savedUpdateBody = null;
  t.mock.method(projectRepository, 'updateProjectById', async (id, nextBody) => {
    savedUpdateBody = { ...nextBody };
    return makeExistingProject({ ...existing, ...nextBody });
  });

  let assignedOps = [];
  t.mock.method(Image, 'bulkWrite', async (ops) => {
    assignedOps = ops;
    return { acknowledged: true, matchedCount: ops.length };
  });
  t.mock.method(Project, 'updateOne', async () => ({ acknowledged: true, matchedCount: 1 }));

  const res = await projectService.updateProject(OID_PROJ, { splitPercent: 20 });

  assert.equal(res.permissionsRevoked, true);
  assert.equal(revokeMock.mock.callCount(), 1);
  assert.equal(savedUpdateBody.splitPercent, 20);
  assert.deepEqual(savedUpdateBody.splitRatios, [20, 80]);
  assert.equal(savedUpdateBody.imagesPerPart, null);

  const changes = new Map(assignedOps.map(({ updateOne }) => [updateOne.filter._id, updateOne.update.$set.partId]));
  assert.equal(changes.size, 8);
  assert.deepEqual(images10.map(img => changes.get(img._id) ?? img.partId), ['1', '1', ...Array(8).fill('2')]);
});

test('Fix 2b: legacy splitPercent API rejects split yielding empty part before revoking permissions and splitRatios syncs splitPercent', async (t) => {
  const existing = makeExistingProject({ splitPercent: 100, splitRatios: [100], imagesPerPart: null });
  t.mock.method(projectRepository, 'findProjectById', async () => existing);
  t.mock.method(projectRepository, 'countProjectImages', async () => 2);
  const revokeMock = t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true }));

  // 2 images with splitPercent: 10 -> [10, 90] -> part 1 has 0 images -> rejected
  await assert.rejects(
    projectService.updateProject(OID_PROJ, { splitPercent: 10 }),
    { status: 400 }
  );
  assert.equal(revokeMock.mock.callCount(), 0);

  // Sending splitRatios without splitPercent syncs splitPercent to splitRatios[0]
  const body = { splitRatios: [30, 70], imagesPerPart: null };
  assert.equal(parseUpdateSplitConfig(body), true);
  assert.equal(body.splitPercent, 30);
});

test('Fix 2c: unchanged effective split via legacy splitPercent or identical imagesPerPart does NOT revoke permissions', async (t) => {
  // Existing project has out-of-sync splitPercent: 100 alongside splitRatios: [50, 50]
  const desyncedProject = makeExistingProject({ splitPercent: 100, splitRatios: [50, 50], imagesPerPart: null, partSequence: 2 });
  t.mock.method(projectRepository, 'findProjectById', async () => desyncedProject);
  t.mock.method(projectRepository, 'countProjectImages', async () => 4);
  const revokeMock = t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true }));

  let syncedPayload = null;
  const updateMock = t.mock.method(projectRepository, 'updateProjectById', async (id, body) => {
    syncedPayload = { ...body };
    return { ...desyncedProject, ...body };
  });

  const legacyRes = await projectService.updateProject(OID_PROJ, { splitPercent: 50 });
  assert.equal(legacyRes.permissionsRevoked, false);
  assert.equal(revokeMock.mock.callCount(), 0);
  assert.equal(updateMock.mock.callCount(), 1);
  assert.equal(syncedPayload.splitPercent, 50);
  assert.deepEqual(syncedPayload.splitRatios, [50, 50]);

  // Identical imagesPerPart mode with empty splitRatios also does not revoke permissions
  const countProject = makeExistingProject({ splitPercent: 100, splitRatios: [100], imagesPerPart: 50 });
  projectRepository.findProjectById.mock.mockImplementation(async () => countProject);

  const countRes = await projectService.updateProject(OID_PROJ, { imagesPerPart: 50, splitRatios: [] });
  assert.equal(countRes.permissionsRevoked, false);
  assert.equal(revokeMock.mock.callCount(), 0);
});

function mockFourImages(t, project, partIds) {
  const images = partIds.map((partId, index) => ({
    _id: String(index), partId, uploadDate: new Date(1000 + index)
  }));
  t.mock.method(projectRepository, 'findProjectById', async () => ({ ...project }));
  t.mock.method(projectRepository, 'countProjectImages', async () => images.length);
  t.mock.method(projectRepository, 'findProjectImagePartsLean', async () => images.map(img => ({ ...img })));
  t.mock.method(projectRepository, 'findNonAdminUsersWithProjectAccess', async () => []);
  const revoke = t.mock.method(projectRepository, 'revokeNonAdminProjectAccess', async () => ({ acknowledged: true }));
  t.mock.method(projectRepository, 'updateProjectById', async (_, patch) => {
    Object.assign(project, patch);
    return { ...project };
  });
  const write = t.mock.method(Image, 'bulkWrite', async ops => {
    for (const { updateOne } of ops) {
      images[updateOne.filter._id].partId = updateOne.update.$set.partId;
    }
    return { acknowledged: true, matchedCount: ops.length };
  });
  t.mock.method(Project, 'updateOne', async (filter, update) => {
    assert.equal(filter.splitPending, true);
    assert.equal(project.splitPending, true);
    assert.equal(update.$unset.splitPending, 1);
    delete project.splitPending;
    Object.assign(project, update.$set);
    return { acknowledged: true, matchedCount: 1 };
  });
  return { revoke, write, parts: () => images.map(img => img.partId).join('') };
}

test('Retry after lost acknowledgement and failed rollback completes the same split before granting access', async t => {
  const project = makeExistingProject();
  const { parts, write } = mockFourImages(t, project, '1111'.split(''));
  projectRepository.updateProjectById.mock.mockImplementationOnce(async (_, patch) => {
    Object.assign(project, patch);
    throw new Error('Lost acknowledgement');
  });
  t.mock.method(projectRepository, 'restoreProjectSnapshot', async () => ({ confirmed: false }));
  await assert.rejects(projectService.updateProject(OID_PROJ, { splitPercent: 50 }), /Lost acknowledgement/);
  assert.equal(project.splitPending, true);
  assert.equal(parts(), '1111');
  await assert.rejects(projectService.updateProjectAccess(OID_PROJ, {
    userId: OID_USER_1, partIds: ['1']
  }), { status: 409 });
  const result = await projectService.updateProject(OID_PROJ, { splitRatios: [50, 50] });
  assert.equal(result.permissionsRevoked, true);
  assert.equal(parts(), '2211');
  assert.equal(project.partSequence, 2);
  assert.equal(project.splitPending, undefined);
  assert.equal(write.mock.calls[0].arguments[0].length, 2);
  const repeat = await projectService.updateProject(OID_PROJ, { splitPercent: 50 });
  assert.equal(repeat.permissionsRevoked, false);
  assert.equal(write.mock.callCount(), 1);
});

test('Equivalent percentages and image-count splits preserve grants and skip image writes', async t => {
  const project = makeExistingProject({ splitPercent: 50, splitRatios: [50, 50], partSequence: 2 });
  const { revoke, write, parts } = mockFourImages(t, project, '2211'.split(''));
  const result = await projectService.updateProject(OID_PROJ, { splitPercent: 60 });
  assert.equal(result.permissionsRevoked, false);
  assert.deepEqual(project.splitRatios, [60, 40]);
  assert.equal(project.splitPercent, 60);
  const byCount = await projectService.updateProject(OID_PROJ, { imagesPerPart: 2 });
  assert.equal(byCount.permissionsRevoked, false);
  assert.equal(project.imagesPerPart, 2);
  assert.equal(parts(), '2211');
  assert.equal(revoke.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
});

test('Same split preserves incremental uploads, but different image membership on re-split revokes grants', async t => {
  const project = makeExistingProject({ splitPercent: 50, splitRatios: [50, 50], partSequence: 2 });
  const { revoke, parts } = mockFourImages(t, project, '1212'.split(''));
  await projectService.updateProject(OID_PROJ, { splitPercent: 50 });
  assert.equal(parts(), '1212');
  assert.equal(revoke.mock.callCount(), 0);
  await projectService.updateProject(OID_PROJ, { splitPercent: 60 });
  assert.equal(parts(), '2211');
  assert.equal(revoke.mock.callCount(), 1);
});

test('Re-saving a legacy split repairs a missing part without requiring a pending marker', async t => {
  const project = makeExistingProject({ splitPercent: 50, splitRatios: [50, 50], partSequence: 1 });
  const { parts } = mockFourImages(t, project, '1111'.split(''));
  await projectService.updateProject(OID_PROJ, { splitPercent: 50 });
  assert.equal(parts(), '2211');
});
