const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = randomBytes(32).toString('hex');

const User = require('../models/User');
const Image = require('../models/Image');
const Project = require('../models/Project');
const Evaluation = require('../models/Evaluation');
const Segmentation = require('../models/Segmentation');
const FinalMask = require('../models/FinalMask');
const AnnotationJob = require('../models/AnnotationJob');
const { verifyToken } = require('../middleware/authmiddleware');
const {
  classificationCsv,
  userClassificationCsv
} = require('../utils/classificationCsv');

const ADMIN_ID = '507f1f77bcf86cd799439001';
const AN_ID = '507f1f77bcf86cd799439011';
const BINH_ID = '507f1f77bcf86cd799439012';
const DELETED_USER_ID = '507f1f77bcf86cd799439013';
const LABEL_USER_ID = '507f1f77bcf86cd799439014';

const PROJECT_1_ID = '507f1f77bcf86cd799439101';
const PROJECT_2_ID = '507f1f77bcf86cd799439102';
const ORPHAN_PROJECT_ID = '507f1f77bcf86cd799439199';

const IMG_1_ID = '507f1f77bcf86cd799439201';
const IMG_2_ID = '507f1f77bcf86cd799439202';
const IMG_3_ID = '507f1f77bcf86cd799439203';
const IMG_DEL_ID = '507f1f77bcf86cd799439204';
const IMG_P2_ID = '507f1f77bcf86cd799439205';
const IMG_ORPHAN_ID = '507f1f77bcf86cd799439299';
const IMG_DELETED_PROJ_ID = '507f1f77bcf86cd799439298';
const IMG_EMPTY_LATEST_ID = '507f1f77bcf86cd799439206';

const PROJECTS = [
  { _id: PROJECT_1_ID, name: 'Project Alpha', splitRatios: [], splitPercent: 100, imagesPerPart: null },
  { _id: PROJECT_2_ID, name: 'Project Beta', splitRatios: [], splitPercent: 100, imagesPerPart: null }
];

const USERS = [
  { _id: ADMIN_ID, username: 'admin', role: 'admin', allowedProjects: [], projectPermissions: [] },
  { _id: AN_ID, username: 'An', role: 'user', allowedProjects: [PROJECT_1_ID, PROJECT_2_ID], projectPermissions: [] },
  { _id: BINH_ID, username: 'Bình', role: 'user', allowedProjects: [PROJECT_1_ID], projectPermissions: [] },
  { _id: LABEL_USER_ID, username: 'label', role: 'user', allowedProjects: [PROJECT_1_ID], projectPermissions: [] }
];

const IMAGES = [
  { _id: IMG_1_ID, filename: 'scan.png', projectId: PROJECT_1_ID, partId: null, deletionPending: false },
  { _id: IMG_2_ID, filename: 'scan.png', projectId: PROJECT_1_ID, partId: null, deletionPending: false },
  { _id: IMG_3_ID, filename: 'unlabeled.png', projectId: PROJECT_1_ID, partId: null, deletionPending: false },
  { _id: IMG_DEL_ID, filename: 'deleting.png', projectId: PROJECT_1_ID, partId: null, deletionPending: true },
  { _id: IMG_EMPTY_LATEST_ID, filename: 'cleared.png', projectId: PROJECT_1_ID, partId: null, deletionPending: false },
  { _id: IMG_P2_ID, filename: 'beta.png', projectId: PROJECT_2_ID, partId: null, deletionPending: false },
  { _id: IMG_DELETED_PROJ_ID, filename: 'deleted_project.png', projectId: ORPHAN_PROJECT_ID, partId: null, deletionPending: false }
];

