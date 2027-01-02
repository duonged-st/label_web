const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || randomBytes(32).toString('hex');
process.env.MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || '127.0.0.1';
process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'test-key';
process.env.MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || randomBytes(16).toString('hex');

const Image = require('../models/Image');
const Project = require('../models/Project');
const Segmentation = require('../models/Segmentation');
const FinalMask = require('../models/FinalMask');
const Evaluation = require('../models/Evaluation');
const { parseImageListQuery, buildUserImageAccessClauses } = require('../services/image/imageFilters');
const imageRepository = require('../services/image/imageRepository');
const imageService = require('../services/image/imageService');
const projectService = require('../services/project/projectService');
const projectRepository = require('../services/project/projectRepository');

const PROJ_ID = '507f1f77bcf86cd799439011';
const IMG_1 = '507f1f77bcf86cd799439101';
const IMG_2 = '507f1f77bcf86cd799439102';
const IMG_3 = '507f1f77bcf86cd799439103';
const IMG_4 = '507f1f77bcf86cd799439104';

test('parseImageListQuery validates partId only when projectId is present', () => {
  assert.deepEqual(
    {
      p: parseImageListQuery({ projectId: PROJ_ID, partId: '2' }, true).normalizedPartId,
      inv: parseImageListQuery({ projectId: PROJ_ID, partId: '2' }, true).invalidPartId
    },
    { p: '2', inv: false }
  );

  // Ignored when no projectId is selected
  const noProj = parseImageListQuery({ partId: 'abc' }, true);
  assert.equal(noProj.normalizedPartId, '');
  assert.equal(noProj.invalidPartId, false);

  // Invalid values rejected when projectId is present
  for (const bad of ['0', '-1', 'abc', '1.5']) {
    const parsed = parseImageListQuery({ projectId: PROJ_ID, partId: bad }, true);
    assert.equal(parsed.invalidPartId, true, `Expected invalidPartId=true for ${bad}`);
  }

  // 'all' clears part filter cleanly
  const allPart = parseImageListQuery({ projectId: PROJ_ID, partId: 'all' }, true);
  assert.equal(allPart.normalizedPartId, '');
  assert.equal(allPart.invalidPartId, false);
});

test('buildUserImageAccessClauses enforces fail-closed requestedPartId', () => {
  const user = {
    role: 'user',
    allowedProjects: [PROJ_ID],
    projectPermissions: [{ projectId: PROJ_ID, partIds: ['1', '2'] }]
  };
  const projectsById = new Map([[PROJ_ID, { _id: PROJ_ID, splitRatios: [50, 50], splitPercent: 50 }]]);

  const allowed = buildUserImageAccessClauses(user, PROJ_ID, projectsById, {
    includeNullPart: true,
    requestedPartId: '2'
  });
  assert.equal(allowed.length, 1);
  assert.deepEqual(allowed[0].partId, { $in: ['2', null] });

  const denied = buildUserImageAccessClauses(user, PROJ_ID, projectsById, {
    includeNullPart: true,
    requestedPartId: '3'
  });
  assert.deepEqual(denied, []);
});

