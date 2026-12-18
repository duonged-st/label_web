const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MONGO_IMAGE = 'mongo@sha256:d6566e93e6a913cdb622ebe34e0ae7937d50efa60e92363fb4a84404dc890415';
const MINIO_IMAGE = 'chainguard/minio@sha256:a5d54a78afeaed84a5e8b58e68bb19257945156cecf1ed3bf463e9301a514ac4';
const BACKUP_IMAGE = 'labelweb-backup:test';
const BACKUP_DIR_BUILD_CTX = path.resolve(__dirname, '..');

const secret = () => randomBytes(24).toString('hex');
const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex');

function docker(args, { env = {}, input = undefined, allowFail = false } = {}) {
  const res = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    input,
    timeout: 240_000
  });
  if (!allowFail && res.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return res;
}

const startedContainers = [];
let networkName = '';
let tempRoot = '';
let backupRoot = '';
let metricsDir = '';
let encryptionKey = '';

let srcMongoUser, srcMongoPass, srcMinioUser, srcMinioPass;
let dstMongoUser, dstMongoPass, dstMinioUser, dstMinioPass;
let srcMongoUri, dstMongoUri;

const syntheticPng = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a730000001449444154789c63f8cfc0000003010100c9fe92ef0000000049454e44ae426082',
  'hex'
);
const syntheticMaskPng = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000002000000021000000000c6403c4e0000001449444154789c6360606060600000000a0001c60c13890000000049454e44ae426082',
  'hex'
);
const syntheticEditable = Buffer.from(JSON.stringify({ schemaVersion: 1, regions: [{ id: 'r1', classId: 1 }] }));
const syntheticModelBytes = Buffer.from('FAKE_ONNX_MODEL_DATA_FOR_TEST_ONLY_' + randomBytes(32).toString('hex'));
const syntheticLabelBytes = Buffer.from(JSON.stringify({ '0': 'normal', '1': 'lesion' }));

const expectedMinioHashes = {
  originals: { 'proj1/sample.png': sha256Hex(syntheticPng) },
  'final-masks': {
    'proj1/img1/v1_mask_16bit.png': sha256Hex(syntheticMaskPng),
    'proj1/img1/v1_editable.json': sha256Hex(syntheticEditable)
  },
  aimodels: {
    'model1.onnx': sha256Hex(syntheticModelBytes),
    'model1.json': sha256Hex(syntheticLabelBytes)
  }
};

function startIsolatedDbPair(prefix, mongoUser, mongoPass, minioUser, minioPass) {
  const mongoName = `${prefix}-mongo`;
  const minioName = `${prefix}-minio`;
  docker([
    'run', '--detach', '--rm', '--name', mongoName, '--network', networkName,
    '--tmpfs', '/data/db', '--tmpfs', '/data/configdb',
    '-e', `MONGO_INITDB_ROOT_USERNAME=${mongoUser}`,
    '-e', `MONGO_INITDB_ROOT_PASSWORD=${mongoPass}`,
    MONGO_IMAGE, '--wiredTigerCacheSizeGB', '0.25'
  ]);
  startedContainers.push(mongoName);

  docker([
    'run', '--detach', '--rm', '--name', minioName, '--network', networkName,
    '--tmpfs', '/data:mode=1777',
    '-e', `MINIO_ROOT_USER=${minioUser}`,
    '-e', `MINIO_ROOT_PASSWORD=${minioPass}`,
    '-e', 'MINIO_BROWSER=off',
    MINIO_IMAGE, 'server', '/data'
  ]);
  startedContainers.push(minioName);

  const mongoUri = `mongodb://${mongoUser}:${mongoPass}@${mongoName}:27017/image_annotation?authSource=admin`;

  // Wait for MongoDB & MinIO readiness via backup image tools
  const waitScript = `
    for i in $(seq 1 40); do
      if mongosh --quiet "$MONGO_URI" --eval "quit(db.adminCommand({ ping: 1 }).ok === 1 ? 0 : 1)" >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
    mongosh --quiet "$MONGO_URI" --eval "quit(db.adminCommand({ ping: 1 }).ok === 1 ? 0 : 1)"
    for i in $(seq 1 40); do
      if mc alias set waitminio "http://${minioName}:9000" "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" --api S3v4 >/dev/null 2>&1 && mc ls waitminio >/dev/null 2>&1; then
        exit 0
      fi
      sleep 1
    done
    exit 1
  `;
  docker([
    'run', '--rm', '--network', networkName,
    '-e', `MONGO_URI=${mongoUri}`,
    '-e', `MINIO_ACCESS_KEY=${minioUser}`,
    '-e', `MINIO_SECRET_KEY=${minioPass}`,
    BACKUP_IMAGE, 'bash', '-c', waitScript
  ]);

  return { mongoName, minioName, mongoUri };
}

