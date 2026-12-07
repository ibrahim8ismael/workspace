import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';

const root = resolve(import.meta.dirname, '../../..');
const initEnv = join(root, 'infra/deploy/init-env.mjs');
const temporaryDirectories = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'gather-deploy-config-'));
  temporaryDirectories.push(directory);
  return directory;
}

function initialize(target, hostname, environmentDirectory) {
  return spawnSync(process.execPath, [initEnv, target, hostname, environmentDirectory], {
    encoding: 'utf8',
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe('isolated deployment configuration', () => {
  it('creates protected Test files with Test-only routing and networking values', async () => {
    const directory = await temporaryDirectory();
    const environmentDirectory = join(directory, 'test');
    const result = initialize('test', 'gather-test.imtelak.com', environmentDirectory);

    assert.equal(result.status, 0, result.stderr);
    const [environment, api, worker, template] = await Promise.all(
      ['.env', 'api.env', 'worker.env']
        .map((name) => readFile(join(environmentDirectory, name), 'utf8'))
        .concat([readFile(join(root, 'infra/deploy/.env.test.example'), 'utf8')]),
    );
    for (const name of ['.env', 'api.env', 'worker.env']) {
      assert.equal((await stat(join(environmentDirectory, name))).mode & 0o777, 0o600);
    }
    assert.match(environment, /^APP_DOMAIN=gather-test\.imtelak\.com$/m);
    assert.match(environment, /^COMPOSE_PROJECT_NAME=gather-lite-test$/m);
    assert.match(environment, /^GATHER_DEPLOY_ENV=test$/m);
    assert.match(environment, /^GATHER_WEB_BIND_PORT=18444$/m);
    assert.match(environment, /^MAILPIT_WEB_BIND_PORT=18027$/m);
    assert.match(environment, /^GATHER_API_ENV_FILE=/m);
    assert.doesNotMatch(api, /gather\.imtelak\.com/);
    assert.doesNotMatch(worker, /gather\.imtelak\.com/);
    assert.match(template, /^GATHER_EDGE_SUBNET=10\.243\.0\.0\/24$/m);
    assert.doesNotMatch(environment, /gather-lite-pilot/);
  });

  it('refuses to overwrite an existing deployment environment file', async () => {
    const directory = await temporaryDirectory();
    const environmentDirectory = join(directory, 'production');
    await mkdir(environmentDirectory);
    const existing = 'APP_DOMAIN=existing-secret-safe-marker\n';
    await writeFile(join(environmentDirectory, '.env'), existing, { mode: 0o600 });

    const result = initialize('production', 'gather.imtelak.com', environmentDirectory);

    assert.notEqual(result.status, 0);
    assert.equal(await readFile(join(environmentDirectory, '.env'), 'utf8'), existing);
  });

  it('initializes databases before provisioning indexes in Test bootstrap and rollout', async () => {
    const bootstrap = await readFile(join(root, 'infra/deploy/bootstrap-test.sh'), 'utf8');
    const rollout = await readFile(join(root, 'infra/deploy/rollout-release.sh'), 'utf8');

    const bootstrapStart = bootstrap.indexOf('compose up -d mongo redis-queue');
    const bootstrapHealth = bootstrap.indexOf('wait_healthy "$service"', bootstrapStart);
    const bootstrapReplica = bootstrap.indexOf(
      'compose --profile setup run --rm --no-deps --pull never mongo-init',
      bootstrapStart,
    );
    const bootstrapIndexes = bootstrap.indexOf(
      'compose --profile setup run --rm --no-deps --pull never indexes',
      bootstrapStart,
    );
    assert.ok(bootstrapStart >= 0);
    assert.ok(bootstrapHealth > bootstrapStart);
    assert.ok(bootstrapReplica > bootstrapHealth);
    assert.ok(bootstrapIndexes > bootstrapReplica);

    const rolloutStart = rollout.indexOf('compose up -d --no-build --pull never mongo redis-queue');
    const rolloutReplica = rollout.indexOf(
      'compose --profile setup run --rm --no-deps --pull never mongo-init',
      rolloutStart,
    );
    const rolloutIndexes = rollout.indexOf(
      'compose --profile setup run --rm --no-deps --pull never indexes',
      rolloutStart,
    );
    assert.ok(rolloutStart >= 0);
    assert.ok(rolloutReplica > rolloutStart);
    assert.ok(rolloutIndexes > rolloutReplica);
  });

  it('uses a pinned, network-isolated Node runtime and stable database aliases', async () => {
    const bootstrap = await readFile(join(root, 'infra/deploy/bootstrap-test.sh'), 'utf8');
    const compose = await readFile(join(root, 'infra/deploy/compose.yaml'), 'utf8');

    assert.match(
      bootstrap,
      /node_runtime_image='node:24\.18\.0-bookworm-slim@sha256:[0-9a-f]{64}'/,
    );
    assert.match(bootstrap, /docker run --rm --network none --read-only/);
    assert.match(bootstrap, /run_deployment_node .*init-env\.mjs/);
    assert.doesNotMatch(bootstrap, /^\s*node .*init-env\.mjs/m);
    assert.match(compose, /mongo:[\s\S]*?aliases: \[mongo\]/);
    assert.match(compose, /redis-queue:[\s\S]*?aliases: \[redis-queue\]/);
  });
});
