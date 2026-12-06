import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';

const [target, environmentFile, publicIp] = process.argv.slice(2);
const targets = {
  test: {
    domain: 'gather-test.imtelak.com',
    project: 'gather-lite-test',
    ports: {
      MEDIA_GUARD_BIND_PORT: '18887',
      MEDIA_RTC_TCP_PORT: '17961',
      MEDIA_RTC_UDP_START: '17962',
      MEDIA_RTC_UDP_END: '17969',
      MEDIA_TURN_UDP_PORT: '17970',
      MEDIA_RELAY_UDP_START: '17971',
      MEDIA_RELAY_UDP_END: '18034',
    },
  },
  production: {
    domain: 'gather.imtelak.com',
    project: 'gather-lite-pilot',
    ports: {
      MEDIA_GUARD_BIND_PORT: '18885',
      MEDIA_RTC_TCP_PORT: '17881',
      MEDIA_RTC_UDP_START: '17882',
      MEDIA_RTC_UDP_END: '17889',
      MEDIA_TURN_UDP_PORT: '17890',
      MEDIA_RELAY_UDP_START: '17891',
      MEDIA_RELAY_UDP_END: '17954',
    },
  },
};
const config = targets[target];
if (!config || !environmentFile || !isIPv4(publicIp ?? '')) {
  console.error(
    'Usage: node infra/deploy/init-media-env.mjs <test|production> <environment-directory/.env> <public-ip>',
  );
  process.exit(2);
}

const metadata = lstatSync(environmentFile);
if (metadata.isSymbolicLink() || !metadata.isFile() || (metadata.mode & 0o077) !== 0) {
  throw new Error('Deployment .env must be a regular mode-0600 file.');
}
let contents = readFileSync(environmentFile, 'utf8');
const read = (key) => contents.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1] ?? '';
if (read('APP_DOMAIN') !== config.domain)
  throw new Error('APP_DOMAIN does not match the requested deployment target');
if (read('COMPOSE_PROJECT_NAME') !== config.project)
  throw new Error('COMPOSE_PROJECT_NAME does not match the requested deployment target');
if (read('GATHER_DEPLOY_ENV') !== target)
  throw new Error('GATHER_DEPLOY_ENV does not match the requested deployment target');

const currentIp = read('MEDIA_PUBLIC_IP');
if (currentIp && currentIp !== publicIp)
  throw new Error('MEDIA_PUBLIC_IP already differs; review it before changing');
const currentUrl = read('LIVEKIT_URL');
if (currentUrl && currentUrl !== `wss://${config.domain}`)
  throw new Error('LIVEKIT_URL already differs; review it before changing');

const values = {
  LIVEKIT_URL: `wss://${config.domain}`,
  LIVEKIT_API_KEY: read('LIVEKIT_API_KEY') || `gather_${randomBytes(12).toString('hex')}`,
  LIVEKIT_API_SECRET: read('LIVEKIT_API_SECRET') || randomBytes(32).toString('hex'),
  MEDIA_MACHINE_KEY: read('MEDIA_MACHINE_KEY') || randomBytes(32).toString('base64'),
  MEDIA_PUBLIC_IP: publicIp,
  MEDIA_SFU_EPOCH: read('MEDIA_SFU_EPOCH') || randomBytes(32).toString('hex'),
  GATHER_WEB_IMAGE: read('GATHER_WEB_IMAGE') || 'gather-lite-web:pilot',
  GATHER_MEDIA_GUARD_IMAGE: read('GATHER_MEDIA_GUARD_IMAGE') || 'gather-lite-media-guard:pilot',
  ...config.ports,
};

for (const [key, value] of Object.entries(values)) {
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  contents = pattern.test(contents)
    ? contents.replace(pattern, `${key}=${value}`)
    : `${contents.trimEnd()}\n${key}=${value}\n`;
}
writeFileSync(environmentFile, contents, { mode: 0o600 });
chmodSync(environmentFile, 0o600);
console.log(`Initialized isolated ${target} LiveKit settings; secret values were not printed.`);