// Single tricky dataset shared across unit + all 4 HTTP endpoints.
const RAW_EVALUATIONS = [
  // IMG_1: An has stale old vote + latest multi-label vote; Bình + deleted user + username='label'
  { _id: 'e0', imageId: IMG_1_ID, userId: AN_ID, projectId: PROJECT_1_ID, finalLabels: ['OldLabel'], evaluatedAt: '2026-05-01T00:00:00Z' },
  { _id: 'e1', imageId: IMG_1_ID, userId: AN_ID, projectId: PROJECT_1_ID, finalLabels: ['U', ' Viêm ', 'U', '   '], evaluatedAt: '2026-05-02T00:00:00Z' },
  { _id: 'e2', imageId: IMG_1_ID, userId: BINH_ID, projectId: PROJECT_1_ID, finalLabels: ['U'], evaluatedAt: '2026-05-02T01:00:00Z' },
  { _id: 'e3', imageId: IMG_1_ID, userId: DELETED_USER_ID, projectId: PROJECT_1_ID, finalLabels: ['Viêm'], evaluatedAt: '2026-05-02T02:00:00Z' },
  // IMG_2: same filename as IMG_1, formula-like label
  { _id: 'e4', imageId: IMG_2_ID, userId: LABEL_USER_ID, projectId: PROJECT_1_ID, finalLabels: ['-negative'], evaluatedAt: '2026-05-03T00:00:00Z' },
  // IMG_DEL: deletionPending image (must be excluded everywhere)
  { _id: 'e5', imageId: IMG_DEL_ID, userId: AN_ID, projectId: PROJECT_1_ID, finalLabels: ['U'], evaluatedAt: '2026-05-04T00:00:00Z' },
  // IMG_EMPTY_LATEST: newer empty vote overrides older non-empty vote (must be excluded everywhere)
  { _id: 'e6', imageId: IMG_EMPTY_LATEST_ID, userId: AN_ID, projectId: PROJECT_1_ID, finalLabels: ['U'], evaluatedAt: '2026-05-01T00:00:00Z' },
  { _id: 'e7', imageId: IMG_EMPTY_LATEST_ID, userId: AN_ID, projectId: PROJECT_1_ID, finalLabels: ['   '], evaluatedAt: '2026-05-05T00:00:00Z' },
  // Orphaned image (not in IMAGES)
  { _id: 'e8', imageId: IMG_ORPHAN_ID, userId: AN_ID, projectId: PROJECT_1_ID, finalLabels: ['U'], evaluatedAt: '2026-05-06T00:00:00Z' },
  // Orphaned project (not in PROJECTS)
  { _id: 'e9', imageId: IMG_P2_ID, userId: AN_ID, projectId: ORPHAN_PROJECT_ID, finalLabels: ['U'], evaluatedAt: '2026-05-07T00:00:00Z' },
  // Cross-project mismatch (evaluation says PROJECT_1, image belongs to PROJECT_2)
  { _id: 'e10', imageId: IMG_P2_ID, userId: AN_ID, projectId: PROJECT_1_ID, finalLabels: ['U'], evaluatedAt: '2026-05-08T00:00:00Z' },
  // Orphaned project with BOTH leftover Image and Evaluation in DB (must be excluded everywhere)
  { _id: 'e12', imageId: IMG_DELETED_PROJ_ID, userId: AN_ID, projectId: ORPHAN_PROJECT_ID, finalLabels: ['U'], evaluatedAt: '2026-05-10T00:00:00Z' },
  // Valid record in PROJECT_2
  { _id: 'e11', imageId: IMG_P2_ID, userId: AN_ID, projectId: PROJECT_2_ID, finalLabels: ['=SUM(1,1)'], evaluatedAt: '2026-05-09T00:00:00Z' }
];

function makeQuery(resultFn) {
  let populateCalls = [];
  const query = {
    populate(spec) {
      populateCalls.push(spec);
      return query;
    },
    select() { return query; },
    sort() { return query; },
    lean: async () => resultFn(populateCalls),
    then(resolve, reject) {
      return Promise.resolve(resultFn(populateCalls)).then(resolve, reject);
    }
  };
  return query;
}

function resolveEvaluations(filter, populateCalls) {
  const byId = (list) => new Map(list.map((doc) => [String(doc._id), doc]));
  const imageMap = byId(IMAGES);
  const projectMap = byId(PROJECTS);

  return RAW_EVALUATIONS
    .filter((ev) => {
      if (filter.projectId && String(ev.projectId) !== String(filter.projectId)) return false;
      if (filter.projectId && filter.projectId.$in && !filter.projectId.$in.map(String).includes(String(ev.projectId))) return false;
      if (filter.userId && String(ev.userId) !== String(filter.userId)) return false;
      return true;
    })
    .map((ev) => {
      const cloned = { ...ev };
      for (const spec of populateCalls) {
        const path = typeof spec === 'string' ? spec : spec.path;
        const match = typeof spec === 'object' ? spec.match : null;
        if (path === 'imageId') {
          const img = imageMap.get(String(ev.imageId)) || null;
          if (!img) {
            cloned.imageId = null;
          } else if (match) {
            const deletionOk = !match.deletionPending || img.deletionPending !== true;
            const projectOk = !match.projectId || String(img.projectId) === String(match.projectId);
            cloned.imageId = deletionOk && projectOk ? { ...img } : null;
          } else {
            cloned.imageId = { ...img };
          }
        }
        if (path === 'projectId') {
          const proj = projectMap.get(String(ev.projectId)) || null;
          cloned.projectId = proj ? { _id: proj._id, name: proj.name } : null;
        }
      }
      return cloned;
    });
}

function parseCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

async function parseCsvRows(response) {
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV must keep raw UTF-8 BOM bytes');
  const csvText = bytes.subarray(3).toString('utf8');
  return csvText.split('\r\n').filter(Boolean).map(parseCsvLine);
}

let server;
let origin;
let adminToken;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', verifyToken, require('../controllers/export'), require('../controllers/statistics'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  adminToken = jwt.sign({ userId: ADMIN_ID, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '5m' });
});

after(() => server?.close());

function mockDatabase(t) {
  const userMap = new Map(USERS.map((u) => [String(u._id).toLowerCase(), u]));
  const projectMap = new Map(PROJECTS.map((p) => [String(p._id).toLowerCase(), p]));
  t.mock.method(User, 'findById', (id) => makeQuery(() => userMap.get(String(id).toLowerCase()) || null));
  t.mock.method(User, 'find', (filter = {}) => makeQuery(() => {
    if (filter._id?.$in) {
      const wanted = new Set(filter._id.$in.map((v) => String(v).toLowerCase()));
      return USERS.filter((u) => wanted.has(String(u._id).toLowerCase()));
    }
    return USERS;
  }));
  t.mock.method(Project, 'find', () => makeQuery(() => PROJECTS));
  t.mock.method(Segmentation, 'distinct', async () => []);
  t.mock.method(FinalMask, 'distinct', async () => []);
  t.mock.method(AnnotationJob, 'distinct', async () => []);
  t.mock.method(Project, 'findById', (id) => makeQuery(() => projectMap.get(String(id).toLowerCase()) || null));
  t.mock.method(Image, 'find', (filter = {}) => makeQuery(() => IMAGES.filter((img) => {
    if (filter.projectId?.$in && !filter.projectId.$in.map((v) => String(v).toLowerCase()).includes(String(img.projectId).toLowerCase())) return false;
    if (filter.deletionPending?.$ne === true && img.deletionPending === true) return false;
    return true;
  })));
  t.mock.method(Evaluation, 'find', (filter = {}) => makeQuery((populateCalls) => {
    const matched = filter.projectId?.$in
      ? RAW_EVALUATIONS.filter((ev) => filter.projectId.$in.map((v) => String(v).toLowerCase()).includes(String(ev.projectId).toLowerCase())).map((ev) => ({ ...ev }))
      : resolveEvaluations(
          {
            ...filter,
            ...(filter.projectId ? { projectId: String(filter.projectId).toLowerCase() } : {}),
            ...(filter.userId ? { userId: String(filter.userId).toLowerCase() } : {})
          },
          populateCalls
        );
    return matched;
  }));
}