test('listImages filters Admin by partId directly on non-legacy projects and in-memory on legacy projects', async (t) => {
  const admin = { userId: '507f1f77bcf86cd799439099', role: 'admin' };
  const capturedQueries = [];
  const sampleDocs = [
    { _id: IMG_1, filename: 'a.png', projectId: PROJ_ID, partId: '1', uploadDate: new Date('2026-01-01') },
    { _id: IMG_2, filename: 'b.png', projectId: PROJ_ID, partId: '2', uploadDate: new Date('2026-01-02') }
  ];

  t.mock.method(imageRepository, 'findProjectsByIds', async () => [
    { _id: PROJ_ID, name: 'Split Study', labels: ['A'], segmentationClasses: [] }
  ]);
  t.mock.method(imageRepository, 'findEvaluationsForImages', async () => []);
  t.mock.method(imageRepository, 'findApprovedFinalMasks', async () => []);
  t.mock.method(Segmentation, 'aggregate', async () => []);
  t.mock.method(FinalMask, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  t.mock.method(Evaluation, 'aggregate', async () => []);

  // Case 1: Non-legacy project sets query.partId directly for index scan
  const legacyMock = t.mock.method(imageRepository, 'findLegacyProjectIds', async () => []);
  t.mock.method(imageRepository, 'queryPagedImages', async (q) => {
    capturedQueries.push(q);
    return [1, [sampleDocs[1]]];
  });

  const direct = await imageService.listImages(admin, { projectId: PROJ_ID, partId: '2' });
  assert.equal(capturedQueries[0].partId, '2');
  assert.equal(direct.totalImages, 1);
  assert.equal(direct.images[0].filename, 'b.png');

  // Invalid partId returns 400
  await assert.rejects(() => imageService.listImages(admin, { projectId: PROJ_ID, partId: '0' }), { status: 400 });

  // Case 2: Legacy project (partId: null) resolves parts read-only in memory without DB writes
  legacyMock.mock.mockImplementation(async () => [PROJ_ID]);
  const legacyDocs = [
    { _id: IMG_1, filename: 'l1.png', projectId: PROJ_ID, partId: null, uploadDate: new Date('2026-01-01') },
    { _id: IMG_2, filename: 'l2.png', projectId: PROJ_ID, partId: null, uploadDate: new Date('2026-01-02') },
    { _id: IMG_3, filename: 'l3.png', projectId: PROJ_ID, partId: null, uploadDate: new Date('2026-01-03') },
    { _id: IMG_4, filename: 'l4.png', projectId: PROJ_ID, partId: null, uploadDate: new Date('2026-01-04') }
  ];
  const splitProject = { _id: PROJ_ID, splitRatios: [50, 50], splitPercent: 50, imagesPerPart: null, partSequence: 0 };
  t.mock.method(imageRepository, 'findProjectById', async () => splitProject);
  t.mock.method(imageRepository, 'queryAllImages', async () => legacyDocs);
  t.mock.method(Image, 'find', () => ({ select: () => ({ lean: async () => legacyDocs }) }));
  const updateSpy = t.mock.method(Image, 'updateOne', async () => ({ acknowledged: true }));

  const legacyRes = await imageService.listImages(admin, { projectId: PROJ_ID, partId: '2' });
  assert.equal(legacyRes.totalImages, 2);
  // getImagePartMap orders newest-first (uploadDate DESC), so l4/l3 are Part 1 and l2/l1 are Part 2.
  assert.deepEqual(legacyRes.images.map((i) => i.filename).sort(), ['l1.png', 'l2.png']);
  assert.equal(updateSpy.mock.callCount(), 0);
});

test('listImages rejects unauthorized partId for non-admin with 403 and listProjects returns sorted accessiblePartIds', async (t) => {
  const splitProject = {
    _id: PROJ_ID,
    name: 'Split Study',
    labels: ['A'],
    taskTypes: ['classification'],
    splitRatios: [50, 50],
    splitPercent: 50,
    imagesPerPart: null,
    partSequence: 2,
    toObject() { return { ...this }; }
  };
  const user = {
    userId: '507f1f77bcf86cd799439088',
    role: 'user',
    allowedProjects: [PROJ_ID],
    projectPermissions: [{ projectId: PROJ_ID, partIds: ['3', '1'] }]
  };

  t.mock.method(imageRepository, 'findProjectsByIds', async () => [splitProject]);
  t.mock.method(imageRepository, 'findLegacyProjectIds', async () => []);
  t.mock.method(imageRepository, 'findEvaluationsForImages', async () => []);
  t.mock.method(imageRepository, 'findApprovedFinalMasks', async () => []);
  t.mock.method(Segmentation, 'aggregate', async () => []);
  t.mock.method(imageRepository, 'queryPagedImages', async (q) => {
    assert.deepEqual(q.$or[0].partId, { $in: ['1', null] });
    return [1, [{ _id: IMG_1, filename: 'p1.png', projectId: PROJ_ID, partId: '1', uploadDate: new Date('2026-01-01') }]];
  });

  // Unauthorized part 2 -> 403
  await assert.rejects(() => imageService.listImages(user, { projectId: PROJ_ID, partId: '2' }), { status: 403 });

  // Authorized part 1 -> 200
  const ok = await imageService.listImages(user, { projectId: PROJ_ID, partId: '1' });
  assert.equal(ok.totalImages, 1);

  // listProjects exposes sorted accessiblePartIds for non-admin
  t.mock.method(projectRepository, 'listProjectsByQuery', async () => [splitProject]);
  t.mock.method(Project, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  const projects = await projectService.listProjects(user);
  assert.equal(projects.length, 1);
  assert.deepEqual(projects[0].accessiblePartIds, ['1', '3']);
});
