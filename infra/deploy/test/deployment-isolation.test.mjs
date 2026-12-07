import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';

const root = resolve(import.meta.dirname, '../../..');
const initEnv = join(root, 'infra/deploy/init-env.mjs');
const normalizeIpv6 = join(root, 'infra/deploy/normalize-ipv6-addresses.py');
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
  it('ignores synthesized IPv4-mapped getent results but retains actual IPv6 answers', () => {
    const result = spawnSync('python3', [normalizeIpv6], {
      encoding: 'utf8',
      input: '::ffff:135.181.204.97\n2a01:4f9:c012:6b4e::1\n',
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '2a01:4f9:c012:6b4e::1\n');
  });

  it('rejects malformed IPv6 resolver output instead of treating it as no AAAA record', () => {
    const result = spawnSync('python3', [normalizeIpv6], {
      encoding: 'utf8',
      input: 'not-an-ipv6-address\n',
    });

    assert.notEqual(result.status, 0);
  });

  it('creates protected Test files with Test-only routing and networking values', async () => {
    const directory = await temporaryDirectory();
    const environmentDirectory = join(directory, 'test');
    const result = initialize('test', 'gather-test.imtelak.com', environmentDirectory);

    assert.equal(result.status, 0, result.stderr);
    const [environment, api, worker, mailpitCompose] = await Promise.all(
      ['.env', 'api.env', 'worker.env']
        .map((name) => readFile(join(environmentDirectory, name), 'utf8'))
        .concat([readFile(join(root, 'infra/deploy/compose.mailpit.yaml'), 'utf8')]),
    );
    for (const name of ['.env', 'api.env', 'worker.env']) {
      assert.equal((await stat(join(environmentDirectory, name))).mode & 0o777, 0o600);
    }
    assert.equal(/^APP_DOMAIN=gather-test\.imtelak\.com$/m.test(environment), true, 'Test domain');
    assert.equal(
      /^COMPOSE_PROJECT_NAME=gather-lite-test$/m.test(environment),
      true,
      'Test Compose project',
    );
    assert.equal(/^GATHER_DEPLOY_ENV=test$/m.test(environment), true, 'Test deployment marker');
    assert.equal(
      /^GATHER_EDGE_SUBNET=10\.243\.4\.0\/24$/m.test(environment),
      true,
      'Test edge subnet',
    );
    assert.equal(
      /^GATHER_DATA_SUBNET=10\.243\.5\.0\/24$/m.test(environment),
      true,
      'Test data subnet',
    );
    assert.equal(
      /^GATHER_HOST_ACCESS_SUBNET=10\.243\.6\.0\/24$/m.test(environment),
      true,
      'Test host-access subnet',
    );
    assert.equal(
      /^MEDIA_CONTROL_SUBNET=10\.243\.7\.0\/24$/m.test(environment),
      true,
      'Test media subnet',
    );
    assert.equal(/^GATHER_WEB_BIND_PORT=18444$/m.test(environment), true, 'Test web port');
    assert.equal(/^MAILPIT_WEB_BIND_PORT=18028$/m.test(environment), true, 'Test Mailpit port');
    assert.equal(/^GATHER_API_ENV_FILE=/m.test(environment), true, 'Test API env path');
    assert.equal(api.includes('gather.imtelak.com'), false, 'API env excludes Production host');
    assert.equal(
      worker.includes('gather.imtelak.com'),
      false,
      'worker env excludes Production host',
    );
    assert.equal(/SMTP_HOST: mailpit/.test(mailpitCompose), true, 'Test mail worker uses Mailpit');
    assert.equal(
      environment.includes('gather-lite-pilot'),
      false,
      'Test env excludes Production project',
    );
    assert.equal(api.includes('gather.imtelak.com'), false, 'API env excludes Production domain');
  });

  it('keeps the existing environment files untouched instead of replacing their secrets', async () => {
    const directory = await temporaryDirectory();
    const environmentDirectory = join(directory, 'production');
    await mkdir(environmentDirectory);
    const existing = 'APP_DOMAIN=existing-secret-safe-marker\n';
    await writeFile(join(environmentDirectory, '.env'), existing, { mode: 0o600 });

    const result = initialize('production', 'gather.imtelak.com', environmentDirectory);

    assert.notEqual(result.status, 0);
    assert.equal(await readFile(join(environmentDirectory, '.env'), 'utf8'), existing);
  });

  it('keeps the release workflow branch-routed and CI push-only for deployments', async () => {
    const ci = await readFile(join(root, '.github/workflows/ci.yml'), 'utf8');
    const release = await readFile(join(root, '.github/workflows/release-images.yml'), 'utf8');
    assert.match(ci, /push:\s*\n\s*branches:\s*\[main, master\]/);
    assert.match(release, /branches:\s*\[main, master\]/);
    assert.match(release, /workflow_run\.event == 'push'/);
    assert.match(release, /head_branch == 'main' && 'production' \|\| 'test'/);
    assert.match(release, /ref: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
    assert.match(release, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    assert.equal(release.includes('rollout-release.sh\\" production'), true);
    assert.equal(release.includes('rollout-release.sh\\" test'), true);
  });

  it('uses supported Compose run options for index setup and keeps builds disabled for rollout', async () => {
    const bootstrap = await readFile(join(root, 'infra/deploy/bootstrap-test.sh'), 'utf8');
    const rollout = await readFile(join(root, 'infra/deploy/rollout-release.sh'), 'utf8');
    const compose = await readFile(join(root, 'infra/deploy/compose.yaml'), 'utf8');

    const bootstrapDatabaseStart = bootstrap.indexOf('compose up -d mongo redis-queue');
    const bootstrapMongoWait = bootstrap.indexOf('wait_healthy "$service"', bootstrapDatabaseStart);
    const bootstrapReplicaInit = bootstrap.indexOf(
      'compose --profile setup run --rm --no-deps --pull never mongo-init',
      bootstrapDatabaseStart,
    );
    const bootstrapIndexSetup = bootstrap.indexOf(
      'compose --profile setup run --rm --no-deps --pull never indexes',
      bootstrapDatabaseStart,
    );
    assert.ok(bootstrapDatabaseStart >= 0, 'Test starts its isolated database and queue first');
    assert.ok(bootstrapMongoWait > bootstrapDatabaseStart, 'Test waits for database health');
    assert.ok(
      bootstrapReplicaInit > bootstrapMongoWait,
      'Test initializes the replica set after Mongo is healthy',
    );
    assert.ok(
      bootstrapIndexSetup > bootstrapReplicaInit,
      'Test creates indexes after replica-set initialization',
    );

    const rolloutDatabaseStart = rollout.indexOf(
      'compose up -d --no-build --pull never mongo redis-queue',
    );
    const rolloutMongoWait = rollout.indexOf('wait_healthy "$service"', rolloutDatabaseStart);
    const rolloutReplicaInit = rollout.indexOf(
      'compose --profile setup run --rm --no-deps --pull never mongo-init',
      rolloutDatabaseStart,
    );
    const rolloutBackup = rollout.indexOf('compose exec -T mongo mongodump', rolloutDatabaseStart);
    const rolloutIndexSetup = rollout.indexOf(
      'compose --profile setup run --rm --no-deps --pull never indexes',
      rolloutBackup,
    );
    assert.ok(
      rolloutDatabaseStart >= 0,
      'Rollout reconciles database/queue networking before setup',
    );
    assert.ok(
      rolloutMongoWait > rolloutDatabaseStart,
      'Rollout waits for database health before backup',
    );
    assert.ok(
      rolloutReplicaInit > rolloutMongoWait,
      'Rollout verifies the Mongo primary before backup',
    );
    assert.ok(
      rolloutBackup > rolloutReplicaInit,
      'Rollout backs up only after Mongo is primary',
    );
    assert.ok(
      rolloutIndexSetup > rolloutBackup,
      'Rollout provisions indexes after the verified backup',
    );
    assert.match(rollout, /compose up -d --no-build --pull never/);

    assert.match(compose, /mongo:[\s\S]*?aliases: \[mongo\]/);
    assert.match(compose, /redis-queue:[\s\S]*?aliases: \[redis-queue\]/);

    assert.match(
      bootstrap,
      /node_runtime_image='node:24\.18\.0-bookworm-slim@sha256:[0-9a-f]{64}'/,
      'Test bootstrap uses the pinned Node runtime image',
    );
    assert.match(bootstrap, /docker run --rm --network none --read-only/);
    assert.match(
      bootstrap,
      /run_deployment_node "\$deployment_tools_root\/infra\/deploy\/init-env\.mjs"/,
    );
    assert.doesNotMatch(
      bootstrap,
      /^\s*node "\$deployment_tools_root\/infra\/deploy\/init-env\.mjs"/m,
    );
  });
});