async function get(path) {
  return fetch(origin + '/api' + path, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
}

test('classificationCsv stats and legacy formats share identical filtering and only differ in column layout', () => {
  const usernames = new Map([
    [AN_ID, 'An'],
    [BINH_ID, 'Bình'],
    [LABEL_USER_ID, 'label']
  ]);
  const project1Evals = RAW_EVALUATIONS
    .filter((ev) => String(ev.projectId) === PROJECT_1_ID)
    .map((ev) => ({
      ...ev,
      imageId: IMAGES.find((img) => img._id === ev.imageId && !img.deletionPending) || null
    }));

  const statsRes = classificationCsv(project1Evals, usernames, { format: 'stats', projectId: PROJECT_1_ID });
  const legacyRes = classificationCsv(project1Evals, usernames, { format: 'legacy', projectId: PROJECT_1_ID });

  assert.deepEqual(statsRes.header, [
    'image', 'label', 'image_id', 'image_annotator_count', 'label_annotator_count', 'label_vote_percent',
    'An', 'Bình', 'label (507f1f77bcf86cd799439014)', 'Người dùng đã xóa (507f1f77bcf86cd799439013)'
  ]);
  assert.deepEqual(legacyRes.header, [
    'image', 'label',
    'An', 'Bình', 'label (507f1f77bcf86cd799439014)', 'Người dùng đã xóa (507f1f77bcf86cd799439013)'
  ]);

  assert.equal(statsRes.rows.length, legacyRes.rows.length);
  statsRes.rows.forEach((statsRow, idx) => {
    const legacyRow = legacyRes.rows[idx];
    assert.deepEqual([legacyRow[0], legacyRow[1], ...legacyRow.slice(2)], [statsRow[0], statsRow[1], ...statsRow.slice(6)]);
  });

  // Both preserve UTF-8 BOM and Formula Injection protection.
  assert.equal(statsRes.csv.charCodeAt(0), 0xfeff);
  assert.equal(legacyRes.csv.charCodeAt(0), 0xfeff);
  assert.ok(statsRes.csv.includes('"\'-negative"'));
  assert.ok(legacyRes.csv.includes('"\'-negative"'));
  assert.ok(!legacyRes.csv.includes('OldLabel'));
  assert.ok(!legacyRes.csv.includes('deleting.png'));
  assert.ok(!legacyRes.csv.includes('cleared.png'));

  // Tie-break duplicate record by _id keeps latest record when timestamps match
  const tie = classificationCsv([
    { _id: 'a1', imageId: { _id: 'i1', filename: 'x.png' }, userId: 'u1', finalLabels: ['First'], evaluatedAt: '2026-01-01T00:00:00Z' },
    { _id: 'a2', imageId: { _id: 'i1', filename: 'x.png' }, userId: 'u1', finalLabels: ['Second'], evaluatedAt: '2026-01-01T00:00:00Z' }
  ], new Map([['u1', 'User1']]));
  assert.deepEqual(tie.rows, [['x.png', 'Second', 'i1', 1, 1, 100, 'x']]);
});

test('userClassificationCsv preserves 3-column personal format and applies identical filtering', () => {
  const userEvals = RAW_EVALUATIONS
    .filter((ev) => ev.userId === AN_ID)
    .map((ev) => ({
      ...ev,
      imageId: IMAGES.find((img) => img._id === ev.imageId && !img.deletionPending) || null,
      projectId: PROJECTS.find((p) => p._id === ev.projectId) || null
    }));

  const { header, rows, csv } = userClassificationCsv(userEvals, 'An', { requireValidProject: true });
  assert.deepEqual(header, ['image', 'label', 'An']);
  assert.deepEqual(rows, [
    ['beta.png', '=SUM(1,1)', 'x'],
    ['scan.png', 'U', 'x'],
    ['scan.png', 'Viêm', 'x']
  ]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes('"\'=SUM(1,1)"'));
});

test('Dashboard, user statistics, project CSV (stats & legacy), and user CSV stay completely consistent', async (t) => {
  mockDatabase(t);

  // 1. Export project CSV - default (stats)
  const statsCsvRes = await get(`/export/${PROJECT_1_ID}`);
  assert.equal(statsCsvRes.status, 200);
  assert.equal(statsCsvRes.headers.get('content-disposition'), `attachment; filename=dataset_${PROJECT_1_ID}.csv`);
  const statsTable = await parseCsvRows(statsCsvRes);
  assert.deepEqual(statsTable[0].slice(0, 6), [
    'image', 'label', 'image_id', 'image_annotator_count', 'label_annotator_count', 'label_vote_percent'
  ]);
  const statsCsvImageIds = new Set(statsTable.slice(1).map((row) => row[2]));
  assert.deepEqual([...statsCsvImageIds].sort(), [IMG_1_ID, IMG_2_ID].sort());

  // 2. Export project CSV - legacy 1.07 format
  const legacyCsvRes = await get(`/export/${PROJECT_1_ID}?format=legacy`);
  assert.equal(legacyCsvRes.status, 200);
  assert.equal(legacyCsvRes.headers.get('content-disposition'), `attachment; filename=dataset_${PROJECT_1_ID}_legacy.csv`);
  const legacyTable = await parseCsvRows(legacyCsvRes);
  assert.deepEqual(legacyTable[0], [
    'image', 'label', 'An', 'Bình',
    `label (${LABEL_USER_ID})`, `Người dùng đã xóa (${DELETED_USER_ID})`
  ]);
  assert.equal(legacyTable.length, statsTable.length);
  for (let i = 1; i < statsTable.length; i++) {
    assert.deepEqual(
      [legacyTable[i][0], legacyTable[i][1], ...legacyTable[i].slice(2)],
      [statsTable[i][0], statsTable[i][1], ...statsTable[i].slice(6)]
    );
  }
  assert.ok(legacyTable.some((row) => row[1] === "'-negative"));

  // 3. Invalid format query returns HTTP 400
  const badFormatRes = await get(`/export/${PROJECT_1_ID}?format=xml`);
  assert.equal(badFormatRes.status, 400);

  // 4. Dashboard statistics
  const dashRes = await get('/statistics/dashboard');
  assert.equal(dashRes.status, 200);
  const dash = await dashRes.json();

  // Valid labeled images across both projects: IMG_1, IMG_2, IMG_P2 (IMG_DEL, IMG_EMPTY_LATEST, IMG_ORPHAN excluded)
  assert.equal(dash.totalLabeledImages, 3);

  const p1Stats = dash.projectStatistics.find((p) => String(p._id) === PROJECT_1_ID);
  assert.equal(p1Stats.totalImages, 4); // IMG_1, IMG_2, IMG_3, IMG_EMPTY_LATEST (IMG_DEL excluded)
  assert.equal(p1Stats.labeledImages, statsCsvImageIds.size); // matches CSV exactly = 2
  assert.equal(p1Stats.unlabeledImages, 2);
  // Label counts on Project 1: U=2 (An, Bình), Viêm=2 (An, deleted), -negative=1 (label) -> total=5
  assert.deepEqual(p1Stats.labelDistribution, [
    { label: 'U', percentage: '40.0' },
    { label: 'Viêm', percentage: '40.0' },
    { label: '-negative', percentage: '20.0' }
  ]);

  const anDash = dash.userStatistics.find((u) => u.userId === AN_ID);
  assert.equal(anDash.totalLabeled, 2); // IMG_1 and IMG_P2
  assert.equal(anDash.totalAssigned, 5); // 4 in P1 + 1 in P2 (excluding deletionPending)
  assert.equal(anDash.productivityPercent, 40);

  // 5. User statistics & User CSV for An must match Dashboard exactly
  const userStatsRes = await get(`/statistics/user/${AN_ID}`);
  assert.equal(userStatsRes.status, 200);
  const userStats = await userStatsRes.json();
  assert.equal(userStats.evaluations.length, anDash.totalLabeled);
  assert.deepEqual(
    userStats.evaluations.map((e) => String(e.imageId)),
    [IMG_P2_ID, IMG_1_ID] // sorted descending by evaluatedAt
  );
  assert.deepEqual(userStats.evaluations[1].finalLabels, ['U', 'Viêm']);

  const userCsvRes = await get(`/export/user/${AN_ID}`);
  assert.equal(userCsvRes.status, 200);
  const userTable = await parseCsvRows(userCsvRes);
  assert.deepEqual(userTable, [
    ['image', 'label', 'An'],
    ['beta.png', "'=SUM(1,1)", 'x'],
    ['scan.png', 'U', 'x'],
    ['scan.png', 'Viêm', 'x']
  ]);
  // Distinct image names in user CSV match count of user statistics (here filenames are distinct)
  assert.equal(new Set(userTable.slice(1).map((r) => r[0])).size, userStats.evaluations.length);
});

test('Deleted project with leftover images and evaluations returns 404 on CSV export and is excluded everywhere', async (t) => {
  mockDatabase(t);

  const orphanStatsRes = await get(`/export/${ORPHAN_PROJECT_ID}`);
  assert.equal(orphanStatsRes.status, 404);
  const orphanLegacyRes = await get(`/export/${ORPHAN_PROJECT_ID}?format=legacy`);
  assert.equal(orphanLegacyRes.status, 404);
  const orphanUpperRes = await get(`/export/${ORPHAN_PROJECT_ID.toUpperCase()}`);
  assert.equal(orphanUpperRes.status, 404);

  const dash = await (await get('/statistics/dashboard')).json();
  assert.equal(dash.totalLabeledImages, 3);
  assert.ok(!dash.projectStatistics.some((p) => String(p._id).toLowerCase() === ORPHAN_PROJECT_ID));

  const userStats = await (await get(`/statistics/user/${AN_ID}`)).json();
  assert.ok(!userStats.evaluations.some((ev) => String(ev.filename) === 'deleted_project.png'));

  const userCsvRes = await get(`/export/user/${AN_ID}`);
  const userTable = await parseCsvRows(userCsvRes);
  assert.ok(!userTable.some((row) => row[0] === 'deleted_project.png'));
});

test('Uppercase and lowercase ObjectIds produce identical CSV and statistics responses', async (t) => {
  mockDatabase(t);

  // Unit check: mixed-case ObjectIds and username map keys
  const mixedUsernames = new Map([[AN_ID.toUpperCase(), 'An'], [BINH_ID.toUpperCase(), 'Bình']]);
  const sampleEval = [
    { _id: 'e1', imageId: { _id: IMG_1_ID.toUpperCase(), filename: 'scan.png', projectId: PROJECT_1_ID.toUpperCase() }, userId: AN_ID.toUpperCase(), projectId: PROJECT_1_ID.toUpperCase(), finalLabels: ['U'], evaluatedAt: '2026-05-02T00:00:00Z' },
    { _id: 'e2', imageId: { _id: IMG_1_ID.toLowerCase(), filename: 'scan.png', projectId: PROJECT_1_ID.toLowerCase() }, userId: AN_ID.toLowerCase(), projectId: PROJECT_1_ID.toLowerCase(), finalLabels: ['Viêm'], evaluatedAt: '2026-05-03T00:00:00Z' }
  ];
  const lowerUnit = classificationCsv(sampleEval, new Map([[AN_ID, 'An']]), {
    format: 'stats',
    projectId: PROJECT_1_ID.toLowerCase(),
    validProjectIds: new Set([PROJECT_1_ID.toLowerCase()]),
    requireValidProject: true
  });
  const upperUnit = classificationCsv(sampleEval, mixedUsernames, {
    format: 'stats',
    projectId: PROJECT_1_ID.toUpperCase(),
    validProjectIds: new Set([PROJECT_1_ID.toUpperCase()]),
    requireValidProject: true
  });
  assert.equal(upperUnit.csv, lowerUnit.csv);
  assert.deepEqual(upperUnit.rows, [['scan.png', 'Viêm', IMG_1_ID, 1, 1, 100, 'x']]);

  // HTTP check: project CSV (stats & legacy)
  for (const suffix of ['', '?format=legacy']) {
    const lowerRes = await get(`/export/${PROJECT_1_ID.toLowerCase()}${suffix}`);
    const upperRes = await get(`/export/${PROJECT_1_ID.toUpperCase()}${suffix}`);
    assert.equal(lowerRes.status, 200);
    assert.equal(upperRes.status, 200);
    assert.equal(upperRes.headers.get('content-disposition'), lowerRes.headers.get('content-disposition'));
    const lowerBytes = Buffer.from(await lowerRes.arrayBuffer());
    const upperBytes = Buffer.from(await upperRes.arrayBuffer());
    assert.deepEqual([...lowerBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.deepEqual(upperBytes, lowerBytes);
  }

  // HTTP check: user CSV & user statistics
  const lowerUserCsv = await get(`/export/user/${AN_ID.toLowerCase()}`);
  const upperUserCsv = await get(`/export/user/${AN_ID.toUpperCase()}`);
  assert.equal(lowerUserCsv.status, 200);
  assert.equal(upperUserCsv.status, 200);
  assert.deepEqual(
    Buffer.from(await upperUserCsv.arrayBuffer()),
    Buffer.from(await lowerUserCsv.arrayBuffer())
  );

  const lowerUserStats = await (await get(`/statistics/user/${AN_ID.toLowerCase()}`)).json();
  const upperUserStats = await (await get(`/statistics/user/${AN_ID.toUpperCase()}`)).json();
  assert.deepEqual(upperUserStats, lowerUserStats);

  // Invalid userId returns 400 on /statistics/user/:userId
  const badUserStats = await get('/statistics/user/not-an-objectid');
  assert.equal(badUserStats.status, 400);
});
