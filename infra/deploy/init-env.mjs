import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = new URL('.', import.meta.url);
const [target, hostname, outputArgument, originArgument] = process.argv.slice(2);
const targets = {
  test: { hostname: 'gather-test.imtelak.com', composeProject: 'gather-lite-test' },
  production: { hostname: 'gather.imtelak.com', composeProject: 'gather-lite-pilot' },
};
const config = targets[target];
const origin = originArgument ?? (hostname ? `https://${hostname}` : undefined);

if (!config || hostname !== config.hostname || !outputArgument || !origin) {
  console.error(
    'Usage: node infra/deploy/init-env.mjs <test|production> <approved-hostname> <environment-directory> [https://origin]',
  );
  process.exit(2);
}

let parsedOrigin;
try {
  parsedOrigin = new URL(origin);
} catch {
  console.error('Origin must be a valid HTTPS origin.');
  process.exit(2);
}

if (
  parsedOrigin.protocol !== 'https:' ||
  parsedOrigin.origin !== origin ||
  parsedOrigin.hostname.toLowerCase() !== hostname.toLowerCase()
) {
  console.error('Origin must be HTTPS and use the approved hostname without a path.');
  process.exit(2);
}

const outputDirectory = resolve(outputArgument);
mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
if (lstatSync(outputDirectory).isSymbolicLink()) {
  console.error('Environment directory must not be a symbolic link.');
  process.exit(2);
}
chmodSync(outputDirectory, 0o700);

const templates = [
  [target === 'test' ? '.env.test.example' : '.env.example', '.env'],
  ['api.env.example', 'api.env'],
  ['worker.env.example', 'worker.env'],
];
const paths = templates.map(([, destination]) => resolve(outputDirectory, destination));
if (paths.some(existsSync)) {
  console.error('An environment file already exists; refusing to overwrite it.');
  process.exit(1);
}

const outboxKey = randomBytes(32).toString('base64');
const imageRevision = 'pilot';
for (const [source, destination] of templates) {
  const sourcePath = fileURLToPath(new URL(source, directory));
  let content = readFileSync(sourcePath, 'utf8')
    .replaceAll('replace-with-approved-hostname', hostname)
    .replaceAll(`APP_ORIGIN=https://${hostname}`, `APP_ORIGIN=${origin}`)
    .replaceAll('replace-with-32-random-bytes-base64', outboxKey)
    .replaceAll('replace-with-same-key-as-api', outboxKey)
    .replaceAll('gather-lite-api:pilot', `gather-lite-api:${imageRevision}`)
    .replaceAll('gather-lite-web:pilot', `gather-lite-web:${imageRevision}`)
    .replaceAll('gather-lite-worker:pilot', `gather-lite-worker:${imageRevision}`)
    .replaceAll('gather-lite-media-guard:pilot', `gather-lite-media-guard:${imageRevision}`)
    .replaceAll('gather-lite-web-core:pilot', `gather-lite-web-core:${imageRevision}`);

  if (destination === '.env') {
    content = content
      .replace(/^APP_DOMAIN=.*$/m, `APP_DOMAIN=${hostname}`)
      .replace(/^COMPOSE_PROJECT_NAME=.*$/m, `COMPOSE_PROJECT_NAME=${config.composeProject}`)
      .replace(/^GATHER_DEPLOY_ENV=.*$/m, `GATHER_DEPLOY_ENV=${target}`);
    content += `GATHER_API_ENV_FILE=${resolve(outputDirectory, 'api.env')}\n`;
    content += `GATHER_WORKER_ENV_FILE=${resolve(outputDirectory, 'worker.env')}\n`;
  }

  const path = resolve(outputDirectory, destination);
  writeFileSync(path, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  chmodSync(path, 0o600);
}

console.log(`Created protected ${target} environment files; secret values were not displayed.`);