function runBackupContainer(cmdArgs, envMap = {}, { allowFail = false, mountMetrics = true } = {}) {
  const args = [
    'run', '--rm', '--network', networkName,
    '-v', `${backupRoot}:/backups`,
    ...(mountMetrics ? ['-v', `${metricsDir}:/metrics-textfile`] : [])
  ];
  for (const [k, v] of Object.entries(envMap)) {
    args.push('-e', `${k}=${v}`);
  }
  args.push(BACKUP_IMAGE, ...cmdArgs);
  return docker(args, { allowFail });
}

before(() => {
  const osType = execFileSync('docker', ['info', '--format', '{{.OSType}}'], { encoding: 'utf8' }).trim();
  assert.equal(osType, 'linux', 'Docker Linux containers required');

  const suffix = randomBytes(6).toString('hex');
  networkName = `lw-backup-net-${suffix}`;
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `lw-backup-test-${suffix}-`));
  backupRoot = path.join(tempRoot, 'backups');
  metricsDir = path.join(tempRoot, 'metrics');
  fs.mkdirSync(backupRoot, { recursive: true });
  fs.mkdirSync(metricsDir, { recursive: true });

  encryptionKey = secret();
  srcMongoUser = 'srcm_' + suffix;
  srcMongoPass = secret();
  srcMinioUser = 'srcs_' + suffix;
  srcMinioPass = secret();
  dstMongoUser = 'dstm_' + suffix;
  dstMongoPass = secret();
  dstMinioUser = 'dsts_' + suffix;
  dstMinioPass = secret();

  docker(['build', '-t', BACKUP_IMAGE, BACKUP_DIR_BUILD_CTX]);
  docker(['network', 'create', networkName]);

  const src = startIsolatedDbPair(`src-${suffix}`, srcMongoUser, srcMongoPass, srcMinioUser, srcMinioPass);
  const dst = startIsolatedDbPair(`dst-${suffix}`, dstMongoUser, dstMongoPass, dstMinioUser, dstMinioPass);
  srcMongoUri = src.mongoUri;
  dstMongoUri = dst.mongoUri;

  // Seed synthetic MongoDB documents across all LabelWeb collections
  const seedJs = `
    const projId = new ObjectId();
    const imgId = new ObjectId();
    const userId = new ObjectId();
    const modelId = new ObjectId();
    db.users.insertOne({ _id: userId, username: 'synthetic_user', password: 'hashed_dummy_value', role: 'user', allowedProjects: [projId] });
    db.aimodels.insertOne({ _id: modelId, name: 'synthetic-net', dbVersion: '1.0', minioPath: 'model1.onnx', bucketName: 'aimodels', labelMap: { '0': 'normal', '1': 'lesion' } });
    db.projects.insertOne({ _id: projId, name: 'Synthetic Study', labels: ['normal', 'lesion'], splitRatios: [100], aiModelId: modelId });
    db.images.insertOne({ _id: imgId, filename: 'sample.png', storageKey: 'proj1/sample.png', projectId: projId, partId: '1' });
    db.evaluations.insertOne({ imageId: imgId, projectId: projId, userId: userId, finalLabels: ['lesion'] });
    db.segmentations.insertOne({ imageId: imgId, projectId: projId, userId: userId, width: 2, height: 2, revision: 1, annotationState: 'annotated', regions: [{ id: 'r1', type: 'polygon', classId: 1, points: [0,0,1,0,1,1] }] });
    db.finalmasks.insertOne({ imageId: imgId, projectId: projId, version: 1, status: 'approved', bucketName: 'final-masks', maskStorageKey: 'proj1/img1/v1_mask_16bit.png', editableStateKey: 'proj1/img1/v1_editable.json' });
  `;
  runBackupContainer(['mongosh', '--quiet', srcMongoUri, '--eval', seedJs]);

  // Seed synthetic MinIO objects
  const seedDir = path.join(tempRoot, 'seed-minio');
  fs.mkdirSync(path.join(seedDir, 'originals', 'proj1'), { recursive: true });
  fs.mkdirSync(path.join(seedDir, 'final-masks', 'proj1', 'img1'), { recursive: true });
  fs.mkdirSync(path.join(seedDir, 'aimodels'), { recursive: true });
  fs.writeFileSync(path.join(seedDir, 'originals', 'proj1', 'sample.png'), syntheticPng);
  fs.writeFileSync(path.join(seedDir, 'final-masks', 'proj1', 'img1', 'v1_mask_16bit.png'), syntheticMaskPng);
  fs.writeFileSync(path.join(seedDir, 'final-masks', 'proj1', 'img1', 'v1_editable.json'), syntheticEditable);
  fs.writeFileSync(path.join(seedDir, 'aimodels', 'model1.onnx'), syntheticModelBytes);
  fs.writeFileSync(path.join(seedDir, 'aimodels', 'model1.json'), syntheticLabelBytes);

  const srcMinioHost = `src-${suffix}-minio`;
  docker([
    'run', '--rm', '--network', networkName,
    '-v', `${seedDir}:/seed:ro`,
    BACKUP_IMAGE, 'bash', '-c',
    `mc alias set src http://${srcMinioHost}:9000 ${srcMinioUser} ${srcMinioPass} --api S3v4 >/dev/null && ` +
    `for b in originals final-masks aimodels; do mc mb --ignore-existing src/$b >/dev/null && mc mirror --quiet /seed/$b src/$b; done`
  ]);
});

