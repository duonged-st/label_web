const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

// Pin the same Linux images for local runs and GitHub-hosted runners.
const MONGO = 'mongo@sha256:d6566e93e6a913cdb622ebe34e0ae7937d50efa60e92363fb4a84404dc890415';
const MINIO = 'chainguard/minio@sha256:a5d54a78afeaed84a5e8b58e68bb19257945156cecf1ed3bf463e9301a514ac4';
const secret = () => randomBytes(32).toString('hex');

function docker(args, env = {}) {
  return execFileSync('docker', args, {
    encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 240_000
  }).trim();
}

function startContainer(ids, image, port, credentials, volumes, command) {
  const id = docker([
    'run', '--detach', '--rm', '--label', 'labelweb.integration=true',
    '--publish', `127.0.0.1::${port}`,
    ...volumes.flatMap(path => ['--tmpfs', path]),
    ...Object.keys(credentials).flatMap(key => ['--env', key]),
    image, ...command
  ], credentials);
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Missing test container ID');
  ids.push(id);
  const address = docker(['port', id, `${port}/tcp`]);
  const binding = /^127\.0\.0\.1:(\d+)$/.exec(address);
  if (!binding) throw new Error('Expected a private loopback port for the test container');
  return binding[1];
}

async function startStorage(ids) {
  const host = process.env.DOCKER_HOST || docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!/^(unix|npipe):\/\//.test(host)) throw new Error('Integration tests require a local Docker engine');
  const suffix = randomBytes(8).toString('hex');
  const username = 'test' + suffix;
  const mongoPassword = secret();
  const minioPassword = secret();
  const mongoPort = startContainer(ids, MONGO, 27017, {
    MONGO_INITDB_ROOT_USERNAME: username, MONGO_INITDB_ROOT_PASSWORD: mongoPassword
  }, ['/data/db', '/data/configdb'], ['--wiredTigerCacheSizeGB', '0.25']);
  const minioPort = startContainer(ids, MINIO, 9000, {
    MINIO_ROOT_USER: username, MINIO_ROOT_PASSWORD: minioPassword, MINIO_BROWSER: 'off'
  }, ['/data:mode=1777'], ['server', '/data']);

  // Set every connection option BEFORE importing backend modules. Never load .env or server.js.
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGO_URI: `mongodb://${username}:${mongoPassword}@127.0.0.1:${mongoPort}/test_${suffix}?authSource=admin`,
    JWT_SECRET: secret(), MINIO_ENDPOINT: '127.0.0.1', MINIO_PORT: minioPort,
    MINIO_USE_SSL: 'false', MINIO_SECURE: 'false',
    MINIO_ACCESS_KEY: username, MINIO_SECRET_KEY: minioPassword,
    MINIO_BUCKET_NAME: 'images-' + suffix, FINAL_MASK_BUCKET: 'masks-' + suffix
  });

  const mongoose = require('mongoose');
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 60_000 });
  const { minioClient, BUCKET_NAME } = require('../../config/minio');
  for (let attempt = 1; ; attempt++) {
    try {
      if (!(await minioClient.bucketExists(BUCKET_NAME))) await minioClient.makeBucket(BUCKET_NAME);
      break;
    } catch (err) {
      if (attempt >= 60) throw err;
      await sleep(500);
    }
  }
}

function stopStorage(ids) {
  // Docker removes the containers and their tmpfs data. Never enumerate or prune other resources.
  if (ids.length) docker(['stop', '--time', '5', ...ids]);
}

module.exports = { startStorage, stopStorage };