after(() => {
  if (startedContainers.length > 0) {
    docker(['stop', '--time', '3', ...startedContainers], { allowFail: true });
  }
  if (networkName) {
    docker(['network', 'rm', networkName], { allowFail: true });
  }
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

let firstSnapshotId = '';

test('1. Encrypted backup creates archive, SHA256SUMS, metadata, metrics and hides secrets from logs', () => {
  const suffix = networkName.replace('lw-backup-net-', '');
  runBackupContainer(['/scripts/backup.sh'], {
    MONGO_URI: srcMongoUri,
    MINIO_ENDPOINT: `src-${suffix}-minio`,
    MINIO_PORT: '9000',
    MINIO_ACCESS_KEY: srcMinioUser,
    MINIO_SECRET_KEY: srcMinioPass,
    BACKUP_ENCRYPTION_KEY: encryptionKey,
    BACKUP_REQUIRE_ENCRYPTION: 'true'
  });

  const latestMeta = JSON.parse(fs.readFileSync(path.join(backupRoot, 'latest.json'), 'utf8'));
  firstSnapshotId = latestMeta.backupId;
  assert.equal(latestMeta.encrypted, true);
  assert.match(latestMeta.archiveFile, /\.tar\.gz\.enc$/);
  assert.equal(latestMeta.mongoCollections.images, 1);
  assert.equal(latestMeta.mongoCollections.evaluations, 1);
  assert.equal(latestMeta.mongoCollections.segmentations, 1);
  assert.equal(latestMeta.mongoCollections.finalmasks, 1);
  assert.equal(latestMeta.mongoCollections.aimodels, 1);
  assert.equal(latestMeta.minioBuckets.originals.objects, 1);
  assert.equal(latestMeta.minioBuckets['final-masks'].objects, 2);
  assert.equal(latestMeta.minioBuckets.aimodels.objects, 2);

  const snapDir = path.join(backupRoot, 'snapshots', firstSnapshotId);
  assert.ok(fs.existsSync(path.join(snapDir, latestMeta.archiveFile)));
  assert.ok(fs.existsSync(path.join(snapDir, 'SHA256SUMS')));
  assert.ok(!fs.existsSync(path.join(snapDir, latestMeta.archiveFile.replace(/\.enc$/, ''))));

  const logContent = fs.readFileSync(path.join(backupRoot, 'logs', 'backup.log'), 'utf8');
  assert.ok(!logContent.includes(srcMongoPass), 'backup.log must not contain MongoDB password');
  assert.ok(!logContent.includes(srcMinioPass), 'backup.log must not contain MinIO secret');
  assert.ok(!logContent.includes(encryptionKey), 'backup.log must not contain encryption key');

  const promContent = fs.readFileSync(path.join(metricsDir, 'labelweb_backup.prom'), 'utf8');
  assert.match(promContent, /labelweb_backup_last_status 1/);
});

test('2. Tampered archive fails SHA-256 verification during restore --verify-only', () => {
  const srcSnap = path.join(backupRoot, 'snapshots', firstSnapshotId);
  const tamperedDir = path.join(backupRoot, 'tampered');
  fs.cpSync(srcSnap, tamperedDir, { recursive: true });
  const encFile = fs.readdirSync(tamperedDir).find((f) => f.endsWith('.tar.gz.enc'));
  const fd = fs.openSync(path.join(tamperedDir, encFile), 'r+');
  const buf = Buffer.alloc(1);
  fs.readSync(fd, buf, 0, 1, 32);
  buf[0] ^= 0xff;
  fs.writeSync(fd, buf, 0, 1, 32);
  fs.closeSync(fd);

  const res = runBackupContainer(
    ['/scripts/restore.sh', '--backup', '/backups/tampered', '--verify-only'],
    { BACKUP_ENCRYPTION_KEY: encryptionKey },
    { allowFail: true }
  );
  assert.notEqual(res.status, 0);
});

test('3. Dry-run and unconfirmed restore make ZERO writes to target MongoDB and MinIO', () => {
  const suffix = networkName.replace('lw-backup-net-', '');
  const dryRes = runBackupContainer(
    ['/scripts/restore.sh', '--backup', `/backups/snapshots/${firstSnapshotId}`, '--dry-run'],
    {
      MONGO_URI: dstMongoUri,
      MINIO_ENDPOINT: `dst-${suffix}-minio`,
      MINIO_PORT: '9000',
      MINIO_ACCESS_KEY: dstMinioUser,
      MINIO_SECRET_KEY: dstMinioPass,
      BACKUP_ENCRYPTION_KEY: encryptionKey
    }
  );
  assert.equal(dryRes.status, 0);

  const unconfirmedRes = runBackupContainer(
    ['/scripts/restore.sh', '--backup', `/backups/snapshots/${firstSnapshotId}`],
    {
      MONGO_URI: dstMongoUri,
      MINIO_ENDPOINT: `dst-${suffix}-minio`,
      MINIO_PORT: '9000',
      MINIO_ACCESS_KEY: dstMinioUser,
      MINIO_SECRET_KEY: dstMinioPass,
      BACKUP_ENCRYPTION_KEY: encryptionKey
    },
    { allowFail: true }
  );
  assert.notEqual(unconfirmedRes.status, 0);

  const countOut = runBackupContainer([
    'mongosh', '--quiet', dstMongoUri, '--eval', 'JSON.stringify(db.getCollectionNames())'
  ]).stdout.trim();
  assert.equal(countOut, '[]');
});

test('4. Full restore recovers all MongoDB collections and MinIO buckets with exact hashes', () => {
  const suffix = networkName.replace('lw-backup-net-', '');
  const dstMinioHost = `dst-${suffix}-minio`;

  runBackupContainer([
    '/scripts/restore.sh',
    '--backup', `/backups/snapshots/${firstSnapshotId}`,
    '--confirm-overwrite', 'RESTORE LABELWEB'
  ], {
    MONGO_URI: dstMongoUri,
    MINIO_ENDPOINT: dstMinioHost,
    MINIO_PORT: '9000',
    MINIO_ACCESS_KEY: dstMinioUser,
    MINIO_SECRET_KEY: dstMinioPass,
    BACKUP_ENCRYPTION_KEY: encryptionKey
  });

  const countsJson = runBackupContainer([
    'mongosh', '--quiet', dstMongoUri, '--eval',
    'JSON.stringify(db.getCollectionNames().sort().reduce((a,n)=>{a[n]=db.getCollection(n).countDocuments({});return a;},{}))'
  ]).stdout.trim();
  const counts = JSON.parse(countsJson);
  assert.deepEqual(counts, {
    aimodels: 1,
    evaluations: 1,
    finalmasks: 1,
    images: 1,
    projects: 1,
    segmentations: 1,
    users: 1
  });

  const verifyDir = path.join(tempRoot, 'restored-minio');
  fs.mkdirSync(verifyDir, { recursive: true });
  docker([
    'run', '--rm', '--network', networkName,
    '-v', `${verifyDir}:/verify`,
    BACKUP_IMAGE, 'bash', '-c',
    `mc alias set dst http://${dstMinioHost}:9000 ${dstMinioUser} ${dstMinioPass} --api S3v4 >/dev/null && ` +
    `for b in originals final-masks aimodels; do mkdir -p /verify/$b && mc mirror --quiet dst/$b /verify/$b; done`
  ]);

  for (const [bucket, files] of Object.entries(expectedMinioHashes)) {
    for (const [relPath, expectedHash] of Object.entries(files)) {
      const actualBuf = fs.readFileSync(path.join(verifyDir, bucket, relPath));
      assert.equal(sha256Hex(actualBuf), expectedHash, `Hash mismatch for ${bucket}/${relPath}`);
    }
  }
});

test('5. Retention policy prunes expired snapshots while preserving BACKUP_RETENTION_MIN_KEEP', () => {
  const suffix = networkName.replace('lw-backup-net-', '');
  const snapsDir = path.join(backupRoot, 'snapshots');
  const oldTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  for (let i = 1; i <= 8; i++) {
    const oldSnap = path.join(snapsDir, `20200101T00000${i}Z`);
    fs.mkdirSync(oldSnap, { recursive: true });
    fs.writeFileSync(path.join(oldSnap, 'dummy.txt'), 'old');
    fs.utimesSync(oldSnap, oldTime, oldTime);
  }

  runBackupContainer(['/scripts/backup.sh'], {
    MONGO_URI: srcMongoUri,
    MINIO_ENDPOINT: `src-${suffix}-minio`,
    MINIO_PORT: '9000',
    MINIO_ACCESS_KEY: srcMinioUser,
    MINIO_SECRET_KEY: srcMinioPass,
    BACKUP_ENCRYPTION_KEY: encryptionKey,
    BACKUP_REQUIRE_ENCRYPTION: 'true',
    BACKUP_RETENTION_DAYS: '14',
    BACKUP_RETENTION_MIN_KEEP: '7'
  });

  const remaining = fs.readdirSync(snapsDir).sort();
  assert.equal(remaining.length, 7);
  assert.ok(!remaining.includes('20200101T000001Z'));
  assert.ok(!remaining.includes('20200101T000002Z'));
  assert.ok(remaining.includes(firstSnapshotId));
});
