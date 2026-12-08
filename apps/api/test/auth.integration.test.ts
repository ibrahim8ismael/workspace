import 'reflect-metadata';
import { beforeAll, afterAll, beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { IndexesService } from '../dist/platform/database/indexes.service.js';
import { DatabaseService } from '../dist/platform/database/database.service.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import request from 'supertest';
import type { Response as HttpResponse } from 'supertest';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { execFile as execFileCallback, spawn, type ChildProcessByStdio } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';
import { decryptMail, type MailPayload } from '@gather/delivery';
import commonsManifest from '@gather/assets/manifests/commons-map.json' with { type: 'json' };
import vivoManifest from '@gather/assets/manifests/vivo-map.json' with { type: 'json' };
import {
  accountResponseSchema,
  authenticatedResponseSchema,
  csrfResponseSchema,
  apiErrorResponseSchema,
  messageResponseSchema,
  renameWorkspaceResponseSchema,
  updateWorkspaceRoomCountResponseSchema,
  workspaceResponseSchema,
  workspacesResponseSchema,
  membersResponseSchema,
  updateWorkspaceMemberRoleResponseSchema,
  invitationResponseSchema,
  invitationsResponseSchema,
  sessionsResponseSchema,
  extendSessionResponseSchema,
  officeWorkspaceDetailResponseSchema,
  officeBootstrapResponseSchema,
  workspaceLayoutSnapshotSchema,
  joinTicketResponseSchema,
  officeReadySchema,
  officeDesksSchema,
  deskClaimSchema,
  officeCommandAckSchema,
  officeWaveSchema,
  meetingInvitationSchema,
  meetingScreenShareTrackName,
  meetingScreenShareUpdateSchema,
  meetingZonesSchema,
  worldDeltaSchema,
  worldSnapshotSchema,
  takeoverReferenceResponseSchema,
  OFFICE_LIMITS,
  OFFICE_PROTOCOL_VERSION,
  officeMessageSchema,
  spaceMessageSchema,
  spaceMessagesResponseSchema,
  type SpaceMessage,
  officeMessagesResponseSchema,
  officeChatMessageEventSchema,
  OFFICE_CHAT_RETENTION_DAYS,
  conversationUpdateSchema,
  videoCallUpdateSchema,
  mediaPolicySnapshotSchema,
  mediaTokenResponseSchema,
  livenessResponseSchema,
} from '@gather/contracts';
import { IdentityModels } from '../dist/modules/identity/identity.models.js';
import {
  OPERATION_RETRY_WINDOW_SECONDS,
  TenancyModels,
} from '../dist/modules/tenancy/tenancy.models.js';
import {
  AUTHENTICATED_SESSION_ABSOLUTE_LIFETIME_MS,
  AUTHENTICATED_SESSION_IDLE_LIFETIME_MS,
  SessionService,
  actor,
} from '../dist/modules/identity/sessions/session.service.js';
import { TenancyService } from '../dist/modules/tenancy/tenancy.service.js';
import { OfficeAdmissionService } from '../dist/modules/office/office-admission.service.js';
import { OfficeEpochRegistry } from '../dist/modules/office/office-epoch.registry.js';
import { OfficeJoinTicketModels } from '../dist/modules/office/join-ticket.models.js';
import { ConversationModels } from '../dist/modules/conversations/conversation.models.js';
import {
  MEDIA_WEBHOOK_RETENTION_SECONDS,
  MediaWebhookModels,
} from '../dist/modules/media/media-webhook.models.js';
import { OfficeRuntimeService } from '../dist/modules/office/runtime/office-runtime.service.js';
import { trustedOfficeMap } from '../dist/modules/office/office-map-registry.js';
import { MediaPolicyService } from '../dist/modules/media/media-policy.service.js';
import {
  VIVO_GEOMETRY,
  canStep,
  pixelToTile,
  addWorkspaceLayoutPlacement,
  moveWorkspaceLayoutPlacement,
  generateWorkspaceLayoutPreset,
  resizeWorkspaceLayoutPrivateOffices,
  getWorkspaceLayoutTemplate,
  TILE_SIZE_PX,
} from '@gather/world';
import type { WorldSnapshot } from '@gather/contracts';
import { OutboxService } from '../dist/modules/identity/delivery/outbox.service.js';
import { AuditService } from '../dist/modules/audit/audit.service.js';
import { AuditMirrorDispatcher } from '../dist/modules/audit/audit-mirror-dispatcher.js';
import { PasswordService } from '../dist/modules/identity/security/password.service.js';
import { deliverOutbox } from '../../worker/dist/processors/delivery.js';
import { createMailSender, RESEND_RETRY_WINDOW_MS } from '../../worker/dist/providers/mail.js';
import { dispatchOutbox } from '../../worker/dist/outbox/dispatcher.js';
import type { Queue } from 'bullmq';
import { AbuseService } from '../dist/modules/identity/security/abuse.service.js';
import { digest } from '../dist/modules/identity/security/secrets.js';
import { configureHttp } from '../dist/platform/http/configure.js';
import { backfillOfficeMap } from '../dist/modules/office/backfill-office-map.js';
import { migrateLegacyOfficeMapsToVivo } from '../dist/modules/office/migrate-legacy-office-maps.js';
import { OfficeSocketAdapter } from '../dist/modules/office/realtime/office-socket.adapter.js';
import { clientIp, validProxyIpList } from '../dist/platform/http/client-ip.js';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import type { AddressInfo } from 'node:net';
import { AccessToken, RoomServiceClient, TokenVerifier, TrackSource } from 'livekit-server-sdk';

declare const location: { readonly origin: string };
declare const document: {
  querySelector(selector: string): {
    srcObject: { getVideoTracks(): Array<{ readyState: string }> } | null;
    videoWidth: number;
  } | null;
  fullscreenElement: unknown;
};
declare const window: {
  postMessage(message: unknown, targetOrigin: string): void;
  __meetingScreenFixture: {
    status: string;
    permissions: string[];
    screenPublishAttempts: number;
    screenPublishResult: string;
    screenPublishError: string;
    remoteScreenOwners: string[];
    remoteAudioOwners: string[];
    remoteAudioSamples: number;
    localMicrophonePublished: boolean;
    screenPublished: boolean;
    viewerPresent: boolean;
  };
  __meetingScreenPublishingFixture: {
    status: string;
    identity: string;
    connectionRequested: boolean;
    holdConnection: boolean;
    captureRequests: Array<{ audio?: boolean }>;
    cancelNextCapture: boolean;
    shareState: string;
    screenPublished: boolean;
    localMicrophonePublished: boolean;
    microphoneEnableCalls: number;
    remoteAudioSamples: number;
    screenPublishAttempts: number;
    shareId: string;
  };
  __releaseMeetingScreenConnection?: () => void;
  __videoCallFixture: {
    status: string;
    error: string;
    identity: string;
    localCameraPublished: boolean;
    localMicrophonePublished: boolean;
    remoteCameraOwners: string[];
    remoteCameraMuted: string[];
    remoteCameraFrames: number;
    remoteAudioOwners: string[];
    remoteAudioSamples: number;
  };
};

const origin = 'https://api.gather.test';
const password = 'a quartz river beneath the lantern';
const newPassword = 'a copper forest beyond the telescope';
const encryption = randomBytes(32);
const mediaMachineKey = randomBytes(32);
const livekitApiKey = 'gather-test-key';
const livekitApiSecret = randomBytes(32).toString('base64url');
const runLiveMediaFixture = process.env['CP08_REAL_MEDIA'] === '1';
const runMediaReconnect = process.env['CP08_MEDIA_RECONNECT'] === '1';
const runMediaTokenRefresh = process.env['CP08_MEDIA_TOKEN_REFRESH'] === '1';
const runMediaPermissionDenied = process.env['CP08_MEDIA_PERMISSION_DENIED'] === '1';
const runMediaTurnOnly = process.env['CP08_MEDIA_TURN_ONLY'] === '1';
const runMediaWeakNetwork = process.env['CP08_MEDIA_WEAK_NETWORK'] === '1';
const runMediaCrossCompany = process.env['CP08_MEDIA_CROSS_COMPANY'] === '1';
const runMeetingReadiness = process.env['CP08_MEETING_READINESS'] === '1';
const configuredMediaEnd = process.env['CP08_MEDIA_END'] ?? 'leave';
const mediaEndScenario = runLiveMediaFixture
  ? ['away', 'session-revoke', 'membership-revoke', 'workspace-delete'].includes(configuredMediaEnd)
    ? configuredMediaEnd
    : 'leave'
  : 'leave';
const liveKitFixtureImage =
  'livekit/livekit-server@sha256:25cd902de7cacbd5f1f779f6a6ac1eae20ba8f56b0935934ce6b0ab80d1e3d20';
const mediaNetemHelperImage =
  'alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f';
const execFileAsync = promisify(execFileCallback);
let app: NestExpressApplication;
let mongo: MongoMemoryReplSet;
let identities: IdentityModels;
let tenancy: TenancyModels;
let outbox: OutboxService;
let liveMediaGuardPort: number | undefined;

async function unusedLoopbackPort() {
  const server = createServer();
  const port = await listenLoopback(server);
  await closeHttpServer(server);
  return port;
}

function ipv4AddressAtOffset(subnet: string, offset: number) {
  const [address, prefixValue] = subnet.split('/');
  const octets = address?.split('.').map(Number);
  const prefix = Number(prefixValue);
  if (
    octets?.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255) ||
    !Number.isInteger(prefix) ||
    prefix < 0 ||
    prefix > 30
  )
    throw new Error('Docker returned an invalid IPv4 fixture subnet');
  const value = octets.reduce((current, octet) => (current * 256 + octet) >>> 0, 0);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const hostAddress = (((value & mask) >>> 0) + offset) >>> 0;
  return [24, 16, 8, 0].map((shift) => (hostAddress >>> shift) & 0xff).join('.');
}

async function startViteMediaFixture() {
  const port = await unusedLoopbackPort();
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'development' };
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const root = resolve(process.cwd(), '../..');
  const viteCli = resolve(root, 'apps/web/node_modules/vite/bin/vite.js');
  const child = spawn(
    process.execPath,
    [viteCli, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: resolve(root, 'apps/web'), env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let diagnostics = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    diagnostics += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    diagnostics += chunk;
  });
  const url = `http://127.0.0.1:${port}/test/media-fixture.html`;
  try {
    await vi.waitFor(
      async () => {
        if (child.exitCode !== null)
          throw new Error(`Vite media fixture exited: ${diagnostics.slice(-1000)}`);
        const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
        const html = await response.text();
        if (!response.ok || !html.includes('Proximity media integration fixture'))
          throw new Error('Vite media fixture is not ready');
      },
      { timeout: 20000, interval: 100 },
    );
  } catch {
    child.kill('SIGKILL');
    throw new Error('Vite media fixture did not start');
  }
  return {
    url,
    origin: new URL(url).origin,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const stopped = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill('SIGTERM');
      await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 2000))]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await stopped;
      }
    },
  };
}

async function startLiveKitFixture() {
  const context = process.env['CP07_DOCKER_CONTEXT'];
  const docker = async (...args: string[]) => {
    try {
      const result = await execFileAsync(
        'docker',
        [...(context ? ['--context', context] : []), ...args],
        {
          timeout: 30000,
          maxBuffer: 65536,
        },
      );
      return result.stdout.trim();
    } catch {
      throw new Error(`LiveKit fixture Docker operation failed: ${args[0]}`);
    }
  };
  const signalingPort = await unusedLoopbackPort();
  const rtcPort = await unusedLoopbackPort();
  const turnPort = runMediaTurnOnly ? await unusedLoopbackPort() : undefined;
  const networkName = turnPort ? `gather-cp08-turn-${randomUUID()}` : undefined;
  let containerIp: string | undefined;
  let networkSubnet: string | undefined;
  if (networkName) {
    await docker('network', 'create', '--label', 'gather.cp08.fixture=true', networkName);
    try {
      const networkInfo = JSON.parse(await docker('network', 'inspect', networkName)) as Array<{
        IPAM?: { Config?: Array<{ Subnet?: string }> };
      }>;
      networkSubnet = networkInfo[0]?.IPAM?.Config?.[0]?.Subnet;
      if (!networkSubnet) throw new Error('Docker fixture network has no IPv4 subnet');
      containerIp = ipv4AddressAtOffset(networkSubnet, 2);
    } catch (error) {
      await docker('network', 'rm', networkName).catch(() => '');
      throw error;
    }
  }
  const turnConfig = turnPort
    ? `turn:\n  enabled: true\n  domain: ${containerIp}\n  udp_port: ${turnPort}\n  relay_range_start: 30000\n  relay_range_end: 30007\n  allow_restricted_peer_cidrs: [${networkSubnet}]\n`
    : '';
  const config = `port: ${turnPort ? signalingPort : 7880}\nbind_addresses: [0.0.0.0]\nrtc:\n  tcp_port: ${rtcPort}\n  node_ip: ${containerIp ?? '127.0.0.1'}\n  use_external_ip: false\nkeys:\n  ${livekitApiKey}: ${livekitApiSecret}\n${turnConfig}`;
  const networkArgs = turnPort
    ? [
        '--network',
        networkName!,
        '--ip',
        containerIp!,
        '-p',
        `127.0.0.1:${signalingPort}:${signalingPort}`,
        '-p',
        `127.0.0.1:${rtcPort}:${rtcPort}`,
      ]
    : ['-p', `127.0.0.1:${signalingPort}:7880`, '-p', `127.0.0.1:${rtcPort}:${rtcPort}`];
  const containerId = await docker(
    'run',
    '-d',
    '--restart',
    'no',
    '--label',
    'gather.cp08.fixture=true',
    ...networkArgs,
    '-e',
    `LIVEKIT_CONFIG=${config}`,
    liveKitFixtureImage,
  );
  let netemHelperId: string | undefined;
  try {
    await vi.waitFor(
      async () => {
        const response = await fetch(`http://127.0.0.1:${signalingPort}`, {
          signal: AbortSignal.timeout(500),
        });
        if (response.status >= 500) throw new Error('LiveKit fixture is not ready');
      },
      { timeout: 20000, interval: 250 },
    );
  } catch {
    await docker('rm', '-f', containerId).catch(() => '');
    throw new Error('Pinned LiveKit fixture did not become ready');
  }
  return {
    containerId,
    signalingPort,
    docker,
    applyWeakNetwork: async () => {
      if (netemHelperId) throw new Error('Network impairment is already active');
      netemHelperId = await docker(
        'run',
        '-d',
        '--network',
        `container:${containerId}`,
        '--cap-add',
        'NET_ADMIN',
        mediaNetemHelperImage,
        'sh',
        '-c',
        'apk add --no-cache iproute2 && echo ready && sleep 300',
      );
      try {
        const helperReadyDeadline = Date.now() + 30000;
        while (Date.now() < helperReadyDeadline) {
          const logs = await docker('logs', netemHelperId);
          if (logs.includes('ready')) break;
          const state = JSON.parse(
            await docker('inspect', '--format', '{{json .State}}', netemHelperId),
          ) as { Running?: boolean };
          if (!state.Running)
            throw new Error(`Packet-impairment helper exited during setup: ${logs.slice(-500)}`);
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        if (Date.now() >= helperReadyDeadline)
          throw new Error('Packet-impairment helper did not finish installing iproute2');
        await docker(
          'exec',
          netemHelperId,
          'tc',
          'qdisc',
          'replace',
          'dev',
          'eth0',
          'root',
          'netem',
          'delay',
          '120ms',
          '40ms',
          'distribution',
          'normal',
          'loss',
          '3%',
        );
        return await docker('exec', netemHelperId, 'tc', '-s', 'qdisc', 'show', 'dev', 'eth0');
      } catch (error) {
        await docker('rm', '-f', netemHelperId).catch(() => '');
        netemHelperId = undefined;
        throw error;
      }
    },
    readWeakNetworkStats: async () => {
      if (!netemHelperId) throw new Error('Network impairment is not active');
      return docker('exec', netemHelperId, 'tc', '-s', 'qdisc', 'show', 'dev', 'eth0');
    },
    clearWeakNetwork: async () => {
      if (!netemHelperId) return;
      await docker('exec', netemHelperId, 'tc', 'qdisc', 'del', 'dev', 'eth0', 'root').catch(
        () => '',
      );
      await docker('rm', '-f', netemHelperId).catch(() => '');
      netemHelperId = undefined;
    },
    restartInPlace: async () => {
      await docker('restart', containerId);
    },
    restart: async () => {
      await docker('rm', '-f', containerId);
      if (networkName) await docker('network', 'rm', networkName).catch(() => '');
      return startLiveKitFixture();
    },
    stop: async () => {
      if (netemHelperId) {
        await docker('exec', netemHelperId, 'tc', 'qdisc', 'del', 'dev', 'eth0', 'root').catch(
          () => '',
        );
        await docker('rm', '-f', netemHelperId).catch(() => '');
      }
      await docker('rm', '-f', containerId).catch(() => '');
      if (networkName) await docker('network', 'rm', networkName).catch(() => '');
    },
  };
}

type ApplicationMediaClient = {
  child: ChildProcessByStdio<Writable, Readable, Readable>;
  messages: Record<string, unknown>[];
  getStderr: () => string;
  send: (message: Record<string, unknown>) => void;
};

function startApplicationMediaClient(config: {
  fixtureUrl: string;
  denyMicrophoneIndex?: 0 | 1;
  forceRelay?: boolean;
  deferPeerReadiness?: boolean;
  grants: Array<{
    serverUrl: string;
    token: string;
    conversationVersion: number;
    generation: string;
    identity: string;
  }>;
}): ApplicationMediaClient {
  const root = resolve(process.cwd(), '../..');
  const script = resolve(root, 'spikes/media-enforcement/media-cutoff.mjs');
  const child = spawn(process.execPath, [script, '--application-grant-clients'], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const messages: Record<string, unknown>[] = [];
  let stdoutBuffer = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      try {
        messages.push(JSON.parse(line) as Record<string, unknown>);
      } catch {
        // Ignore non-protocol diagnostics; never print grant-bearing fixture input.
      }
      newline = stdoutBuffer.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  child.stdin.write(JSON.stringify(config) + '\n');
  child.stdin.on('error', () => {});
  return {
    child,
    messages,
    getStderr: () => stderr,
    send: (message) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.stdin.write(JSON.stringify(message) + '\n');
      } catch {
        // A completed fixture may already have closed its command pipe.
      }
    },
  };
}

async function waitForApplicationMediaMessage(
  client: ApplicationMediaClient,
  predicate: (message: Record<string, unknown>) => boolean,
  label: string,
) {
  let result: Record<string, unknown> | undefined;
  await vi.waitFor(
    () => {
      if (client.child.exitCode !== null)
        throw new Error(`application media client exited before ${label}: ${client.getStderr()}`);
      result = client.messages.find(predicate);
      if (!result) throw new Error(`application media client has not emitted ${label}`);
    },
    { timeout: 65000, interval: 50 },
  );
  return result!;
}

async function stopApplicationMediaClient(client: ApplicationMediaClient) {
  if (client.child.exitCode !== null || client.child.signalCode !== null) return;
  client.send({ kind: 'stop' });
  const stopped = new Promise<void>((resolve) => client.child.once('exit', () => resolve()));
  await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 2000))]);
  if (client.child.exitCode === null && client.child.signalCode === null) {
    client.child.kill('SIGKILL');
    await stopped;
  }
}

function status(response: HttpResponse, expected: number) {
  expect(response.status, JSON.stringify(response.body)).toBe(expected);
  if (response.status >= 400) apiErrorResponseSchema.parse(response.body);
}

async function liveKitWebhookAuthorization(body: string, sha256?: string) {
  const token = new AccessToken(livekitApiKey, livekitApiSecret, { ttl: '1m' });
  token.sha256 = sha256 ?? createHash('sha256').update(body).digest('base64');
  return token.toJwt();
}

async function postLiveKitWebhook(body: string, authorization: string) {
  return request(app.getHttpServer())
    .post('/api/internal/media/livekit/webhook')
    .set('Content-Type', 'application/webhook+json')
    .set('Authorization', authorization)
    .send(body);
}
function socketOriginUrl() {
  const address = app.getHttpServer().address() as AddressInfo;
  if (!address || typeof address === 'string') throw new Error('Expected a local API address');
  return `http://127.0.0.1:${address.port}/office`;
}
function officeSocket(
  auth: Record<string, unknown>,
  requestOrigin: string | null = origin,
): Socket {
  return io(socketOriginUrl(), {
    autoConnect: false,
    forceNew: true,
    reconnection: false,
    timeout: 5000,
    transports: ['websocket'],
    auth,
    ...(requestOrigin === null ? {} : { extraHeaders: { Origin: requestOrigin } }),
  });
}
function connectSocket(socket: Socket) {
  return new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', (error) => reject(error));
    socket.connect();
  });
}
function nextSocketEvent<T>(socket: Socket, event: string) {
  return new Promise<T>((resolve, reject) => {
    socket.once(event, (payload: T) => resolve(payload));
    socket.once('connect_error', (error) => reject(error));
  });
}
function socketEventQueue(socket: Socket, event: string) {
  const queued: unknown[] = [];
  socket.on(event, (payload: unknown) => queued.push(payload));
  const take = async (predicate: (payload: unknown) => boolean) => {
    let matched: unknown;
    await vi.waitFor(
      () => {
        const index = queued.findIndex(predicate);
        if (index < 0)
          throw new Error(`waiting for ${event}; queued tail: ${JSON.stringify(queued.slice(-3))}`);
        matched = queued.splice(index, 1)[0];
      },
      { timeout: 10000, interval: 20 },
    );
    return matched;
  };
  take.clear = () => {
    queued.length = 0;
  };
  return take;
}
type GuardOutput = {
  kind?: string;
  sequence?: number;
  epoch?: string;
  generation?: string;
  durationMs?: number;
  participants?: number | string;
};
type ApplicationGuard = {
  child: ChildProcessByStdio<null, Readable, Readable>;
  messages: GuardOutput[];
  getStderr: () => string;
};

let activeMediaPolicyEpoch: string | null = null;

function startApplicationGuard(options: {
  apiBaseUrl: string;
  epoch: string;
  host: string;
  port: number;
  retirementDirectory: string;
  sfuUpstream: string;
  origin?: string;
}): ApplicationGuard {
  activeMediaPolicyEpoch = options.epoch;
  const root = resolve(process.cwd(), '../..');
  const script = resolve(root, 'spikes/media-enforcement/guard-process.mjs');
  const child = spawn(process.execPath, [script], {
    cwd: root,
    env: {
      ...process.env,
      CP07_KEY: livekitApiKey,
      CP07_SECRET: livekitApiSecret,
      CP07_ORIGIN: options.origin ?? origin,
      CP07_RETIREMENTS: options.retirementDirectory,
      CP07_GUARD_EPOCH: options.epoch,
      CP07_APPLICATION_POLICY: '1',
      CP07_POLICY_ENDPOINT: `${options.apiBaseUrl}/api/media/internal/policy/pull`,
      CP07_POLICY_ACK_ENDPOINT: `${options.apiBaseUrl}/api/media/internal/policy/ack`,
      CP07_POLICY_KEY: mediaMachineKey.toString('base64'),
      CP07_GUARD_HOST: options.host,
      CP07_GUARD_PORT: String(options.port),
      CP07_SFU_UPSTREAM: options.sfuUpstream,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const messages: GuardOutput[] = [];
  let stdoutBuffer = '';
  let stderrBuffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      try {
        messages.push(JSON.parse(line) as GuardOutput);
      } catch {
        // Ignore partial/non-protocol diagnostic lines in this test-only harness.
      }
      newline = stdoutBuffer.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderrBuffer += chunk;
  });
  return { child, messages, getStderr: () => stderrBuffer };
}

async function waitForGuardMessage(
  guard: ApplicationGuard,
  predicate: (message: GuardOutput) => boolean,
  label: string,
) {
  let result: GuardOutput | undefined;
  try {
    await vi.waitFor(
      () => {
        if (guard.child.exitCode !== null)
          throw new Error(`application guard exited before ${label}: ${guard.getStderr()}`);
        result = guard.messages.find(predicate);
        if (!result) throw new Error(`application guard has not emitted ${label}`);
      },
      { timeout: 5000, interval: 25 },
    );
  } catch (error) {
    const trace = guard.messages.map(
      ({ kind, sequence, generation, durationMs, participants }) => ({
        kind,
        sequence,
        generation,
        durationMs,
        participants,
      }),
    );
    throw new Error(`${String(error)}; safe guard trace=${JSON.stringify(trace)}`, {
      cause: error,
    });
  }
  return result!;
}

async function stopApplicationGuard(guard: ApplicationGuard) {
  if (guard.child.exitCode !== null || guard.child.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => guard.child.once('exit', () => resolve()));
  guard.child.kill('SIGTERM');
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 1500));
  await Promise.race([stopped, timeout]);
  if (guard.child.exitCode === null && guard.child.signalCode === null) {
    guard.child.kill('SIGKILL');
    await stopped;
  }
}

async function listenLoopback(server: ReturnType<typeof createServer>) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo | null;
  if (!address) throw new Error('expected loopback server address');
  return address.port;
}

async function closeHttpServer(server: ReturnType<typeof createServer>) {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
class Client {
  private cookies = new Map<string, string>();
  csrf = '';
  get cookie() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
  cookieValue(name: string) {
    return this.cookies.get(name);
  }
  capture(response: HttpResponse) {
    if (response.status < 400) {
      if (response.body.csrfToken) {
        if (response.body.account) authenticatedResponseSchema.parse(response.body);
        else csrfResponseSchema.parse(response.body);
      } else if (typeof response.body.message === 'string') {
        if ('name' in response.body) renameWorkspaceResponseSchema.parse(response.body);
        else if ('roomCount' in response.body)
          updateWorkspaceRoomCountResponseSchema.parse(response.body);
        else messageResponseSchema.parse(response.body);
      }
    }
    const values = response.headers['set-cookie'];
    for (const value of Array.isArray(values) ? values : [values]) {
      if (typeof value !== 'string') continue;
      const match = value.match(/^(__Host-gather_[^=]+)=([^;]*)/);
      if (!match) continue;
      if (match[2]) this.cookies.set(match[1]!, match[2]!);
      else this.cookies.delete(match[1]!);
    }
    if (typeof response.body.csrfToken === 'string') this.csrf = response.body.csrfToken;
    return response;
  }
  async bootstrap() {
    const agent = request(app.getHttpServer())
      .get('/api/auth/csrf')
      .set('Origin', origin)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Cookie', this.cookie);
    const response = await agent;
    status(response, 200);
    this.capture(response);
    return response;
  }
  async send(
    method: 'post' | 'put' | 'patch' | 'delete',
    path: string,
    body: Record<string, unknown> = {},
    key = randomUUID(),
    forwardedFor?: string,
  ) {
    const agent = request(app.getHttpServer());
    const call = agent[method](path)
      .set('Origin', origin)
      .set('X-CSRF-Token', this.csrf)
      .set('Cookie', this.cookie)
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', key);
    if (forwardedFor) call.set('X-Forwarded-For', forwardedFor);
    const response = await call.send(body);
    return this.capture(response);
  }
  get(path: string) {
    return request(app.getHttpServer()).get(path).set('Cookie', this.cookie);
  }
}
async function mailCode(
  email: string,
  kind: 'verify-email' | 'reset-password' | 'invitation',
  subjectId?: string,
) {
  const user = await identities.users.findOne({ normalizedEmail: email }).lean();
  const subject = subjectId ?? user?._id;
  if (!subject) throw new Error('Expected mail subject');
  const record = await outbox.model
    .findOne({ subjectId: subject, kind, state: 'pending' })
    .select('+payload')
    .sort({ createdAt: -1 })
    .lean();
  if (!record?.payload) throw new Error('Expected an encrypted pending mail record');
  return decryptMail(record._id, record.payload, encryption).token;
}
async function account(email = `person-${randomUUID()}@example.com`, forwardedFor?: string) {
  const client = new Client();
  await client.bootstrap();
  status(
    await client.send(
      'post',
      '/api/auth/register',
      {
        email,
        password,
        displayName: 'Test Person',
      },
      randomUUID(),
      forwardedFor,
    ),
    202,
  );
  const token = await mailCode(email, 'verify-email');
  const verified = await client.send(
    'post',
    '/api/auth/verify-email',
    { email, token },
    randomUUID(),
    forwardedFor,
  );
  status(verified, 200);
  return { client, email, id: String(verified.body.account.id) };
}
async function workspace(owner: Awaited<ReturnType<typeof account>>, roomCount?: number) {
  const response = await owner.client.send('post', '/api/workspaces', {
    name: 'Example Company',
    slug: `company-${randomUUID()}`,
    ...(roomCount === undefined ? {} : { roomCount }),
  });
  status(response, 201);
  return String(response.body.workspace.id);
}
async function invite(
  owner: Awaited<ReturnType<typeof account>>,
  workspaceId: string,
  member: Awaited<ReturnType<typeof account>>,
) {
  const response = await owner.client.send('post', `/api/workspaces/${workspaceId}/invitations`, {
    email: member.email,
  });
  status(response, 201);
  return {
    id: String(response.body.invitation.id),
    token: await mailCode(member.email, 'invitation', response.body.invitation.id),
  };
}
async function join(
  owner: Awaited<ReturnType<typeof account>>,
  id: string,
  member: Awaited<ReturnType<typeof account>>,
) {
  const invitation = await invite(owner, id, member);
  status(
    await member.client.send('post', '/api/invitations/accept', { token: invitation.token }),
    200,
  );
  return invitation;
}

beforeAll(async () => {
  process.env['NODE_ENV'] = 'test';
  process.env['APP_ORIGIN'] = origin;
  process.env['TRUSTED_PROXY_IPS'] = '127.0.0.1,::1';
  process.env['DB_AUTO_INDEX'] = 'true';
  process.env['OUTBOX_ENCRYPTION_KEY'] = encryption.toString('base64');
  process.env['MEDIA_MACHINE_KEY'] = mediaMachineKey.toString('base64');
  if (runLiveMediaFixture) {
    liveMediaGuardPort = await unusedLoopbackPort();
    process.env['LIVEKIT_URL'] = `ws://127.0.0.1:${liveMediaGuardPort}`;
  } else {
    process.env['LIVEKIT_URL'] = 'wss://livekit.gather.test';
  }
  process.env['LIVEKIT_API_KEY'] = livekitApiKey;
  process.env['LIVEKIT_API_SECRET'] = livekitApiSecret;
  process.env['SCREEN_SHARE_ENABLED'] = 'true';
  process.env['MONGOMS_DOWNLOAD_DIR'] = resolve(process.cwd(), '../../.cache/mongodb-binaries');
  mongo = await MongoMemoryReplSet.create({
    binary: { version: '8.2.6' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ args: ['--setParameter', 'ttlMonitorEnabled=false'] }],
  });
  process.env['MONGODB_URI'] = mongo.getUri('gather_auth_tests');
  const { AppModule } = await import('../dist/app.module.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    rawBody: true,
    logger: false,
  });
  app.useBodyParser('raw', { type: 'application/webhook+json', limit: '64kb' });
  app.useBodyParser('json', { limit: '4kb' });
  configureHttp(app);
  app.useWebSocketAdapter(new OfficeSocketAdapter(app, origin, process.env['TRUSTED_PROXY_IPS']));
  await app.listen(0, '127.0.0.1');
  identities = app.get(IdentityModels);
  tenancy = app.get(TenancyModels);
  outbox = app.get(OutboxService);
}, 180000);
afterAll(async () => {
  await app?.close();
  await mongo?.stop();
});
beforeEach(async () => {
  await identities.rateLimits.deleteMany({});
});

describe('trusted proxy client IP resolution', () => {
  it('uses forwarded IP only from an exact trusted proxy and rejects ambiguous chains', () => {
    expect(clientIp('172.26.0.4', '198.51.100.24', '172.26.0.4')).toBe('198.51.100.24');
    expect(clientIp('172.26.0.5', '198.51.100.24', '172.26.0.4')).toBe('172.26.0.5');
    expect(clientIp('172.26.0.4', '198.51.100.24, 203.0.113.8', '172.26.0.4')).toBe('172.26.0.4');
    expect(clientIp('::ffff:172.26.0.4', '2001:db8::8', '172.26.0.4')).toBe('2001:db8::8');
    expect(validProxyIpList('172.26.0.4,2001:db8::4')).toBe(true);
    expect(validProxyIpList('172.26.0.0/16')).toBe(false);
    expect(validProxyIpList('172.26.0.4,')).toBe(false);
  });
});

describe('LiveKit webhook observations', () => {
  it('verifies signed raw bodies, deduplicates event IDs, and ignores late events', async () => {
    const roomName = randomUUID();
    const firstEventId = randomUUID();
    const baseTime = Math.floor(Date.now() / 1000) - 5;
    const firstBody = JSON.stringify({
      id: firstEventId,
      event: 'room_started',
      createdAt: String(baseTime),
      room: { name: roomName },
    });
    const firstAuthorization = await liveKitWebhookAuthorization(firstBody);

    status(await postLiveKitWebhook(firstBody, firstAuthorization), 204);
    status(await postLiveKitWebhook(firstBody, firstAuthorization), 204);

    const models = app.get(MediaWebhookModels);
    expect(await models.events.countDocuments({ _id: firstEventId })).toBe(1);
    expect(await models.roomCursors.findById(roomName).lean()).toMatchObject({
      eventId: firstEventId,
      eventName: 'room_started',
    });

    const sameTimeEventId = randomUUID();
    const sameTimeBody = JSON.stringify({
      id: sameTimeEventId,
      event: 'participant_joined',
      createdAt: String(baseTime),
      room: { name: roomName },
      participant: { identity: randomUUID() },
    });
    status(
      await postLiveKitWebhook(sameTimeBody, await liveKitWebhookAuthorization(sameTimeBody)),
      204,
    );
    expect(await models.events.findById(sameTimeEventId).lean()).toMatchObject({
      disposition: 'same_time',
      roomName,
    });
    expect(await models.roomCursors.findById(roomName).lean()).toMatchObject({
      eventId: firstEventId,
      eventName: 'room_started',
    });

    const lateEventId = randomUUID();
    const lateBody = JSON.stringify({
      id: lateEventId,
      event: 'participant_left',
      createdAt: String(baseTime - 10),
      room: { name: roomName },
      participant: { identity: randomUUID() },
    });
    status(await postLiveKitWebhook(lateBody, await liveKitWebhookAuthorization(lateBody)), 204);
    expect(await models.events.findById(lateEventId).lean()).toMatchObject({
      disposition: 'late',
      roomName,
    });
    expect(await models.roomCursors.findById(roomName).lean()).toMatchObject({
      eventId: firstEventId,
      eventName: 'room_started',
    });
  });

  it('rejects invalid webhook signatures and non-webhook content types', async () => {
    const body = JSON.stringify({
      id: randomUUID(),
      event: 'room_started',
      createdAt: String(Math.floor(Date.now() / 1000)),
      room: { name: randomUUID() },
    });
    const invalidAuthorization = await liveKitWebhookAuthorization(body, 'not-the-body-digest');
    status(await postLiveKitWebhook(body, invalidAuthorization), 401);

    const wrongContentType = await request(app.getHttpServer())
      .post('/api/internal/media/livekit/webhook')
      .set('Content-Type', 'text/plain')
      .send(body);
    status(wrongContentType, 415);
  });

  it('keeps the room cursor through the newest distinct receipt and ignores observations past retention', async () => {
    const models = app.get(MediaWebhookModels);
    expect(await models.roomCursors.collection.indexes()).toContainEqual(
      expect.objectContaining({
        key: { updatedAt: 1 },
        expireAfterSeconds: MEDIA_WEBHOOK_RETENTION_SECONDS,
      }),
    );
    const roomName = randomUUID();
    const occurredAt = Math.floor(Date.now() / 1000) - 5;
    const bodyFor = (id: string, timestamp: number) =>
      JSON.stringify({
        id,
        event: 'room_started',
        createdAt: String(timestamp),
        room: { name: roomName },
      });
    const send = async (body: string) =>
      status(await postLiveKitWebhook(body, await liveKitWebhookAuthorization(body)), 204);
    const originalId = randomUUID();
    const original = bodyFor(originalId, occurredAt);
    await send(original);
    const previousUpdate = new Date(Date.now() - 60_000);
    await models.roomCursors.updateOne({ _id: roomName }, { $set: { updatedAt: previousUpdate } });
    await send(original);
    expect((await models.roomCursors.findById(roomName).lean())?.updatedAt).toEqual(previousUpdate);

    const lateId = randomUUID();
    await send(bodyFor(lateId, occurredAt - 1));
    const cursor = await models.roomCursors.findById(roomName).lean().orFail();
    const lateEvent = await models.events.findById(lateId).lean().orFail();
    expect(cursor.eventId).toBe(originalId);
    expect(lateEvent.disposition).toBe('late');
    expect(cursor.updatedAt).toEqual(lateEvent.receivedAt);
    expect(lateEvent.expiresAt.getTime() - cursor.updatedAt.getTime()).toBe(
      MEDIA_WEBHOOK_RETENTION_SECONDS * 1000,
    );

    const oldId = randomUUID();
    await send(bodyFor(oldId, occurredAt - MEDIA_WEBHOOK_RETENTION_SECONDS));
    expect(await models.events.exists({ _id: oldId })).toBeNull();
    expect((await models.roomCursors.findById(roomName).lean())?.updatedAt).toEqual(
      cursor.updatedAt,
    );
  });
});

describe('backend account authentication', () => {
  it('keeps liveness public and rejects protected routes without authentication', async () => {
    const previousReleaseSha = process.env['GATHER_RELEASE_SHA'];
    const previousDeployEnv = process.env['GATHER_DEPLOY_ENV'];
    process.env['GATHER_RELEASE_SHA'] = 'unknown';
    process.env['GATHER_DEPLOY_ENV'] = 'test';
    try {
      const live = await request(app.getHttpServer()).get('/api/health/live');
      status(live, 200);
      expect(livenessResponseSchema.parse(live.body)).toEqual({
        status: 'ok',
        service: 'api',
        deployEnv: 'test',
      });
      process.env['GATHER_RELEASE_SHA'] = 'a'.repeat(40);
      const released = await request(app.getHttpServer()).get('/api/health/live');
      status(released, 200);
      expect(livenessResponseSchema.parse(released.body)).toEqual({
        status: 'ok',
        service: 'api',
        releaseSha: 'a'.repeat(40),
        deployEnv: 'test',
      });
    } finally {
      if (previousReleaseSha === undefined) delete process.env['GATHER_RELEASE_SHA'];
      else process.env['GATHER_RELEASE_SHA'] = previousReleaseSha;
      if (previousDeployEnv === undefined) delete process.env['GATHER_DEPLOY_ENV'];
      else process.env['GATHER_DEPLOY_ENV'] = previousDeployEnv;
    }
    status(await request(app.getHttpServer()).get('/api/auth/me'), 401);
    status(await request(app.getHttpServer()).get('/api/workspaces'), 401);
  });
  it('requires a safe CSRF bootstrap and preserves an existing authenticated cookie', async () => {
    status(await request(app.getHttpServer()).get('/api/auth/csrf'), 403);
    const user = await account();
    const cookie = user.client.cookie;
    const response = await user.client.bootstrap();
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(user.client.cookie === cookie).toBe(true);
    const bad = await request(app.getHttpServer())
      .get('/api/auth/csrf')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil.test')
      .set('Sec-Fetch-Site', 'cross-site')
      .set('X-Requested-With', 'XMLHttpRequest');
    status(bad, 403);
    expect(bad.headers['set-cookie']).toBeUndefined();
    status(await user.client.get('/api/auth/me'), 200);
  });
  it('registers pending accounts without returning tokens or granting authenticated access', async () => {
    const client = new Client();
    const boot = await client.bootstrap();
    const cookieHeader = String(boot.headers['set-cookie']);
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('Secure');
    expect(cookieHeader).toContain('SameSite=Lax');
    expect(cookieHeader).toContain('Path=/');
    expect(cookieHeader).not.toContain('Domain=');
    const email = `pending-${randomUUID()}@example.com`;
    const response = await client.send('post', '/api/auth/register', {
      email,
      password,
      displayName: 'Pending Person',
    });
    status(response, 202);
    expect(Object.keys(response.body)).toEqual(['message']);
    status(await client.get('/api/auth/me'), 401);
    status(await client.send('post', '/api/auth/login', { email, password }), 401);
    const record = await identities.users.findOne({ normalizedEmail: email }).lean();
    if (!record) throw new Error('Pending account missing');
    expect(record.status).toBe('pending');
    const secret = await mailCode(email, 'verify-email');
    expect(JSON.stringify(response.body).includes(secret)).toBe(false);
    const stored = await identities.tokens
      .findOne({ userId: record._id })
      .select('+tokenDigest')
      .lean();
    expect(stored?.tokenDigest === secret).toBe(false);
  });
  it('verifies once, rotates the browser into an authenticated session, and survives anonymous expiry', async () => {
    const client = new Client();
    await client.bootstrap();
    const email = `verify-rotate-${randomUUID()}@example.com`;
    const registered = await client.send('post', '/api/auth/register', {
      email,
      password,
      displayName: 'Verified Person',
    });
    status(registered, 202);
    const headers = registered.headers['set-cookie'];
    expect(headers).toEqual(
      expect.arrayContaining([expect.stringContaining('__Host-gather_pending_registration=')]),
    );
    const proofCookie = client.cookie
      .split('; ')
      .find((value) => value.startsWith('__Host-gather_pending_registration='));
    expect(proofCookie).toBeTruthy();
    const oldSession = client.cookie
      .split('; ')
      .find((value) => value.startsWith('__Host-gather_session='));
    const oldCsrf = client.csrf;
    const rawSession = oldSession!.slice(oldSession!.indexOf('=') + 1);
    const expiredAt = new Date(Date.now() - 1_000);
    await identities.sessions.updateOne(
      { tokenDigest: digest(rawSession) },
      { $set: { absoluteExpiresAt: expiredAt, idleExpiresAt: expiredAt } },
    );
    await client.bootstrap();
    const token = await mailCode(email, 'verify-email');
    const verified = await client.send('post', '/api/auth/verify-email', { email, token });
    status(verified, 200);
    expect(Object.keys(verified.body).sort()).toEqual(['account', 'csrfToken']);
    expect(client.csrf).not.toBe(oldCsrf);
    expect(client.cookie).not.toContain(oldSession!);
    expect(verified.headers['set-cookie']).toEqual(
      expect.arrayContaining([expect.stringContaining('__Host-gather_session=')]),
    );
    status(await client.get('/api/auth/me'), 200);
    status(await client.send('post', '/api/auth/verify-email', { email, token }), 400);
    status(await client.get('/api/auth/me'), 200);
    expect(
      await app
        .get(AuditService)
        .model.countDocuments({ targetId: verified.body.account.id, action: 'account.verified' }),
    ).toBe(1);
  });
  it('rejects expired pending registration bindings and verification replay', async () => {
    const client = new Client();
    await client.bootstrap();
    const email = `verify-expired-${randomUUID()}@example.com`;
    status(
      await client.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Expired Person',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    expect(user).toBeTruthy();
    const token = await mailCode(email, 'verify-email');
    await identities.users.updateOne(
      { _id: user!._id },
      { $set: { pendingRegistrationExpiresAt: new Date(Date.now() - 1) } },
    );
    status(await client.send('post', '/api/auth/verify-email', { email, token }), 400);
    status(await client.send('post', '/api/auth/resend-verification', { email }), 202);
    status(await client.get('/api/auth/me'), 401);
  });
  it('expires an OTP, resends after cooldown, and verifies with only the replacement code', async () => {
    const client = new Client();
    await client.bootstrap();
    const email = `verify-resend-${randomUUID()}@example.com`;
    status(
      await client.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Resend Person',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    const oldToken = await mailCode(email, 'verify-email');
    await identities.tokens.updateOne(
      { userId: user!._id, purpose: 'verify-email', consumedAt: null },
      { $set: { expiresAt: new Date(Date.now() - 1), createdAt: new Date(Date.now() - 61_000) } },
    );
    status(await client.send('post', '/api/auth/verify-email', { email, token: oldToken }), 400);
    status(await client.send('post', '/api/auth/resend-verification', { email }), 202);
    const replacement = await mailCode(email, 'verify-email');
    status(await client.send('post', '/api/auth/verify-email', { email, token: replacement }), 200);
    status(await client.get('/api/auth/me'), 200);
  });
  it('serializes concurrent verification attempts to one authenticated session', async () => {
    const client = new Client();
    await client.bootstrap();
    const email = `verify-race-${randomUUID()}@example.com`;
    status(
      await client.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Race Person',
      }),
      202,
    );
    const token = await mailCode(email, 'verify-email');
    const results = await Promise.all([
      client.send('post', '/api/auth/verify-email', { email, token }),
      client.send('post', '/api/auth/verify-email', { email, token }),
    ]);
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(results.filter((result) => result.status >= 400)).toHaveLength(1);
    status(await client.get('/api/auth/me'), 200);
  });
  it('rejects role overposting, NoSQL payloads, wrong CSRF and wrong Origin', async () => {
    const client = new Client();
    await client.bootstrap();
    status(
      await client.send('post', '/api/auth/register', {
        email: 'x@example.com',
        password,
        displayName: 'Somebody',
        role: 'owner',
      }),
      400,
    );
    status(
      await client.send('post', '/api/auth/register', {
        email: { $ne: null },
        password,
        displayName: 'Somebody',
      }),
      400,
    );
    const csrf = await request(app.getHttpServer())
      .post('/api/auth/register')
      .set('Cookie', client.cookie)
      .set('Origin', origin)
      .send({ email: 'x@example.com', password, displayName: 'Somebody' });
    status(csrf, 403);
    const cross = await request(app.getHttpServer())
      .post('/api/auth/register')
      .set('Cookie', client.cookie)
      .set('Origin', 'https://evil.test')
      .set('X-CSRF-Token', client.csrf)
      .send({ email: 'x@example.com', password, displayName: 'Somebody' });
    status(cross, 403);
  });
  it('binds verification to the registering browser and supports password recovery', async () => {
    const attacker = new Client();
    await attacker.bootstrap();
    const email = `recovery-${randomUUID()}@example.com`;
    status(
      await attacker.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Pending Person',
      }),
      202,
    );
    const verify = await mailCode(email, 'verify-email');
    const duplicateBrowser = new Client();
    await duplicateBrowser.bootstrap();
    status(
      await duplicateBrowser.send('post', '/api/auth/register', {
        email,
        password: 'a different mailbox password',
        displayName: 'Duplicate Person',
      }),
      202,
    );
    status(
      await duplicateBrowser.send('post', '/api/auth/verify-email', { email, token: verify }),
      400,
    );
    const legitimate = new Client();
    await legitimate.bootstrap();
    status(await legitimate.send('post', '/api/auth/forgot-password', { email }), 202);
    const token = await mailCode(email, 'reset-password');
    status(
      await legitimate.send('post', '/api/auth/reset-password', { email, token, newPassword }),
      200,
    );
    status(await attacker.send('post', '/api/auth/login', { email, password }), 401);
    status(await legitimate.send('post', '/api/auth/login', { email, password: newPassword }), 200);
    status(await attacker.send('post', '/api/auth/verify-email', { email, token: verify }), 400);
  });
  it('accepts six-digit codes including leading zeroes with account-scoped digest lookup', async () => {
    const firstEmail = `code-first-${randomUUID()}@example.com`;
    const secondEmail = `code-second-${randomUUID()}@example.com`;
    const first = new Client();
    const second = new Client();
    await Promise.all([first.bootstrap(), second.bootstrap()]);
    for (const [client, email] of [
      [first, firstEmail],
      [second, secondEmail],
    ] as const)
      status(
        await client.send('post', '/api/auth/register', {
          email,
          password,
          displayName: 'Code Person',
        }),
        202,
      );
    const firstUser = await identities.users.findOne({ normalizedEmail: firstEmail }).lean();
    const secondUser = await identities.users.findOne({ normalizedEmail: secondEmail }).lean();
    expect(firstUser && secondUser).toBeTruthy();
    const code = '038291';
    for (const user of [firstUser!, secondUser!])
      await identities.tokens.updateOne(
        { userId: user._id, purpose: 'verify-email', consumedAt: null },
        { $set: { tokenDigest: digest(`${user._id}:verify-email:${code}`) } },
      );
    status(
      await first.send('post', '/api/auth/verify-email', {
        email: firstEmail,
        token: code,
      }),
      200,
    );
    status(
      await second.send('post', '/api/auth/verify-email', {
        email: secondEmail,
        token: code,
      }),
      200,
    );
  });
  it('limits incorrect verification attempts per account and keeps legacy long codes valid through expiry', async () => {
    const email = `guess-${randomUUID()}@example.com`;
    const client = new Client();
    await client.bootstrap();
    status(
      await client.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Guess Person',
      }),
      202,
    );
    const issuedCode = await mailCode(email, 'verify-email');
    const wrongCode = issuedCode === '000000' ? '000001' : '000000';
    for (let attempt = 0; attempt < 10; attempt += 1)
      status(await client.send('post', '/api/auth/verify-email', { email, token: wrongCode }), 400);
    status(await client.send('post', '/api/auth/verify-email', { email, token: wrongCode }), 429);

    const legacyEmail = `legacy-${randomUUID()}@example.com`;
    const legacy = new Client();
    await legacy.bootstrap();
    status(
      await legacy.send('post', '/api/auth/register', {
        email: legacyEmail,
        password,
        displayName: 'Legacy Person',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: legacyEmail }).lean();
    const legacyToken = 'A'.repeat(43);
    await identities.tokens.updateOne(
      { userId: user!._id, purpose: 'verify-email', consumedAt: null },
      { $set: { tokenDigest: digest(legacyToken) } },
    );
    status(
      await legacy.send('post', '/api/auth/verify-email', {
        email: legacyEmail,
        token: legacyToken,
      }),
      200,
    );
  });
  it('rotates sessions and CSRF on login and reauthentication and exposes no digests', async () => {
    const user = await account();
    const old = user.client.cookie;
    const oldCsrf = user.client.csrf;
    status(await user.client.send('post', '/api/auth/reauthenticate', { password }), 200);
    expect(user.client.cookie === old).toBe(false);
    expect(user.client.csrf === oldCsrf).toBe(false);
    status(await request(app.getHttpServer()).get('/api/auth/me').set('Cookie', old), 401);
    const sessions = await user.client.get('/api/auth/sessions');
    status(sessions, 200);
    expect(JSON.stringify(sessions.body)).not.toMatch(/tokenDigest|csrfSecret|passwordHash/);
    const me = await user.client.get('/api/auth/me');
    expect(Object.keys(me.body.account).sort()).toEqual([
      'displayName',
      'email',
      'id',
      'verifiedAt',
    ]);
    expect(me.headers['cache-control']).toBe('no-store');
  });
  it('keeps authenticated sessions usable through a full workday of inactivity', async () => {
    const user = await account();
    const raw = user.client.cookieValue('__Host-gather_session')!;
    const created = await identities.sessions.findOne({ tokenDigest: digest(raw) }).lean();
    expect(created).toBeTruthy();
    expect(created!.idleExpiresAt.getTime() - created!.createdAt.getTime()).toBe(
      AUTHENTICATED_SESSION_IDLE_LIFETIME_MS,
    );
    expect(created!.absoluteExpiresAt.getTime() - created!.createdAt.getTime()).toBe(
      AUTHENTICATED_SESSION_ABSOLUTE_LIFETIME_MS,
    );
    expect(AUTHENTICATED_SESSION_IDLE_LIFETIME_MS).toBeGreaterThanOrEqual(10 * 60 * 60_000);

    // Move the persisted timestamps forward by eleven hours to exercise the real auth guard
    // without waiting for wall-clock time in the integration suite.
    const simulatedLoginAt = new Date(Date.now() - 11 * 60 * 60_000);
    await identities.sessions.updateOne(
      { _id: created!._id },
      {
        $set: {
          createdAt: simulatedLoginAt,
          idleExpiresAt: new Date(
            simulatedLoginAt.getTime() + AUTHENTICATED_SESSION_IDLE_LIFETIME_MS,
          ),
          absoluteExpiresAt: new Date(
            simulatedLoginAt.getTime() + AUTHENTICATED_SESSION_ABSOLUTE_LIFETIME_MS,
          ),
        },
      },
    );
    status(await user.client.get('/api/auth/me'), 200);
    status(await user.client.send('post', '/api/auth/session/extend'), 200);

    const workspaceId = await workspace(user);
    const { ticket } = await issueTicket(user, workspaceId);
    const socket = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const readyEvent = nextSocketEvent<unknown>(socket, 'office:ready');
      await connectSocket(socket);
      const ready = officeReadySchema.parse(await readyEvent);
      const simulatedLoginAt = new Date(Date.now() - 11 * 60 * 60_000);
      await identities.sessions.updateOne(
        { _id: created!._id },
        {
          $set: {
            createdAt: simulatedLoginAt,
            idleExpiresAt: new Date(
              simulatedLoginAt.getTime() + AUTHENTICATED_SESSION_IDLE_LIFETIME_MS,
            ),
            absoluteExpiresAt: new Date(
              simulatedLoginAt.getTime() + AUTHENTICATED_SESSION_ABSOLUTE_LIFETIME_MS,
            ),
          },
        },
      );
      await new Promise((resolve) =>
        setTimeout(resolve, OFFICE_LIMITS.socketPolicyCheckIntervalMs + 500),
      );
      expect(socket.connected).toBe(true);
      const current = app
        .get(OfficeRuntimeService)
        .resync(
          ready.officeId,
          ready.workspaceId,
          user.id,
          socket.id!,
          ready.participationId,
          ready.snapshot.officeEpoch,
          ready.snapshot.stateVersion,
        );
      expect(current).toMatchObject({
        roomId: `office:${workspaceId}:${ready.officeId}`,
        snapshot: {
          participants: expect.arrayContaining([
            expect.objectContaining({ participationId: ready.participationId }),
          ]),
        },
      });
    } finally {
      socket.disconnect();
    }
  });
  it('enforces idle expiry before TTL deletion', async () => {
    const user = await account();
    const raw = user.client.cookieValue('__Host-gather_session')!;
    await identities.sessions.updateOne(
      { tokenDigest: digest(raw) },
      { $set: { idleExpiresAt: new Date(Date.now() - 1000) } },
    );
    status(await user.client.get('/api/auth/me'), 401);
    expect(await identities.sessions.countDocuments({ tokenDigest: digest(raw) })).toBe(1);
  });
  it('supersedes reset tokens and commits a concurrent reset only once', async () => {
    const user = await account();
    const a = new Client(),
      b = new Client();
    await a.bootstrap();
    await b.bootstrap();
    status(await a.send('post', '/api/auth/forgot-password', { email: user.email }), 202);
    const old = await mailCode(user.email, 'reset-password');
    status(await a.send('post', '/api/auth/forgot-password', { email: user.email }), 202);
    expect(await mailCode(user.email, 'reset-password')).toBe(old);
    // Simulate the client waiting through the resend cooldown before issuing another code.
    await identities.tokens.updateOne(
      { tokenDigest: digest(`${user.id}:reset-password:${old}`) },
      { $set: { createdAt: new Date(Date.now() - 61_000) } },
    );
    status(await a.send('post', '/api/auth/forgot-password', { email: user.email }), 202);
    const token = await mailCode(user.email, 'reset-password');
    status(
      await b.send('post', '/api/auth/reset-password', {
        email: user.email,
        token: old,
        newPassword,
      }),
      400,
    );
    const results = await Promise.all([
      a.send('post', '/api/auth/reset-password', { email: user.email, token, newPassword }),
      b.send('post', '/api/auth/reset-password', { email: user.email, token, newPassword }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    status(await user.client.get('/api/auth/me'), 401);
    status(
      await b.send('post', '/api/auth/login', { email: user.email, password: newPassword }),
      200,
    );
  });
  it('rejects expired reset tokens before TTL cleanup', async () => {
    const user = await account();
    const browser = new Client();
    await browser.bootstrap();
    status(await browser.send('post', '/api/auth/forgot-password', { email: user.email }), 202);
    const token = await mailCode(user.email, 'reset-password');
    await identities.tokens.updateOne(
      { tokenDigest: digest(`${user.id}:reset-password:${token}`) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    status(
      await browser.send('post', '/api/auth/reset-password', {
        email: user.email,
        token,
        newPassword,
      }),
      400,
    );
    expect(
      await identities.tokens.countDocuments({
        tokenDigest: digest(`${user.id}:reset-password:${token}`),
      }),
    ).toBe(1);
  });
  it('invalidates all sessions on logout-all and password change', async () => {
    const user = await account();
    const other = new Client();
    await other.bootstrap();
    status(await other.send('post', '/api/auth/login', { email: user.email, password }), 200);
    status(await user.client.send('post', '/api/auth/logout-all'), 200);
    status(await other.get('/api/auth/me'), 401);
    await user.client.bootstrap();
    status(await user.client.send('post', '/api/auth/login', { email: user.email, password }), 200);
    status(
      await user.client.send('post', '/api/auth/change-password', {
        currentPassword: password,
        newPassword,
      }),
      200,
    );
    status(await user.client.get('/api/auth/me'), 401);
    await other.bootstrap();
    status(await other.send('post', '/api/auth/login', { email: user.email, password }), 401);
    status(
      await other.send('post', '/api/auth/login', { email: user.email, password: newPassword }),
      200,
    );
  });
  it('rate limits shared scopes without permanent account status changes', async () => {
    const abuse = app.get(AbuseService);
    const key = `test-${randomUUID()}`;
    const windowMs = 24 * 60 * 60_000;
    await abuse.consume('bounded-test', key, 2, windowMs);
    await abuse.consume('bounded-test', key, 2, windowMs);
    await expect(abuse.consume('bounded-test', key, 2, windowMs)).rejects.toMatchObject({
      status: 429,
    });
  });
  it('does not let anonymous login failures from other addresses lock a victim account', async () => {
    const user = await account();
    for (const forwardedFor of [
      '198.51.100.10',
      '198.51.100.11',
      '198.51.100.12',
      '198.51.100.13',
      '198.51.100.14',
    ]) {
      const attacker = new Client();
      await attacker.bootstrap();
      status(
        await attacker.send(
          'post',
          '/api/auth/login',
          { email: user.email.toUpperCase(), password: 'incorrect password' },
          randomUUID(),
          forwardedFor,
        ),
        401,
      );
    }

    const repeatedAttacker = new Client();
    await repeatedAttacker.bootstrap();
    for (let attempt = 0; attempt < 5; attempt += 1)
      status(
        await repeatedAttacker.send(
          'post',
          '/api/auth/login',
          { email: user.email, password: 'incorrect password' },
          randomUUID(),
          '198.51.100.20',
        ),
        401,
      );
    status(
      await repeatedAttacker.send(
        'post',
        '/api/auth/login',
        { email: user.email, password: 'incorrect password' },
        randomUUID(),
        '198.51.100.20',
      ),
      429,
    );

    const legitimate = new Client();
    await legitimate.bootstrap();
    status(
      await legitimate.send(
        'post',
        '/api/auth/login',
        { email: user.email, password },
        randomUUID(),
        '203.0.113.30',
      ),
      200,
    );
  });
  it('limits reauthentication password guesses across sessions and recovers after the window', async () => {
    const user = await account();
    const secondSession = new Client();
    await secondSession.bootstrap();
    status(
      await secondSession.send('post', '/api/auth/login', { email: user.email, password }),
      200,
    );

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const client = attempt < 3 ? user.client : secondSession;
      status(
        await client.send('post', '/api/auth/reauthenticate', { password: 'incorrect password' }),
        401,
      );
    }
    status(await secondSession.send('post', '/api/auth/reauthenticate', { password }), 429);

    const now = Date.now();
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now + 16 * 60_000);
    try {
      status(await secondSession.send('post', '/api/auth/reauthenticate', { password }), 200);
    } finally {
      dateNow.mockRestore();
    }
  });
  it('limits current-password guesses on change-password', async () => {
    const user = await account();
    status(await user.client.send('post', '/api/auth/reauthenticate', { password }), 200);
    for (let attempt = 0; attempt < 5; attempt += 1)
      status(
        await user.client.send('post', '/api/auth/change-password', {
          currentPassword: 'incorrect password',
          newPassword,
        }),
        401,
      );
    status(
      await user.client.send('post', '/api/auth/change-password', {
        currentPassword: password,
        newPassword,
      }),
      429,
    );
  });
});

describe('personal desk claims', () => {
  const sockets: Socket[] = [];

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  const enter = async (
    user: Awaited<ReturnType<typeof account>>,
    desks: Awaited<ReturnType<typeof desksFor>>,
  ) => {
    const response = await user.client.send('post', `${desks.path}/join-ticket`, {
      mapVersion: desks.office.mapVersion,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    status(response, 201);
    const { ticket } = joinTicketResponseSchema.parse(response.body);
    const socket = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    sockets.push(socket);
    const readyEvent = nextSocketEvent<unknown>(socket, 'office:ready');
    await connectSocket(socket);
    const ready = officeReadySchema.parse(await readyEvent);
    const runtime = app.get(OfficeRuntimeService);
    const office = (
      runtime as unknown as {
        offices: Map<
          string,
          {
            participants: Map<string, { publicState: WorldSnapshot['participants'][number] }>;
          }
        >;
      }
    ).offices.get(ready.officeId)!;
    const local = office.participants.get(ready.participationId)!.publicState;
    const spawn = local.position;
    return {
      socket,
      ready,
      local,
      moveTo(seatId?: string) {
        const desk = desks.projection.desks.find((desk) => desk.seatId === seatId);
        local.position = desk
          ? { x: (desk.tile.tx + 0.5) * 32, y: (desk.tile.ty + 0.5) * 32 }
          : spawn;
      },
    };
  };

  const desksFor = async (user: Awaited<ReturnType<typeof account>>, workspaceId: string) => {
    const office = (await tenancy.offices.findOne({ workspaceId }).lean())!;
    const path = `/api/workspaces/${workspaceId}/offices/${office._id}`;
    const list = (viewer = user) =>
      viewer.client.get(`${path}/desks?mapVersion=${office.mapVersion}`);
    const projection = officeDesksSchema.parse((await list()).body);
    const claim = (
      actor: typeof user,
      seatId: string,
      key = randomUUID(),
      mapVersion = office.mapVersion,
    ) =>
      actor.client.send(
        'post',
        `${path}/desks/${encodeURIComponent(seatId)}/claim`,
        { mapVersion },
        key,
      );
    const release = (actor: typeof user, seatId: string, claimId: string, key = randomUUID()) =>
      actor.client.send(
        'delete',
        `${path}/desks/${encodeURIComponent(seatId)}/claims/${claimId}`,
        {
          mapVersion: office.mapVersion,
        },
        key,
      );
    return { office, path, projection, list, claim, release };
  };

  it('requires desk presence, resolves concurrent claims, and protects newer claims from old releases', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const first = await desksFor(owner, workspaceId);
    expect(first.projection.desks.length).toBeGreaterThan(2);
    expect(first.projection.desks.every(({ label }) => /^Desk \d+$/.test(label))).toBe(true);
    const [desk, second, third] = first.projection.desks.map(({ seatId }) => seatId) as [
      string,
      string,
      string,
    ];
    expect((await first.claim(owner, desk)).body.error.code).toBe('outside_desk_area');
    const people = [owner, member];
    const presences = await Promise.all(people.map((person) => enter(person, first)));
    expect((await first.claim(owner, desk)).body.error.code).toBe('outside_desk_area');
    for (const presence of presences) presence.moveTo(desk);
    const keys = [randomUUID(), randomUUID()];
    const race = await Promise.all(
      people.map((actor, index) => first.claim(actor, desk, keys[index]!)),
    );
    expect(race.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = race.findIndex(({ status }) => status === 200);
    const claimant = people[winner]!;
    const observer = people[1 - winner]!;
    expect(race[1 - winner]!.body.error.code).toBe('desk_claimed');
    const original = deskClaimSchema.parse(race[winner]!.body);
    expect((await first.claim(claimant, desk, keys[winner]!)).body).toEqual(original);

    const otherView = officeDesksSchema.parse((await first.list(observer)).body);
    expect(otherView.desks.find(({ seatId }) => seatId === desk)).toEqual({
      ...first.projection.desks[0],
      status: 'claimed',
    });
    expect((await first.release(observer, desk, original.claimId)).body).toEqual({
      released: false,
    });

    const claimantPresence = presences[winner]!;
    const observerPresence = presences[1 - winner]!;
    observerPresence.moveTo(second);
    expect((await first.claim(observer, third)).body.error.code).toBe('outside_desk_area');
    status(await first.claim(observer, second), 200);
    observerPresence.moveTo(third);
    expect((await first.claim(observer, third)).body.error.code).toBe('desk_already_claimed');

    claimantPresence.moveTo(second);
    const releaseKey = randomUUID();
    expect((await first.release(claimant, desk, original.claimId, releaseKey)).body).toEqual({
      released: true,
    });
    expect((await first.claim(claimant, desk)).body.error.code).toBe('outside_desk_area');
    claimantPresence.moveTo(desk);
    const newClaim = deskClaimSchema.parse((await first.claim(claimant, desk)).body);
    expect(newClaim.claimId).not.toBe(original.claimId);
    expect((await first.release(claimant, desk, original.claimId, releaseKey)).body).toEqual({
      released: true,
    });
    expect((await first.release(claimant, desk, original.claimId)).body).toEqual({
      released: false,
    });
    expect((await first.claim(claimant, desk)).body).toEqual(newClaim);

    status(await claimant.client.send('post', '/api/auth/logout', {}), 200);
    status(await first.list(claimant), 401);
    await claimant.client.bootstrap();
    status(
      await claimant.client.send('post', '/api/auth/login', { email: claimant.email, password }),
      200,
    );
    expect(officeDesksSchema.parse((await first.list(claimant)).body).desks).toContainEqual(
      expect.objectContaining({ seatId: desk, status: 'yours', claimId: newClaim.claimId }),
    );

    const otherWorkspaceId = await workspace(owner);
    const other = await desksFor(owner, otherWorkspaceId);
    expect(other.projection.desks.every(({ status }) => status === 'available')).toBe(true);
    status(await other.list(member), 403);
    status(
      await owner.client.get(
        `/api/workspaces/${otherWorkspaceId}/offices/${first.office._id}/desks?mapVersion=${first.office.mapVersion}`,
      ),
      404,
    );
    status(await first.claim(owner, desk, randomUUID(), commonsManifest.mapVersion), 409);
    expect((await first.claim(owner, 'not-a-desk')).body.error.code).toBe('desk_unavailable');

    status(
      await owner.client.send('delete', `/api/workspaces/${workspaceId}/members/${member.id}`),
      200,
    );
    status(await first.list(member), 403);
    expect(await tenancy.deskClaims.countDocuments({ workspaceId, userId: member.id })).toBe(0);
    expect(await tenancy.deskClaims.countDocuments({ workspaceId, userId: owner.id })).toBe(1);
  });

  it('re-enters at a valid claimed desk after signing into a new session', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const desks = await desksFor(owner, workspaceId);
    const desk = desks.projection.desks[0]!;
    const firstEntry = await enter(owner, desks);
    firstEntry.moveTo(desk.seatId);
    const claim = deskClaimSchema.parse((await desks.claim(owner, desk.seatId)).body);

    const runtime = app.get(OfficeRuntimeService);
    firstEntry.socket.disconnect();
    await vi.waitFor(() => expect(runtime.hasOffice(desks.office._id)).toBe(false));
    status(await owner.client.send('post', '/api/auth/logout', {}), 200);
    await owner.client.bootstrap();
    status(
      await owner.client.send('post', '/api/auth/login', { email: owner.email, password }),
      200,
    );

    const nextEntry = await enter(owner, desks);
    const expectedPosition = {
      x: (desk.tile.tx + 0.5) * 32,
      y: (desk.tile.ty + 0.5) * 32,
    };
    expect(nextEntry.local).toMatchObject({ seatId: desk.seatId, position: expectedPosition });
    expect(nextEntry.ready.snapshot.seats).toContainEqual({
      seatId: desk.seatId,
      occupantParticipationId: nextEntry.ready.participationId,
    });
    expect(officeDesksSchema.parse((await desks.list(owner)).body).desks).toContainEqual(
      expect.objectContaining({ seatId: desk.seatId, status: 'yours', claimId: claim.claimId }),
    );

    const visitor = await account();
    await join(owner, workspaceId, visitor);
    const visitorEntry = await enter(visitor, desks);
    const map = trustedOfficeMap(
      desks.office.mapVersion,
      desks.office.publishedLayout,
      desks.office.publishedPreset,
    )!;
    expect(visitorEntry.local.seatId).toBeNull();
    expect(pixelToTile(visitorEntry.local.position)).toEqual(pixelToTile(map.manifest.spawn));
  });

  it('keeps retained seat IDs and clears retired desks only when a new layout is published', async () => {
    const owner = await account();
    const member = await account();
    const legacy = await desksFor(owner, await workspace(owner, 2));
    expect(legacy.projection.desks).toEqual([]);

    const created = await owner.client.send('post', '/api/workspaces', {
      name: 'Desk layout lifecycle',
      slug: `desk-layout-${randomUUID()}`,
      officeTemplate: 'svg',
    });
    status(created, 201);
    const workspaceId = String(created.body.workspace.id);
    await join(owner, workspaceId, member);
    const initial = await desksFor(owner, workspaceId);
    const layout = workspaceLayoutSnapshotSchema.parse(
      (await owner.client.get(`${initial.path}/layout`)).body,
    );
    const template = layout.placements.find(({ templateId }) => templateId === 'desks')!;
    const added = {
      ...template,
      id: 'desks-2',
      origin: { tx: 30, ty: template.origin.ty },
    };
    const save = (placements: typeof layout.placements, expectedRevision: number) =>
      owner.client.send('patch', `${initial.path}/layout`, {
        placements,
        expectedRevision,
        confirmReplacement: true,
      });
    const publish = (expectedRevision: number) =>
      owner.client.send('post', `${initial.path}/layout/publish`, { expectedRevision });

    let saved = await save([...layout.placements, added], layout.revision);
    status(saved, 200);
    status(await publish(Number(saved.body.revision)), 200);
    const expanded = await desksFor(owner, workspaceId);
    const kept = expanded.projection.desks.find(({ seatId }) =>
      seatId.startsWith('desks-furniture'),
    )!;
    const removed = expanded.projection.desks.find(({ seatId }) =>
      seatId.startsWith('desks-2-furniture'),
    )!;
    const ownerPresence = await enter(owner, expanded);
    const memberPresence = await enter(member, expanded);
    ownerPresence.moveTo(kept.seatId);
    memberPresence.moveTo(removed.seatId);
    const ownerClaim = deskClaimSchema.parse((await expanded.claim(owner, kept.seatId)).body);
    status(await expanded.claim(member, removed.seatId), 200);
    ownerPresence.socket.disconnect();
    memberPresence.socket.disconnect();
    await vi.waitFor(() =>
      expect(app.get(OfficeRuntimeService).hasOffice(expanded.office._id)).toBe(false),
    );

    const expandedLayout = workspaceLayoutSnapshotSchema.parse(
      (await owner.client.get(`${initial.path}/layout`)).body,
    );
    saved = await save(layout.placements, expandedLayout.revision);
    status(saved, 200);
    expect(await tenancy.deskClaims.countDocuments({ workspaceId })).toBe(2);
    status(await publish(Number(saved.body.revision)), 200);
    const retired = await desksFor(owner, workspaceId);
    expect(retired.projection.desks).toContainEqual({
      ...kept,
      status: 'yours',
      claimId: ownerClaim.claimId,
    });
    expect(retired.projection.desks.map(({ seatId }) => seatId)).not.toContain(removed.seatId);
    expect(await tenancy.deskClaims.countDocuments({ workspaceId })).toBe(1);
    status(await expanded.list(owner), 409);
  });
});

describe('shareable workspace invitation links', () => {
  const issuePath = (id: string) => `/api/workspaces/${id}/invite-link`;
  const acceptPath = '/api/invite-links/accept';
  const tokenFor = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get('token')!;

  it('lets authorized admins manage one URL, preserves roles and prevents public re-entry after removal', async () => {
    const owner = await account();
    const one = await account();
    const two = await account();
    const id = await workspace(owner);
    const path = issuePath(id);
    status(await one.client.get(path), 403);
    expect((await owner.client.get(path)).body).toEqual({ status: 'inactive', generation: null });
    const key = randomUUID();
    const issue = { expectedGeneration: null };
    const created = await owner.client.send('put', path, issue, key);
    status(created, 200);
    expect((await owner.client.send('put', path, issue, key)).body).toEqual(created.body);
    expect((await owner.client.get(path)).body).toEqual(created.body);
    expect(created.headers['cache-control']).toBe('no-store');
    const { url, generation } = created.body;
    const token = tokenFor(url);
    expect(new URL(url)).toMatchObject({ origin, pathname: '/invitations/join', search: '' });
    const stored = await tenancy.inviteLinks
      .findById(id)
      .select('+sealedToken +tokenDigest')
      .lean();
    expect(JSON.stringify(stored)).not.toContain(token);
    const preview = await one.client.send('post', '/api/invite-links/preview', { token });
    status(preview, 200);
    expect(preview.body).toEqual({ workspaceName: expect.any(String) });
    expect(await tenancy.memberships.exists({ workspaceId: id, userId: one.id })).toBeNull();
    const requestKey = randomUUID();
    const admitted = await one.client.send('post', acceptPath, { token }, requestKey);
    status(admitted, 200);
    expect(admitted.body.workspace).toMatchObject({ id, role: 'member', memberCount: 2 });
    status(await two.client.send('post', acceptPath, { token }), 200);
    expect((await owner.client.send('post', acceptPath, { token })).body.workspace).toMatchObject({
      role: 'owner',
      memberCount: 3,
    });
    status(await one.client.get(path), 403);
    status(
      await owner.client.send('patch', `/api/workspaces/${id}/members/${two.id}/role`, {
        role: 'admin',
      }),
      200,
    );
    expect((await two.client.get(path)).body).toEqual(created.body);
    const replacement = await two.client.send('put', path, { expectedGeneration: generation });
    status(replacement, 200);
    expect(replacement.body.url).not.toBe(url);
    status(await owner.client.send('delete', path, { expectedGeneration: generation }), 409);
    status(await one.client.send('post', acceptPath, { token }), 400);
    status(await one.client.send('post', acceptPath, { token }, requestKey), 200);
    status(await two.client.send('delete', `/api/workspaces/${id}/members/${one.id}`), 200);
    const current = tokenFor(replacement.body.url);
    const removed = await one.client.send('post', acceptPath, { token: current });
    status(removed, 403);
    expect(removed.body.error.code).toBe('workspace_membership_revoked');
    status(await one.client.send('post', acceptPath, { token }, requestKey), 400);
    expect(
      (await two.client.get(`/api/workspaces/${id}/removed-members`)).body.members,
    ).toMatchObject([{ userId: one.id }]);
    status(
      await two.client.send('post', `/api/workspaces/${id}/removed-members/${one.id}/restore`),
      200,
    );
    expect(
      (await one.client.send('post', acceptPath, { token: current })).body.workspace,
    ).toMatchObject({ role: 'member', memberCount: 3 });
    const disabled = await owner.client.send('delete', path, {
      expectedGeneration: replacement.body.generation,
    });
    status(disabled, 200);
    expect(disabled.body).toEqual({ status: 'disabled', generation: replacement.body.generation });
    expect(
      (await tenancy.inviteLinks.findById(id).select('+sealedToken').lean())?.sealedToken,
    ).toBeUndefined();
    status(await one.client.send('post', acceptPath, { token: current }), 400);
    status(
      await owner.client.send('patch', `/api/workspaces/${id}/members/${two.id}/role`, {
        role: 'member',
      }),
      200,
    );
    status(await two.client.send('put', path, { expectedGeneration: generation }), 403);
  });

  it('serializes admission at the workspace capacity limit and rejects an expired link', async () => {
    const owner = await account();
    const one = await account();
    const two = await account();
    const id = await workspace(owner);
    const created = await owner.client.send('put', issuePath(id), { expectedGeneration: null });
    status(created, 200);
    const token = tokenFor(created.body.url);
    await tenancy.workspaces.updateOne({ _id: id }, { $set: { memberCount: 29 } });
    const race = await Promise.all(
      [one.client, two.client].map((client) => client.send('post', acceptPath, { token })),
    );
    expect(race.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(race.find(({ status }) => status === 409)?.body.error.code).toBe('workspace_full');
    expect((await tenancy.workspaces.findById(id).lean())?.memberCount).toBe(30);
    expect(await tenancy.memberships.countDocuments({ workspaceId: id, status: 'active' })).toBe(2);
    await tenancy.inviteLinks.updateOne(
      { _id: id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    status(await one.client.send('post', '/api/invite-links/preview', { token }), 400);
    expect((await owner.client.get(issuePath(id))).body).toEqual({
      status: 'expired',
      generation: created.body.generation,
    });
  });

  it('does not double-count simultaneous admissions and stops new joins after disable', async () => {
    const owner = await account();
    const one = await account();
    const two = await account();
    const id = await workspace(owner);
    const path = issuePath(id);
    const created = await owner.client.send('put', path, { expectedGeneration: null });
    status(created, 200);
    const token = tokenFor(created.body.url);
    const duplicate = await Promise.all([
      one.client.send('post', acceptPath, { token }),
      one.client.send('post', acceptPath, { token }),
    ]);
    expect(duplicate.map((response) => response.status)).toEqual([200, 200]);
    expect((await tenancy.workspaces.findById(id).lean())?.memberCount).toBe(2);
    const [disabled, admission] = await Promise.all([
      owner.client.send('delete', path, { expectedGeneration: created.body.generation }),
      two.client.send('post', acceptPath, { token }),
    ]);
    status(disabled, 200);
    expect([200, 400]).toContain(admission.status);
    const count = admission.status === 200 ? 3 : 2;
    expect((await tenancy.workspaces.findById(id).lean())?.memberCount).toBe(count);
    expect(await tenancy.memberships.countDocuments({ workspaceId: id, status: 'active' })).toBe(
      count,
    );
    status(await two.client.send('post', acceptPath, { token }), 400);
  });
});

describe('company roles and isolation', () => {
  it('revokes and fully deletes an owned workspace while preserving members’ other workspaces', async () => {
    const owner = await account();
    const member = await account();
    const admin = await account();
    const otherOwner = await account();
    const workspaceId = await workspace(owner);
    const otherWorkspaceId = await workspace(otherOwner);
    const invitation = await invite(owner, workspaceId, member);
    await join(owner, workspaceId, member);
    await join(owner, workspaceId, admin);
    await join(otherOwner, otherWorkspaceId, member);
    status(await owner.client.send('post', '/api/auth/reauthenticate', { password }), 200);
    status(
      await owner.client.send('patch', `/api/workspaces/${workspaceId}/members/${admin.id}/role`, {
        role: 'admin',
      }),
      200,
    );
    status(await admin.client.send('delete', `/api/workspaces/${workspaceId}`), 403);
    status(await otherOwner.client.send('delete', `/api/workspaces/${workspaceId}`), 403);
    expect((await admin.client.get('/api/workspaces/owned')).body.workspaces).toEqual([]);
    const { ticket, office } = await issueTicket(member, workspaceId);
    const staleTicket = (await issueTicket(admin, workspaceId)).ticket;
    const layoutPath = `/api/workspaces/${workspaceId}/offices/${office._id}/layout`;
    const draft = workspaceLayoutSnapshotSchema.parse((await owner.client.get(layoutPath)).body);
    status(
      await owner.client.send('patch', layoutPath, {
        placements: draft.placements,
        expectedRevision: draft.revision,
      }),
      200,
    );
    expect(
      await tenancy.operations.countDocuments({
        workspaceId,
        'result.placements': { $exists: true },
      }),
    ).toBe(1);
    const liveSocket = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent<unknown>(liveSocket, 'office:ready');
      await connectSocket(liveSocket);
      await ready;
      const accessEnded = nextSocketEvent<Record<string, unknown>>(
        liveSocket,
        'office:access-ended',
      );
      const officeRecord = await tenancy.offices.findOne({ workspaceId }).lean();
      expect(officeRecord).toBeTruthy();
      const now = new Date();
      await app.get(ConversationModels).messages.create({
        _id: randomUUID(),
        workspaceId,
        officeId: officeRecord!._id,
        senderId: member.id,
        senderName: 'Test Person',
        clientMessageId: randomUUID(),
        text: 'workspace scoped message',
        createdAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
      });

      status(await member.client.send('delete', `/api/workspaces/${workspaceId}`), 403);
      const key = randomUUID();
      const started = await owner.client.send('delete', `/api/workspaces/${workspaceId}`, {}, key);
      status(started, 202);
      expect(started.body.status).toBe('pending');
      const retry = await owner.client.send('delete', `/api/workspaces/${workspaceId}`, {}, key);
      status(retry, 202);
      expect(retry.body.deletionId).toBe(started.body.deletionId);
      status(await member.client.get(`/api/workspaces/${workspaceId}`), 403);
      await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
      status(await admin.client.get(`/api/workspaces/${workspaceId}/offices/${office._id}`), 403);
      const rejected = officeSocket({
        ticket: staleTicket,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      try {
        await expect(connectSocket(rejected)).rejects.toThrow();
      } finally {
        rejected.disconnect();
      }
      status(
        await member.client.send('post', '/api/invitations/accept', { token: invitation.token }),
        400,
      );
      expect(
        (await member.client.get('/api/workspaces')).body.workspaces.map(
          (row: { id: string }) => row.id,
        ),
      ).toEqual([otherWorkspaceId]);

      await tenancy.deletions.updateOne(
        { _id: started.body.deletionId },
        { $set: { requestedAt: new Date(Date.now() - 11_000) } },
      );
      await vi.waitFor(
        async () => {
          expect((await tenancy.deletions.findById(started.body.deletionId).lean())?.status).toBe(
            'complete',
          );
        },
        { timeout: 7500, interval: 100 },
      );

      expect(await tenancy.workspaces.exists({ _id: workspaceId })).toBeNull();
      expect(await tenancy.operations.countDocuments({ workspaceId })).toBe(0);
      expect(
        await app
          .get(AuditService)
          .model.countDocuments({ workspaceId, action: 'workspace.deletion_requested' }),
      ).toBe(1);
      expect(await tenancy.offices.countDocuments({ workspaceId })).toBe(0);
      expect(await tenancy.memberships.countDocuments({ workspaceId })).toBe(0);
      expect(await tenancy.invitations.countDocuments({ workspaceId })).toBe(0);
      expect(await app.get(ConversationModels).messages.countDocuments({ workspaceId })).toBe(0);
      expect(await app.get(ConversationModels).scopedMessages.countDocuments({ workspaceId })).toBe(
        0,
      );
      expect((await identities.users.findById(owner.id).lean())?.ownedWorkspaceCount).toBe(0);
      expect((await identities.users.findById(member.id).lean())?.status).toBe('active');
      const completedRetry = await owner.client.send('delete', `/api/workspaces/${workspaceId}`);
      status(completedRetry, 202);
      expect(completedRetry.body).toEqual({
        deletionId: started.body.deletionId,
        status: 'complete',
      });
      expect((await owner.client.get('/api/workspaces/owned')).body.workspaces).toEqual([]);
      expect(
        (await owner.client.get(`/api/workspaces/deletions/${started.body.deletionId}`)).body
          .status,
      ).toBe('complete');
      status(
        await otherOwner.client.get(`/api/workspaces/deletions/${started.body.deletionId}`),
        404,
      );
      expect(
        await outbox.model.exists({
          subjectId: invitation.id,
          state: { $in: ['pending', 'queued'] },
        }),
      ).toBeNull();
    } finally {
      liveSocket.disconnect();
    }
  });

  it('rejects deletion by a former owner after ownership changes', async () => {
    const owner = await account();
    const nextOwner = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, nextOwner);
    status(
      await owner.client.send('post', `/api/workspaces/${workspaceId}/transfer-ownership`, {
        userId: nextOwner.id,
      }),
      200,
    );
    status(await owner.client.send('delete', `/api/workspaces/${workspaceId}`), 403);
    status(await nextOwner.client.send('delete', `/api/workspaces/${workspaceId}`), 202);
  });

  it('never purges an active workspace for an inconsistent cleanup job', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const jobId = randomUUID();
    await tenancy.deletions.create({
      _id: jobId,
      workspaceId,
      ownerId: owner.id,
      status: 'pending',
      requestedAt: new Date(Date.now() - 11_000),
      completedAt: null,
    });
    try {
      await vi.waitFor(
        async () => {
          expect((await tenancy.deletions.findById(jobId).lean())?.lastAttemptAt).toBeInstanceOf(
            Date,
          );
        },
        { timeout: 10_000, interval: 100 },
      );
      status(await owner.client.get(`/api/workspaces/${workspaceId}`), 200);
      expect(await tenancy.offices.exists({ workspaceId })).not.toBeNull();
      expect((await tenancy.deletions.findById(jobId).lean())?.status).toBe('pending');
    } finally {
      await tenancy.deletions.deleteOne({ _id: jobId });
    }
  });

  it('serializes competing owner transfer and workspace deletion', async () => {
    const owner = await account();
    const nextOwner = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, nextOwner);
    const workspacePath = `/api/workspaces/${workspaceId}`;
    const [transfer, deletion] = await Promise.all([
      owner.client.send('post', `${workspacePath}/transfer-ownership`, { userId: nextOwner.id }),
      owner.client.send('delete', workspacePath),
    ]);
    const updated = await tenancy.workspaces.findById(workspaceId).lean();
    if (transfer.status === 200) {
      status(deletion, 403);
      expect(updated).toMatchObject({ ownerId: nextOwner.id, status: 'active' });
      expect(await tenancy.deletions.countDocuments({ workspaceId })).toBe(0);
    } else {
      status(transfer, 403);
      status(deletion, 202);
      expect(updated).toMatchObject({ ownerId: owner.id, status: 'deleting' });
      expect(await tenancy.deletions.countDocuments({ workspaceId, ownerId: owner.id })).toBe(1);
    }
  });

  it('paginates past 100 active workspaces in stable order while respecting current membership', async () => {
    const member = await account();
    const unrelated = await account();
    const createdAt = new Date();
    const rows = Array.from({ length: 105 }, (_, index) => {
      const id = randomUUID();
      return {
        _id: id,
        name: `Workspace ${index}`,
        slug: `workspace-${id}`,
        ownerId: unrelated.id,
        status: index === 103 ? ('suspended' as const) : ('active' as const),
        policyVersion: 1,
        memberCount: 2,
        createdAt,
      };
    });
    await tenancy.workspaces.insertMany(rows);
    await tenancy.memberships.insertMany(
      rows.map(({ _id }, index) => ({
        _id: randomUUID(),
        workspaceId: _id,
        userId: member.id,
        role: 'member' as const,
        status: index === 104 ? ('revoked' as const) : ('active' as const),
        policyVersion: 1,
        joinedAt: createdAt,
      })),
    );
    const orderedIds = rows
      .slice(0, 103)
      .map(({ _id }) => _id)
      .sort();
    const first = await member.client.get('/api/workspaces?after=first');
    status(first, 200);
    const page = workspacesResponseSchema.parse(first.body);
    expect(page.workspaces.map(({ id }) => id)).toEqual(orderedIds.slice(0, 100));
    expect(page.nextCursor).toBeDefined();
    const legacy = await member.client.get('/api/workspaces');
    status(legacy, 200);
    expect(legacy.body).toEqual({ workspaces: page.workspaces });

    const removed = orderedIds[101]!;
    await tenancy.memberships.updateOne(
      { userId: member.id, workspaceId: removed },
      { $set: { status: 'revoked' } },
    );
    const nextPath = `/api/workspaces?after=${page.nextCursor}`;
    const next = await member.client.get(nextPath);
    status(next, 200);
    expect(workspacesResponseSchema.parse(next.body).workspaces.map(({ id }) => id)).toEqual([
      orderedIds[100],
      orderedIds[102],
    ]);
    expect(next.body).not.toHaveProperty('nextCursor');
    const isolated = await unrelated.client.get(nextPath);
    status(isolated, 200);
    expect(isolated.body).toEqual({ workspaces: [] });
    status(await member.client.get('/api/workspaces?after=not-a-cursor'), 400);
  });

  it('matches strict public contracts on real account, tenant, invitation and session responses', async () => {
    const owner = await account();
    const created = await owner.client.send('post', '/api/workspaces', {
      name: 'Contract Company',
      slug: `contract-${randomUUID()}`,
    });
    status(created, 201);
    const id = workspaceResponseSchema.parse(created.body).workspace.id;
    const me = await owner.client.get('/api/auth/me');
    status(me, 200);
    accountResponseSchema.parse(me.body);
    const list = await owner.client.get('/api/workspaces');
    status(list, 200);
    workspacesResponseSchema.parse(list.body);
    const detail = await owner.client.get(`/api/workspaces/${id}`);
    status(detail, 200);
    officeWorkspaceDetailResponseSchema.parse(detail.body);
    expect(detail.body.workspace.officeId).toEqual(expect.any(String));
    const members = await owner.client.get(`/api/workspaces/${id}/members`);
    status(members, 200);
    membersResponseSchema.parse(members.body);
    const invited = await owner.client.send('post', `/api/workspaces/${id}/invitations`, {
      email: 'contract-recipient@example.com',
    });
    status(invited, 201);
    invitationResponseSchema.parse(invited.body);
    const invitations = await owner.client.get(`/api/workspaces/${id}/invitations`);
    status(invitations, 200);
    invitationsResponseSchema.parse(invitations.body);
    const sessions = await owner.client.get('/api/auth/sessions');
    status(sessions, 200);
    sessionsResponseSchema.parse(sessions.body);
    const extended = await owner.client.send('post', '/api/auth/session/extend');
    status(extended, 200);
    extendSessionResponseSchema.parse(extended.body);
  });

  it('enforces workspace-scoped Owner and Admin permissions through real transactions', async () => {
    const owner = await account();
    const admin = await account();
    const ordinary = await account();
    const secondAdmin = await account();
    const invited = await account();
    const outsider = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, admin);
    await join(owner, workspaceId, ordinary);
    await join(owner, workspaceId, secondAdmin);
    const memberPath = `/api/workspaces/${workspaceId}/members`;
    const rolePath = (userId: string) => `${memberPath}/${userId}/role`;

    const adminMembershipBefore = await tenancy.memberships
      .findOne({ workspaceId, userId: admin.id, status: 'active' })
      .lean();
    expect(adminMembershipBefore?.role).toBe('member');
    const ownerSession = await identities.sessions
      .findOne({ userId: owner.id, revokedAt: null })
      .lean();
    expect(ownerSession).toBeTruthy();
    await identities.sessions.updateOne(
      { _id: ownerSession!._id },
      { $set: { reauthenticatedAt: new Date(Date.now() - 11 * 60_000) } },
    );
    const needsReauthentication = await owner.client.send('patch', rolePath(admin.id), {
      role: 'admin',
    });
    status(needsReauthentication, 403);
    expect(needsReauthentication.body.error.code).toBe('reauthentication_required');

    status(await owner.client.send('post', '/api/auth/reauthenticate', { password }), 200);
    const promotionKey = randomUUID();
    const promoted = await owner.client.send(
      'patch',
      rolePath(admin.id),
      { role: 'admin' },
      promotionKey,
    );
    status(promoted, 200);
    expect(updateWorkspaceMemberRoleResponseSchema.parse(promoted.body)).toEqual({
      member: { userId: admin.id, role: 'admin' },
    });
    expect(
      await owner.client.send('patch', rolePath(admin.id), { role: 'admin' }, promotionKey),
    ).toMatchObject({ body: promoted.body });
    const adminMembership = await tenancy.memberships
      .findOne({ workspaceId, userId: admin.id, status: 'active' })
      .lean();
    expect(adminMembership).toMatchObject({ role: 'admin' });
    expect(adminMembership!.membershipGrantId).not.toBe(adminMembershipBefore!.membershipGrantId);
    const workspaces = await admin.client.get('/api/workspaces');
    status(workspaces, 200);
    expect(workspaces.body.workspaces).toContainEqual(
      expect.objectContaining({ id: workspaceId, role: 'admin' }),
    );
    const workspaceDetail = await admin.client.get(`/api/workspaces/${workspaceId}`);
    status(workspaceDetail, 200);
    expect(workspaceDetail.body.workspace.role).toBe('admin');
    const members = await admin.client.get(memberPath);
    status(members, 200);
    expect(membersResponseSchema.parse(members.body).members).toContainEqual(
      expect.objectContaining({ userId: admin.id, role: 'admin' }),
    );
    expect(
      await app
        .get(AuditService)
        .model.findOne({
          workspaceId,
          actorId: owner.id,
          targetId: admin.id,
          action: 'membership.role_changed.member_to_admin',
        })
        .lean(),
    ).toBeTruthy();

    const forbiddenOwnerRole = await owner.client.send('patch', rolePath(ordinary.id), {
      role: 'owner',
    });
    status(forbiddenOwnerRole, 400);
    status(await admin.client.send('patch', rolePath(ordinary.id), { role: 'admin' }), 403);
    status(await admin.client.send('patch', rolePath(admin.id), { role: 'member' }), 403);
    status(
      await admin.client.send('patch', `/api/workspaces/${workspaceId}`, {
        name: 'Admin cannot rename',
        expectedRevision: 0,
      }),
      403,
    );
    status(
      await admin.client.send('post', `/api/workspaces/${workspaceId}/transfer-ownership`, {
        userId: secondAdmin.id,
      }),
      403,
    );

    const revokeInvite = await admin.client.send(
      'post',
      `/api/workspaces/${workspaceId}/invitations`,
      {
        email: 'revoke-this@example.test',
      },
    );
    status(revokeInvite, 201);
    const pendingInvitations = await admin.client.get(`/api/workspaces/${workspaceId}/invitations`);
    status(pendingInvitations, 200);
    expect(invitationsResponseSchema.parse(pendingInvitations.body).invitations).toContainEqual(
      expect.objectContaining({ id: revokeInvite.body.invitation.id, status: 'pending' }),
    );
    status(
      await admin.client.send(
        'delete',
        `/api/workspaces/${workspaceId}/invitations/${revokeInvite.body.invitation.id}`,
      ),
      200,
    );

    const invitation = await invite(admin, workspaceId, invited);
    status(
      await invited.client.send('post', '/api/invitations/accept', { token: invitation.token }),
      200,
    );
    const joined = await tenancy.memberships
      .findOne({ workspaceId, userId: invited.id, status: 'active' })
      .lean();
    expect(joined?.role).toBe('member');
    status(await owner.client.send('patch', rolePath(secondAdmin.id), { role: 'admin' }), 200);
    status(await admin.client.send('delete', `${memberPath}/${secondAdmin.id}`), 403);
    const ownerRemoval = await admin.client.send('delete', `${memberPath}/${owner.id}`);
    status(ownerRemoval, 409);
    expect(ownerRemoval.body.error.code).toBe('owner_transfer_required');
    status(await ordinary.client.get(`/api/workspaces/${workspaceId}/invitations`), 403);
    status(
      await ordinary.client.send('post', `/api/workspaces/${workspaceId}/invitations`, {
        email: 'unauthorized@example.test',
      }),
      403,
    );
    status(await ordinary.client.send('delete', `${memberPath}/${invited.id}`), 403);
    status(await outsider.client.get(memberPath), 403);

    const removed = await admin.client.send('delete', `${memberPath}/${invited.id}`);
    status(removed, 200);
    expect(
      await tenancy.memberships.findOne({ workspaceId, userId: invited.id }).lean(),
    ).toMatchObject({ status: 'revoked', role: 'member' });

    const demotionKey = randomUUID();
    const demoted = await owner.client.send(
      'patch',
      rolePath(admin.id),
      { role: 'member' },
      demotionKey,
    );
    status(demoted, 200);
    expect(updateWorkspaceMemberRoleResponseSchema.parse(demoted.body).member.role).toBe('member');
    status(await admin.client.get(`/api/workspaces/${workspaceId}/invitations`), 403);
    status(await admin.client.send('post', `/api/workspaces/${workspaceId}/leave`, {}), 200);
    const owners = await tenancy.memberships.countDocuments({
      workspaceId,
      status: 'active',
      role: 'owner',
    });
    expect(owners).toBe(1);
  });

  it('creates versioned room-count layouts and applies owner-only revision-safe space settings', async () => {
    const owner = await account();
    const member = await account();
    const stranger = await account();
    const workspaceId = await workspace(owner, 20);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    expect(office).toBeTruthy();
    const officeId = office!._id;
    const path = `/api/workspaces/${workspaceId}`;
    const officePath = `${path}/offices/${officeId}`;

    let detail = await owner.client.get(path);
    status(detail, 200);
    expect(officeWorkspaceDetailResponseSchema.parse(detail.body).workspace).toMatchObject({
      roomCount: 20,
      revision: 0,
    });
    const initialMap = await owner.client.get(officePath);
    status(initialMap, 200);
    expect(officeBootstrapResponseSchema.parse(initialMap.body)).toMatchObject({
      manifest: { mapId: 'workspace', roomCount: 20 },
      geometry: {
        zones: expect.arrayContaining([expect.objectContaining({ zoneId: 'workspace-room-020' })]),
      },
    });
    expect(initialMap.body.geometry.zones).toHaveLength(20);

    await join(owner, workspaceId, member);
    status(
      await member.client.send('patch', path, { name: 'Forbidden', expectedRevision: 0 }),
      403,
    );
    status(
      await member.client.send('patch', `${officePath}/rooms`, {
        roomCount: 3,
        expectedRevision: 0,
      }),
      403,
    );
    status(
      await stranger.client.send('patch', path, { name: 'Foreign', expectedRevision: 0 }),
      403,
    );

    const renameKey = randomUUID();
    const renamed = await owner.client.send(
      'patch',
      path,
      { name: 'New display name', expectedRevision: 0 },
      renameKey,
    );
    status(renamed, 200);
    expect(renamed.body).toMatchObject({ name: 'New display name', revision: 1 });
    expect(
      await owner.client.send(
        'patch',
        path,
        { name: 'New display name', expectedRevision: 0 },
        renameKey,
      ),
    ).toMatchObject({ body: renamed.body });
    const conflict = await owner.client.send('patch', path, {
      name: 'Stale overwrite',
      expectedRevision: 0,
    });
    status(conflict, 409);
    expect(conflict.body.error.code).toBe('revision_conflict');

    const membership = await tenancy.memberships
      .findOne({ workspaceId, userId: member.id, status: 'active' })
      .lean();
    const session = await identities.sessions
      .findOne({ userId: member.id, kind: 'authenticated', revokedAt: null })
      .lean();
    expect(membership).toBeTruthy();
    expect(session).toBeTruthy();
    const runtime = app.get(OfficeRuntimeService);
    const socketId = `room-count-test-${randomUUID()}`;
    const reservation = runtime.reserve(
      {
        userId: member.id,
        displayName: 'Member',
        sessionId: session!._id,
        membershipGrantId: membership!.membershipGrantId!,
        workspaceId,
        officeId,
        officeEpoch: app.get(OfficeEpochRegistry).forOffice(officeId),
        mapVersion: office!.mapVersion,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      },
      socketId,
    );
    const occupiedUpdate = await owner.client.send('patch', `${officePath}/rooms`, {
      roomCount: 25,
      expectedRevision: 1,
    });
    status(occupiedUpdate, 409);
    expect(occupiedUpdate.body.error.code).toBe('office_in_use');
    runtime.release(officeId, workspaceId, member.id, socketId, reservation.participationId);

    const roomKey = randomUUID();
    const changedRooms = await owner.client.send(
      'patch',
      `${officePath}/rooms`,
      { roomCount: 25, expectedRevision: 1 },
      roomKey,
    );
    status(changedRooms, 200);
    expect(changedRooms.body).toMatchObject({ roomCount: 25, revision: 2 });
    expect(
      await owner.client.send(
        'patch',
        `${officePath}/rooms`,
        { roomCount: 25, expectedRevision: 1 },
        roomKey,
      ),
    ).toMatchObject({ body: changedRooms.body });
    detail = await owner.client.get(path);
    expect(officeWorkspaceDetailResponseSchema.parse(detail.body).workspace).toMatchObject({
      name: 'New display name',
      roomCount: 25,
      revision: 2,
    });
    const updatedMap = await owner.client.get(officePath);
    status(updatedMap, 200);
    expect(officeBootstrapResponseSchema.parse(updatedMap.body)).toMatchObject({
      manifest: { mapId: 'workspace', roomCount: 25 },
    });
    expect(updatedMap.body.geometry.zones).toHaveLength(25);
    expect(updatedMap.body.geometry.zones[19]).toMatchObject({
      zoneId: 'workspace-room-020',
      bounds: initialMap.body.geometry.zones[19].bounds,
    });
  });

  it('creates distinct workspace presets and requires confirmation before replacing or reducing a layout', async () => {
    const owner = await account();
    const create = async (officeTemplate: 'startup' | 'corporate', privateOfficeCount: number) => {
      const response = await owner.client.send('post', '/api/workspaces', {
        name: officeTemplate,
        slug: `preset-${randomUUID()}`,
        officeTemplate,
        privateOfficeCount,
      });
      status(response, 201);
      const workspaceId = workspaceResponseSchema.parse(response.body).workspace.id;
      const office = await tenancy.offices.findOne({ workspaceId }).lean();
      if (!office) throw new Error('Office missing');
      return `/api/workspaces/${workspaceId}/offices/${office._id}`;
    };
    const startupPath = await create('startup', 10);
    const corporatePath = await create('corporate', 12);
    const read = async (path: string) => {
      const response = await owner.client.get(path);
      status(response, 200);
      return officeBootstrapResponseSchema.parse(response.body);
    };
    const startup = await read(startupPath);
    const corporate = await read(corporatePath);
    expect(startup.layoutPreset).toBe('startup');
    expect(corporate.layoutPreset).toBe('corporate');
    expect(
      startup.layout?.filter(({ templateId }) => templateId === 'private-office'),
    ).toHaveLength(10);
    expect(
      corporate.layout?.filter(({ templateId }) => templateId === 'private-office'),
    ).toHaveLength(12);
    expect([startup.manifest.roomCount, corporate.manifest.roomCount]).toEqual([2, 3]);
    const statusPath = `${startupPath}/layout`;
    for (const replacement of [
      {
        placements: resizeWorkspaceLayoutPrivateOffices(startup.layout!, 9, 'startup'),
        preset: 'startup',
      },
      { placements: generateWorkspaceLayoutPreset('corporate', 12), preset: 'corporate' },
    ]) {
      const blocked = await owner.client.send('patch', statusPath, {
        ...replacement,
        expectedRevision: 0,
      });
      status(blocked, 409);
      expect(blocked.body.error.code).toBe('office_layout_confirmation_required');
    }
    const named = startup.layout!.map((placement) =>
      placement.id === 'private-office-1' ? { ...placement, name: 'North Star Studio' } : placement,
    );
    const grown = resizeWorkspaceLayoutPrivateOffices(named, 12, 'startup');
    status(
      await owner.client.send('patch', statusPath, {
        placements: grown,
        preset: 'startup',
        expectedRevision: 0,
      }),
      200,
    );
    expect(await read(startupPath)).toEqual(startup);
    status(await owner.client.send('post', `${statusPath}/publish`, { expectedRevision: 1 }), 200);
    const published = await read(startupPath);
    expect(published.layout).toEqual(grown);
    expect(await read(corporatePath)).toEqual(corporate);
    const shrunk = resizeWorkspaceLayoutPrivateOffices(grown!, 9, 'startup');
    status(
      await owner.client.send('patch', statusPath, {
        placements: shrunk,
        preset: 'startup',
        expectedRevision: 2,
        confirmReplacement: true,
      }),
      200,
    );
    expect(await read(startupPath)).toEqual(published);
  });

  it('admits twenty real Studio sockets and enforces capacity on the next member', async () => {
    const owner = await account();
    const response = await owner.client.send('post', '/api/workspaces', {
      name: 'Studio capacity',
      slug: `studio-capacity-${randomUUID()}`,
      officeTemplate: 'studio',
      privateOfficeCount: 8,
    });
    status(response, 201);
    const workspaceId = workspaceResponseSchema.parse(response.body).workspace.id;
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    if (!office) throw new Error('Studio office missing');
    const ticketPath = `/api/workspaces/${workspaceId}/offices/${office._id}/join-ticket`;
    const protocolVersion = OFFICE_PROTOCOL_VERSION;
    const sockets: Socket[] = [];
    try {
      for (let index = 0; index <= OFFICE_LIMITS.maxParticipants; index += 1) {
        const user = index === 0 ? owner : await account();
        if (index > 0) await join(owner, workspaceId, user);
        const response = await user.client.send('post', ticketPath, {
          mapVersion: office.mapVersion,
          protocolVersion,
        });
        status(response, 201);
        const { ticket } = joinTicketResponseSchema.parse(response.body);
        const socket = officeSocket({ ticket, protocolVersion });
        sockets.push(socket);
        if (index === OFFICE_LIMITS.maxParticipants) {
          const denied = nextSocketEvent<Error>(socket, 'connect_error');
          socket.connect();
          await expect(denied).resolves.toHaveProperty('message', 'room_full');
        } else {
          const ready = nextSocketEvent(socket, 'office:ready');
          await connectSocket(socket);
          const state = officeReadySchema.parse(await ready);
          expect(state.mapVersion).toBe(office.mapVersion);
          expect(state.snapshot.participants).toHaveLength(index + 1);
          expect(state.snapshot.seats).toHaveLength(34);
        }
      }
    } finally {
      sockets.forEach((socket) => socket.disconnect());
    }
  }, 160_000);

  it('keeps saved SVG layout drafts private and publishes one authoritative layout for two members', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    if (!office) throw new Error('Expected workspace office');
    const officePath = `/api/workspaces/${workspaceId}/offices/${office._id}`;
    const layoutPath = `${officePath}/layout`;
    const readLayout = async () => {
      const response = await owner.client.get(layoutPath);
      status(response, 200);
      return workspaceLayoutSnapshotSchema.parse(response.body);
    };
    const bootstrap = async (user: typeof owner) => {
      const response = await user.client.get(officePath);
      status(response, 200);
      return officeBootstrapResponseSchema.parse(response.body);
    };
    const issue = async (user: typeof owner, mapVersion: string) => {
      const response = await user.client.send('post', `${officePath}/join-ticket`, {
        mapVersion,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      status(response, 201);
      return joinTicketResponseSchema.parse(response.body).ticket;
    };

    const original = await bootstrap(member);
    const initial = await readLayout();
    expect(initial).toMatchObject({
      revision: 0,
      publishedMapVersion: original.mapVersion,
      hasUnpublishedChanges: true,
    });
    status(await member.client.get(layoutPath), 403);
    const placements = addWorkspaceLayoutPlacement(initial.placements, 'small', { tx: 28, ty: 3 });
    status(await member.client.send('patch', layoutPath, { placements, expectedRevision: 0 }), 403);
    status(await member.client.send('post', `${layoutPath}/publish`, { expectedRevision: 0 }), 403);
    const invalid = await owner.client.send('patch', layoutPath, {
      placements: addWorkspaceLayoutPlacement(initial.placements, 'small', { tx: 2, ty: 3 }),
      expectedRevision: 0,
    });
    status(invalid, 400);
    expect(invalid.body.error.code).toBe('invalid_office_layout');

    const oldOwnerTicket = await issue(owner, original.mapVersion);
    const occupied = officeSocket({
      ticket: await issue(member, original.mapVersion),
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    try {
      const occupiedReady = nextSocketEvent(occupied, 'office:ready');
      await connectSocket(occupied);
      await occupiedReady;
      const saved = await owner.client.send('patch', layoutPath, {
        placements,
        expectedRevision: 0,
      });
      status(saved, 200);
      expect(await readLayout()).toMatchObject({
        placements,
        revision: 1,
        hasUnpublishedChanges: true,
      });
      expect(await bootstrap(member)).toEqual(original);
      status(
        await owner.client.send('patch', layoutPath, { placements, expectedRevision: 0 }),
        409,
      );
      const publishWhileOccupied = await owner.client.send('post', `${layoutPath}/publish`, {
        expectedRevision: 1,
      });
      status(publishWhileOccupied, 409);
      expect(publishWhileOccupied.body.error.code).toBe('office_in_use');
    } finally {
      occupied.disconnect();
    }
    await vi.waitFor(() => {
      expect(app.get(OfficeRuntimeService).hasOffice(office._id)).toBe(false);
    });

    const publishKey = randomUUID();
    const published = await owner.client.send(
      'post',
      `${layoutPath}/publish`,
      { expectedRevision: 1 },
      publishKey,
    );
    status(published, 200);
    const snapshot = workspaceLayoutSnapshotSchema.parse(published.body);
    expect(snapshot).toMatchObject({ placements, revision: 2, hasUnpublishedChanges: false });
    expect(await readLayout()).toEqual(snapshot);
    const replay = await owner.client.send(
      'post',
      `${layoutPath}/publish`,
      { expectedRevision: 1 },
      publishKey,
    );
    status(replay, 200);
    expect(replay.body).toEqual(snapshot);
    expect(snapshot.publishedMapVersion).not.toBe(original.mapVersion);
    expect((await tenancy.offices.findById(office._id).lean())?.publishedLayout).toEqual(
      placements,
    );
    const publishedMember = officeSocket({
      ticket: await issue(member, snapshot.publishedMapVersion),
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    try {
      const memberReady = nextSocketEvent(publishedMember, 'office:ready');
      await connectSocket(publishedMember);
      await memberReady;
      const retryWhileOccupied = await owner.client.send(
        'post',
        `${layoutPath}/publish`,
        { expectedRevision: 1 },
        publishKey,
      );
      status(retryWhileOccupied, 200);
      expect(retryWhileOccupied.body).toEqual(snapshot);
    } finally {
      publishedMember.disconnect();
    }
    await vi.waitFor(() => {
      expect(app.get(OfficeRuntimeService).hasOffice(office._id)).toBe(false);
    });
    const managedCount = await owner.client.send('patch', `${officePath}/rooms`, {
      roomCount: 8,
      expectedRevision: 0,
    });
    status(managedCount, 409);
    expect(managedCount.body.error.code).toBe('office_layout_managed');

    const stale = officeSocket({
      ticket: oldOwnerTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    try {
      const denied = nextSocketEvent<Error>(stale, 'connect_error');
      stale.connect();
      await expect(denied).resolves.toHaveProperty('message', 'stale_epoch');
    } finally {
      stale.disconnect();
    }

    const current = await bootstrap(owner);
    expect(await bootstrap(member)).toEqual(current);
    expect(current.layout).toEqual(placements);
    expect(current.mapVersion).toBe(snapshot.publishedMapVersion);
    expect(current.geometry?.zones.map(({ zoneId }) => zoneId)).toEqual([
      'small',
      'large',
      'small-2',
    ]);
    const seatIds = current.geometry?.objects.flatMap(({ seats }) =>
      seats.map(({ seatId }) => seatId),
    );
    expect(seatIds).toHaveLength(18);
    const sockets = await Promise.all(
      [owner, member].map(async (user) =>
        officeSocket({
          ticket: await issue(user, current.mapVersion),
          protocolVersion: OFFICE_PROTOCOL_VERSION,
        }),
      ),
    );
    try {
      let officeEpoch: string | undefined;
      for (const socket of sockets) {
        const readyEvent = nextSocketEvent(socket, 'office:ready');
        const zonesEvent = nextSocketEvent(socket, 'meeting:zones');
        await connectSocket(socket);
        const ready = officeReadySchema.parse(await readyEvent);
        expect(ready.mapVersion).toBe(current.mapVersion);
        expect(ready.snapshot.seats.map(({ seatId }) => seatId)).toEqual(seatIds);
        expect(ready.snapshot.officeEpoch).toBe(officeEpoch ?? ready.snapshot.officeEpoch);
        officeEpoch = ready.snapshot.officeEpoch;
        const zones = meetingZonesSchema.parse(await zonesEvent);
        expect(zones.mapVersion).toBe(current.mapVersion);
        expect(zones.zones.map(({ zoneId }) => zoneId)).toEqual(['small', 'large', 'small-2']);
      }
    } finally {
      sockets.forEach((socket) => socket.disconnect());
    }

    await vi.waitFor(() => {
      expect(app.get(OfficeRuntimeService).hasOffice(office._id)).toBe(false);
    });
    const revised = moveWorkspaceLayoutPlacement(placements, 'small-2', { tx: 30, ty: 3 });
    status(
      await owner.client.send('patch', layoutPath, { placements: revised, expectedRevision: 2 }),
      200,
    );
    const newPublication = await owner.client.send('post', `${layoutPath}/publish`, {
      expectedRevision: 3,
    });
    status(newPublication, 200);
    const recentEpoch = app.get(OfficeEpochRegistry).current(office._id);
    expect(
      await owner.client.send('post', `${layoutPath}/publish`, { expectedRevision: 1 }, publishKey),
    ).toMatchObject({ status: 200, body: snapshot });
    expect(app.get(OfficeEpochRegistry).current(office._id)).toBe(recentEpoch);
    expect((await bootstrap(member)).layout).toEqual(revised);
  });

  it('keeps generated room identities on a 20-to-25-to-5 change and isolates another workspace', async () => {
    const owner = await account();
    const independentlyOwned = await account();
    const workspaceId = await workspace(owner, 20);
    const separateWorkspaceId = await workspace(independentlyOwned, 5);
    const officePath = async (id: string) => {
      const office = await tenancy.offices.findOne({ workspaceId: id }).lean();
      if (!office) throw new Error('Office missing');
      return `/api/workspaces/${id}/offices/${office._id}`;
    };
    const path = await officePath(workspaceId);
    const separatePath = await officePath(separateWorkspaceId);
    const readLayout = async (actor: Awaited<ReturnType<typeof account>>, route: string) => {
      const response = await actor.client.get(route);
      status(response, 200);
      const layout = officeBootstrapResponseSchema.parse(response.body);
      if (!layout.geometry) throw new Error('Generated office geometry missing');
      return { mapVersion: layout.mapVersion, zones: layout.geometry.zones };
    };

    const initial = await readLayout(owner, path);
    const separate = await readLayout(independentlyOwned, separatePath);
    expect(initial.zones).toHaveLength(20);
    expect(separate.zones).toHaveLength(5);
    for (const [roomCount, revision] of [
      [25, 0],
      [5, 1],
    ] as const) {
      const changed = await owner.client.send('patch', `${path}/rooms`, {
        roomCount,
        expectedRevision: revision,
      });
      status(changed, 200);
      const settings = await owner.client.get(`/api/workspaces/${workspaceId}`);
      status(settings, 200);
      expect(officeWorkspaceDetailResponseSchema.parse(settings.body).workspace).toMatchObject({
        roomCount,
        revision: revision + 1,
      });
      const current = await readLayout(owner, path);
      expect(current.zones).toHaveLength(roomCount);
      const retainedCount = Math.min(20, roomCount);
      expect(current.zones.slice(0, retainedCount)).toEqual(initial.zones.slice(0, retainedCount));
      expect(current.mapVersion).not.toBe(initial.mapVersion);
      expect(await readLayout(independentlyOwned, separatePath)).toEqual(separate);
    }
  });

  it('keeps the legacy Vivo layout selected until the owner explicitly changes the count', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    if (!office) throw new Error('Office missing');
    const path = `/api/workspaces/${workspaceId}/offices/${office._id}`;
    const legacyMap = trustedOfficeMap(office.mapVersion);
    if (!legacyMap) throw new Error('Legacy map missing');
    const legacyRooms = legacyMap.geometry.zones.filter((zone) => zone.kind === 'meeting');

    const settings = await owner.client.get(`/api/workspaces/${workspaceId}`);
    status(settings, 200);
    expect(officeWorkspaceDetailResponseSchema.parse(settings.body).workspace).toMatchObject({
      roomCount: legacyRooms.length,
      revision: 0,
    });
    const before = await owner.client.get(path);
    status(before, 200);
    expect(officeBootstrapResponseSchema.parse(before.body)).toMatchObject({
      mapVersion: vivoManifest.mapVersion,
      manifest: { mapId: 'vivo' },
    });

    const roomCount = legacyRooms.length + 1;
    status(
      await owner.client.send('patch', `${path}/rooms`, { roomCount, expectedRevision: 0 }),
      200,
    );
    const after = await owner.client.get(path);
    status(after, 200);
    const converted = officeBootstrapResponseSchema.parse(after.body);
    expect(converted.mapVersion).not.toBe(vivoManifest.mapVersion);
    expect(converted.manifest).toMatchObject({ mapId: 'workspace', roomCount });
    expect(converted.geometry?.zones).toHaveLength(roomCount);
  });

  it('scopes office bootstrap to an active workspace member and an approved configured map', async () => {
    const owner = await account();
    const member = await account();
    const stranger = await account();
    const workspaceId = await workspace(owner);
    const otherWorkspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    expect(office).toBeTruthy();
    const officeId = office!._id;
    const otherOffice = await tenancy.offices.findOne({ workspaceId: otherWorkspaceId }).lean();
    const route = `/api/workspaces/${workspaceId}/offices/${officeId}`;
    const approved = office!.mapVersion;
    const approvedManifest = trustedOfficeMap(approved)!.manifest;

    const detail = await owner.client.get(`/api/workspaces/${workspaceId}`);
    status(detail, 200);
    expect(officeWorkspaceDetailResponseSchema.parse(detail.body).workspace.officeId).toBe(
      officeId,
    );
    const list = await owner.client.get('/api/workspaces');
    status(list, 200);
    workspacesResponseSchema.parse(list.body);
    const unauthenticated = await request(app.getHttpServer()).get(route);
    status(unauthenticated, 401);
    status(await stranger.client.get(route), 403);
    status(await owner.client.get(`/api/workspaces/${randomUUID()}/offices/${officeId}`), 403);
    status(await owner.client.get(`/api/workspaces/${workspaceId}/offices/${randomUUID()}`), 404);
    status(
      await owner.client.get(`/api/workspaces/${workspaceId}/offices/${otherOffice!._id}`),
      404,
    );
    status(await owner.client.get(`/api/workspaces/not-a-uuid/offices/${officeId}`), 400);
    status(await owner.client.get(`/api/workspaces/${workspaceId}/offices/not-a-uuid`), 400);

    expect(office!.mapVersion).toBe(approved);
    for (const client of [owner.client, member.client]) {
      const response = await client.get(route);
      status(response, 200);
      expect(response.headers['cache-control']).toContain('no-store');
      expect(officeBootstrapResponseSchema.parse(response.body)).toMatchObject({
        officeId,
        workspaceId,
        mapVersion: approved,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
        manifest: approvedManifest,
      });
    }

    await tenancy.offices.updateOne({ _id: officeId }, { $set: { mapVersion: 'pending-m0' } });
    const pending = await owner.client.get(route);
    status(pending, 409);
    expect(pending.body.error.code).toBe('office_not_ready');
    await tenancy.offices.updateOne(
      { _id: officeId },
      { $set: { mapVersion: `commons-v1-${'0'.repeat(64)}` } },
    );
    const unknown = await owner.client.get(route);
    status(unknown, 409);
    expect(unknown.body.error.code).toBe('office_not_ready');

    await tenancy.offices.updateOne({ _id: officeId }, { $set: { mapVersion: approved } });
    await tenancy.offices.updateOne(
      { _id: officeId },
      { $set: { mapVersion: commonsManifest.mapVersion } },
    );
    const legacyMap = await owner.client.get(route);
    status(legacyMap, 200);
    expect(officeBootstrapResponseSchema.parse(legacyMap.body)).toMatchObject({
      mapVersion: commonsManifest.mapVersion,
      manifest: commonsManifest,
    });
    await tenancy.offices.updateOne({ _id: officeId }, { $set: { mapVersion: approved } });
    await tenancy.workspaces.updateOne({ _id: workspaceId }, { $set: { status: 'suspended' } });
    status(await owner.client.get(route), 403);
    await tenancy.workspaces.updateOne({ _id: workspaceId }, { $set: { status: 'active' } });
  });

  it('backfills only pending office maps with an explicit repeatable apply flag', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    expect(trustedOfficeMap(office?.mapVersion ?? '')?.manifest).toMatchObject({
      mapId: 'vivo',
    });
    const pendingId = randomUUID();
    const configuredId = randomUUID();
    const pendingWorkspaceId = randomUUID();
    const configuredWorkspaceId = randomUUID();
    await tenancy.offices.create([
      {
        _id: pendingId,
        workspaceId: pendingWorkspaceId,
        mapVersion: 'pending-m0',
        createdAt: new Date(),
      },
      {
        _id: configuredId,
        workspaceId: configuredWorkspaceId,
        mapVersion: `commons-v1-${'0'.repeat(64)}`,
        createdAt: new Date(),
      },
    ]);

    expect(await backfillOfficeMap(tenancy.offices)).toEqual({
      pending: 1,
      updated: 0,
      remaining: 1,
    });
    expect((await tenancy.offices.findById(pendingId).lean())?.mapVersion).toBe('pending-m0');
    expect(await backfillOfficeMap(tenancy.offices, true)).toEqual({
      pending: 1,
      updated: 1,
      remaining: 0,
    });
    expect(await backfillOfficeMap(tenancy.offices, true)).toEqual({
      pending: 0,
      updated: 0,
      remaining: 0,
    });

    const backfilled = await tenancy.offices.findById(pendingId).lean();
    const preserved = await tenancy.offices.findById(configuredId).lean();
    expect(backfilled).toMatchObject({
      _id: pendingId,
      workspaceId: pendingWorkspaceId,
      mapVersion: vivoManifest.mapVersion,
    });
    expect(preserved).toMatchObject({
      _id: configuredId,
      workspaceId: configuredWorkspaceId,
      mapVersion: `commons-v1-${'0'.repeat(64)}`,
    });
    expect(
      trustedOfficeMap((await tenancy.offices.findById(office!._id).lean())?.mapVersion ?? '')
        ?.manifest.mapId,
    ).toBe('vivo');
  });

  it('migrates only the exact trusted Commons office version to Vivo', async () => {
    const legacyId = randomUUID();
    const legacyWorkspaceId = randomUUID();
    const pendingId = randomUUID();
    const pendingWorkspaceId = randomUUID();
    const unknownId = randomUUID();
    const unknownWorkspaceId = randomUUID();
    const unknownMapVersion = `commons-v1-${'0'.repeat(64)}`;
    await tenancy.offices.create([
      {
        _id: legacyId,
        workspaceId: legacyWorkspaceId,
        mapVersion: commonsManifest.mapVersion,
        createdAt: new Date(),
      },
      {
        _id: pendingId,
        workspaceId: pendingWorkspaceId,
        mapVersion: 'pending-m0',
        createdAt: new Date(),
      },
      {
        _id: unknownId,
        workspaceId: unknownWorkspaceId,
        mapVersion: unknownMapVersion,
        createdAt: new Date(),
      },
    ]);

    const dryRun = await migrateLegacyOfficeMapsToVivo(tenancy.offices);
    expect(dryRun).toEqual({
      fromMapVersions: [commonsManifest.mapVersion],
      toMapVersion: vivoManifest.mapVersion,
      candidates: 1,
      updated: 0,
      remaining: 1,
    });
    expect((await tenancy.offices.findById(legacyId).lean())?.mapVersion).toBe(
      commonsManifest.mapVersion,
    );

    expect(await migrateLegacyOfficeMapsToVivo(tenancy.offices, true)).toEqual({
      fromMapVersions: [commonsManifest.mapVersion],
      toMapVersion: vivoManifest.mapVersion,
      candidates: 1,
      updated: 1,
      remaining: 0,
    });
    expect(await migrateLegacyOfficeMapsToVivo(tenancy.offices, true)).toEqual({
      fromMapVersions: [commonsManifest.mapVersion],
      toMapVersion: vivoManifest.mapVersion,
      candidates: 0,
      updated: 0,
      remaining: 0,
    });
    expect(await tenancy.offices.findById(legacyId).lean()).toMatchObject({
      _id: legacyId,
      workspaceId: legacyWorkspaceId,
      mapVersion: vivoManifest.mapVersion,
    });
    expect((await tenancy.offices.findById(pendingId).lean())?.mapVersion).toBe('pending-m0');
    expect((await tenancy.offices.findById(unknownId).lean())?.mapVersion).toBe(unknownMapVersion);
  });

  it('creates one owner and an office record atomically and reconciles idempotent retries', async () => {
    const owner = await account();
    const key = randomUUID();
    const body = { name: 'Idempotent Company', slug: `company-${randomUUID()}` };
    const first = await owner.client.send('post', '/api/workspaces', body, key);
    status(first, 201);
    const again = await owner.client.send('post', '/api/workspaces', body, key);
    status(again, 201);
    expect(again.body.workspace.id).toBe(first.body.workspace.id);
    expect(
      await tenancy.memberships.countDocuments({
        workspaceId: first.body.workspace.id,
        role: 'owner',
        status: 'active',
      }),
    ).toBe(1);
    expect(await tenancy.offices.countDocuments({ workspaceId: first.body.workspace.id })).toBe(1);
    const user = await identities.users.findById(owner.id).lean();
    expect(user?.ownedWorkspaceCount).toBe(1);
    status(
      await owner.client.send('post', '/api/workspaces', { ...body, name: 'Changed request' }, key),
      409,
    );
  });
  it('enforces ownership quota under concurrent creation', async () => {
    const owner = await account();
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        owner.client.send('post', '/api/workspaces', {
          name: 'Quota Company',
          slug: `company-${randomUUID()}`,
        }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    expect(await tenancy.workspaces.countDocuments({ ownerId: owner.id })).toBe(3);
    expect((await identities.users.findById(owner.id).lean())?.ownedWorkspaceCount).toBe(3);
  });
  it('binds invitations to recipients and prevents cross-company/member role escalation', async () => {
    const owner = await account(),
      member = await account(),
      stranger = await account();
    const id = await workspace(owner);
    const invitation = await invite(owner, id, member);
    status(
      await stranger.client.send('post', '/api/invitations/accept', { token: invitation.token }),
      400,
    );
    status(
      await member.client.send('post', '/api/invitations/accept', {
        token: `${invitation.token.slice(0, 4).toLowerCase()} ${invitation.token.slice(4).toLowerCase()}`,
      }),
      200,
    );
    status(
      await member.client.send('post', `/api/workspaces/${id}/invitations`, {
        email: stranger.email,
      }),
      403,
    );
    status(await stranger.client.get(`/api/workspaces/${id}`), 403);
    status(await member.client.get(`/api/workspaces/${id}/members`), 200);
    const otherId = await workspace(member);
    status(await member.client.get(`/api/workspaces/${otherId}/invitations`), 200);
    status(await member.client.get(`/api/workspaces/${id}/invitations`), 403);
    const list = await member.client.get('/api/workspaces');
    expect(list.body.workspaces.map((w: { role: string }) => w.role).sort()).toEqual([
      'member',
      'owner',
    ]);
  });
  it('continues to accept an already-issued long invitation token until its original expiry', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    const invitation = await invite(owner, workspaceId, member);
    const legacyToken = 'I'.repeat(43);
    await tenancy.invitations.updateOne(
      { _id: invitation.id },
      { $set: { tokenDigest: digest(legacyToken) } },
    );
    status(
      await member.client.send('post', '/api/invitations/accept', { token: legacyToken }),
      200,
    );
  });
  it('accepts the same invitation concurrently without double-counting membership', async () => {
    const owner = await account(),
      member = await account();
    const id = await workspace(owner);
    const invitation = await invite(owner, id, member);
    const responses = await Promise.all([
      member.client.send('post', '/api/invitations/accept', { token: invitation.token }),
      member.client.send('post', '/api/invitations/accept', { token: invitation.token }),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect((await tenancy.workspaces.findById(id).lean())?.memberCount).toBe(2);
    expect(
      await tenancy.memberships.countDocuments({
        workspaceId: id,
        userId: member.id,
        status: 'active',
      }),
    ).toBe(1);
  });
  it('replays committed invitation acceptance after expiry only for a current member', async () => {
    const owner = await account();
    const member = await account();
    const id = await workspace(owner);
    const invitation = await invite(owner, id, member);
    const key = randomUUID();
    const input = { token: invitation.token };
    const accept = () => member.client.send('post', '/api/invitations/accept', input, key);
    const initial = await accept();
    status(initial, 200);
    await tenancy.invitations.deleteOne({ _id: invitation.id });
    const replay = await accept();
    status(replay, 200);
    expect(replay.body).toEqual(initial.body);
    status(await owner.client.send('delete', `/api/workspaces/${id}/members/${member.id}`), 200);
    status(await accept(), 400);
  });
  it('revokes pending invitations and rejects expired invitations explicitly', async () => {
    const owner = await account(),
      member = await account();
    const id = await workspace(owner);
    const invitation = await invite(owner, id, member);
    status(
      await owner.client.send('delete', `/api/workspaces/${id}/invitations/${invitation.id}`),
      200,
    );
    status(
      await member.client.send('post', '/api/invitations/accept', { token: invitation.token }),
      400,
    );
    const next = await invite(owner, id, member);
    await tenancy.invitations.updateOne(
      { _id: next.id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    status(await member.client.send('post', '/api/invitations/accept', { token: next.token }), 400);
  });
  it('revokes once across concurrent requests and later retries with different keys', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    const invitation = await invite(owner, workspaceId, member);
    const path = `/api/workspaces/${workspaceId}/invitations/${invitation.id}`;
    const responses = await Promise.all([
      owner.client.send('delete', path),
      owner.client.send('delete', path),
    ]);
    for (const response of responses) {
      status(response, 200);
      expect(response.body).toEqual({ message: 'Invitation revoked.' });
    }
    const revokedAt = (await tenancy.invitations.findById(invitation.id).lean())?.revokedAt;
    expect(revokedAt).toBeInstanceOf(Date);
    status(await owner.client.send('delete', path), 200);
    expect((await tenancy.invitations.findById(invitation.id).lean())?.revokedAt).toEqual(
      revokedAt,
    );

    const audit = app.get(AuditService);
    const event = { action: 'invitation.revoked', targetId: invitation.id, workspaceId };
    expect(await audit.model.countDocuments(event)).toBe(1);
    expect(await audit.mirrorOutbox.countDocuments(event)).toBe(1);

    const otherWorkspaceId = await workspace(owner);
    status(await owner.client.send('delete', path.replace(workspaceId, otherWorkspaceId)), 404);
    const accepted = await join(owner, workspaceId, member);
    status(
      await owner.client.send(
        'delete',
        `/api/workspaces/${workspaceId}/invitations/${accepted.id}`,
      ),
      404,
    );
  });
  it('retains an idempotent response through the retry window and requires the operation TTL', async () => {
    const owner = await account();
    const key = randomUUID();
    const path = '/api/workspaces';
    const input = { name: 'Retry window workspace', slug: `retry-${randomUUID()}` };
    const original = await owner.client.send('post', path, input, key);
    status(original, 201);
    const operationId = digest(`${owner.id}:workspace.create:${key}`);
    const createdAt = new Date(Date.now() - (OPERATION_RETRY_WINDOW_SECONDS - 60) * 1000);
    await tenancy.operations.updateOne({ _id: operationId }, { $set: { createdAt } });
    const replay = await owner.client.send('post', path, input, key);
    status(replay, 201);
    expect(replay.body).toEqual(original.body);
    expect((await tenancy.operations.findById(operationId).lean())?.createdAt).toEqual(createdAt);
    status(await owner.client.send('post', path, { ...input, name: 'Changed intent' }, key), 409);

    const config = app.get(ConfigService);
    const previous = config.get('DB_AUTO_INDEX');
    const indexes = app.get(IndexesService);
    config.set('DB_AUTO_INDEX', 'false');
    try {
      await tenancy.operations.collection.dropIndex('createdAt_1');
      await tenancy.operations.collection.createIndex(
        { createdAt: 1 },
        { expireAfterSeconds: OPERATION_RETRY_WINDOW_SECONDS + 1 },
      );
      await expect(indexes.onApplicationBootstrap()).rejects.toThrow('idempotency operation TTL');
    } finally {
      await tenancy.operations.collection.dropIndex('createdAt_1');
      await tenancy.operations.createIndexes();
      config.set('DB_AUTO_INDEX', previous);
    }
  });
  it('atomically transfers ownership, removes old owner privileges and prevents stale policy writes', async () => {
    const owner = await account(),
      member = await account();
    const id = await workspace(owner);
    await join(owner, id, member);
    const session = app.get(SessionService);
    const stale = actor(await session.load(owner.client.cookieValue('__Host-gather_session')));
    status(
      await owner.client.send('post', `/api/workspaces/${id}/transfer-ownership`, {
        userId: member.id,
      }),
      200,
    );
    status(
      await owner.client.send('post', `/api/workspaces/${id}/invitations`, {
        email: 'new@example.com',
      }),
      403,
    );
    await expect(
      app.get(TenancyService).invite(stale, id, 'stale@example.com', randomUUID()),
    ).rejects.toMatchObject({ status: 403 });
    expect((await tenancy.workspaces.findById(id).lean())?.ownerId).toBe(member.id);
    expect(
      await tenancy.memberships.countDocuments({
        workspaceId: id,
        role: 'owner',
        status: 'active',
      }),
    ).toBe(1);
    expect((await identities.users.findById(owner.id).lean())?.ownedWorkspaceCount).toBe(0);
    expect((await identities.users.findById(member.id).lean())?.ownedWorkspaceCount).toBe(1);
  });
  it('serializes competing owner transfers and requires recent password proof', async () => {
    const owner = await account(),
      a = await account(),
      b = await account();
    const id = await workspace(owner);
    await join(owner, id, a);
    await join(owner, id, b);
    const raw = owner.client.cookieValue('__Host-gather_session')!;
    await identities.sessions.updateOne(
      { tokenDigest: digest(raw) },
      { $set: { reauthenticatedAt: new Date(Date.now() - 11 * 60000) } },
    );
    status(
      await owner.client.send('post', `/api/workspaces/${id}/transfer-ownership`, { userId: a.id }),
      403,
    );
    status(await owner.client.send('post', '/api/auth/reauthenticate', { password }), 200);
    const results = await Promise.all([
      owner.client.send('post', `/api/workspaces/${id}/transfer-ownership`, { userId: a.id }),
      owner.client.send('post', `/api/workspaces/${id}/transfer-ownership`, { userId: b.id }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(
      await tenancy.memberships.countDocuments({
        workspaceId: id,
        role: 'owner',
        status: 'active',
      }),
    ).toBe(1);
  });
  it('removes a member without changing independent company membership and blocks owner removal', async () => {
    const owner = await account(),
      member = await account();
    const id = await workspace(owner);
    await join(owner, id, member);
    const independent = await workspace(member);
    status(await owner.client.send('delete', `/api/workspaces/${id}/members/${owner.id}`), 409);
    status(await owner.client.send('delete', `/api/workspaces/${id}/members/${member.id}`), 200);
    status(await member.client.get(`/api/workspaces/${id}`), 403);
    status(await member.client.get(`/api/workspaces/${independent}`), 200);
    expect((await tenancy.workspaces.findById(id).lean())?.memberCount).toBe(1);
  });
  it('enforces the final membership slot under concurrent invitation acceptance', async () => {
    const owner = await account(),
      a = await account(),
      b = await account();
    const id = await workspace(owner);
    const now = new Date();
    const fillers = Array.from({ length: 28 }, () => ({
      _id: randomUUID(),
      normalizedEmail: `filler-${randomUUID()}@example.com`,
      displayName: 'Fixture Member',
      status: 'active' as const,
      verifiedAt: now,
      authVersion: 0,
      policyVersion: 0,
      ownedWorkspaceCount: 0,
      createdAt: now,
    }));
    await identities.users.insertMany(fillers);
    await tenancy.memberships.insertMany(
      fillers.map((user) => ({
        _id: randomUUID(),
        workspaceId: id,
        userId: user._id,
        role: 'member',
        status: 'active',
        policyVersion: 0,
        joinedAt: now,
      })),
    );
    await tenancy.workspaces.updateOne({ _id: id }, { $set: { memberCount: 29 } });
    const ia = await invite(owner, id, a),
      ib = await invite(owner, id, b);
    const results = await Promise.all([
      a.client.send('post', '/api/invitations/accept', { token: ia.token }),
      b.client.send('post', '/api/invitations/accept', { token: ib.token }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await tenancy.workspaces.findById(id).lean())?.memberCount).toBe(30);
    expect(await tenancy.memberships.countDocuments({ workspaceId: id, status: 'active' })).toBe(
      30,
    );
  });
});

describe('office join tickets', () => {
  it('issues one-use tickets to active owners and members and persists only their digest', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    expect(office).toBeTruthy();
    const admission = app.get(OfficeAdmissionService);
    const models = app.get(OfficeJoinTicketModels);

    for (const user of [owner, member]) {
      if (user === member) {
        await tenancy.memberships.updateOne(
          { workspaceId, userId: member.id },
          { $unset: { membershipGrantId: '' } },
        );
      }
      if (user === owner) {
        const session = await identities.sessions
          .findOne({ userId: owner.id })
          .sort({ createdAt: -1 })
          .lean();
        await identities.sessions.updateOne(
          { _id: session!._id },
          { $set: { idleExpiresAt: new Date(Date.now() + 10_000) } },
        );
      }
      const response = await user.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`,
        { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
      );
      status(response, 201);
      const issued = joinTicketResponseSchema.parse(response.body);
      const stored = await models.tickets
        .findOne({ ticketDigest: digest(issued.ticket) })
        .select('+ticketDigest')
        .lean();
      expect(stored).toMatchObject({
        userId: user.id,
        workspaceId,
        officeId: office!._id,
        mapVersion: vivoManifest.mapVersion,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
        consumedAt: null,
      });
      expect(stored?.ticketDigest).toBe(digest(issued.ticket));
      if (user === member) {
        const membership = await tenancy.memberships
          .findOne({ workspaceId, userId: member.id })
          .lean();
        expect(stored?.membershipGrantId).toBe(membership!._id);
      }
      expect(JSON.stringify(stored)).not.toContain(issued.ticket);
      const expiresAt = Date.parse(issued.expiresAt);
      expect(expiresAt).toBeGreaterThan(Date.now());
      expect(expiresAt - Date.now()).toBeLessThanOrEqual(30_000);
      const session = await identities.sessions.findOne({ _id: stored!.sessionId }).lean();
      expect(expiresAt).toBeLessThanOrEqual(session!.absoluteExpiresAt.getTime());
      expect(expiresAt).toBeLessThanOrEqual(session!.idleExpiresAt.getTime());
      status(await user.client.get(`/api/workspaces/${workspaceId}`), 200);
      const consumed = await admission.consume(issued.ticket, {
        workspaceId,
        officeId: office!._id,
        mapVersion: vivoManifest.mapVersion,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      expect(consumed).toMatchObject({ userId: user.id, workspaceId, officeId: office!._id });
    }
  });

  it('rejects malformed, stale, cross-office and unready ticket requests before issuance', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const otherWorkspaceId = await workspace(owner);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    const otherOffice = await tenancy.offices.findOne({ workspaceId: otherWorkspaceId }).lean();
    const path = `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`;
    status(await request(app.getHttpServer()).post(path).send({}), 401);
    status(
      await request(app.getHttpServer())
        .post(path)
        .set('Cookie', owner.client.cookie)
        .set('Origin', 'https://evil.test')
        .set('X-CSRF-Token', owner.client.csrf)
        .set('Content-Type', 'application/json')
        .send({ mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      403,
    );
    status(
      await request(app.getHttpServer())
        .post(path)
        .set('Cookie', owner.client.cookie)
        .set('Origin', origin)
        .set('Content-Type', 'application/json')
        .send({ mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      403,
    );
    status(
      await owner.client.send(
        'post',
        `/api/workspaces/not-a-uuid/offices/${office!._id}/join-ticket`,
        { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
      ),
      400,
    );
    status(
      await owner.client.send('post', path, {
        mapVersion: vivoManifest.mapVersion,
        protocolVersion: 1,
      }),
      400,
    );
    status(
      await owner.client.send('post', path, {
        mapVersion: vivoManifest.mapVersion,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
        extra: true,
      }),
      400,
    );
    status(
      await owner.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${otherOffice!._id}/join-ticket`,
        { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
      ),
      404,
    );
    status(
      await owner.client.send('post', path, {
        mapVersion: `commons-v1-${'0'.repeat(64)}`,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      }),
      409,
    );
    expect(
      (
        await owner.client.send('post', path, {
          mapVersion: `commons-v1-${'0'.repeat(64)}`,
          protocolVersion: OFFICE_PROTOCOL_VERSION,
        })
      ).body.error.code,
    ).toBe('map_version_mismatch');

    await tenancy.offices.updateOne({ _id: office!._id }, { $set: { mapVersion: 'pending-m0' } });
    const pending = await owner.client.send('post', path, {
      mapVersion: vivoManifest.mapVersion,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    status(pending, 409);
    expect(pending.body.error.code).toBe('office_not_ready');
    await tenancy.offices.updateOne(
      { _id: office!._id },
      { $set: { mapVersion: vivoManifest.mapVersion } },
    );
  });

  it('enforces actor, authorized workspace and global issue budgets without creating tickets', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    const path = `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`;
    const payload = {
      mapVersion: vivoManifest.mapVersion,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    };
    const fixedNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    const currentBucket = Math.floor(fixedNow / OFFICE_LIMITS.ticketWindowMs);
    const seed = async (scope: string, key: string, count: number) => {
      const id = digest(`${scope}:${key}:${currentBucket}`);
      await identities.rateLimits.updateOne(
        { _id: id },
        {
          $set: { count, expiresAt: new Date((currentBucket + 1) * OFFICE_LIMITS.ticketWindowMs) },
        },
        { upsert: true },
      );
      return id;
    };
    try {
      const before = await app.get(OfficeJoinTicketModels).tickets.countDocuments({});
      const actorKey = await seed(
        'office-ticket-actor',
        owner.id,
        OFFICE_LIMITS.ticketsPerActorPerWindow,
      );
      status(await owner.client.send('post', path, payload), 429);
      await identities.rateLimits.deleteOne({ _id: actorKey });
      const workspaceKey = await seed(
        'office-ticket-workspace',
        workspaceId,
        OFFICE_LIMITS.ticketsPerWorkspacePerWindow,
      );
      status(await owner.client.send('post', path, payload), 429);
      await identities.rateLimits.deleteOne({ _id: workspaceKey });
      const globalKey = await seed(
        'office-ticket-global',
        'global',
        OFFICE_LIMITS.ticketsGloballyPerWindow,
      );
      status(await owner.client.send('post', path, payload), 429);
      expect(await app.get(OfficeJoinTicketModels).tickets.countDocuments({})).toBe(before);
      await identities.rateLimits.deleteOne({ _id: globalKey });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('allows exactly one concurrent consume, then rejects replay and expiry before TTL cleanup', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    const response = await owner.client.send(
      'post',
      `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`,
      { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
    );
    status(response, 201);
    const raw = joinTicketResponseSchema.parse(response.body).ticket;
    const scope = {
      workspaceId,
      officeId: office!._id,
      mapVersion: vivoManifest.mapVersion,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    };
    const admission = app.get(OfficeAdmissionService);
    await expect(
      admission.consume(raw, { ...scope, mapVersion: `commons-v1-${'0'.repeat(64)}` }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      admission.consume(raw, { ...scope, officeId: randomUUID() }),
    ).rejects.toMatchObject({
      status: 401,
    });
    const results = await Promise.allSettled([
      admission.consume(raw, scope),
      admission.consume(raw, scope),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    await expect(admission.consume(raw, scope)).rejects.toMatchObject({ status: 401 });

    const second = await owner.client.send(
      'post',
      `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`,
      { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
    );
    const expiring = joinTicketResponseSchema.parse(second.body).ticket;
    const ticketModels = app.get(OfficeJoinTicketModels);
    await ticketModels.tickets.updateOne(
      { ticketDigest: digest(expiring) },
      { $set: { expiresAt: new Date(Date.now() - 1) } },
    );
    await expect(admission.consume(expiring, scope)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects tickets after epoch rotation and membership reactivation', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    const path = `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`;
    const scope = {
      workspaceId,
      officeId: office!._id,
      mapVersion: vivoManifest.mapVersion,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    };
    const admission = app.get(OfficeAdmissionService);
    const issue = async () => {
      const response = await member.client.send('post', path, {
        mapVersion: vivoManifest.mapVersion,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      status(response, 201);
      return joinTicketResponseSchema.parse(response.body).ticket;
    };
    const epochTicket = await issue();
    const restartedAdmission = new OfficeAdmissionService(
      tenancy,
      app.get(TenancyService),
      identities,
      app.get(AbuseService),
      app.get(DatabaseService),
      app.get(OfficeJoinTicketModels),
      new OfficeEpochRegistry(),
      app.get(OfficeRuntimeService),
    );
    await expect(restartedAdmission.consume(epochTicket, scope)).rejects.toMatchObject({
      status: 409,
    });
    app.get(OfficeEpochRegistry).rotate(office!._id);
    await expect(admission.consume(epochTicket, scope)).rejects.toMatchObject({ status: 409 });

    const staleGrantTicket = await issue();
    await owner.client.send('delete', `/api/workspaces/${workspaceId}/members/${member.id}`);
    await join(owner, workspaceId, member);
    await expect(admission.consume(staleGrantTicket, scope)).rejects.toMatchObject({ status: 401 });
  });

  it('rechecks logout, account, workspace and membership policy at consumption', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    const admission = app.get(OfficeAdmissionService);
    const scope = {
      workspaceId,
      officeId: office!._id,
      mapVersion: vivoManifest.mapVersion,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    };
    const issue = async () => {
      const response = await member.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`,
        { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
      );
      status(response, 201);
      return joinTicketResponseSchema.parse(response.body).ticket;
    };

    const suspendedAccountTicket = await issue();
    await identities.users.updateOne({ _id: member.id }, { $set: { status: 'suspended' } });
    await expect(admission.consume(suspendedAccountTicket, scope)).rejects.toMatchObject({
      status: 401,
    });
    await identities.users.updateOne({ _id: member.id }, { $set: { status: 'active' } });

    const suspendedWorkspaceTicket = await issue();
    await tenancy.workspaces.updateOne({ _id: workspaceId }, { $set: { status: 'suspended' } });
    await expect(admission.consume(suspendedWorkspaceTicket, scope)).rejects.toMatchObject({
      status: 403,
    });
    await tenancy.workspaces.updateOne({ _id: workspaceId }, { $set: { status: 'active' } });

    const passwordResetTicket = await issue();
    const resetBrowser = new Client();
    await resetBrowser.bootstrap();
    status(
      await resetBrowser.send('post', '/api/auth/forgot-password', { email: member.email }),
      202,
    );
    const resetToken = await mailCode(member.email, 'reset-password');
    status(
      await resetBrowser.send('post', '/api/auth/reset-password', {
        email: member.email,
        token: resetToken,
        newPassword,
      }),
      200,
    );
    await expect(admission.consume(passwordResetTicket, scope)).rejects.toMatchObject({
      status: 401,
    });

    const ownerTicketResponse = await owner.client.send(
      'post',
      `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`,
      { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
    );
    status(ownerTicketResponse, 201);
    const logoutTicket = joinTicketResponseSchema.parse(ownerTicketResponse.body).ticket;
    status(await owner.client.send('post', '/api/auth/logout'), 200);
    await expect(admission.consume(logoutTicket, scope)).rejects.toMatchObject({ status: 401 });
  });

  it('serializes consume against concurrent membership revocation', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    const response = await member.client.send(
      'post',
      `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`,
      { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
    );
    status(response, 201);
    const raw = joinTicketResponseSchema.parse(response.body).ticket;
    const admission = app.get(OfficeAdmissionService);
    const scope = {
      workspaceId,
      officeId: office!._id,
      mapVersion: vivoManifest.mapVersion,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    };
    const [consumeResult, revokeResult] = await Promise.allSettled([
      admission.consume(raw, scope),
      owner.client.send('delete', `/api/workspaces/${workspaceId}/members/${member.id}`),
    ]);
    expect(revokeResult.status).toBe('fulfilled');
    if (revokeResult.status === 'fulfilled') status(revokeResult.value, 200);
    if (consumeResult.status === 'rejected') {
      expect(consumeResult.reason).toMatchObject({ status: 403 });
    }
    if (consumeResult.status === 'fulfilled') {
      await expect(admission.consume(raw, scope)).rejects.toMatchObject({ status: 401 });
    } else {
      await expect(admission.consume(raw, scope)).rejects.toMatchObject({ status: 403 });
    }
  });

  it('checks expiry again after current-policy writes and requires exact startup indexes', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const office = await tenancy.offices.findOne({ workspaceId }).lean();
    const path = `/api/workspaces/${workspaceId}/offices/${office!._id}/join-ticket`;
    const issued = await owner.client.send('post', path, {
      mapVersion: vivoManifest.mapVersion,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    status(issued, 201);
    const raw = joinTicketResponseSchema.parse(issued.body).ticket;
    const ticketModels = app.get(OfficeJoinTicketModels);
    await ticketModels.tickets.updateOne(
      { ticketDigest: digest(raw) },
      { $set: { expiresAt: new Date(Date.now() + 1000) } },
    );
    const tenancyService = app.get(TenancyService);
    const originalLock = tenancyService.lockAccess.bind(tenancyService);
    let validWhenPolicyLocked = false;
    const lockSpy = vi.spyOn(tenancyService, 'lockAccess').mockImplementation(async (...args) => {
      const result = await originalLock(...args);
      const currentTicket = await ticketModels.tickets
        .findOne({ ticketDigest: digest(raw) })
        .lean();
      validWhenPolicyLocked = Boolean(currentTicket && currentTicket.expiresAt > new Date());
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return result;
    });
    try {
      await expect(
        app.get(OfficeAdmissionService).consume(raw, {
          workspaceId,
          officeId: office!._id,
          mapVersion: vivoManifest.mapVersion,
          protocolVersion: OFFICE_PROTOCOL_VERSION,
        }),
      ).rejects.toMatchObject({ status: 401 });
      expect(validWhenPolicyLocked).toBe(true);
    } finally {
      lockSpy.mockRestore();
    }

    const config = app.get(ConfigService);
    const previous = config.get('DB_AUTO_INDEX');
    config.set('DB_AUTO_INDEX', 'false');
    const indexService = app.get(IndexesService);
    const indexes = await ticketModels.tickets.collection.indexes();
    const uniqueIndex = indexes.find((index) => index.unique && index.key['ticketDigest'] === 1);
    const ttlIndex = indexes.find(
      (index) => index.expireAfterSeconds === 0 && index.key['expiresAt'] === 1,
    );
    expect(uniqueIndex?.name).toBeTruthy();
    expect(ttlIndex?.name).toBeTruthy();
    try {
      await ticketModels.tickets.collection.dropIndex(uniqueIndex!.name!);
      await ticketModels.tickets.collection.createIndex(
        { ticketDigest: 1, workspaceId: 1 },
        { unique: true, name: 'incorrect_ticket_digest_constraint' },
      );
      await expect(indexService.onApplicationBootstrap()).rejects.toThrow(
        'office ticket digest index',
      );
      await ticketModels.tickets.collection.dropIndex('incorrect_ticket_digest_constraint');
      await ticketModels.createIndexes();
      await ticketModels.tickets.collection.dropIndex(ttlIndex!.name!);
      await expect(indexService.onApplicationBootstrap()).rejects.toThrow(
        'office ticket TTL index',
      );
    } finally {
      await ticketModels.createIndexes();
      config.set('DB_AUTO_INDEX', previous);
    }
  });
});

async function issueTicket(user: Awaited<ReturnType<typeof account>>, workspaceId: string) {
  const office = await tenancy.offices.findOne({ workspaceId }).lean();
  if (!office) throw new Error('Office missing');
  const response = await user.client.send(
    'post',
    `/api/workspaces/${workspaceId}/offices/${office._id}/join-ticket`,
    { mapVersion: vivoManifest.mapVersion, protocolVersion: OFFICE_PROTOCOL_VERSION },
  );
  status(response, 201);
  return {
    office,
    ticket: joinTicketResponseSchema.parse(response.body).ticket,
  };
}

describe('office socket admission', () => {
  it('admits a valid ticket and emits a safe contract-valid ready snapshot', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { office, ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    const readyEvent = nextSocketEvent<unknown>(client, 'office:ready');
    try {
      await connectSocket(client);
      const ready = officeReadySchema.parse(await readyEvent);
      expect(ready).toMatchObject({
        workspaceId,
        officeId: office._id,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      expect(ready.snapshot.participants).toHaveLength(1);
      expect(ready.snapshot.participants[0]).toMatchObject({
        displayName: 'Test Person',
        appearance: { bodyId: 'commons-worker', paletteId: 'teal' },
        position: vivoManifest.spawn,
        seatId: null,
      });
      expect(ready.snapshot.seats.length).toBeGreaterThan(0);
      expect(ready.snapshot.seats.every((seat) => seat.occupantParticipationId === null)).toBe(
        true,
      );
      expect(ready.snapshot.participants[0]?.userId).toBe(owner.id);
      expect(Object.keys(ready.snapshot.participants[0]!)).not.toContain('sessionId');
    } finally {
      client.disconnect();
    }
  });

  it('stores office messages for 90 days, deduplicates retries, scopes history, and broadcasts to admitted members', async () => {
    const owner = await account();
    const member = await account();
    const outsider = await account();
    const workspaceId = await workspace(owner);
    const outsiderWorkspaceId = await workspace(outsider);
    await join(owner, workspaceId, member);
    const { office, ticket: ownerTicket } = await issueTicket(owner, workspaceId);
    const { ticket: memberTicket } = await issueTicket(member, workspaceId);
    const ownerSocket = officeSocket({
      ticket: ownerTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const memberSocket = officeSocket({
      ticket: memberTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const messageId = randomUUID();
    const body = { clientMessageId: messageId, text: 'Hello from the office' };
    try {
      const ownerReady = nextSocketEvent<unknown>(ownerSocket, 'office:ready');
      await connectSocket(ownerSocket);
      await ownerReady;
      const memberReady = nextSocketEvent<unknown>(memberSocket, 'office:ready');
      await connectSocket(memberSocket);
      await memberReady;

      const broadcast = nextSocketEvent<unknown>(memberSocket, 'chat:message');
      const sent = await owner.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${office._id}/messages`,
        body,
        messageId,
      );
      status(sent, 201);
      const message = officeMessageSchema.parse(sent.body.message);
      expect(message).toMatchObject({
        senderId: owner.id,
        senderName: 'Test Person',
        text: body.text,
      });
      expect(officeChatMessageEventSchema.parse(await broadcast)).toEqual(message);

      const stored = await app.get(ConversationModels).messages.findById(message.id).lean();
      expect(stored).toBeDefined();
      expect(stored!.expiresAt.getTime() - stored!.createdAt.getTime()).toBe(
        OFFICE_CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
      );
      const expiredAt = new Date(Date.now() - 1000);
      await app.get(ConversationModels).messages.create({
        _id: randomUUID(),
        workspaceId,
        officeId: office._id,
        senderId: member.id,
        senderName: 'Test Person',
        clientMessageId: randomUUID(),
        text: 'Expired history is filtered before TTL cleanup',
        createdAt: new Date(expiredAt.getTime() - 91 * 24 * 60 * 60 * 1000),
        expiresAt: expiredAt,
      });

      const replay = await owner.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${office._id}/messages`,
        body,
        messageId,
      );
      status(replay, 201);
      expect(replay.body.message).toEqual(message);
      const conflict = await owner.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${office._id}/messages`,
        { ...body, text: 'Changed message with the same retry ID' },
        messageId,
      );
      status(conflict, 409);

      const history = await member.client.get(
        `/api/workspaces/${workspaceId}/offices/${office._id}/messages`,
      );
      status(history, 200);
      expect(officeMessagesResponseSchema.parse(history.body).messages).toEqual([message]);
      status(
        await outsider.client.get(`/api/workspaces/${workspaceId}/offices/${office._id}/messages`),
        403,
      );
      status(
        await owner.client.get(
          `/api/workspaces/${outsiderWorkspaceId}/offices/${office._id}/messages`,
        ),
        403,
      );
      expect(
        await app
          .get(ConversationModels)
          .messages.countDocuments({ workspaceId, officeId: office._id }),
      ).toBe(2);
    } finally {
      ownerSocket.disconnect();
      memberSocket.disconnect();
    }
  });

  it('refuses to serve scoped chat without exact uniqueness, history and retention indexes', async () => {
    const models = app.get(ConversationModels);
    const config = app.get(ConfigService);
    const previous = config.get('DB_AUTO_INDEX');
    config.set('DB_AUTO_INDEX', 'false');
    const service = app.get(IndexesService);
    const indexes = await models.scopedMessages.collection.indexes();
    const unique = indexes.find((index) => index.unique && index.key['conversationKey'] === 1)!;
    const ttl = indexes.find((index) => index.expireAfterSeconds === 0)!;
    const history = indexes.find((index) => index.key['createdAt'] === -1)!;
    try {
      await models.scopedMessages.collection.dropIndex(unique.name!);
      await expect(service.onApplicationBootstrap()).rejects.toThrow(
        'space message idempotency index',
      );
      await models.createIndexes();
      await models.scopedMessages.collection.dropIndex(history.name!);
      await expect(service.onApplicationBootstrap()).rejects.toThrow('space message history index');
      await models.createIndexes();
      await models.scopedMessages.collection.dropIndex(ttl.name!);
      await expect(service.onApplicationBootstrap()).rejects.toThrow('space message TTL index');
    } finally {
      await models.createIndexes();
      config.set('DB_AUTO_INDEX', previous);
    }
  });

  it('pages retained General, Social and DM history with stable ordering and current access', async () => {
    const owner = await account();
    const member = await account();
    const bystander = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    await join(owner, workspaceId, bystander);
    const { office } = await issueTicket(owner, workspaceId);
    const models = app.get(ConversationModels);
    const base = `/api/workspaces/${workspaceId}/offices/${office._id}`;
    const dm = (peer: string) => `${base}/direct-messages/${peer}/messages`;
    const now = Date.now();
    const rows = Array.from({ length: 201 }, (_, index) => ({
      _id: randomUUID(),
      workspaceId,
      officeId: office._id,
      senderId: owner.id,
      senderName: 'History fixture',
      clientMessageId: randomUUID(),
      text: `History ${index}`,
      createdAt: new Date(now - (index === 0 ? 2_000 : 1_000)),
      expiresAt: new Date(now + 60_000),
    })).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a._id.localeCompare(b._id));
    await models.messages.insertMany(rows);
    const dmKey = `dm:${[owner.id, member.id].sort().join(':')}`;
    for (const conversationKey of ['channel:social', dmKey]) {
      await models.scopedMessages.insertMany(
        rows.map((row) => ({
          ...row,
          _id: randomUUID(),
          conversationKey,
        })),
      );
    }
    const page = async (path: string, before: string) => {
      const response = await member.client.get(`${path}?before=${before}`);
      status(response, 200);
      return spaceMessagesResponseSchema.parse(response.body);
    };
    const seenCursors: string[] = [];
    for (const path of [
      `${base}/channels/general/messages`,
      `${base}/channels/social/messages`,
      dm(owner.id),
    ]) {
      const legacyResponse = await member.client.get(path);
      status(legacyResponse, 200);
      expect(legacyResponse.body).not.toHaveProperty('nextCursor');
      const latest = await page(path, 'latest');
      expect(latest.messages).toEqual(legacyResponse.body.messages);
      expect(latest.messages).toHaveLength(100);
      expect(latest.nextCursor).toBeDefined();
      const older = await page(path, latest.nextCursor!);
      expect(older.messages).toHaveLength(100);
      const oldest = await page(path, older.nextCursor!);
      expect(oldest.messages).toHaveLength(1);
      expect(oldest.nextCursor).toBeUndefined();
      expect(oldest.messages[0]?.text).toBe('History 0');
      const all = [...oldest.messages, ...older.messages, ...latest.messages];
      expect(new Set(all.map(({ id }) => id)).size).toBe(201);
      expect(all).toEqual(
        [...all].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
      );
      seenCursors.push(latest.nextCursor!);
    }
    status(await member.client.get(`${dm(owner.id)}?before=not-a-cursor`), 400);
    const bystanderPage = await bystander.client.get(`${dm(owner.id)}?before=${seenCursors[2]}`);
    status(bystanderPage, 200);
    expect(spaceMessagesResponseSchema.parse(bystanderPage.body).messages).toEqual([]);
    status(
      await owner.client.send('delete', `/api/workspaces/${workspaceId}/members/${member.id}`),
      200,
    );
    status(
      await member.client.get(`${base}/channels/general/messages?before=${seenCursors[0]}`),
      403,
    );
    status(await member.client.get(`${dm(owner.id)}?before=${seenCursors[2]}`), 403);
  });

  it('isolates General, Social and private DMs, preserves legacy history and denies revoked members', async () => {
    const owner = await account();
    const member = await account();
    const bystander = await account();
    const outsider = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    await join(owner, workspaceId, bystander);
    const { office, ticket } = await issueTicket(owner, workspaceId);
    const memberTicket = (await issueTicket(member, workspaceId)).ticket;
    const bystanderTicket = (await issueTicket(bystander, workspaceId)).ticket;
    const sockets = [ticket, memberTicket, bystanderTicket].map((ticket) =>
      officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
    );
    const received: SpaceMessage[][] = [[], [], []];
    const base = `/api/workspaces/${workspaceId}/offices/${office._id}`;
    const general = `${base}/channels/general/messages`;
    const social = `${base}/channels/social/messages`;
    const dm = (userId: string) => `${base}/direct-messages/${userId}/messages`;
    const send = async (
      client: typeof owner.client,
      path: string,
      text: string,
      clientMessageId = randomUUID(),
    ) => {
      const result = await client.send('post', path, { text, clientMessageId });
      status(result, 201);
      return spaceMessageSchema.parse(result.body.message);
    };
    try {
      for (const [index, socket] of sockets.entries()) {
        socket.on('space:message', (payload) =>
          received[index]!.push(spaceMessageSchema.parse(payload)),
        );
        const ready = nextSocketEvent<unknown>(socket, 'office:ready');
        await connectSocket(socket);
        await ready;
      }
      const legacy = await owner.client.send('post', `${base}/messages`, {
        clientMessageId: randomUUID(),
        text: 'Existing office history',
      });
      status(legacy, 201);
      const migrated = spaceMessagesResponseSchema.parse(
        (await member.client.get(general)).body,
      ).messages;
      expect(migrated).toEqual([
        { ...legacy.body.message, scope: { kind: 'channel', id: 'general' } },
      ]);

      const socialEvent = nextSocketEvent<unknown>(sockets[1]!, 'space:message');
      const retryId = randomUUID();
      const socialMessage = await send(owner.client, social, 'Social only', retryId);
      expect(await socialEvent).toEqual(socialMessage);
      expect(await send(owner.client, social, 'Social only', retryId)).toEqual(socialMessage);
      status(
        await owner.client.send('post', social, { clientMessageId: retryId, text: 'Changed' }),
        409,
      );
      const generalMessage = await send(owner.client, general, 'General only', retryId);
      expect(generalMessage.id).not.toBe(socialMessage.id);
      expect(
        spaceMessagesResponseSchema.parse((await member.client.get(social)).body).messages,
      ).toEqual([socialMessage]);
      expect(
        spaceMessagesResponseSchema.parse((await owner.client.get(general)).body).messages,
      ).not.toContainEqual(socialMessage);

      const privateEvent = nextSocketEvent<unknown>(sockets[1]!, 'space:message');
      const privateMessage = await send(owner.client, dm(member.id), 'Only the two of us', retryId);
      expect(await privateEvent).toEqual(privateMessage);
      expect(privateMessage.scope).toEqual({ kind: 'dm', userIds: [owner.id, member.id].sort() });
      expect(await send(owner.client, dm(member.id), 'Only the two of us', retryId)).toEqual(
        privateMessage,
      );
      status(
        await owner.client.send('post', dm(member.id), {
          clientMessageId: retryId,
          text: 'Changed private message',
        }),
        409,
      );
      const reply = await send(member.client, dm(owner.id), 'A private reply');
      for (const [client, peerId] of [
        [owner.client, member.id],
        [member.client, owner.id],
      ] as const) {
        expect(
          spaceMessagesResponseSchema.parse((await client.get(dm(peerId))).body).messages,
        ).toEqual([privateMessage, reply]);
      }
      expect(
        spaceMessagesResponseSchema.parse((await bystander.client.get(dm(member.id))).body)
          .messages,
      ).toEqual([]);
      expect(received[2]!.filter((message) => message.scope.kind === 'dm')).toEqual([]);
      status(await outsider.client.get(dm(owner.id)), 403);
      status(await owner.client.get(dm(outsider.id)), 404);
      status(
        await owner.client.send('post', dm(outsider.id), {
          clientMessageId: randomUUID(),
          text: 'Cross-space',
        }),
        404,
      );
      status(
        await owner.client.send('post', dm(member.id), {
          clientMessageId: randomUUID(),
          text: 'Forged',
          userIds: [owner.id, bystander.id],
        }),
        400,
      );
      status(await owner.client.get(`${base}/channels/unknown/messages`), 400);
      status(await owner.client.get(dm(owner.id)), 400);
      const stored = await app
        .get(ConversationModels)
        .scopedMessages.findById(privateMessage.id)
        .lean();
      expect(stored!.expiresAt.getTime() - stored!.createdAt.getTime()).toBe(
        90 * 24 * 60 * 60 * 1000,
      );
      await app.get(ConversationModels).scopedMessages.create({
        ...stored!,
        _id: randomUUID(),
        clientMessageId: randomUUID(),
        text: 'Expired',
        expiresAt: new Date(Date.now() - 1000),
      });
      expect(
        spaceMessagesResponseSchema.parse((await owner.client.get(dm(member.id))).body).messages,
      ).toEqual([privateMessage, reply]);

      status(
        await owner.client.send('delete', `/api/workspaces/${workspaceId}/members/${member.id}`),
        200,
      );
      status(await member.client.get(general), 403);
      status(await member.client.get(social), 403);
      status(await member.client.get(dm(owner.id)), 403);
      status(
        await member.client.send('post', dm(owner.id), {
          clientMessageId: randomUUID(),
          text: 'After removal',
        }),
        403,
      );
      status(await owner.client.get(dm(member.id)), 404);
      status(
        await owner.client.send('post', dm(member.id), {
          clientMessageId: randomUUID(),
          text: 'Removed recipient',
        }),
        404,
      );
      const afterRevocation = nextSocketEvent<unknown>(sockets[2]!, 'space:message');
      const after = await send(owner.client, social, 'After removal');
      expect(await afterRevocation).toEqual(after);
      expect(received[1]!.some((message) => message.id === after.id)).toBe(false);
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });

  it('moves only by server intent and broadcasts ordered state to another client', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const { ticket: ownerTicket } = await issueTicket(owner, workspaceId);
    const { ticket: memberTicket } = await issueTicket(member, workspaceId);
    const ownerSocket = officeSocket({
      ticket: ownerTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const memberSocket = officeSocket({
      ticket: memberTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    try {
      const ownerReadyEvent = nextSocketEvent<unknown>(ownerSocket, 'office:ready');
      await connectSocket(ownerSocket);
      const ownerReady = officeReadySchema.parse(await ownerReadyEvent);
      const memberReadyEvent = nextSocketEvent<unknown>(memberSocket, 'office:ready');
      await connectSocket(memberSocket);
      const memberReady = officeReadySchema.parse(await memberReadyEvent);
      const ownerStart = ownerReady.snapshot.participants.find(
        (participant) => participant.participationId === ownerReady.participationId,
      )!.position;
      const movementDeltaEvent = nextSocketEvent<Record<string, unknown>>(
        memberSocket,
        'world:delta',
      );
      const input = {
        eventId: randomUUID(),
        officeEpoch: ownerReady.snapshot.officeEpoch,
        payload: { sequence: 1, dx: 1, dy: 0 },
      };
      const ack = await new Promise<unknown>((resolve) => {
        ownerSocket.emit('world:input', input, resolve);
      });
      expect(officeCommandAckSchema.parse(ack)).toEqual({ eventId: input.eventId, ok: true });
      const delta = await movementDeltaEvent;
      const moved = worldDeltaSchema
        .parse(delta)
        .participants.find(
          (participant) => participant.participationId === ownerReady.participationId,
        );
      expect(moved?.position.x).toBeGreaterThan(ownerStart.x);
      expect(moved?.position.y).toBe(ownerStart.y);
      expect(moved?.lastProcessedInputSequence).toBe(1);
      expect(memberReady.snapshot.participants).toHaveLength(2);

      const staleSequence = { ...input, eventId: randomUUID() };
      const staleAck = await new Promise<unknown>((resolve) => {
        ownerSocket.emit('world:input', staleSequence, resolve);
      });
      expect(officeCommandAckSchema.parse(staleAck)).toMatchObject({
        eventId: staleSequence.eventId,
        ok: false,
        error: { code: 'stale_version' },
      });

      const staleEpoch = {
        ...input,
        eventId: randomUUID(),
        officeEpoch: randomUUID(),
        payload: { sequence: 2, dx: 1, dy: 0 },
      };
      const epochAck = await new Promise<unknown>((resolve) => {
        ownerSocket.emit('world:input', staleEpoch, resolve);
      });
      expect(officeCommandAckSchema.parse(epochAck)).toMatchObject({
        eventId: staleEpoch.eventId,
        ok: false,
        error: { code: 'stale_epoch' },
      });

      for (let sequence = 2; sequence <= 28; sequence += 1) {
        const repeatedInput = {
          eventId: randomUUID(),
          officeEpoch: ownerReady.snapshot.officeEpoch,
          payload: { sequence, dx: 1, dy: 0 },
        };
        const repeatedAck = await new Promise<unknown>((resolve) => {
          ownerSocket.emit('world:input', repeatedInput, resolve);
        });
        expect(officeCommandAckSchema.parse(repeatedAck)).toMatchObject({
          eventId: repeatedInput.eventId,
          ok: true,
        });
      }
      const floodedInput = {
        eventId: randomUUID(),
        officeEpoch: ownerReady.snapshot.officeEpoch,
        payload: { sequence: 29, dx: 1, dy: 0 },
      };
      const floodedAck = await new Promise<unknown>((resolve) => {
        ownerSocket.emit('world:input', floodedInput, resolve);
      });
      expect(officeCommandAckSchema.parse(floodedAck)).toMatchObject({
        eventId: floodedInput.eventId,
        ok: false,
        error: { code: 'rate_limited' },
      });
    } finally {
      ownerSocket.disconnect();
      memberSocket.disconnect();
    }
  });

  it('applies presence and seat commands through the live socket protocol', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const readyEvent = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      const ready = officeReadySchema.parse(await readyEvent);

      const presenceDeltaEvent = nextSocketEvent<unknown>(client, 'world:delta');
      const presence = {
        eventId: randomUUID(),
        officeEpoch: ready.snapshot.officeEpoch,
        payload: { availability: 'away' },
      };
      const presenceAck = await new Promise<unknown>((resolve) => {
        client.emit('presence:update', presence, resolve);
      });
      expect(officeCommandAckSchema.parse(presenceAck)).toEqual({
        eventId: presence.eventId,
        ok: true,
      });
      expect(worldDeltaSchema.parse(await presenceDeltaEvent)).toMatchObject({
        baseVersion: ready.snapshot.stateVersion,
        participants: [{ participationId: ready.participationId, availability: 'away' }],
      });

      const invalidSeat = {
        eventId: randomUUID(),
        officeEpoch: ready.snapshot.officeEpoch,
        payload: { seatId: 'commons-seat-that-does-not-exist' },
      };
      const sitAck = await new Promise<unknown>((resolve) => {
        client.emit('seat:sit', invalidSeat, resolve);
      });
      expect(officeCommandAckSchema.parse(sitAck)).toMatchObject({
        eventId: invalidSeat.eventId,
        ok: false,
        error: { code: 'seat_unavailable' },
      });

      const stand = {
        eventId: randomUUID(),
        officeEpoch: ready.snapshot.officeEpoch,
        payload: {},
      };
      const standAck = await new Promise<unknown>((resolve) => {
        client.emit('seat:stand', stand, resolve);
      });
      expect(officeCommandAckSchema.parse(standAck)).toMatchObject({
        eventId: stand.eventId,
        ok: false,
        error: { code: 'seat_unavailable' },
      });
    } finally {
      client.disconnect();
    }
  });

  it('routes live waves within the current office and allows repeated greetings with bounded bursts', async () => {
    const owner = await account();
    const member = await account();
    const observer = await account();
    const otherOwner = await account();
    const workspaceId = await workspace(owner);
    const otherWorkspaceId = await workspace(otherOwner);
    await join(owner, workspaceId, member);
    await join(owner, workspaceId, observer);
    const [{ ticket: ownerTicket }, { ticket: memberTicket }, { ticket: observerTicket }] =
      await Promise.all([
        issueTicket(owner, workspaceId),
        issueTicket(member, workspaceId),
        issueTicket(observer, workspaceId),
      ]);
    const { ticket: otherTicket } = await issueTicket(otherOwner, otherWorkspaceId);
    const ownerSocket = officeSocket({
      ticket: ownerTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const memberSocket = officeSocket({
      ticket: memberTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const observerSocket = officeSocket({
      ticket: observerTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const otherSocket = officeSocket({
      ticket: otherTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const received: unknown[] = [];
    ownerSocket.on('office:wave', (event) => received.push(event));
    memberSocket.on('office:wave', (event) => received.push(event));
    observerSocket.on('office:wave', (event) => received.push(event));
    try {
      // Keep the monotonic clock past the replay window while sockets connect and wave commands race.
      const lateNow = performance.now() + 90_000;
      const lateClock = vi.spyOn(performance, 'now').mockReturnValue(lateNow);
      const ownerReadyEvent = nextSocketEvent<unknown>(ownerSocket, 'office:ready');
      await connectSocket(ownerSocket);
      const ownerReady = officeReadySchema.parse(await ownerReadyEvent);
      const memberReadyEvent = nextSocketEvent<unknown>(memberSocket, 'office:ready');
      await connectSocket(memberSocket);
      const memberReady = officeReadySchema.parse(await memberReadyEvent);
      const observerReadyEvent = nextSocketEvent<unknown>(observerSocket, 'office:ready');
      await connectSocket(observerSocket);
      const observerReady = officeReadySchema.parse(await observerReadyEvent);
      const otherReadyEvent = nextSocketEvent<unknown>(otherSocket, 'office:ready');
      await connectSocket(otherSocket);
      const otherReady = officeReadySchema.parse(await otherReadyEvent);

      const command = {
        eventId: randomUUID(),
        officeEpoch: ownerReady.snapshot.officeEpoch,
        payload: { targetParticipationId: memberReady.participationId },
      };
      const waveEvent = nextSocketEvent<unknown>(memberSocket, 'office:wave');
      const firstAck = new Promise<unknown>((resolve) =>
        ownerSocket.emit('office:wave', command, resolve),
      );
      const replayAck = new Promise<unknown>((resolve) =>
        ownerSocket.emit('office:wave', command, resolve),
      );
      const notice = officeWaveSchema.parse(await waveEvent);
      expect(notice).toMatchObject({
        eventId: command.eventId,
        senderParticipationId: ownerReady.participationId,
        senderName: 'Test Person',
        recipientParticipationId: memberReady.participationId,
      });
      expect(officeCommandAckSchema.parse(await firstAck)).toMatchObject({
        eventId: command.eventId,
        ok: true,
      });
      expect(officeCommandAckSchema.parse(await replayAck)).toMatchObject({
        eventId: command.eventId,
        ok: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(received).toHaveLength(3);

      const spam = {
        eventId: randomUUID(),
        officeEpoch: ownerReady.snapshot.officeEpoch,
        payload: { targetParticipationId: memberReady.participationId },
      };
      const spamAck = await new Promise<unknown>((resolve) =>
        ownerSocket.emit('office:wave', spam, resolve),
      );
      expect(officeCommandAckSchema.parse(spamAck)).toMatchObject({
        eventId: spam.eventId,
        ok: true,
      });

      // A fresh sender can send multiple greetings concurrently; replay protection stays atomic.
      const ownerWave = nextSocketEvent<unknown>(ownerSocket, 'office:wave');
      const burst = [randomUUID(), randomUUID()].map((eventId) => ({
        eventId,
        officeEpoch: ownerReady.snapshot.officeEpoch,
        payload: { targetParticipationId: ownerReady.participationId },
      }));
      const burstAcks = await Promise.all(
        burst.map(
          (event) =>
            new Promise<unknown>((resolve) => observerSocket.emit('office:wave', event, resolve)),
        ),
      );
      const parsedAcks = burstAcks.map((ack) => officeCommandAckSchema.parse(ack));
      expect(
        parsedAcks.filter((ack) => ack.ok),
        JSON.stringify(parsedAcks),
      ).toHaveLength(2);
      expect(parsedAcks.filter((ack) => !ack.ok && ack.error.code === 'rate_limited')).toHaveLength(
        0,
      );
      expect(officeWaveSchema.parse(await ownerWave)).toMatchObject({
        senderParticipationId: observerReady.participationId,
        recipientParticipationId: ownerReady.participationId,
      });
      const floodAcks = await Promise.all(
        Array.from(
          { length: 10 },
          () =>
            new Promise<unknown>((resolve) =>
              observerSocket.emit(
                'office:wave',
                {
                  ...burst[0],
                  eventId: randomUUID(),
                },
                resolve,
              ),
            ),
        ),
      );
      const flood = floodAcks.map((ack) => officeCommandAckSchema.parse(ack));
      expect(flood.filter((ack) => ack.ok)).toHaveLength(6);
      expect(flood.filter((ack) => !ack.ok && ack.error.code === 'rate_limited')).toHaveLength(4);
      lateClock.mockReturnValue(lateNow + 1001);
      const recovered = await new Promise<unknown>((resolve) =>
        observerSocket.emit(
          'office:wave',
          {
            ...burst[0],
            eventId: randomUUID(),
          },
          resolve,
        ),
      );
      expect(officeCommandAckSchema.parse(recovered).ok).toBe(true);
      lateClock.mockRestore();

      const offlineId = memberReady.participationId;
      const memberRemoved = nextSocketEvent<unknown>(ownerSocket, 'world:delta');
      memberSocket.disconnect();
      await memberRemoved;
      const offline = {
        eventId: randomUUID(),
        officeEpoch: ownerReady.snapshot.officeEpoch,
        payload: { targetParticipationId: offlineId },
      };
      const offlineAck = await new Promise<unknown>((resolve) =>
        ownerSocket.emit('office:wave', offline, resolve),
      );
      expect(officeCommandAckSchema.parse(offlineAck)).toMatchObject({
        eventId: offline.eventId,
        ok: false,
        error: { code: 'conflict' },
      });
      const crossOffice = {
        eventId: randomUUID(),
        officeEpoch: ownerReady.snapshot.officeEpoch,
        payload: { targetParticipationId: otherReady.participationId },
      };
      const crossOfficeAck = await new Promise<unknown>((resolve) =>
        ownerSocket.emit('office:wave', crossOffice, resolve),
      );
      expect(officeCommandAckSchema.parse(crossOfficeAck)).toMatchObject({
        eventId: crossOffice.eventId,
        ok: false,
        error: { code: 'conflict' },
      });
    } finally {
      ownerSocket.disconnect();
      memberSocket.disconnect();
      observerSocket.disconnect();
      otherSocket.disconnect();
    }
  });

  it(
    `keeps proximity conversation state private and ends it on ${mediaEndScenario}`,
    async () => {
      const owner = await account();
      const first = await account();
      const second = await account();
      const observer = await account();
      const workspaceId = await workspace(owner);
      await join(owner, workspaceId, first);
      await join(owner, workspaceId, second);
      await join(owner, workspaceId, observer);

      const [{ ticket: firstTicket }, { ticket: secondTicket }, { ticket: observerTicket }] =
        await Promise.all([
          issueTicket(first, workspaceId),
          issueTicket(second, workspaceId),
          issueTicket(observer, workspaceId),
        ]);
      const firstSocket = officeSocket({
        ticket: firstTicket,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      const secondSocket = officeSocket({
        ticket: secondTicket,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      const observerSocket = officeSocket({
        ticket: observerTicket,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      const firstConversationUpdates = socketEventQueue(firstSocket, 'conversation:update');
      const secondConversationUpdates = socketEventQueue(secondSocket, 'conversation:update');
      const observerNotices: unknown[] = [];
      let applicationGuard: ApplicationGuard | undefined;
      let mediaUpstream: ReturnType<typeof createServer> | undefined;
      let mediaFixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let liveKitFixture: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let applicationMediaClient: ApplicationMediaClient | undefined;
      let crossCompanyMediaClient: ApplicationMediaClient | undefined;
      let retirementDirectory: string | undefined;
      let crossCompanyOwner: Awaited<ReturnType<typeof account>> | undefined;
      let crossCompanyMember: Awaited<ReturnType<typeof account>> | undefined;
      let crossCompanyWorkspaceId: string | undefined;
      let crossCompanyOwnerSocket: Socket | undefined;
      let crossCompanyMemberSocket: Socket | undefined;
      let crossCompanyOwnerConversationUpdates: ReturnType<typeof socketEventQueue> | undefined;
      let crossCompanyMemberConversationUpdates: ReturnType<typeof socketEventQueue> | undefined;
      let crossCompanyOwnerReady: ReturnType<typeof officeReadySchema.parse> | undefined;
      let crossCompanyMemberReady: ReturnType<typeof officeReadySchema.parse> | undefined;
      let crossCompanyJoining: ReturnType<typeof conversationUpdateSchema.parse> | undefined;
      let crossCompanyActive: ReturnType<typeof conversationUpdateSchema.parse> | undefined;
      const forwardedSignalingPaths: string[] = [];
      observerSocket.on('conversation:update', (notice: unknown) => observerNotices.push(notice));

      try {
        const firstReadyEvent = nextSocketEvent<unknown>(firstSocket, 'office:ready');
        await connectSocket(firstSocket);
        const firstReady = officeReadySchema.parse(await firstReadyEvent);
        const secondReadyEvent = nextSocketEvent<unknown>(secondSocket, 'office:ready');
        await connectSocket(secondSocket);
        const secondReady = officeReadySchema.parse(await secondReadyEvent);
        const observerReadyEvent = nextSocketEvent<unknown>(observerSocket, 'office:ready');
        await connectSocket(observerSocket);
        const observerReady = officeReadySchema.parse(await observerReadyEvent);
        // Nearby participants now join automatically. Use the public availability command to
        // move this privacy observer out before measuring delivery to non-members. The first pair
        // may already have formed before this observer connects, so retain queued events and match
        // the joining notice against the authoritative current generation below.
        const observerAwayCommand = {
          eventId: randomUUID(),
          officeEpoch: observerReady.snapshot.officeEpoch,
          payload: { availability: 'away' },
        };
        const observerAwayAck = officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            observerSocket.emit('presence:update', observerAwayCommand, resolve),
          ),
        );
        expect(observerAwayAck).toMatchObject({ eventId: observerAwayCommand.eventId, ok: true });
        observerNotices.length = 0;

        if (runMediaCrossCompany) {
          crossCompanyOwner = await account();
          crossCompanyMember = await account();
          crossCompanyWorkspaceId = await workspace(crossCompanyOwner);
          await join(crossCompanyOwner, crossCompanyWorkspaceId, crossCompanyMember);
          const [ownerTicket, memberTicket] = await Promise.all([
            issueTicket(crossCompanyOwner, crossCompanyWorkspaceId),
            issueTicket(crossCompanyMember, crossCompanyWorkspaceId),
          ]);
          crossCompanyOwnerSocket = officeSocket({
            ticket: ownerTicket.ticket,
            protocolVersion: OFFICE_PROTOCOL_VERSION,
          });
          crossCompanyMemberSocket = officeSocket({
            ticket: memberTicket.ticket,
            protocolVersion: OFFICE_PROTOCOL_VERSION,
          });
          crossCompanyOwnerConversationUpdates = socketEventQueue(
            crossCompanyOwnerSocket,
            'conversation:update',
          );
          crossCompanyMemberConversationUpdates = socketEventQueue(
            crossCompanyMemberSocket,
            'conversation:update',
          );
          const crossOwnerReadyEvent = nextSocketEvent<unknown>(
            crossCompanyOwnerSocket,
            'office:ready',
          );
          await connectSocket(crossCompanyOwnerSocket);
          crossCompanyOwnerReady = officeReadySchema.parse(await crossOwnerReadyEvent);
          const crossMemberReadyEvent = nextSocketEvent<unknown>(
            crossCompanyMemberSocket,
            'office:ready',
          );
          await connectSocket(crossCompanyMemberSocket);
          crossCompanyMemberReady = officeReadySchema.parse(await crossMemberReadyEvent);
        }

        const firstParticipant = firstReady.snapshot.participants.find(
          (participant) => participant.participationId === firstReady.participationId,
        )!;
        const secondParticipant = secondReady.snapshot.participants.find(
          (participant) => participant.participationId === secondReady.participationId,
        )!;
        expect(
          Math.hypot(
            firstParticipant.position.x - secondParticipant.position.x,
            firstParticipant.position.y - secondParticipant.position.y,
          ) / 32,
        ).toBeLessThanOrEqual(2);

        const expectedPairIds = [firstReady.participationId, secondReady.participationId].sort();
        const currentPairGeneration = () => {
          const permits = app
            .get(OfficeRuntimeService)
            .proximityMediaPermits()
            .filter((permit) => expectedPairIds.includes(permit.identity));
          return permits.length === 2 && permits[0]!.generation === permits[1]!.generation
            ? permits[0]!.generation
            : null;
        };
        const isProximityJoining = (raw: unknown) => {
          const parsed = conversationUpdateSchema.safeParse(raw);
          return (
            parsed.success &&
            parsed.data.kind === 'proximity' &&
            parsed.data.state === 'joining' &&
            parsed.data.generation === currentPairGeneration() &&
            parsed.data.participants
              .map(({ participationId }) => participationId)
              .sort()
              .join(',') === expectedPairIds.join(',')
          );
        };
        const firstJoinNotice = firstConversationUpdates(isProximityJoining);
        const secondJoinNotice = secondConversationUpdates(isProximityJoining);
        const crossCompanyOwnerJoinNotice =
          crossCompanyOwnerConversationUpdates?.(isProximityJoining);
        const crossCompanyMemberJoinNotice =
          crossCompanyMemberConversationUpdates?.(isProximityJoining);
        if (
          crossCompanyOwnerSocket &&
          crossCompanyMemberSocket &&
          crossCompanyOwnerReady &&
          crossCompanyMemberReady &&
          crossCompanyOwnerConversationUpdates &&
          crossCompanyMemberConversationUpdates &&
          crossCompanyOwnerJoinNotice &&
          crossCompanyMemberJoinNotice
        ) {
          crossCompanyJoining = conversationUpdateSchema.parse(await crossCompanyOwnerJoinNotice);
          expect(conversationUpdateSchema.parse(await crossCompanyMemberJoinNotice)).toEqual(
            crossCompanyJoining,
          );
          expect(crossCompanyJoining).toMatchObject({
            kind: 'proximity',
            state: 'joining',
            version: 1,
            mediaReady: false,
          });
        }
        const joining = conversationUpdateSchema.parse(await firstJoinNotice);
        expect(conversationUpdateSchema.parse(await secondJoinNotice)).toEqual(joining);
        if (crossCompanyJoining)
          expect(crossCompanyJoining.conversationId).not.toBe(joining.conversationId);
        expect(joining).toMatchObject({
          officeEpoch: firstReady.snapshot.officeEpoch,
          kind: 'proximity',
          state: 'joining',
          mediaReady: false,
        });
        expect(joining.version).toBeGreaterThan(0);
        expect(joining.participants.map(({ participationId }) => participationId).sort()).toEqual(
          expectedPairIds,
        );

        const challenge = {
          epoch: 'a'.repeat(64),
          nonce: randomBytes(32).toString('hex'),
        };
        activeMediaPolicyEpoch = challenge.epoch;
        const pullBody = JSON.stringify(challenge);
        const unsignedPull = await request(app.getHttpServer())
          .post('/api/media/internal/policy/pull')
          .set('Content-Type', 'application/json')
          .send(pullBody);
        status(unsignedPull, 401);

        const alteredPullBody = JSON.stringify({
          ...challenge,
          nonce: randomBytes(32).toString('hex'),
        });
        const alteredPull = await request(app.getHttpServer())
          .post('/api/media/internal/policy/pull')
          .set(
            'X-CP07-Signature',
            createHmac('sha256', mediaMachineKey).update(pullBody).digest('hex'),
          )
          .set('Content-Type', 'application/json')
          .send(alteredPullBody);
        status(alteredPull, 401);

        const signedPull = await request(app.getHttpServer())
          .post('/api/media/internal/policy/pull')
          .set(
            'X-CP07-Signature',
            createHmac('sha256', mediaMachineKey).update(pullBody).digest('hex'),
          )
          .set('Content-Type', 'application/json')
          .send(pullBody);
        status(signedPull, 200);
        const snapshot = mediaPolicySnapshotSchema.parse(JSON.parse(signedPull.text));
        expect(snapshot).toMatchObject({
          epoch: challenge.epoch,
          nonce: challenge.nonce,
          sequence: 1,
        });
        const expectedPermitIdentities = [
          firstReady.participationId,
          secondReady.participationId,
          ...(crossCompanyOwnerReady ? [crossCompanyOwnerReady.participationId] : []),
          ...(crossCompanyMemberReady ? [crossCompanyMemberReady.participationId] : []),
        ];
        expect(snapshot.permits).toHaveLength(expectedPermitIdentities.length);
        expect(snapshot.permits.map(({ identity }) => identity).sort()).toEqual(
          expectedPermitIdentities.sort(),
        );
        const expectedGenerations = new Set([
          joining.generation,
          ...(crossCompanyJoining ? [crossCompanyJoining.generation] : []),
        ]);
        for (const permit of snapshot.permits) {
          expect(expectedGenerations.has(permit.generation)).toBe(true);
          expect(permit.room).toBe(permit.generation);
          expect(permit.version).toBe(1);
          expect(permit.sources).toEqual(['microphone']);
        }
        expect(signedPull.headers['x-cp07-signature']).toBe(
          createHmac('sha256', mediaMachineKey).update(signedPull.text).digest('hex'),
        );

        const unsignedMetrics = await request(app.getHttpServer())
          .post('/api/media/internal/metrics/meeting-screen-share')
          .set('Content-Type', 'application/json')
          .send('{}');
        status(unsignedMetrics, 401);
        const metricsBody = '{}';
        const signedMetrics = await request(app.getHttpServer())
          .post('/api/media/internal/metrics/meeting-screen-share')
          .set(
            'X-CP07-Signature',
            createHmac('sha256', mediaMachineKey).update(metricsBody).digest('hex'),
          )
          .set('Content-Type', 'application/json')
          .send(metricsBody);
        status(signedMetrics, 200);
        expect(signedMetrics.body).toMatchObject({
          screenSharingEnabled: true,
          starts: {
            attempts: expect.any(Number),
            succeeded: expect.any(Number),
            failed: expect.any(Number),
          },
          shares: { active: expect.any(Number), starting: expect.any(Number) },
          viewerTimeToFirstFrameMs: { samples: expect.any(Number) },
          apiProcess: { rssBytes: expect.any(Number), heapUsedBytes: expect.any(Number) },
          livekit: { available: expect.any(Boolean) },
        });
        expect(JSON.stringify(signedMetrics.body)).not.toContain(firstReady.participationId);

        status(
          await first.client.send(
            'post',
            `/api/conversations/${joining.conversationId}/media-token`,
            {
              participationId: firstReady.participationId,
              conversationVersion: joining.version,
            },
          ),
          409,
        );

        const firstActiveNotice = nextSocketEvent<unknown>(firstSocket, 'conversation:update');
        const secondActiveNotice = nextSocketEvent<unknown>(secondSocket, 'conversation:update');
        const crossCompanyOwnerActiveNotice = crossCompanyOwnerSocket
          ? nextSocketEvent<unknown>(crossCompanyOwnerSocket, 'conversation:update')
          : undefined;
        const crossCompanyMemberActiveNotice = crossCompanyMemberSocket
          ? nextSocketEvent<unknown>(crossCompanyMemberSocket, 'conversation:update')
          : undefined;
        const acknowledgement = {
          epoch: snapshot.epoch,
          nonce: snapshot.nonce,
          sequence: snapshot.sequence,
        };
        const acknowledgementBody = JSON.stringify(acknowledgement);
        const installed = await request(app.getHttpServer())
          .post('/api/media/internal/policy/ack')
          .set(
            'X-CP07-Signature',
            createHmac('sha256', mediaMachineKey).update(acknowledgementBody).digest('hex'),
          )
          .set('Content-Type', 'application/json')
          .send(acknowledgementBody);
        status(installed, 200);
        expect(installed.body).toEqual({ acknowledged: true, sequence: 1 });
        expect(installed.headers['x-cp07-signature']).toBe(
          createHmac('sha256', mediaMachineKey).update(installed.text).digest('hex'),
        );
        const active = conversationUpdateSchema.parse(await firstActiveNotice);
        expect(conversationUpdateSchema.parse(await secondActiveNotice)).toEqual(active);
        expect(active).toMatchObject({
          conversationId: joining.conversationId,
          generation: joining.generation,
          state: 'active',
          mediaReady: true,
        });
        expect(active.version).toBeGreaterThan(joining.version);
        if (crossCompanyOwnerActiveNotice && crossCompanyMemberActiveNotice) {
          crossCompanyActive = conversationUpdateSchema.parse(await crossCompanyOwnerActiveNotice);
          expect(conversationUpdateSchema.parse(await crossCompanyMemberActiveNotice)).toEqual(
            crossCompanyActive,
          );
          expect(crossCompanyActive).toMatchObject({
            conversationId: crossCompanyJoining?.conversationId,
            generation: crossCompanyJoining?.generation,
            kind: 'proximity',
            state: 'active',
            mediaReady: true,
          });
          expect(crossCompanyActive.version).toBeGreaterThan(crossCompanyJoining!.version);
          expect(crossCompanyActive.generation).not.toBe(active.generation);
        }

        const tokenPath = `/api/conversations/${joining.conversationId}/media-token`;
        const issued = await first.client.send('post', tokenPath, {
          participationId: firstReady.participationId,
          conversationVersion: active.version,
        });
        status(issued, 200);
        const mediaGrant = mediaTokenResponseSchema.parse(issued.body);
        expect(issued.headers['cache-control']).toBe('no-store');
        expect(mediaGrant).toMatchObject({
          serverUrl: runLiveMediaFixture
            ? `ws://127.0.0.1:${liveMediaGuardPort}`
            : 'wss://livekit.gather.test',
          conversationVersion: active.version,
          generation: active.generation,
        });
        const tokenClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
          mediaGrant.token,
          0,
        );
        expect(tokenClaims.sub).toBe(firstReady.participationId);
        expect(tokenClaims.exp).toBe(Date.parse(mediaGrant.expiresAt) / 1000);
        expect(tokenClaims.video).toMatchObject({
          room: active.generation,
          roomJoin: true,
          roomAdmin: false,
          canPublish: true,
          canPublishSources: ['microphone'],
          canSubscribe: true,
          canPublishData: false,
          canUpdateOwnMetadata: false,
        });
        expect(tokenClaims.video).not.toHaveProperty('roomCreate');
        expect(tokenClaims.video).not.toHaveProperty('roomList');
        expect(tokenClaims.video).not.toHaveProperty('roomRecord');
        const applicationTokenExpiries = [tokenClaims.exp];
        const crossCompanyMediaGrants: Array<{
          serverUrl: string;
          token: string;
          conversationVersion: number;
          generation: string;
          identity: string;
        }> = [];
        if (
          crossCompanyActive &&
          crossCompanyOwner &&
          crossCompanyMember &&
          crossCompanyOwnerReady &&
          crossCompanyMemberReady
        ) {
          for (const [companyAccount, ready] of [
            [crossCompanyOwner, crossCompanyOwnerReady],
            [crossCompanyMember, crossCompanyMemberReady],
          ] as const) {
            const crossIssued = await companyAccount.client.send(
              'post',
              `/api/conversations/${crossCompanyActive.conversationId}/media-token`,
              {
                participationId: ready.participationId,
                conversationVersion: crossCompanyActive.version,
              },
            );
            status(crossIssued, 200);
            const crossGrant = mediaTokenResponseSchema.parse(crossIssued.body);
            const crossClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
              crossGrant.token,
              0,
            );
            expect(crossClaims.sub).toBe(ready.participationId);
            expect(crossClaims.video?.room).toBe(crossCompanyActive.generation);
            applicationTokenExpiries.push(crossClaims.exp);
            crossCompanyMediaGrants.push({ ...crossGrant, identity: ready.participationId });
          }
        }

        if (runLiveMediaFixture) {
          liveKitFixture = await startLiveKitFixture();
          mediaFixture = await startViteMediaFixture();
        } else {
          mediaUpstream = createServer((incoming, response) => {
            forwardedSignalingPaths.push(
              new URL(incoming.url ?? '/', 'http://upstream.local').pathname,
            );
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end('{}');
          });
        }
        const upstreamPort =
          liveKitFixture?.signalingPort ?? (await listenLoopback(mediaUpstream!));
        const guardPortProbe = liveMediaGuardPort ? undefined : createServer();
        const guardPort = liveMediaGuardPort ?? (await listenLoopback(guardPortProbe!));
        if (guardPortProbe) await closeHttpServer(guardPortProbe);
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-cp08-app-guard-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        applicationGuard = startApplicationGuard({
          apiBaseUrl: `http://127.0.0.1:${apiAddress.port}`,
          epoch: challenge.epoch,
          host: '127.0.0.1',
          port: guardPort,
          retirementDirectory,
          sfuUpstream: `http://127.0.0.1:${upstreamPort}`,
          ...(mediaFixture ? { origin: mediaFixture.origin } : {}),
        });
        const firstGuardAck = await waitForGuardMessage(
          applicationGuard,
          (message) => message.kind === 'ack' && message.sequence! > snapshot.sequence,
          'the application-policy installation acknowledgement',
        );
        let latestGuardSequence = firstGuardAck.sequence!;
        const tokenValidationUrl = new URL(`http://127.0.0.1:${guardPort}/rtc/v1/validate`);
        tokenValidationUrl.searchParams.set('access_token', mediaGrant.token);
        tokenValidationUrl.searchParams.set(
          'join_request',
          Buffer.from(JSON.stringify({ protocol: 12 })).toString('base64url'),
        );
        const validateTokenThroughGuard = async (token: string, stage: string) => {
          try {
            const validationUrl = new URL(tokenValidationUrl);
            validationUrl.searchParams.set('access_token', token);
            return await fetch(validationUrl, {
              headers: { Origin: mediaFixture?.origin ?? origin },
            });
          } catch (error) {
            throw new Error(
              `guard validation failed at ${stage} (port=${guardPort}, exit=${applicationGuard?.child.exitCode}, stderr=${applicationGuard?.getStderr().slice(-500) ?? 'stopped'})`,
              { cause: error },
            );
          }
        };
        const validateThroughGuard = (stage: string) =>
          validateTokenThroughGuard(mediaGrant.token, stage);
        let secondMediaGrantToken: string | undefined;
        let refreshedMediaGrantToken: string | undefined;
        let permissionScenarioRoomService: RoomServiceClient | undefined;
        if (runLiveMediaFixture) {
          const secondIssued = await second.client.send('post', tokenPath, {
            participationId: secondReady.participationId,
            conversationVersion: active.version,
          });
          status(secondIssued, 200);
          const secondMediaGrant = mediaTokenResponseSchema.parse(secondIssued.body);
          secondMediaGrantToken = secondMediaGrant.token;
          const secondTokenClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
            secondMediaGrant.token,
            0,
          );
          applicationTokenExpiries.push(secondTokenClaims.exp);
          applicationMediaClient = startApplicationMediaClient({
            fixtureUrl: mediaFixture!.url,
            ...(runMediaPermissionDenied ? { denyMicrophoneIndex: 1 } : {}),
            forceRelay: runMediaTurnOnly,
            grants: [
              { ...mediaGrant, identity: firstReady.participationId },
              { ...secondMediaGrant, identity: secondReady.participationId },
            ],
          });
          let connected: Record<string, unknown>;
          try {
            connected = await waitForApplicationMediaMessage(
              applicationMediaClient,
              (message) => message['kind'] === 'connected',
              'two real LiveKit audio subscriptions',
            );
          } catch (error) {
            const acknowledgements = applicationGuard.messages
              .filter((message) => message.kind === 'ack')
              .slice(-5)
              .map(({ sequence, epoch }) => ({ sequence, epoch }));
            throw new Error(
              `${error instanceof Error ? error.message : 'media fixture failed'}; guard acknowledgements=${JSON.stringify(acknowledgements)}; guard stderr=${applicationGuard.getStderr().slice(-1000)}`,
              { cause: error },
            );
          }
          const observations = connected['observations'] as Array<{
            status: string;
            error: string;
            remoteIdentities: string[];
            activeAudioSamples: number;
            gatheredCandidateTypes: string[];
            iceStates: string[];
          }>;
          expect(observations).toHaveLength(2);
          if (runMediaTurnOnly) {
            expect(
              observations.every(
                ({ gatheredCandidateTypes, iceStates }) =>
                  gatheredCandidateTypes.length > 0 &&
                  gatheredCandidateTypes.every((type) => type === 'relay') &&
                  iceStates.includes('connection:connected'),
              ),
            ).toBe(true);
            console.info(
              `CP08.7 TURN-only media: ${JSON.stringify({
                clients: observations.map(
                  ({ gatheredCandidateTypes, iceStates, activeAudioSamples }) => ({
                    candidateTypes: gatheredCandidateTypes,
                    iceConnected: iceStates.includes('connection:connected'),
                    decodedAudioSamples: activeAudioSamples,
                  }),
                ),
              })}`,
            );
          }
          if (runMediaPermissionDenied) {
            permissionScenarioRoomService = new RoomServiceClient(
              `http://127.0.0.1:${liveKitFixture!.signalingPort}`,
              livekitApiKey,
              livekitApiSecret,
            );
            const permissionParticipants = () =>
              permissionScenarioRoomService!.listParticipants(active.generation);
            await vi.waitFor(
              async () => {
                const participants = await permissionParticipants();
                expect(participants.map(({ identity }) => identity).sort()).toEqual(
                  [firstReady.participationId, secondReady.participationId].sort(),
                );
              },
              { timeout: 5000, interval: 50 },
            );
            expect(observations[0]?.status).toBe('live');
            expect(observations[1]?.status).toBe('muted');
            expect(observations[1]?.error).toContain('Microphone access was denied');
            const participantSources = (await permissionParticipants()).map(
              ({ identity, tracks }) => ({
                participant:
                  identity === firstReady.participationId
                    ? 'allowed'
                    : identity === secondReady.participationId
                      ? 'denied'
                      : 'unexpected',
                sources: tracks.map(({ source }) => source),
              }),
            );
            const deniedPublishedMicrophone = participantSources
              .find(({ participant }) => participant === 'denied')
              ?.sources.includes(TrackSource.MICROPHONE);
            if (deniedPublishedMicrophone) {
              throw new Error(
                `browser-denied participant published a microphone: ${JSON.stringify({
                  firstIdentity: firstReady.participationId,
                  secondIdentity: secondReady.participationId,
                  observations,
                  participantSources,
                })}`,
              );
            }
            const deniedListenerHasAudio =
              observations[1]?.remoteIdentities.includes(firstReady.participationId) &&
              (observations[1]?.activeAudioSamples ?? 0) > 0;
            if (!deniedListenerHasAudio) {
              throw new Error(
                `denied microphone participant did not receive authorized remote audio: ${JSON.stringify(
                  {
                    observations,
                    participantSources,
                  },
                )}`,
              );
            }
            expect(observations[0]?.remoteIdentities).not.toContain(secondReady.participationId);
            console.info(
              `CP08.5 microphone permission denial: ${JSON.stringify({
                allowedParticipantLive: observations[0]?.status === 'live',
                deniedParticipantStatus: observations[1]?.status,
                denialMappedToRecoveryMessage: observations[1]?.error.includes(
                  'Microphone access was denied',
                ),
                deniedParticipantAbsentFromPeerRemoteTracks:
                  !observations[0]?.remoteIdentities.includes(secondReady.participationId),
                sfuParticipants: [firstReady.participationId, secondReady.participationId],
                deniedParticipantPublishedMicrophone: false,
                deniedParticipantReceivedRemoteAudio:
                  observations[1]?.activeAudioSamples !== undefined &&
                  observations[1].activeAudioSamples > 0,
                officeSocketStillConnected: secondSocket.connected,
              })}`,
            );
          } else {
            expect(observations[0]).toMatchObject({
              status: 'live',
              remoteIdentities: [secondReady.participationId],
            });
            expect(observations[1]).toMatchObject({
              status: 'live',
              remoteIdentities: [firstReady.participationId],
            });
            expect(observations.every(({ activeAudioSamples }) => activeAudioSamples >= 10)).toBe(
              true,
            );
            if (runMediaWeakNetwork) {
              const initialQdisc = await liveKitFixture!.applyWeakNetwork();
              expect(initialQdisc).toContain('qdisc netem');
              try {
                applicationMediaClient.send({ kind: 'exercise-weak-network' });
                const weakNetwork = await waitForApplicationMediaMessage(
                  applicationMediaClient,
                  (message) => message['kind'] === 'weak-network',
                  'real audio to stay connected during delayed and dropped SFU egress',
                );
                const networkStats = await liveKitFixture!.readWeakNetworkStats();
                const droppedPackets = Number(networkStats.match(/dropped\s+(\d+)/)?.[1] ?? 0);
                expect(droppedPackets).toBeGreaterThan(0);
                expect(weakNetwork['clients']).toEqual(
                  expect.arrayContaining([
                    expect.objectContaining({
                      status: 'live',
                      connected: true,
                      peerPresent: true,
                      sawReconnect: false,
                    }),
                    expect.objectContaining({
                      status: 'live',
                      connected: true,
                      peerPresent: true,
                      sawReconnect: false,
                    }),
                  ]),
                );
                console.info(
                  `CP08.7 weak-network media: ${JSON.stringify({
                    configured: '120ms delay ±40ms jitter, 3% SFU egress loss',
                    actualDroppedPackets: droppedPackets,
                    clients: weakNetwork['clients'],
                  })}`,
                );
              } finally {
                await liveKitFixture!.clearWeakNetwork();
              }
            }
            if (
              runMediaCrossCompany &&
              crossCompanyActive &&
              crossCompanyOwnerReady &&
              crossCompanyMemberReady &&
              crossCompanyOwnerSocket &&
              crossCompanyMemberSocket &&
              crossCompanyMediaGrants.length === 2
            ) {
              crossCompanyMediaClient = startApplicationMediaClient({
                fixtureUrl: mediaFixture!.url,
                grants: crossCompanyMediaGrants,
              });
              const crossConnected = await waitForApplicationMediaMessage(
                crossCompanyMediaClient,
                (message) => message['kind'] === 'connected',
                'two real audio subscriptions from the second company',
              );
              const crossObservations = crossConnected['observations'] as Array<{
                status: string;
                remoteIdentities: string[];
                activeAudioSamples: number;
              }>;
              expect(crossObservations).toHaveLength(2);
              expect(crossObservations[0]).toMatchObject({
                status: 'live',
                remoteIdentities: [crossCompanyMemberReady.participationId],
              });
              expect(crossObservations[1]).toMatchObject({
                status: 'live',
                remoteIdentities: [crossCompanyOwnerReady.participationId],
              });
              expect(
                crossObservations.every(({ activeAudioSamples }) => activeAudioSamples >= 10),
              ).toBe(true);
              const companyAIdentities = new Set([
                firstReady.participationId,
                secondReady.participationId,
              ]);
              const companyBIdentities = new Set([
                crossCompanyOwnerReady.participationId,
                crossCompanyMemberReady.participationId,
              ]);
              expect(
                observations.every(({ remoteIdentities }) =>
                  remoteIdentities.every((identity) => !companyBIdentities.has(identity)),
                ),
              ).toBe(true);
              expect(
                crossObservations.every(({ remoteIdentities }) =>
                  remoteIdentities.every((identity) => !companyAIdentities.has(identity)),
                ),
              ).toBe(true);
              const roomService = new RoomServiceClient(
                `http://127.0.0.1:${liveKitFixture!.signalingPort}`,
                livekitApiKey,
                livekitApiSecret,
              );
              await vi.waitFor(
                async () => {
                  const [companyAParticipants, companyBParticipants] = await Promise.all([
                    roomService.listParticipants(active.generation),
                    roomService.listParticipants(crossCompanyActive!.generation),
                  ]);
                  expect(companyAParticipants.map(({ identity }) => identity).sort()).toEqual(
                    [...companyAIdentities].sort(),
                  );
                  expect(companyBParticipants.map(({ identity }) => identity).sort()).toEqual(
                    [...companyBIdentities].sort(),
                  );
                },
                { timeout: 5000, interval: 50 },
              );
              const companyBOwnerEnded = nextSocketEvent<unknown>(
                crossCompanyOwnerSocket,
                'conversation:update',
              );
              const companyBMemberEnded = nextSocketEvent<unknown>(
                crossCompanyMemberSocket,
                'conversation:update',
              );
              const companyBLeave = {
                eventId: randomUUID(),
                officeEpoch: crossCompanyOwnerReady.snapshot.officeEpoch,
                payload: {
                  conversationId: crossCompanyActive.conversationId,
                  conversationVersion: crossCompanyActive.version,
                },
              };
              const companyBLeaveAck = await new Promise<unknown>((resolve) => {
                crossCompanyOwnerSocket!.emit('conversation:leave', companyBLeave, resolve);
              });
              expect(officeCommandAckSchema.parse(companyBLeaveAck)).toMatchObject({ ok: true });
              const companyBEnded = conversationUpdateSchema.parse(await companyBOwnerEnded);
              expect(conversationUpdateSchema.parse(await companyBMemberEnded)).toEqual(
                companyBEnded,
              );
              expect(companyBEnded).toMatchObject({
                conversationId: crossCompanyActive.conversationId,
                state: 'ended',
                mediaReady: false,
                participants: [],
              });
              const companyBPolicyAck = await waitForGuardMessage(
                applicationGuard,
                (message) => message.kind === 'ack' && message.sequence! > latestGuardSequence,
                'company B media permits to be removed while company A remains active',
              );
              latestGuardSequence = companyBPolicyAck.sequence!;
              crossCompanyMediaClient.send({ kind: 'stop' });
              const companyBCutoff = await waitForApplicationMediaMessage(
                crossCompanyMediaClient,
                (message) => message['kind'] === 'cutoff',
                'company B media to stop after its conversation ended',
              );
              expect(companyBCutoff['stable']).toBe(true);
              const remainingCompanyAParticipants = await roomService.listParticipants(
                active.generation,
              );
              expect(remainingCompanyAParticipants.map(({ identity }) => identity).sort()).toEqual(
                [...companyAIdentities].sort(),
              );
              await stopApplicationMediaClient(crossCompanyMediaClient);
              crossCompanyMediaClient = undefined;
              console.info(
                `CP08.7 cross-company media isolation: ${JSON.stringify({
                  companyARoomParticipants: remainingCompanyAParticipants.length,
                  companyBRoomParticipantsBeforeLeave: companyBIdentities.size,
                  crossCompanyRemoteTracks: 0,
                  companyAStayedLiveAfterCompanyBEnded: true,
                  companyBMediaCutoffStable: companyBCutoff['stable'],
                })}`,
              );
            }
            applicationMediaClient.send({ kind: 'exercise-mute-unmute' });
            const mediaControls = await waitForApplicationMediaMessage(
              applicationMediaClient,
              (message) => message['kind'] === 'media-controls',
              'real mute/unmute audio cutoff and recovery',
            );
            expect(mediaControls['muteStable']).toBe(true);
            expect(mediaControls['resumed']).toBe(true);
            expect(mediaControls['muteCutoffMs']).toEqual(expect.any(Number));
            expect(mediaControls['unmuteObservedMs']).toEqual(expect.any(Number));
            expect(mediaControls['muteCutoffMs'] as number).toBeLessThanOrEqual(8000);
            expect(mediaControls['unmuteObservedMs'] as number).toBeLessThanOrEqual(8000);
            expect(mediaControls['resumedSampleCount'] as number).toBeGreaterThan(
              (mediaControls['mutedSampleCount'] as number) + 5,
            );
            console.info(
              `CP08.5 media controls: ${JSON.stringify({
                muteCutoffMs: mediaControls['muteCutoffMs'],
                mutedSampleCount: mediaControls['mutedSampleCount'],
                unmuteObservedMs: mediaControls['unmuteObservedMs'],
                resumedSampleCount: mediaControls['resumedSampleCount'],
                muteStable: mediaControls['muteStable'],
                resumed: mediaControls['resumed'],
              })}`,
            );
            if (runMediaTokenRefresh) {
              applicationMediaClient.send({ kind: 'token-refresh-count' });
              const refreshBaselineMessage = await waitForApplicationMediaMessage(
                applicationMediaClient,
                (message) => message['kind'] === 'token-refresh-count',
                'the current SDK token-refresh event count',
              );
              const refreshBaseline = refreshBaselineMessage['count'] as number;
              const roomService = new RoomServiceClient(
                `http://127.0.0.1:${liveKitFixture!.signalingPort}`,
                livekitApiKey,
                livekitApiSecret,
              );
              await roomService.updateParticipant(active.generation, secondReady.participationId, {
                name: `Refresh ${randomUUID()}`,
              });
              applicationMediaClient.send({
                kind: 'read-refreshed-token',
                afterCount: refreshBaseline,
              });
              const tokenMessage = await waitForApplicationMediaMessage(
                applicationMediaClient,
                (message) => message['kind'] === 'refreshed-token',
                'the SFU-refreshed production SDK token',
              );
              refreshedMediaGrantToken = tokenMessage['token'] as string;
              expect(typeof refreshedMediaGrantToken).toBe('string');
              expect(refreshedMediaGrantToken !== secondMediaGrantToken).toBe(true);
              expect(tokenMessage['count'] as number).toBeGreaterThan(refreshBaseline);
              const refreshedClaims = await new TokenVerifier(
                livekitApiKey,
                livekitApiSecret,
              ).verify(refreshedMediaGrantToken, 0);
              expect(refreshedClaims.sub).toBe(secondReady.participationId);
              expect(refreshedClaims.exp).toBeGreaterThan(Date.now() / 1000);
              expect(refreshedClaims.video).toMatchObject({
                room: active.generation,
                roomJoin: true,
                canPublish: true,
                canPublishSources: ['microphone'],
                canSubscribe: true,
                canPublishData: false,
                canUpdateOwnMetadata: false,
              });
              expect(refreshedClaims.video?.roomAdmin ?? false).toBe(false);
              applicationMediaClient.send({
                kind: 'exercise-token-reconnect',
                token: refreshedMediaGrantToken,
              });
              const refreshedReconnect = await waitForApplicationMediaMessage(
                applicationMediaClient,
                (message) => message['kind'] === 'token-reconnect',
                'a production LiveKit session reconnecting with the refreshed token',
              );
              expect(refreshedReconnect['live']).toBe(true);
              expect(refreshedReconnect['remoteIdentityPresent']).toBe(true);
              expect(refreshedReconnect['resumedSamples'] as number).toBeGreaterThan(5);
              console.info(
                `CP08.5 SFU token refresh: ${JSON.stringify({
                  originalExp: (
                    await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
                      secondMediaGrantToken!,
                      0,
                    )
                  ).exp,
                  refreshedExp: refreshedClaims.exp,
                  acceptedByGuardAndSfu: refreshedReconnect['live'] === true,
                  resumedSamples: refreshedReconnect['resumedSamples'],
                  roomAndMicrophoneGrantsPreserved: true,
                })}`,
              );
            }
            if (runMediaReconnect) {
              applicationMediaClient.send({ kind: 'exercise-reconnect' });
              await waitForApplicationMediaMessage(
                applicationMediaClient,
                (message) => message['kind'] === 'reconnect-armed',
                'the LiveKit reconnect observer',
              );
              const restartRequestedAt = Date.now();
              await liveKitFixture!.restartInPlace();
              const reconnect = await waitForApplicationMediaMessage(
                applicationMediaClient,
                (message) => message['kind'] === 'media-reconnect',
                'both production media sessions to reconnect and resume audio',
              );
              console.info(
                `CP08.5 SFU reconnect: ${JSON.stringify({
                  restartToRecoveredAudioMs: Date.now() - restartRequestedAt,
                  reconnecting: reconnect['reconnecting'],
                  live: reconnect['live'],
                  activeAudioSamples: reconnect['activeAudioSamples'],
                  statuses: reconnect['statuses'],
                })}`,
              );
              expect(reconnect['reconnecting']).toBe(true);
              expect(reconnect['live']).toBe(true);
            }
          }
        } else {
          await vi.waitFor(
            async () => {
              const guarded = await validateThroughGuard('current-application-grant');
              if (guarded.status !== 200)
                throw new Error(`current application grant was not forwarded: ${guarded.status}`);
            },
            { timeout: 5000, interval: 50 },
          );
          expect(forwardedSignalingPaths).toContain('/rtc/v1/validate');
        }
        status(
          await observer.client.send('post', tokenPath, {
            participationId: firstReady.participationId,
            conversationVersion: active.version,
          }),
          404,
        );
        const foreignOwner = crossCompanyOwner ?? (await account());
        if (!crossCompanyOwner) await workspace(foreignOwner);
        status(
          await foreignOwner.client.send('post', tokenPath, {
            participationId: firstReady.participationId,
            conversationVersion: active.version,
          }),
          404,
        );

        const replayedAck = await request(app.getHttpServer())
          .post('/api/media/internal/policy/ack')
          .set(
            'X-CP07-Signature',
            createHmac('sha256', mediaMachineKey).update(acknowledgementBody).digest('hex'),
          )
          .set('Content-Type', 'application/json')
          .send(acknowledgementBody);
        status(replayedAck, 409);

        await new Promise((resolve) => setTimeout(resolve, 80));
        expect(observerNotices).toEqual([]);

        latestGuardSequence = Math.max(
          ...applicationGuard.messages
            .filter((message) => message.kind === 'ack')
            .map((message) => message.sequence ?? 0),
        );
        const deletingWorkspace = mediaEndScenario === 'workspace-delete';
        const firstEndedEvent = deletingWorkspace
          ? undefined
          : nextSocketEvent<unknown>(firstSocket, 'conversation:update');
        const secondEndedEvent = deletingWorkspace
          ? undefined
          : nextSocketEvent<unknown>(secondSocket, 'conversation:update');
        const mediaRevocationStartedAt = Date.now();
        if (deletingWorkspace) {
          const accessEnded = [firstSocket, secondSocket, observerSocket].map((socket) =>
            nextSocketEvent<Record<string, unknown>>(socket, 'office:access-ended'),
          );
          status(await owner.client.send('delete', `/api/workspaces/${workspaceId}`), 202);
          for (const event of accessEnded) {
            await expect(event).resolves.toMatchObject({ reason: 'authorization_ended' });
          }
        } else if (mediaEndScenario === 'away') {
          const away = {
            eventId: randomUUID(),
            officeEpoch: firstReady.snapshot.officeEpoch,
            payload: { availability: 'away' },
          };
          const awayAck = await new Promise<unknown>((resolve) => {
            firstSocket.emit('presence:update', away, resolve);
          });
          expect(officeCommandAckSchema.parse(awayAck)).toEqual({
            eventId: away.eventId,
            ok: true,
          });
        } else if (mediaEndScenario === 'session-revoke') {
          const firstAccessEndedEvent = nextSocketEvent<Record<string, unknown>>(
            firstSocket,
            'office:access-ended',
          );
          status(await first.client.send('post', '/api/auth/logout'), 200);
          await expect(firstAccessEndedEvent).resolves.toMatchObject({
            reason: 'authorization_ended',
          });
        } else if (mediaEndScenario === 'membership-revoke') {
          const firstAccessEndedEvent = nextSocketEvent<Record<string, unknown>>(
            firstSocket,
            'office:access-ended',
          );
          status(
            await owner.client.send('delete', `/api/workspaces/${workspaceId}/members/${first.id}`),
            200,
          );
          await expect(firstAccessEndedEvent).resolves.toMatchObject({
            reason: 'authorization_ended',
          });
        } else {
          const leave = {
            eventId: randomUUID(),
            officeEpoch: firstReady.snapshot.officeEpoch,
            payload: {
              conversationId: joining.conversationId,
              conversationVersion: active.version,
            },
          };
          const leaveAck = await new Promise<unknown>((resolve) => {
            firstSocket.emit('conversation:leave', leave, resolve);
          });
          expect(officeCommandAckSchema.parse(leaveAck)).toEqual({
            eventId: leave.eventId,
            ok: true,
          });
        }
        if (!deletingWorkspace) {
          const revokedSocket =
            mediaEndScenario === 'session-revoke' || mediaEndScenario === 'membership-revoke';
          const ended = conversationUpdateSchema.parse(
            revokedSocket ? await secondEndedEvent : await firstEndedEvent,
          );
          if (!revokedSocket)
            expect(conversationUpdateSchema.parse(await secondEndedEvent)).toMatchObject({
              conversationId: joining.conversationId,
              state: 'ended',
              version: active.version + 1,
              mediaReady: false,
              participants: [],
            });
          expect(ended).toMatchObject({
            conversationId: joining.conversationId,
            state: 'ended',
            version: active.version + 1,
            mediaReady: false,
            participants: [],
          });
          if (mediaEndScenario === 'leave') {
            await new Promise((resolve) => setTimeout(resolve, 150));
            expect(
              app
                .get(OfficeRuntimeService)
                .proximityMediaPermits()
                .some((permit) =>
                  [firstReady.participationId, secondReady.participationId].includes(
                    permit.identity,
                  ),
                ),
            ).toBe(false);
          }
        }
        const endPolicyAck = await waitForGuardMessage(
          applicationGuard,
          (message) => message.kind === 'ack' && message.sequence! > latestGuardSequence,
          'the empty policy snapshot after the pair ended',
        );
        latestGuardSequence = endPolicyAck.sequence!;
        if (runLiveMediaFixture) {
          console.info(
            `CP08.5 policy revocation: ${JSON.stringify({
              trigger: mediaEndScenario,
              emptyPolicyAckSequence: endPolicyAck.sequence,
              guardAlive: applicationGuard.child.exitCode === null,
            })}`,
          );
        }
        if (applicationMediaClient) {
          applicationMediaClient.send({
            kind: 'expect-server-cutoff',
            startedAt: mediaRevocationStartedAt,
          });
          const measured = await waitForApplicationMediaMessage(
            applicationMediaClient,
            (message) => message['kind'] === 'server-cutoff',
            'the measured real audio cutoff after conversation leave',
          );
          expect(measured['stable']).toBe(true);
          if (runMediaPermissionDenied) {
            expect(measured['remoteTracks']).toEqual([0, 0]);
            const participants = await permissionScenarioRoomService!.listParticipants(
              active.generation,
            );
            expect(participants).toHaveLength(0);
            console.info(
              `CP08.5 denied-media cleanup: ${JSON.stringify({
                bothSessionsStopped: true,
                remainingSfuParticipants: participants.length,
              })}`,
            );
          } else {
            expect(measured['cutoffMs']).toEqual(expect.any(Number));
            expect(measured['cutoffMs'] as number).toBeLessThanOrEqual(2000);
            const roomService = new RoomServiceClient(
              `http://127.0.0.1:${liveKitFixture!.signalingPort}`,
              livekitApiKey,
              livekitApiSecret,
            );
            const retiredParticipants = await roomService
              .listParticipants(active.generation)
              .catch(() => []);
            expect(retiredParticipants).toHaveLength(0);
            console.info(
              `CP08.4 media cutoff: ${JSON.stringify({
                trigger: mediaEndScenario,
                cutoffMs: measured['cutoffMs'],
                activeSamples: (
                  measured['observations'] as Array<{ activeAudioSamples: number }>
                ).map(({ activeAudioSamples }) => activeAudioSamples),
                remoteTracks: measured['remoteTracks'],
                serverParticipantsAfterRevocation: retiredParticipants.length,
                stable: measured['stable'],
              })}`,
            );
          }
        }
        const forwardedBeforeDeniedReplay = forwardedSignalingPaths.length;
        expect((await validateThroughGuard('after-policy-revoke')).status).toBe(403);
        expect(forwardedSignalingPaths).toHaveLength(forwardedBeforeDeniedReplay);
        status(
          await first.client.send('post', tokenPath, {
            participationId: firstReady.participationId,
            conversationVersion: active.version,
          }),
          mediaEndScenario === 'session-revoke' ? 401 : 409,
        );
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect(observerNotices).toEqual([]);

        await stopApplicationGuard(applicationGuard);
        applicationGuard = undefined;
        await new Promise((resolve) => setTimeout(resolve, 5100));
        if (liveKitFixture) liveKitFixture = await liveKitFixture.restart();
        const restartedEpoch = randomBytes(32).toString('hex');
        applicationGuard = startApplicationGuard({
          apiBaseUrl: `http://127.0.0.1:${apiAddress.port}`,
          epoch: restartedEpoch,
          host: '127.0.0.1',
          port: guardPort,
          retirementDirectory,
          sfuUpstream: `http://127.0.0.1:${liveKitFixture?.signalingPort ?? upstreamPort}`,
          ...(mediaFixture ? { origin: mediaFixture.origin } : {}),
        });
        await waitForGuardMessage(
          applicationGuard,
          (message) => message.kind === 'ack' && message.sequence === 1,
          'the restarted guard’s fresh-epoch default-deny snapshot',
        );
        expect(
          applicationTokenExpiries.every(
            (expiresAt) => typeof expiresAt === 'number' && expiresAt > Date.now() / 1000,
          ),
        ).toBe(true);
        if (refreshedMediaGrantToken) {
          const refreshedClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
            refreshedMediaGrantToken,
            0,
          );
          expect(refreshedClaims.exp).toEqual(expect.any(Number));
          expect(refreshedClaims.exp!).toBeGreaterThan(Date.now() / 1000);
        }
        const restartedGuardResponse = await vi.waitFor(
          async () => {
            const response = await validateThroughGuard('after-guard-restart');
            expect(response.status).toBe(403);
            return response;
          },
          { timeout: 5000, interval: 50 },
        );
        expect(restartedGuardResponse.status).toBe(403);
        if (runMediaTokenRefresh && refreshedMediaGrantToken) {
          const refreshedAfterRestart = await validateTokenThroughGuard(
            refreshedMediaGrantToken,
            'refreshed-token-after-guard-restart',
          );
          expect(refreshedAfterRestart.status).toBe(403);
          expect(forwardedSignalingPaths).toHaveLength(forwardedBeforeDeniedReplay);
        }
        if (secondMediaGrantToken) {
          expect(
            (
              await validateTokenThroughGuard(
                secondMediaGrantToken,
                'second-token-after-guard-restart',
              )
            ).status,
          ).toBe(403);
        }
        expect(forwardedSignalingPaths).toHaveLength(forwardedBeforeDeniedReplay);
      } finally {
        if (crossCompanyMediaClient) await stopApplicationMediaClient(crossCompanyMediaClient);
        if (applicationMediaClient) await stopApplicationMediaClient(applicationMediaClient);
        if (applicationGuard) await stopApplicationGuard(applicationGuard);
        if (mediaUpstream) await closeHttpServer(mediaUpstream);
        if (mediaFixture) await mediaFixture.stop();
        if (liveKitFixture) await liveKitFixture.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        firstSocket.disconnect();
        secondSocket.disconnect();
        observerSocket.disconnect();
        crossCompanyOwnerSocket?.disconnect();
        crossCompanyMemberSocket?.disconnect();
      }
    },
    runLiveMediaFixture ? 120000 : undefined,
  );

  it.skipIf(!runLiveMediaFixture)(
    'moves an established pair into a three-person LiveKit group and retires old generations safely',
    async () => {
      const owner = await account();
      const first = await account();
      const second = await account();
      const third = await account();
      const workspaceId = await workspace(owner);
      await join(owner, workspaceId, first);
      await join(owner, workspaceId, second);
      await join(owner, workspaceId, third);

      const tickets = await Promise.all(
        [first, second, third].map((member) => issueTicket(member, workspaceId)),
      );
      const sockets = tickets.map(({ ticket }) =>
        officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      );
      const [firstSocket, secondSocket, thirdSocket] = sockets as [Socket, Socket, Socket];
      const takeFirstUpdate = socketEventQueue(firstSocket, 'conversation:update');
      const takeSecondUpdate = socketEventQueue(secondSocket, 'conversation:update');
      const takeThirdUpdate = socketEventQueue(thirdSocket, 'conversation:update');
      let mediaFixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let liveKitFixture: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let applicationGuard: ApplicationGuard | undefined;
      let pairMediaClient: ApplicationMediaClient | undefined;
      let groupMediaClient: ApplicationMediaClient | undefined;
      let survivorMediaClient: ApplicationMediaClient | undefined;
      let retirementDirectory: string | undefined;

      const waitForUpdate = (
        take: (predicate: (payload: unknown) => boolean) => Promise<unknown>,
        predicate: (update: ReturnType<typeof conversationUpdateSchema.parse>) => boolean,
      ) =>
        take((raw) => {
          const parsed = conversationUpdateSchema.safeParse(raw);
          return parsed.success && predicate(parsed.data);
        }).then((raw) => conversationUpdateSchema.parse(raw));
      const issueMediaGrant = async (
        member: Awaited<ReturnType<typeof account>>,
        ready: ReturnType<typeof officeReadySchema.parse>,
        conversation: ReturnType<typeof conversationUpdateSchema.parse>,
      ) => {
        const response = await member.client.send(
          'post',
          `/api/conversations/${conversation.conversationId}/media-token`,
          {
            participationId: ready.participationId,
            conversationVersion: conversation.version,
          },
        );
        status(response, 200);
        const grant = mediaTokenResponseSchema.parse(response.body);
        const claims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
          grant.token,
          0,
        );
        expect(claims.sub).toBe(ready.participationId);
        expect(claims.video).toMatchObject({
          room: conversation.generation,
          roomJoin: true,
          canPublish: true,
          canPublishSources: ['microphone'],
          canSubscribe: true,
          canPublishData: false,
          canUpdateOwnMetadata: false,
        });
        return { ...grant, identity: ready.participationId };
      };
      const expectRemoteGroupAudio = async (
        mediaClient: ApplicationMediaClient,
        identities: readonly string[],
      ) => {
        const connected = await waitForApplicationMediaMessage(
          mediaClient,
          (message) => message['kind'] === 'connected',
          'all authorized group members to receive LiveKit audio',
        );
        const observations = connected['observations'] as Array<{
          status: string;
          remoteIdentities: string[];
          remoteTrackIdentities: string[];
          activeAudioSamples: number;
          decodedAudioSamples: number;
          iceStates: string[];
        }>;
        expect(observations).toHaveLength(identities.length);
        observations.forEach((observation, index) => {
          const expectedPeers = identities.filter((_, peerIndex) => peerIndex !== index).sort();
          expect(observation.status).toBe('live');
          expect(observation.remoteIdentities.slice().sort()).toEqual(expectedPeers);
          expect(observation.remoteTrackIdentities.slice().sort()).toEqual(expectedPeers);
          expect(observation.remoteTrackIdentities).toHaveLength(identities.length - 1);
          expect(observation.activeAudioSamples).toBeGreaterThanOrEqual(10);
          expect(observation.decodedAudioSamples).toBeGreaterThan(0);
          expect(observation.iceStates).toContain('connection:connected');
        });
        mediaClient.send({ kind: 'expect-audio-advancing' });
        const audioAdvancing = await waitForApplicationMediaMessage(
          mediaClient,
          (message) => message['kind'] === 'audio-advancing',
          'decoded audio samples to keep advancing for every group member',
        );
        const decodedAudioSampleDeltas = audioAdvancing['decodedAudioSampleDeltas'] as number[];
        expect(decodedAudioSampleDeltas).toHaveLength(identities.length);
        expect(decodedAudioSampleDeltas.every((delta) => delta > 0)).toBe(true);
        return observations;
      };

      try {
        const readyEvents = [0, 1].map((index) =>
          nextSocketEvent<unknown>(sockets[index]!, 'office:ready'),
        );
        await Promise.all([0, 1].map((index) => connectSocket(sockets[index]!)));
        const ready = await Promise.all(
          readyEvents.map((event) => event.then((value) => officeReadySchema.parse(value))),
        );
        let identities = ready.map(({ participationId }) => participationId);
        const positions = ready.map(
          (member) =>
            member.snapshot.participants.find(
              (participant) => participant.participationId === member.participationId,
            )!.position,
        );
        expect(
          positions.every(
            (position) =>
              Math.hypot(position.x - positions[0]!.x, position.y - positions[0]!.y) / 32 <= 2,
          ),
        ).toBe(true);

        const firstPairNotice = waitForUpdate(
          takeFirstUpdate,
          (update) => update.state === 'joining' && update.participants.length === 2,
        );
        const secondPairNotice = waitForUpdate(
          takeSecondUpdate,
          (update) => update.state === 'joining' && update.participants.length === 2,
        );
        const pairJoining = await firstPairNotice;
        expect(await secondPairNotice).toEqual(pairJoining);
        expect(
          pairJoining.participants.map(({ participationId }) => participationId).sort(),
        ).toEqual(identities.slice(0, 2).sort());

        liveKitFixture = await startLiveKitFixture();
        mediaFixture = await startViteMediaFixture();
        if (!liveMediaGuardPort) throw new Error('real media guard port is unavailable');
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-cp08-group-guard-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        applicationGuard = startApplicationGuard({
          apiBaseUrl: `http://127.0.0.1:${apiAddress.port}`,
          epoch: randomBytes(32).toString('hex'),
          host: '127.0.0.1',
          port: liveMediaGuardPort,
          retirementDirectory,
          sfuUpstream: `http://127.0.0.1:${liveKitFixture.signalingPort}`,
          origin: mediaFixture.origin,
        });
        const pairActiveEvent = waitForUpdate(
          takeFirstUpdate,
          (update) => update.state === 'active' && update.generation === pairJoining.generation,
        );
        const secondPairActiveEvent = waitForUpdate(
          takeSecondUpdate,
          (update) => update.state === 'active' && update.generation === pairJoining.generation,
        );
        await waitForGuardMessage(
          applicationGuard,
          (message) => message.kind === 'ack',
          'the installed two-person policy',
        );
        const pairActive = await pairActiveEvent;
        expect(await secondPairActiveEvent).toEqual(pairActive);
        const pairGrants = await Promise.all([
          issueMediaGrant(first, ready[0]!, pairActive),
          issueMediaGrant(second, ready[1]!, pairActive),
        ]);
        expect(new Set(pairGrants.map(({ generation }) => generation))).toEqual(
          new Set([pairActive.generation]),
        );
        pairMediaClient = startApplicationMediaClient({
          fixtureUrl: mediaFixture.url,
          grants: pairGrants,
        });
        await expectRemoteGroupAudio(pairMediaClient, identities.slice(0, 2));
        const roomService = new RoomServiceClient(
          `http://127.0.0.1:${liveKitFixture.signalingPort}`,
          livekitApiKey,
          livekitApiSecret,
        );
        await vi.waitFor(
          async () => {
            const participants = await roomService.listParticipants(pairActive.generation);
            expect(participants.map(({ identity }) => identity).sort()).toEqual(
              identities.slice(0, 2).sort(),
            );
          },
          { timeout: 5000, interval: 50 },
        );

        pairMediaClient.send({ kind: 'expect-server-cutoff' });
        const groupJoinStartedAt = Date.now();
        const firstGroupJoiningEvent = waitForUpdate(
          takeFirstUpdate,
          (update) => update.state === 'joining' && update.participants.length === 3,
        );
        const secondGroupJoiningEvent = waitForUpdate(
          takeSecondUpdate,
          (update) => update.state === 'joining' && update.participants.length === 3,
        );
        const thirdGroupJoiningEvent = waitForUpdate(
          takeThirdUpdate,
          (update) => update.state === 'joining' && update.participants.length === 3,
        );
        const thirdReadyEvent = nextSocketEvent<unknown>(thirdSocket, 'office:ready');
        await connectSocket(thirdSocket);
        ready[2] = officeReadySchema.parse(await thirdReadyEvent);
        identities = ready.map(({ participationId }) => participationId);
        const groupJoining = await firstGroupJoiningEvent;
        expect(await secondGroupJoiningEvent).toEqual(groupJoining);
        expect(await thirdGroupJoiningEvent).toEqual(groupJoining);
        expect(groupJoining).toMatchObject({
          conversationId: pairJoining.conversationId,
          state: 'joining',
          version: pairActive.version + 1,
          mediaReady: false,
        });
        expect(groupJoining.generation).not.toBe(pairActive.generation);
        expect(
          groupJoining.participants.map(({ participationId }) => participationId).sort(),
        ).toEqual(identities.slice().sort());

        const groupActiveEvents = [
          waitForUpdate(
            takeFirstUpdate,
            (update) => update.state === 'active' && update.generation === groupJoining.generation,
          ),
          waitForUpdate(
            takeSecondUpdate,
            (update) => update.state === 'active' && update.generation === groupJoining.generation,
          ),
          waitForUpdate(
            takeThirdUpdate,
            (update) => update.state === 'active' && update.generation === groupJoining.generation,
          ),
        ];
        const pairRetirement = await waitForGuardMessage(
          applicationGuard,
          (message) => message.kind === 'retired' && message.generation === pairActive.generation,
          'the old two-person generation forwarding cutoff',
        );
        const retiredPairRooms = await roomService.listRooms([pairActive.generation]);
        expect(retiredPairRooms.every((room) => Number(room.numParticipants) === 0)).toBe(true);
        expect(await roomService.listParticipants(pairActive.generation).catch(() => [])).toEqual(
          [],
        );
        const pairCutoff = await waitForApplicationMediaMessage(
          pairMediaClient,
          (message) => message['kind'] === 'server-cutoff',
          'existing pair audio to stop when its generation is retired',
        );
        if (pairCutoff['stable'] !== true)
          throw new Error(
            `pair decoded audio cutoff did not settle: ${JSON.stringify(pairCutoff)}`,
          );
        expect(pairCutoff['remoteAudioDecodedSamples']).toHaveLength(2);
        expect(pairCutoff['cutoffMs']).toBeLessThanOrEqual(8000);
        const groupActive = (await Promise.all(groupActiveEvents))[0]!;
        expect(groupActive).toMatchObject({
          conversationId: pairActive.conversationId,
          state: 'active',
          generation: groupJoining.generation,
          version: groupJoining.version + 1,
          mediaReady: true,
        });
        const groupJoinLatencyMs = Date.now() - groupJoinStartedAt;
        expect(groupJoinLatencyMs).toBeGreaterThan(0);

        const groupGrants = await Promise.all(
          ready.map((member, index) =>
            issueMediaGrant([first, second, third][index]!, member, groupActive),
          ),
        );
        expect(new Set(groupGrants.map(({ identity }) => identity))).toEqual(new Set(identities));
        expect(new Set(groupGrants.map(({ generation }) => generation))).toEqual(
          new Set([groupActive.generation]),
        );
        groupMediaClient = startApplicationMediaClient({
          fixtureUrl: mediaFixture.url,
          grants: groupGrants,
        });
        await expectRemoteGroupAudio(groupMediaClient, identities);
        await vi.waitFor(
          async () => {
            const participants = await roomService.listParticipants(groupActive.generation);
            expect(participants.map(({ identity }) => identity).sort()).toEqual(
              identities.slice().sort(),
            );
          },
          { timeout: 5000, interval: 50 },
        );

        groupMediaClient.send({ kind: 'expect-server-cutoff' });
        const leave = {
          eventId: randomUUID(),
          officeEpoch: ready[2]!.snapshot.officeEpoch,
          payload: {
            conversationId: groupActive.conversationId,
            conversationVersion: groupActive.version,
          },
        };
        const firstSurvivorJoiningEvent = waitForUpdate(
          takeFirstUpdate,
          (update) => update.state === 'joining' && update.participants.length === 2,
        );
        const secondSurvivorJoiningEvent = waitForUpdate(
          takeSecondUpdate,
          (update) => update.state === 'joining' && update.participants.length === 2,
        );
        const thirdEndedEvent = waitForUpdate(
          takeThirdUpdate,
          (update) => update.state === 'ended',
        );
        const leaveAck = await new Promise<unknown>((resolve) => {
          thirdSocket.emit('conversation:leave', leave, resolve);
        });
        expect(officeCommandAckSchema.parse(leaveAck)).toEqual({
          eventId: leave.eventId,
          ok: true,
        });
        const survivorJoining = await firstSurvivorJoiningEvent;
        expect(await secondSurvivorJoiningEvent).toEqual(survivorJoining);
        const thirdEnded = await thirdEndedEvent;
        expect(survivorJoining).toMatchObject({
          conversationId: groupActive.conversationId,
          state: 'joining',
          mediaReady: false,
          participants: expect.arrayContaining([
            expect.objectContaining({ participationId: identities[0] }),
            expect.objectContaining({ participationId: identities[1] }),
          ]),
        });
        expect(survivorJoining.generation).not.toBe(groupActive.generation);
        expect(thirdEnded).toMatchObject({
          conversationId: groupActive.conversationId,
          state: 'ended',
          participants: [],
          mediaReady: false,
        });

        const groupCutoff = await waitForApplicationMediaMessage(
          groupMediaClient,
          (message) => message['kind'] === 'server-cutoff',
          'the removed user and survivors to lose all old-generation audio',
        );
        if (groupCutoff['stable'] !== true)
          throw new Error(
            `group decoded audio cutoff did not settle: ${JSON.stringify(groupCutoff)}`,
          );
        expect(groupCutoff['remoteAudioDecodedSamples']).toHaveLength(3);
        expect(groupCutoff['cutoffMs']).toBeLessThanOrEqual(8000);
        const groupRetirement = await waitForGuardMessage(
          applicationGuard,
          (message) => message.kind === 'retired' && message.generation === groupActive.generation,
          'the old three-person generation forwarding cutoff',
        );
        expect(await roomService.listRooms([groupActive.generation])).toEqual([]);
        expect(await roomService.listParticipants(groupActive.generation).catch(() => [])).toEqual(
          [],
        );

        const removedTokenUrl = new URL(`http://127.0.0.1:${liveMediaGuardPort}/rtc/v1/validate`);
        removedTokenUrl.searchParams.set('access_token', groupGrants[2]!.token);
        removedTokenUrl.searchParams.set(
          'join_request',
          Buffer.from(JSON.stringify({ protocol: 12 })).toString('base64url'),
        );
        expect(
          (
            await fetch(removedTokenUrl, {
              headers: { Origin: mediaFixture.origin },
            })
          ).status,
        ).toBe(403);
        status(
          await third.client.send(
            'post',
            `/api/conversations/${groupActive.conversationId}/media-token`,
            {
              participationId: ready[2]!.participationId,
              conversationVersion: groupActive.version,
            },
          ),
          409,
        );

        const survivorActiveEvents = [
          waitForUpdate(
            takeFirstUpdate,
            (update) =>
              update.state === 'active' && update.generation === survivorJoining.generation,
          ),
          waitForUpdate(
            takeSecondUpdate,
            (update) =>
              update.state === 'active' && update.generation === survivorJoining.generation,
          ),
        ];
        const survivorActive = (await Promise.all(survivorActiveEvents))[0]!;
        expect(survivorActive).toMatchObject({
          conversationId: groupActive.conversationId,
          state: 'active',
          generation: survivorJoining.generation,
          version: survivorJoining.version + 1,
          mediaReady: true,
        });
        const survivorGrants = await Promise.all([
          issueMediaGrant(first, ready[0]!, survivorActive),
          issueMediaGrant(second, ready[1]!, survivorActive),
        ]);
        survivorMediaClient = startApplicationMediaClient({
          fixtureUrl: mediaFixture.url,
          grants: survivorGrants,
        });
        await expectRemoteGroupAudio(survivorMediaClient, identities.slice(0, 2));
        await vi.waitFor(
          async () => {
            const participants = await roomService.listParticipants(survivorActive.generation);
            expect(participants.map(({ identity }) => identity).sort()).toEqual(
              identities.slice(0, 2).sort(),
            );
          },
          { timeout: 5000, interval: 50 },
        );

        console.info(
          `three-person LiveKit verification: ${JSON.stringify({
            initialPairParticipants: 2,
            threePersonParticipants: 3,
            remoteAudioTracksPerGroupMember: [2, 2, 2],
            survivorParticipants: 2,
            survivorRemoteAudioTracks: [1, 1],
            groupJoinAuthorizationLatencyMs: groupJoinLatencyMs,
            pairRoomRetirementMs: pairRetirement.durationMs,
            groupRoomRetirementMs: groupRetirement.durationMs,
            pairDecodedAudioCutoffMs: pairCutoff['cutoffMs'],
            groupDecodedAudioCutoffMs: groupCutoff['cutoffMs'],
            pairGenerationRetired: retiredPairRooms.length === 0,
            removedGroupGenerationRetired: true,
            removedUserRejoinDenied: true,
          })}`,
        );
      } finally {
        for (const mediaClient of [pairMediaClient, groupMediaClient, survivorMediaClient]) {
          if (mediaClient) await stopApplicationMediaClient(mediaClient);
        }
        if (applicationGuard) await stopApplicationGuard(applicationGuard);
        if (mediaFixture) await mediaFixture.stop();
        if (liveKitFixture) await liveKitFixture.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        for (const socket of sockets) socket.disconnect();
      }
    },
    180000,
  );

  it('repairs a missed world delta with a current safe snapshot', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const readyEvent = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      const ready = officeReadySchema.parse(await readyEvent);
      const deltaEvent = nextSocketEvent<unknown>(client, 'world:delta');
      const presence = {
        eventId: randomUUID(),
        officeEpoch: ready.snapshot.officeEpoch,
        payload: { availability: 'busy' },
      };
      await new Promise<void>((resolve) => client.emit('presence:update', presence, resolve));
      await deltaEvent;

      const snapshotEvent = nextSocketEvent<unknown>(client, 'world:snapshot');
      const resync = {
        eventId: randomUUID(),
        officeEpoch: ready.snapshot.officeEpoch,
        payload: { stateVersion: ready.snapshot.stateVersion },
      };
      const ack = await new Promise<unknown>((resolve) => {
        client.emit('world:resync', resync, resolve);
      });
      expect(officeCommandAckSchema.parse(ack)).toEqual({ eventId: resync.eventId, ok: true });
      const snapshot = worldSnapshotSchema.parse(await snapshotEvent);
      expect(snapshot.stateVersion).toBe(ready.snapshot.stateVersion + 1);
      expect(snapshot.participants).toContainEqual(
        expect.objectContaining({ participationId: ready.participationId, availability: 'busy' }),
      );

      const impossible = {
        ...resync,
        eventId: randomUUID(),
        payload: { stateVersion: snapshot.stateVersion + 1 },
      };
      const impossibleAck = await new Promise<unknown>((resolve) => {
        client.emit('world:resync', impossible, resolve);
      });
      expect(officeCommandAckSchema.parse(impossibleAck)).toMatchObject({
        eventId: impossible.eventId,
        ok: false,
        error: { code: 'stale_version' },
      });

      const third = { ...resync, eventId: randomUUID() };
      const thirdSnapshotEvent = nextSocketEvent<unknown>(client, 'world:snapshot');
      const thirdAck = await new Promise<unknown>((resolve) => {
        client.emit('world:resync', third, resolve);
      });
      expect(officeCommandAckSchema.parse(thirdAck)).toMatchObject({
        eventId: third.eventId,
        ok: true,
      });
      await thirdSnapshotEvent;

      const fourth = { ...resync, eventId: randomUUID() };
      const fourthAck = await new Promise<unknown>((resolve) => {
        client.emit('world:resync', fourth, resolve);
      });
      expect(officeCommandAckSchema.parse(fourthAck)).toMatchObject({
        eventId: fourth.eventId,
        ok: false,
        error: { code: 'rate_limited' },
      });
    } finally {
      client.disconnect();
    }
  });

  it('requires explicit same-session takeover and retires the old socket atomically', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const { office, ticket: ownerTicket } = await issueTicket(owner, workspaceId);
    const { ticket: memberTicket } = await issueTicket(member, workspaceId);
    const ownerSocket = officeSocket({
      ticket: ownerTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const memberSocket = officeSocket({
      ticket: memberTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    let conflictSocket: Socket | undefined;
    let replacementSocket: Socket | undefined;
    try {
      const ownerReadyEvent = nextSocketEvent<unknown>(ownerSocket, 'office:ready');
      await connectSocket(ownerSocket);
      const ownerReady = officeReadySchema.parse(await ownerReadyEvent);
      const memberReadyEvent = nextSocketEvent<unknown>(memberSocket, 'office:ready');
      await connectSocket(memberSocket);
      await memberReadyEvent;

      const { ticket: conflictTicket } = await issueTicket(owner, workspaceId);
      conflictSocket = officeSocket({
        ticket: conflictTicket,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      const conflict = new Promise<Error>((resolve) => {
        conflictSocket!.once('connect_error', resolve);
      });
      conflictSocket.connect();
      await expect(conflict).resolves.toMatchObject({ message: 'participation_conflict' });
      expect(ownerSocket.connected).toBe(true);

      const referenceResponse = await owner.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${office._id}/takeover-reference`,
        {
          participationId: ownerReady.participationId,
          officeEpoch: ownerReady.snapshot.officeEpoch,
          mapVersion: vivoManifest.mapVersion,
          protocolVersion: OFFICE_PROTOCOL_VERSION,
        },
      );
      status(referenceResponse, 201);
      const reference = takeoverReferenceResponseSchema.parse(referenceResponse.body);
      expect(new Date(reference.expiresAt).getTime()).toBeLessThanOrEqual(
        Date.now() + OFFICE_LIMITS.takeoverReferenceLifetimeMs,
      );

      const replacementTicketResponse = await owner.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${office._id}/join-ticket/takeover`,
        {
          mapVersion: vivoManifest.mapVersion,
          protocolVersion: OFFICE_PROTOCOL_VERSION,
          takeover: {
            participationId: reference.participationId,
            officeEpoch: reference.officeEpoch,
            reference: reference.reference,
          },
        },
      );
      status(replacementTicketResponse, 201);
      const replacementTicket = joinTicketResponseSchema.parse(
        replacementTicketResponse.body,
      ).ticket;

      const replayResponse = await owner.client.send(
        'post',
        `/api/workspaces/${workspaceId}/offices/${office._id}/join-ticket/takeover`,
        {
          mapVersion: vivoManifest.mapVersion,
          protocolVersion: OFFICE_PROTOCOL_VERSION,
          takeover: {
            participationId: reference.participationId,
            officeEpoch: reference.officeEpoch,
            reference: reference.reference,
          },
        },
      );
      status(replayResponse, 401);

      const oldAccessEnded = nextSocketEvent<Record<string, unknown>>(
        ownerSocket,
        'office:access-ended',
      );
      const oldDisconnected = nextSocketEvent<string>(ownerSocket, 'disconnect');
      const memberDelta = nextSocketEvent<unknown>(memberSocket, 'world:delta');
      replacementSocket = officeSocket({
        ticket: replacementTicket,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      const replacementReadyEvent = nextSocketEvent<unknown>(replacementSocket, 'office:ready');
      await connectSocket(replacementSocket);
      const replacementReady = officeReadySchema.parse(await replacementReadyEvent);
      expect(replacementReady.participationId).not.toBe(ownerReady.participationId);
      expect(replacementReady.snapshot.participants.map((p) => p.participationId)).toContain(
        replacementReady.participationId,
      );
      expect(replacementReady.snapshot.participants.map((p) => p.participationId)).not.toContain(
        ownerReady.participationId,
      );
      await expect(oldAccessEnded).resolves.toMatchObject({
        reason: 'taken_over',
        officeEpoch: ownerReady.snapshot.officeEpoch,
      });
      await expect(oldDisconnected).resolves.toBeTruthy();
      const takeoverDelta = worldDeltaSchema.parse(await memberDelta);
      expect(takeoverDelta.removedParticipationIds).toContain(ownerReady.participationId);
      expect(takeoverDelta.participants.map((p) => p.participationId)).toContain(
        replacementReady.participationId,
      );
      expect(memberSocket.connected).toBe(true);
    } finally {
      conflictSocket?.disconnect();
      ownerSocket.disconnect();
      memberSocket.disconnect();
      replacementSocket?.disconnect();
    }
  });

  it('ends an idle socket after its authenticated session is revoked', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
      const disconnected = nextSocketEvent<string>(client, 'disconnect');
      status(await owner.client.send('post', '/api/auth/logout'), 200);
      await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
      await expect(disconnected).resolves.toBeTruthy();
    } finally {
      client.disconnect();
    }
  });

  it('removes an idle socket after its workspace membership is revoked', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const { ticket } = await issueTicket(member, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
      const disconnected = nextSocketEvent<string>(client, 'disconnect');
      status(
        await owner.client.send('delete', `/api/workspaces/${workspaceId}/members/${member.id}`),
        200,
      );
      await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
      await expect(disconnected).resolves.toBeTruthy();
    } finally {
      client.disconnect();
    }
  });

  it('ends an idle socket after authenticated session rotation', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
      const disconnected = nextSocketEvent<string>(client, 'disconnect');
      status(await owner.client.send('post', '/api/auth/reauthenticate', { password }), 200);
      await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
      await expect(disconnected).resolves.toBeTruthy();
    } finally {
      client.disconnect();
    }
  });

  it('ends an idle socket after password change revokes current sessions', async () => {
    const owner = await account();
    status(await owner.client.send('post', '/api/auth/reauthenticate', { password }), 200);
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
      const disconnected = nextSocketEvent<string>(client, 'disconnect');
      status(
        await owner.client.send('post', '/api/auth/change-password', {
          currentPassword: password,
          newPassword,
        }),
        200,
      );
      await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
      await expect(disconnected).resolves.toBeTruthy();
    } finally {
      client.disconnect();
    }
  });

  it('ends an idle socket after password reset revokes all sessions', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
      const disconnected = nextSocketEvent<string>(client, 'disconnect');
      const resetBrowser = new Client();
      await resetBrowser.bootstrap();
      status(
        await resetBrowser.send('post', '/api/auth/forgot-password', { email: owner.email }),
        202,
      );
      const token = await mailCode(owner.email, 'reset-password');
      status(
        await resetBrowser.send('post', '/api/auth/reset-password', {
          email: owner.email,
          token,
          newPassword,
        }),
        200,
      );
      await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
      await expect(disconnected).resolves.toBeTruthy();
    } finally {
      client.disconnect();
    }
  });

  it('admits a retry after the transport closes during ticket consumption', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const first = await issueTicket(owner, workspaceId);
    const abandoned = officeSocket({
      ticket: first.ticket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const admission = app.get(OfficeAdmissionService);
    const consume = admission.consumeSocketTicket.bind(admission);
    let allowReserve = () => {};
    let startConsumed = () => {};
    const consumed = new Promise<void>((resolve) => {
      startConsumed = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      allowReserve = resolve;
    });
    const delayed = vi
      .spyOn(admission, 'consumeSocketTicket')
      .mockImplementationOnce(async (...args) => {
        const ticket = await consume(...args);
        startConsumed();
        await paused;
        return ticket;
      });
    let retry: Socket | undefined;
    try {
      abandoned.connect();
      await consumed;
      abandoned.disconnect();
      // Exercise the actual HTTP + Engine.IO retry while the first middleware is being abandoned.
      const second = await issueTicket(owner, workspaceId);
      allowReserve();
      retry = officeSocket({ ticket: second.ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
      const ready = nextSocketEvent(retry, 'office:ready');
      await connectSocket(retry);
      expect(officeReadySchema.parse(await ready).snapshot.participants).toHaveLength(1);
    } finally {
      allowReserve();
      delayed.mockRestore();
      abandoned.disconnect();
      retry?.disconnect();
    }
  });

  it('centers automatic walking at its authoritative waypoint and rejects unreachable jumps', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const readyEvent = nextSocketEvent(client, 'office:ready');
      await connectSocket(client);
      const ready = officeReadySchema.parse(await readyEvent);
      const map = trustedOfficeMap(ready.mapVersion)!;
      const start = pixelToTile(ready.snapshot.participants[0]!.position);
      const target = { tx: start.tx - 1, ty: start.ty };
      const wallApproach = { tx: target.tx, ty: target.ty - 1 };
      const throughWall = { tx: wallApproach.tx, ty: wallApproach.ty - 1 };
      expect(canStep(start, target, map.validated.bounds, map.validated.collision)).toBe(true);
      expect(canStep(target, wallApproach, map.validated.bounds, map.validated.collision)).toBe(
        true,
      );
      expect(
        canStep(wallApproach, throughWall, map.validated.bounds, map.validated.collision),
      ).toBe(false);
      const expected = {
        x: (target.tx + 0.5) * map.geometry.tileSize,
        y: (target.ty + 0.5) * map.geometry.tileSize,
      };
      const input = (sequence: number, waypoint: typeof target) =>
        new Promise<unknown>((resolve) =>
          client.emit(
            'world:input',
            {
              eventId: randomUUID(),
              officeEpoch: ready.snapshot.officeEpoch,
              payload: { sequence, dx: 0, dy: 0, waypoint },
            },
            resolve,
          ),
        );
      expect(
        officeCommandAckSchema.parse(await input(1, { tx: start.tx + 3, ty: start.ty })),
      ).toMatchObject({ ok: false, error: { code: 'conflict' } });
      expect(officeCommandAckSchema.parse(await input(2, target))).toMatchObject({ ok: true });
      const position = () => {
        const snapshot = app
          .get(OfficeRuntimeService)
          .resync(
            ready.officeId,
            ready.workspaceId,
            owner.id,
            client.id!,
            ready.participationId,
            ready.snapshot.officeEpoch,
            0,
          );
        return typeof snapshot === 'string'
          ? snapshot
          : snapshot.snapshot.participants[0]?.position;
      };
      await expect.poll(position).toEqual(expected);
      expect(officeCommandAckSchema.parse(await input(3, target))).toMatchObject({ ok: true });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(position()).toEqual(expected);
      expect(officeCommandAckSchema.parse(await input(4, wallApproach))).toMatchObject({
        ok: true,
      });
      const atWall = { x: expected.x, y: expected.y - map.geometry.tileSize };
      await expect.poll(position).toEqual(atWall);
      expect(officeCommandAckSchema.parse(await input(5, throughWall))).toMatchObject({
        ok: false,
        error: { code: 'conflict' },
      });
      expect(position()).toEqual(atWall);
    } finally {
      client.disconnect();
    }
  });

  it('ends an idle socket after the account is suspended', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
      const disconnected = nextSocketEvent<string>(client, 'disconnect');
      await identities.users.updateOne({ _id: owner.id }, { $set: { status: 'suspended' } });
      await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
      await expect(disconnected).resolves.toBeTruthy();
    } finally {
      client.disconnect();
    }
  });

  it('ends an idle socket after its workspace is suspended', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
      const disconnected = nextSocketEvent<string>(client, 'disconnect');
      await tenancy.workspaces.updateOne({ _id: workspaceId }, { $set: { status: 'suspended' } });
      await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
      await expect(disconnected).resolves.toBeTruthy();
    } finally {
      client.disconnect();
    }
  });

  it('expires a socket lease before a delayed policy response can renew it', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    let releaseDelayedPolicy: (() => void) | undefined;
    const admission = app.get(OfficeAdmissionService);
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const authorization = vi.spyOn(admission, 'isSocketAuthorized').mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            releaseDelayedPolicy = () => resolve(true);
          }),
      );
      try {
        const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
        const disconnected = nextSocketEvent<string>(client, 'disconnect');
        await expect(accessEnded).resolves.toMatchObject({ reason: 'server_unavailable' });
        await expect(disconnected).resolves.toBeTruthy();
        releaseDelayedPolicy?.();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(client.connected).toBe(false);
      } finally {
        authorization.mockRestore();
      }
    } finally {
      client.disconnect();
    }
  });

  it('expires a socket lease after primary-policy reads keep failing', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    const admission = app.get(OfficeAdmissionService);
    try {
      const ready = nextSocketEvent<unknown>(client, 'office:ready');
      await connectSocket(client);
      await ready;
      const authorization = vi
        .spyOn(admission, 'isSocketAuthorized')
        .mockRejectedValue(new Error('primary unavailable'));
      try {
        const accessEnded = nextSocketEvent<Record<string, unknown>>(client, 'office:access-ended');
        const disconnected = nextSocketEvent<string>(client, 'disconnect');
        await expect(accessEnded).resolves.toMatchObject({ reason: 'server_unavailable' });
        await expect(disconnected).resolves.toBeTruthy();
      } finally {
        authorization.mockRestore();
      }
    } finally {
      client.disconnect();
    }
  });

  it('reconnects only with a fresh one-use ticket and snapshot', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket: firstTicket } = await issueTicket(owner, workspaceId);
    const first = officeSocket({ ticket: firstTicket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    let replacement: Socket | undefined;
    try {
      const firstReadyEvent = nextSocketEvent<unknown>(first, 'office:ready');
      await connectSocket(first);
      const firstReady = officeReadySchema.parse(await firstReadyEvent);
      const firstDisconnected = nextSocketEvent<string>(first, 'disconnect');
      first.disconnect();
      await firstDisconnected;

      const { ticket: replacementTicket } = await issueTicket(owner, workspaceId);
      replacement = officeSocket({
        ticket: replacementTicket,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      const replacementReadyEvent = nextSocketEvent<unknown>(replacement, 'office:ready');
      await connectSocket(replacement);
      const replacementReady = officeReadySchema.parse(await replacementReadyEvent);
      expect(replacementReady.snapshot.officeEpoch).toBe(firstReady.snapshot.officeEpoch);
      expect(replacementReady.participationId).not.toBe(firstReady.participationId);
      expect(replacementReady.snapshot.participants).toHaveLength(1);
    } finally {
      first.disconnect();
      replacement?.disconnect();
    }
  });

  it('rejects missing and foreign Origins before consuming the ticket', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket } = await issueTicket(owner, workspaceId);
    const invalidOrigins = [
      officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }, null),
      officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }, 'https://evil.example'),
    ];
    try {
      for (const client of invalidOrigins) await expect(connectSocket(client)).rejects.toBeTruthy();
      const record = await app
        .get(OfficeJoinTicketModels)
        .tickets.findOne({ ticketDigest: digest(ticket) })
        .lean();
      expect(record?.consumedAt).toBeNull();
    } finally {
      for (const client of invalidOrigins) client.disconnect();
    }
  });

  it('rejects malformed handshake auth without exposing parser details', async () => {
    const client = officeSocket({
      ticket: 'invalid',
      protocolVersion: OFFICE_PROTOCOL_VERSION,
      role: 'owner',
    });
    try {
      await expect(connectSocket(client)).rejects.toMatchObject({ message: 'unauthorized' });
    } finally {
      client.disconnect();
    }
  });

  it('rejects standalone office protocol versions before issuing or consuming a ticket', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { office, ticket } = await issueTicket(owner, workspaceId);
    const path = `/api/workspaces/${workspaceId}/offices/${office._id}/join-ticket`;
    for (const protocolVersion of [5, 7, OFFICE_PROTOCOL_VERSION - 1]) {
      status(
        await owner.client.send('post', path, { mapVersion: office.mapVersion, protocolVersion }),
        400,
      );
      const stale = officeSocket({ ticket, protocolVersion });
      try {
        await expect(connectSocket(stale)).rejects.toMatchObject({ message: 'unauthorized' });
      } finally {
        stale.disconnect();
      }
    }
    const current = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent(current, 'office:ready');
      await connectSocket(current);
      expect(officeReadySchema.parse(await ready).protocolVersion).toBe(OFFICE_PROTOCOL_VERSION);
    } finally {
      current.disconnect();
    }
  });

  it('closes oversized raw handshake packets at the transport boundary', async () => {
    const client = officeSocket({
      ticket: 'a'.repeat(43),
      protocolVersion: OFFICE_PROTOCOL_VERSION,
      ignored: 'x'.repeat(5000),
    });
    try {
      const outcome = await new Promise<'connected' | 'rejected' | 'closed' | 'timeout'>(
        (resolve) => {
          const timer = setTimeout(() => resolve('timeout'), 5000);
          client.once('connect', () => {
            clearTimeout(timer);
            resolve('connected');
          });
          client.once('connect_error', () => {
            clearTimeout(timer);
            resolve('rejected');
          });
          client.io.once('error', () => {
            clearTimeout(timer);
            resolve('rejected');
          });
          client.io.once('open', () => {
            client.io.engine?.once('close', () => {
              clearTimeout(timer);
              resolve('closed');
            });
          });
          client.connect();
        },
      );
      expect(outcome).toMatch(/^(rejected|closed)$/);
    } finally {
      client.disconnect();
    }
  });

  it('rejects ticket replay and a second active participation for the same user', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { ticket: firstTicket } = await issueTicket(owner, workspaceId);
    const { ticket: duplicateTicket } = await issueTicket(owner, workspaceId);
    const first = officeSocket({ ticket: firstTicket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    const replay = officeSocket({ ticket: firstTicket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    const duplicate = officeSocket({
      ticket: duplicateTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    try {
      await connectSocket(first);
      await expect(connectSocket(replay)).rejects.toMatchObject({ message: 'unauthorized' });
      await expect(connectSocket(duplicate)).rejects.toMatchObject({
        message: 'participation_conflict',
      });
    } finally {
      first.disconnect();
      replay.disconnect();
      duplicate.disconnect();
    }
  });

  it('disconnects old-epoch sockets before admitting into the replacement runtime', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { office, ticket: oldTicket } = await issueTicket(owner, workspaceId);
    const oldSocket = officeSocket({ ticket: oldTicket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    const oldReadyEvent = nextSocketEvent<unknown>(oldSocket, 'office:ready');
    let newSocket: Socket | undefined;
    try {
      await connectSocket(oldSocket);
      const oldReady = officeReadySchema.parse(await oldReadyEvent);
      const accessEndedEvent = nextSocketEvent<Record<string, unknown>>(
        oldSocket,
        'office:access-ended',
      );
      const oldDisconnectEvent = nextSocketEvent<string>(oldSocket, 'disconnect');
      app.get(OfficeEpochRegistry).rotate(office._id);
      const { ticket: newTicket } = await issueTicket(owner, workspaceId);
      newSocket = officeSocket({ ticket: newTicket, protocolVersion: OFFICE_PROTOCOL_VERSION });
      const newReadyEvent = nextSocketEvent<unknown>(newSocket, 'office:ready');
      await connectSocket(newSocket);

      const accessEnded = await accessEndedEvent;
      expect(accessEnded).toMatchObject({
        officeEpoch: oldReady.snapshot.officeEpoch,
        reason: 'server_unavailable',
      });
      await oldDisconnectEvent;
      const newReady = officeReadySchema.parse(await newReadyEvent);
      expect(newReady.snapshot.officeEpoch).not.toBe(oldReady.snapshot.officeEpoch);
      expect(newReady.snapshot.participants).toHaveLength(1);
    } finally {
      oldSocket.disconnect();
      newSocket?.disconnect();
    }
  });

  it('reports a retired epoch consistently when renewal runs before replacement admission', async () => {
    const owner = await account();
    const workspaceId = await workspace(owner);
    const { office, ticket } = await issueTicket(owner, workspaceId);
    const client = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
    try {
      const ready = nextSocketEvent(client, 'office:ready');
      await connectSocket(client);
      const { snapshot } = officeReadySchema.parse(await ready);
      const ended = nextSocketEvent(client, 'office:access-ended');
      const disconnected = nextSocketEvent(client, 'disconnect');
      app.get(OfficeEpochRegistry).rotate(office._id);
      await expect(ended).resolves.toEqual({
        officeEpoch: snapshot.officeEpoch,
        reason: 'server_unavailable',
      });
      await disconnected;
      expect(app.get(OfficeRuntimeService).hasOffice(office._id)).toBe(false);
    } finally {
      client.disconnect();
    }
  });

  it('shows the second admitted user in snapshots and removes a disconnected user', async () => {
    const owner = await account();
    const member = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    const { ticket: ownerTicket } = await issueTicket(owner, workspaceId);
    const { ticket: memberTicket } = await issueTicket(member, workspaceId);
    const ownerSocket = officeSocket({
      ticket: ownerTicket,
      protocolVersion: OFFICE_PROTOCOL_VERSION,
    });
    const ownerReadyEvent = nextSocketEvent<unknown>(ownerSocket, 'office:ready');
    let memberSocket: Socket | undefined;
    try {
      await connectSocket(ownerSocket);
      const ownerReady = officeReadySchema.parse(await ownerReadyEvent);
      const joinedEvent = nextSocketEvent<Record<string, unknown>>(ownerSocket, 'world:delta');
      memberSocket = officeSocket({
        ticket: memberTicket,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
      });
      const memberReadyEvent = nextSocketEvent<unknown>(memberSocket, 'office:ready');
      await connectSocket(memberSocket);
      const memberReady = officeReadySchema.parse(await memberReadyEvent);
      expect(ownerReady.snapshot.participants).toHaveLength(1);
      expect(memberReady.snapshot.participants).toHaveLength(2);
      expect(memberReady.snapshot.participants[0]?.position).not.toEqual(
        memberReady.snapshot.participants[1]?.position,
      );
      const joined = await joinedEvent;
      expect(joined['participants']).toHaveLength(1);

      const removedEvent = nextSocketEvent<Record<string, unknown>>(ownerSocket, 'world:delta');
      memberSocket.disconnect();
      const removed = await removedEvent;
      expect(removed['removedParticipationIds']).toContain(memberReady.participationId);
    } finally {
      ownerSocket.disconnect();
      memberSocket?.disconnect();
    }
  });
});

describe('credential concurrency and durable mail', () => {
  it('cannot issue access using a password verified before a committed reset', async () => {
    const user = await account();
    const loginBrowser = new Client(),
      resetBrowser = new Client();
    await loginBrowser.bootstrap();
    await resetBrowser.bootstrap();
    status(
      await resetBrowser.send('post', '/api/auth/forgot-password', { email: user.email }),
      202,
    );
    const token = await mailCode(user.email, 'reset-password');
    const passwords = app.get(PasswordService);
    const original = passwords.verify.bind(passwords);
    let reached: () => void = () => {};
    let release: () => void = () => {};
    const checked = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi.spyOn(passwords, 'verify').mockImplementation(async (hash, value) => {
      const valid = await original(hash, value);
      reached();
      await hold;
      return valid;
    });
    try {
      const pending = loginBrowser.send('post', '/api/auth/login', { email: user.email, password });
      await checked;
      status(
        await resetBrowser.send('post', '/api/auth/reset-password', {
          email: user.email,
          token,
          newPassword,
        }),
        200,
      );
      release();
      status(await pending, 401);
    } finally {
      release();
      spy.mockRestore();
    }
  });
  it('rolls account/credential/token creation back when the transactional outbox fails', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `rollback-${randomUUID()}@example.com`;
    const before = await identities.credentials.countDocuments();
    const spy = vi
      .spyOn(outbox, 'create')
      .mockRejectedValueOnce(new Error('injected-outbox-failure'));
    try {
      status(
        await browser.send('post', '/api/auth/register', {
          email,
          password,
          displayName: 'Rollback Test',
        }),
        503,
      );
    } finally {
      spy.mockRestore();
    }
    expect(await identities.users.countDocuments({ normalizedEmail: email })).toBe(0);
    expect(await identities.credentials.countDocuments()).toBe(before);
  });
  it('writes a versioned audit mirror row with the audit event in the same transaction', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `audit-mirror-${randomUUID()}@example.com`;
    status(
      await browser.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Audit Mirror Test',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    if (!user) throw new Error('Account missing');
    const audit = app.get(AuditService);
    const event = await audit.model
      .findOne({ action: 'account.registered', targetId: user._id })
      .lean();
    if (!event) throw new Error('Audit event missing');
    const mirror = await audit.mirrorOutbox.findById(event._id).lean();
    if (!mirror) throw new Error('Audit mirror outbox row missing');
    expect(mirror).toMatchObject({
      _id: event._id,
      schemaVersion: 1,
      eventId: event._id,
      actorId: event.actorId,
      workspaceId: event.workspaceId,
      action: event.action,
      targetId: event.targetId,
      state: 'pending',
    });
    expect(mirror.occurredAt.getTime()).toBe(event.createdAt.getTime());
    const projection = {
      schemaVersion: 1,
      eventId: event._id,
      occurredAt: event.createdAt.toISOString(),
      actorId: event.actorId,
      workspaceId: event.workspaceId,
      action: event.action,
      targetId: event.targetId,
    };
    expect(mirror.digest).toBe(
      createHash('sha256').update(JSON.stringify(projection), 'utf8').digest('hex'),
    );
  });
  it('retries audit delivery after an outage and lost acknowledgement without replacing evidence', async () => {
    const db = app.get(DatabaseService);
    const mirror = new AuditService(db.connection.useDb(`audit-test-${randomUUID()}`));
    const archive = new Map<string, string>();
    let receiveCount = 0;
    const receiver = createServer(async (req, res) => {
      receiveCount++;
      if (receiveCount === 1) {
        res.writeHead(503).end();
        return;
      }
      expect(req.method).toBe('PUT');
      expect(req.headers.authorization).toBe('Bearer test-mirror-token');
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString();
      const { eventId, digest: eventDigest } = JSON.parse(body);
      expect(req.url).toBe(`/events/${eventId}`);
      const previous = archive.get(eventId);
      if (previous && previous !== body) {
        res.writeHead(409).end();
        return;
      }
      archive.set(eventId, body);
      if (receiveCount === 2) {
        res.destroy();
        return;
      }
      const returnedDigest = receiveCount === 3 ? '0'.repeat(64) : eventDigest;
      res.writeHead(previous ? 200 : 201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ eventId, digest: returnedDigest }));
    });
    try {
      const port = await listenLoopback(receiver);
      await mirror.model.createIndexes();
      await mirror.mirrorOutbox.createIndexes();
      await db.transaction((tx) => mirror.record(randomUUID(), 'test.committed', randomUUID(), tx));
      const event = await mirror.mirrorOutbox.findOne().lean().orFail();
      const send: typeof fetch = (url, init) => {
        const destination = new URL(String(url));
        expect(destination.origin).toBe('https://audit.example.test');
        expect(init?.redirect).toBe('error');
        return fetch(`http://127.0.0.1:${port}${destination.pathname}`, init);
      };
      const start = () =>
        new AuditMirrorDispatcher(
          mirror.mirrorOutbox,
          'https://audit.example.test/events',
          'test-mirror-token',
          send,
        );
      for (const reason of [
        'destination-rejected',
        'transport-failure',
        'invalid-acknowledgement',
      ]) {
        const dispatcher = start();
        expect(await dispatcher.dispatch()).toEqual({ attempted: 1, acknowledged: 0 });
        const pending = await mirror.mirrorOutbox.findById(event._id).lean().orFail();
        expect(pending).toMatchObject({ state: 'pending', lastFailure: reason });
        expect(pending.expiresAt).toBeUndefined();
        expect(pending.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
        expect(await dispatcher.dispatch()).toEqual({ attempted: 0, acknowledged: 0 });
        await mirror.mirrorOutbox.updateOne({ _id: event._id }, { nextAttemptAt: new Date(0) });
      }
      expect(await start().dispatch()).toEqual({ attempted: 1, acknowledged: 1 });
      const delivered = await mirror.mirrorOutbox.findById(event._id).lean().orFail();
      expect(delivered).toMatchObject({ state: 'acknowledged', attempts: 3, digest: event.digest });
      expect(delivered.expiresAt!.getTime() - delivered.acknowledgedAt!.getTime()).toBe(
        30 * 24 * 60 * 60 * 1000,
      );
      expect(archive.size).toBe(1);
      expect(receiveCount).toBe(4);
      expect(await start().dispatch()).toEqual({ attempted: 0, acknowledged: 0 });
    } finally {
      await closeHttpServer(receiver);
    }
  });
  it('rolls the security mutation and audit row back when mirror-outbox insertion fails', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `audit-mirror-rollback-${randomUUID()}@example.com`;
    const audit = app.get(AuditService);
    const beforeAudit = await audit.model.countDocuments();
    const beforeMirror = await audit.mirrorOutbox.countDocuments();
    const beforeCredentials = await identities.credentials.countDocuments();
    const beforeTokens = await identities.tokens.countDocuments();
    const beforeMailOutbox = await outbox.model.countDocuments();
    const spy = vi
      .spyOn(audit.mirrorOutbox, 'create')
      .mockRejectedValueOnce(new Error('injected-audit-mirror-failure'));
    try {
      status(
        await browser.send('post', '/api/auth/register', {
          email,
          password,
          displayName: 'Audit Rollback Test',
        }),
        503,
      );
    } finally {
      spy.mockRestore();
    }
    expect(await identities.users.countDocuments({ normalizedEmail: email })).toBe(0);
    expect(await identities.credentials.countDocuments()).toBe(beforeCredentials);
    expect(await identities.tokens.countDocuments()).toBe(beforeTokens);
    expect(await outbox.model.countDocuments()).toBe(beforeMailOutbox);
    expect(await audit.model.countDocuments()).toBe(beforeAudit);
    expect(await audit.mirrorOutbox.countDocuments()).toBe(beforeMirror);
  });
  it('queues record IDs only and purges the encrypted payload after delivery', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `delivery-${randomUUID()}@example.com`;
    status(
      await browser.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Delivery Test',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    if (!user) throw new Error('Account missing');
    const record = await outbox.model
      .findOne({ subjectId: user._id, kind: 'verify-email', state: 'pending' })
      .lean();
    if (!record) throw new Error('Outbox missing');
    const add = vi.fn(async (name: string, payload: { outboxEventId: string }) => ({
      name,
      payload,
    }));
    const queue = { getJob: vi.fn(async () => undefined), add } as unknown as Queue;
    await dispatchOutbox(outbox.model, queue);
    const call = add.mock.calls.find((args) => args[1]?.outboxEventId === record._id);
    expect(call).toBeDefined();
    expect(Object.keys(call![1])).toEqual(['outboxEventId']);
    const send = vi.fn(async () => {});
    await deliverOutbox(record._id, outbox.model, encryption, send);
    await deliverOutbox(record._id, outbox.model, encryption, send);
    expect(send).toHaveBeenCalledTimes(1);
    const after = await outbox.model.findById(record._id).select('+payload').lean();
    expect(after?.state).toBe('delivered');
    expect(after?.payload).toBeNull();
  });
  it('discards expired delivery without contacting the mail provider', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `expired-mail-${randomUUID()}@example.com`;
    status(
      await browser.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Expiry Test',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    if (!user) throw new Error('Account missing');
    const record = await outbox.model
      .findOne({ subjectId: user._id, kind: 'verify-email', state: 'pending' })
      .lean();
    if (!record) throw new Error('Outbox missing');
    await outbox.model.updateOne(
      { _id: record._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const send = vi.fn(async () => {});
    await deliverOutbox(record._id, outbox.model, encryption, send);
    expect(send).not.toHaveBeenCalled();
    expect((await outbox.model.findById(record._id).select('+payload').lean())?.payload).toBeNull();
  });
  it('expires a due outbox record during dispatch without queueing it', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `dispatch-expired-${randomUUID()}@example.com`;
    status(
      await browser.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Dispatch Expiry Test',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    if (!user) throw new Error('Account missing');
    const record = await outbox.model
      .findOne({ subjectId: user._id, kind: 'verify-email', state: 'pending' })
      .select('+payload')
      .lean();
    if (!record?.payload) throw new Error('Outbox missing encrypted payload');
    expect(decryptMail(record._id, record.payload, encryption).recipient).toBe(email);
    await outbox.model.updateOne(
      { _id: record._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const getJobIds = new Set<string>();
    const getJob = vi.fn(async (id: string) => {
      getJobIds.add(id);
      return undefined;
    });
    const addIds = new Set<string>();
    const add = vi.fn(async (name: string, payload: { outboxEventId: string }) => {
      addIds.add(payload.outboxEventId);
      return { name, payload };
    });
    const queue = { getJob, add } as unknown as Queue;
    await dispatchOutbox(outbox.model, queue);
    const expired = await outbox.model.findById(record._id).select('+payload').lean();
    expect(expired?.state).toBe('expired');
    expect(expired?.payload).toBeNull();
    expect(getJobIds.has(record._id)).toBe(false);
    expect(addIds.has(record._id)).toBe(false);
  });
  it('keeps an outbox pending through a queue outage and enqueues the same job once on recovery', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `queue-outage-${randomUUID()}@example.com`;
    status(
      await browser.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Queue Outage Test',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    if (!user) throw new Error('Account missing');
    const record = await outbox.model
      .findOne({ subjectId: user._id, kind: 'verify-email', state: 'pending' })
      .select('+payload')
      .lean();
    if (!record?.payload) throw new Error('Outbox missing encrypted payload');
    const encrypted = record.payload;
    expect(decryptMail(record._id, encrypted, encryption).recipient).toBe(email);

    const outageAdd = vi.fn(async (name: string, payload: { outboxEventId: string }) => {
      if (payload.outboxEventId === record._id) throw new Error('injected-queue-outage');
      return { name, payload };
    });
    const outageQueue = {
      getJob: vi.fn(async () => undefined),
      add: outageAdd,
    } as unknown as Queue;
    await expect(dispatchOutbox(outbox.model, outageQueue)).rejects.toThrow(
      'injected-queue-outage',
    );
    const pending = await outbox.model.findById(record._id).select('+payload').lean();
    expect(pending?.state).toBe('pending');
    expect(pending?.payload).toEqual(encrypted);
    if (!pending?.payload) throw new Error('Outbox payload missing after queue outage');
    expect(decryptMail(record._id, pending.payload, encryption).recipient).toBe(email);

    const add = vi.fn(async (name: string, payload: { outboxEventId: string }) => ({
      name,
      payload,
    }));
    const recoveredQueue = {
      getJob: vi.fn(async () => undefined),
      add,
    } as unknown as Queue;
    await dispatchOutbox(outbox.model, recoveredQueue);
    const targetAdds = add.mock.calls.filter((args) => args[1]?.outboxEventId === record._id);
    expect(targetAdds).toHaveLength(1);
    expect(add).toHaveBeenCalledWith(
      'transactional-email',
      { outboxEventId: record._id },
      expect.objectContaining({ jobId: record._id }),
    );
    const queued = await outbox.model.findById(record._id).select('+payload').lean();
    expect(queued?.state).toBe('queued');
    expect(queued?.payload).toEqual(encrypted);

    const duplicateAdd = vi.fn(async (name: string, payload: { outboxEventId: string }) => ({
      name,
      payload,
    }));
    const existingGetJob = vi.fn(async (id: string) => ({ id }));
    const existingQueue = {
      getJob: existingGetJob,
      add: duplicateAdd,
    } as unknown as Queue;
    await dispatchOutbox(outbox.model, existingQueue);
    expect(existingGetJob).toHaveBeenCalledWith(record._id);
    expect(duplicateAdd).not.toHaveBeenCalled();
    expect((await outbox.model.findById(record._id).select('+payload').lean())?.state).toBe(
      'queued',
    );
  });
  it('keeps mail retryable after a provider failure, then delivers it and ignores replay', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `provider-failure-${randomUUID()}@example.com`;
    status(
      await browser.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Provider Failure Test',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    if (!user) throw new Error('Account missing');
    const record = await outbox.model
      .findOne({ subjectId: user._id, kind: 'verify-email', state: 'pending' })
      .select('+payload')
      .lean();
    if (!record?.payload) throw new Error('Outbox missing encrypted payload');
    const encrypted = record.payload;
    expect(decryptMail(record._id, encrypted, encryption).recipient).toBe(email);

    const send = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error('injected-provider-failure'));
    await expect(deliverOutbox(record._id, outbox.model, encryption, send)).rejects.toThrow(
      'mail_delivery_failed',
    );
    expect(send).toHaveBeenCalledTimes(1);
    const retryable = await outbox.model.findById(record._id).select('+payload').lean();
    expect(retryable?.state).toBe('pending');
    expect(retryable?.attempts).toBe(1);
    expect(retryable?.deliveredAt).toBeNull();
    expect(retryable?.payload).toEqual(encrypted);
    if (!retryable?.payload) throw new Error('Outbox payload missing after provider failure');
    expect(decryptMail(record._id, retryable.payload, encryption).recipient).toBe(email);

    send.mockResolvedValueOnce(undefined);
    await deliverOutbox(record._id, outbox.model, encryption, send);
    expect(send).toHaveBeenCalledTimes(2);
    const delivered = await outbox.model.findById(record._id).select('+payload').lean();
    expect(delivered?.state).toBe('delivered');
    expect(delivered?.attempts).toBe(2);
    expect(delivered?.payload).toBeNull();
    expect(delivered?.deliveredAt).toBeInstanceOf(Date);

    await deliverOutbox(record._id, outbox.model, encryption, send);
    expect(send).toHaveBeenCalledTimes(2);
    const replay = await outbox.model.findById(record._id).select('+payload').lean();
    expect(replay?.state).toBe('delivered');
    expect(replay?.attempts).toBe(2);
    expect(replay?.payload).toBeNull();
  });
  it('retries an acknowledgement-lost SMTP send with at-least-once delivery, not exactly-once', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `ack-loss-${randomUUID()}@example.com`;
    status(
      await browser.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Acknowledgement Loss Test',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean();
    if (!user) throw new Error('Account missing');
    const record = await outbox.model
      .findOne({ subjectId: user._id, kind: 'verify-email', state: 'pending' })
      .select('+payload')
      .lean();
    if (!record?.payload) throw new Error('Outbox missing encrypted payload');
    const encrypted = record.payload;
    const original = decryptMail(record._id, encrypted, encryption);
    expect(original.recipient).toBe(email);

    // The provider accepts and records the first message, but its
    // acknowledgement is lost. This test proves at-least-once delivery only;
    // it does not claim exactly-once delivery from the provider.
    const delivered: MailPayload[] = [];
    const send = vi.fn(async (payload: MailPayload) => {
      delivered.push(payload);
      if (delivered.length === 1) throw new Error('injected-acknowledgement-lost');
    });
    await expect(deliverOutbox(record._id, outbox.model, encryption, send)).rejects.toThrow(
      'mail_delivery_failed',
    );
    expect(send).toHaveBeenCalledTimes(1);
    const retryable = await outbox.model.findById(record._id).select('+payload').lean();
    expect(retryable?.state).toBe('pending');
    expect(retryable?.attempts).toBe(1);
    expect(retryable?.deliveredAt).toBeNull();
    expect(retryable?.payload).toEqual(encrypted);
    if (!retryable?.payload) throw new Error('Outbox payload missing after acknowledgement loss');
    expect(decryptMail(record._id, retryable.payload, encryption).recipient).toBe(email);

    await deliverOutbox(record._id, outbox.model, encryption, send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(delivered.map((message) => message.token)).toEqual([original.token, original.token]);
    expect(delivered.map((message) => message.recipient)).toEqual([email, email]);
    expect(send).toHaveBeenNthCalledWith(1, original, record.expiresAt, record._id);
    expect(send).toHaveBeenNthCalledWith(2, original, record.expiresAt, record._id);
    const deliveredRecord = await outbox.model.findById(record._id).select('+payload').lean();
    expect(deliveredRecord?.state).toBe('delivered');
    expect(deliveredRecord?.attempts).toBe(2);
    expect(deliveredRecord?.payload).toBeNull();
    expect(deliveredRecord?.deliveredAt).toBeInstanceOf(Date);

    await deliverOutbox(record._id, outbox.model, encryption, send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(delivered).toHaveLength(2);
    const replay = await outbox.model.findById(record._id).select('+payload').lean();
    expect(replay?.state).toBe('delivered');
    expect(replay?.attempts).toBe(2);
    expect(replay?.payload).toBeNull();
  });

  it('replays a provider-idempotent mail send after a delivery write failure and stops unsafe replays', async () => {
    const browser = new Client();
    await browser.bootstrap();
    const email = `provider-idempotency-${randomUUID()}@example.com`;
    status(
      await browser.send('post', '/api/auth/register', {
        email,
        password,
        displayName: 'Provider Idempotency Test',
      }),
      202,
    );
    const user = await identities.users.findOne({ normalizedEmail: email }).lean().orFail();
    const row = await outbox.model
      .findOne({ subjectId: user._id, kind: 'verify-email' })
      .select('+payload')
      .lean()
      .orFail();
    if (!row.payload) throw new Error('Outbox payload missing');
    const recorded = new Map<string, string>();
    let failedWrite: { mockRestore(): void } | undefined;
    const transfer: typeof fetch = vi.fn(async (url, init) => {
      expect(url).toBe('https://api.resend.com/emails');
      expect(init?.redirect).toBe('error');
      const providerKey = new Headers(init?.headers).get('Idempotency-Key')!;
      expect(providerKey).toBe(`gather-mail/${row._id}`);
      const body = String(init?.body);
      expect(JSON.parse(body).to).toEqual([email]);
      const previous = recorded.get(providerKey);
      if (previous !== undefined) expect(body).toBe(previous);
      else {
        recorded.set(providerKey, body);
        failedWrite = vi
          .spyOn(outbox.model, 'updateOne')
          .mockRejectedValueOnce(new Error('lost-delivery-write'));
      }
      return Response.json({ id: 'accepted-mail' });
    });
    const sender = () =>
      createMailSender(
        {
          MAIL_PROVIDER: 'resend',
          RESEND_FROM: 'worker@example.test',
          RESEND_API_KEY: 'fixture_key',
        },
        transfer,
      );
    try {
      await expect(
        deliverOutbox(row._id, outbox.model, encryption, sender().send, 'resend'),
      ).rejects.toThrow('mail_delivery_failed');
    } finally {
      failedWrite?.mockRestore();
    }
    const retryable = await outbox.model.findById(row._id).lean().orFail();
    expect(retryable).toMatchObject({ state: 'pending', attempts: 1, deliveryProvider: 'resend' });
    expect(retryable.deliveryStartedAt).toBeInstanceOf(Date);

    const smtp = vi.fn(async () => {});
    await expect(deliverOutbox(row._id, outbox.model, encryption, smtp)).rejects.toThrow(
      'mail_delivery_failed',
    );
    expect(smtp).not.toHaveBeenCalled();
    await deliverOutbox(row._id, outbox.model, encryption, sender().send, 'resend');
    expect(transfer).toHaveBeenCalledTimes(2);
    expect(recorded.size).toBe(1);
    expect(await outbox.model.findById(row._id).select('+payload').lean()).toMatchObject({
      state: 'delivered',
      attempts: 2,
      payload: null,
      deliveryStartedAt: retryable.deliveryStartedAt,
    });

    await outbox.model.updateOne(
      { _id: row._id },
      {
        $set: {
          state: 'queued',
          deliveredAt: null,
          payload: row.payload,
          deliveryStartedAt: new Date(Date.now() - RESEND_RETRY_WINDOW_MS - 60_000),
        },
      },
    );
    await deliverOutbox(row._id, outbox.model, encryption, sender().send, 'resend');
    expect(transfer).toHaveBeenCalledTimes(2);
    expect(await outbox.model.findById(row._id).select('+payload').lean()).toMatchObject({
      state: 'failed',
      attempts: 2,
      payload: null,
    });
  });
});

describe('additional session isolation', () => {
  it('revokes only owned sessions and rejects cross-account session ID substitution', async () => {
    const user = await account(),
      other = await account();
    const list = await user.client.get('/api/auth/sessions');
    const sessionId = String(
      list.body.sessions.find((row: { current: boolean }) => row.current).id,
    );
    status(await other.client.send('delete', `/api/auth/sessions/${sessionId}`), 404);
    status(await user.client.send('delete', `/api/auth/sessions/${sessionId}`), 200);
    status(await user.client.get('/api/auth/me'), 401);
    status(await other.client.get('/api/auth/me'), 200);
  });
  it('does not lift suspension when mailbox recovery changes the password', async () => {
    const user = await account();
    await identities.users.updateOne(
      { _id: user.id },
      { $set: { status: 'suspended' }, $inc: { authVersion: 1 } },
    );
    status(await user.client.get('/api/auth/me'), 401);
    const browser = new Client();
    await browser.bootstrap();
    status(await browser.send('post', '/api/auth/forgot-password', { email: user.email }), 202);
    const token = await mailCode(user.email, 'reset-password');
    status(
      await browser.send('post', '/api/auth/reset-password', {
        email: user.email,
        token,
        newPassword,
      }),
      200,
    );
    status(
      await browser.send('post', '/api/auth/login', { email: user.email, password: newPassword }),
      401,
    );
    expect((await identities.users.findById(user.id).lean())?.status).toBe('suspended');
  });
  it('rejects oversized JSON before domain processing', async () => {
    const browser = new Client();
    await browser.bootstrap();
    status(
      await browser.send('post', '/api/auth/register', {
        email: 'large@example.com',
        displayName: 'x'.repeat(5000),
        password,
      }),
      413,
    );
    expect(await identities.users.countDocuments({ normalizedEmail: 'large@example.com' })).toBe(0);
  });
});

describe('database authorization constraints', () => {
  it('rejects a compound unique email index that does not enforce unique account email', async () => {
    const config = app.get(ConfigService);
    const previous = config.get('DB_AUTO_INDEX');
    config.set('DB_AUTO_INDEX', 'false');
    try {
      await identities.users.collection.dropIndex('normalizedEmail_1');
      await identities.users.collection.createIndex(
        { normalizedEmail: 1, status: 1 },
        { unique: true, name: 'incorrect_email_constraint' },
      );
      await expect(app.get(IndexesService).onApplicationBootstrap()).rejects.toThrow(
        'Missing required unique index',
      );
    } finally {
      await identities.users.collection.dropIndex('incorrect_email_constraint');
      await identities.users.createIndexes();
      config.set('DB_AUTO_INDEX', previous);
    }
  });
});

describe('authoritative room door lifecycle', () => {
  it('synchronizes first entry, room changes, disconnect and reconnect across sockets', async () => {
    const owner = await account();
    const member = await account();
    const observer = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    await join(owner, workspaceId, observer);
    const sockets: Socket[] = [];
    const connect = async (user: typeof owner) => {
      const { ticket } = await issueTicket(user, workspaceId);
      const socket = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
      sockets.push(socket);
      const ready = nextSocketEvent<unknown>(socket, 'office:ready');
      let rooms: ReturnType<typeof meetingZonesSchema.parse> | undefined;
      socket.on('meeting:zones', (raw: unknown) => {
        rooms = meetingZonesSchema.parse(raw);
      });
      await connectSocket(socket);
      return { socket, ready: officeReadySchema.parse(await ready), rooms: () => rooms };
    };
    try {
      const a = await connect(owner);
      const b = await connect(member);
      const runtime = app.get(OfficeRuntimeService);
      const office = (
        runtime as unknown as {
          offices: Map<
            string,
            { participants: Map<string, { publicState: WorldSnapshot['participants'][number] }> }
          >;
        }
      ).offices.get(a.ready.officeId)!;
      const [first, second] = VIVO_GEOMETRY.zones.filter((zone) => zone.kind === 'meeting');
      if (!first || !second) throw new Error('Expected two meeting rooms');
      const place = (id: string, position: { x: number; y: number }) => {
        office.participants.get(id)!.publicState.position = position;
      };
      const inside = (room: NonNullable<typeof first>) => ({
        x: (room.bounds.tx + 0.5) * 32,
        y: (room.bounds.ty + 0.5) * 32,
      });
      const expectRooms = async (client: typeof a, firstIds: string[], secondIds: string[]) => {
        await vi.waitFor(() => {
          for (const [room, ids] of [
            [first, firstIds],
            [second, secondIds],
          ] as const) {
            const zone = client.rooms()?.zones.find((entry) => entry.zoneId === room.zoneId);
            expect(zone?.occupancy).toEqual([...ids].sort());
            expect(zone?.entrances.length).toBeGreaterThan(0);
            expect(zone?.entrances.map((entry) => entry.state)).toEqual(
              Array(zone!.entrances.length).fill(ids.length ? 'occupied' : 'open'),
            );
          }
        });
      };
      const idA = a.ready.participationId;
      const idB = b.ready.participationId;
      await expectRooms(a, [], []);
      await expectRooms(b, [], []);
      place(idA, inside(first!));
      await Promise.all([expectRooms(a, [idA], []), expectRooms(b, [idA], [])]);
      // Walk in through a visually closed entrance using the normal movement command.
      const entrance = a.rooms()!.zones.find((zone) => zone.zoneId === first.zoneId)!.entrances[0]!;
      const { tx, ty, width, height } = first.bounds;
      const axis = (entrance.at + 0.5) * 32;
      const crossings = {
        north: { position: { x: axis, y: ty * 32 - 1 }, dx: 0, dy: 1 },
        south: { position: { x: axis, y: (ty + height) * 32 + 1 }, dx: 0, dy: -1 },
        west: { position: { x: tx * 32 - 1, y: axis }, dx: 1, dy: 0 },
        east: { position: { x: (tx + width) * 32 + 1, y: axis }, dx: -1, dy: 0 },
      };
      const crossing = crossings[entrance.side];
      place(idB, crossing.position);
      const move = async (sequence: number, dx: number, dy: number) => {
        const ack = await new Promise<unknown>((resolve) => {
          b.socket.emit(
            'world:input',
            {
              eventId: randomUUID(),
              officeEpoch: b.ready.snapshot.officeEpoch,
              payload: { sequence, dx, dy },
            },
            resolve,
          );
        });
        expect(officeCommandAckSchema.parse(ack)).toMatchObject({ ok: true });
      };
      await move(1, crossing.dx, crossing.dy);
      await Promise.all([expectRooms(a, [idA, idB], []), expectRooms(b, [idA, idB], [])]);
      await move(2, 0, 0);
      // Both positions change before the next projection. Only final occupancy is broadcast.
      place(idA, inside(second!));
      place(idB, VIVO_GEOMETRY.spawn);
      await Promise.all([expectRooms(a, [], [idA]), expectRooms(b, [], [idA])]);
      const c = await connect(observer);
      await expectRooms(c, [], [idA]);
      a.socket.disconnect();
      await Promise.all([expectRooms(b, [], []), expectRooms(c, [], [])]);
      const fresh = await connect(owner);
      expect(fresh.ready.participationId).not.toBe(idA);
      await expectRooms(fresh, [], []);
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });
});

describe('meeting invitation socket flow', () => {
  it('keeps invitations private, declines without movement, then admits after shared authoritative travel', async () => {
    const owner = await account();
    const member = await account();
    const observer = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    await join(owner, workspaceId, observer);
    const tickets = await Promise.all(
      [owner, member, observer].map((client) => issueTicket(client, workspaceId)),
    );
    const sockets = tickets.map(({ ticket }) =>
      officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
    );
    const ready = [];
    const outsiderInvites: unknown[] = [];
    sockets[2]!.on('meeting:invitation', (event) => outsiderInvites.push(event));
    try {
      for (const socket of sockets) {
        const notice = nextSocketEvent<unknown>(socket, 'office:ready');
        await connectSocket(socket);
        ready.push(officeReadySchema.parse(await notice));
      }
      const [sender, recipient] = ready;
      if (!sender || !recipient) throw new Error('Missing clients');
      const runtime = app.get(OfficeRuntimeService);
      const map = trustedOfficeMap(vivoManifest.mapVersion)!;
      const room = VIVO_GEOMETRY.zones.find((zone) => zone.kind === 'meeting')!;
      const contains = (tile: { tx: number; ty: number }) =>
        tile.tx >= room.bounds.tx &&
        tile.tx < room.bounds.tx + room.bounds.width &&
        tile.ty >= room.bounds.ty &&
        tile.ty < room.bounds.ty + room.bounds.height;
      const free = (tile: { tx: number; ty: number }) =>
        map.validated.isReachable(tile) &&
        !map.seats.some((seat) => seat.tile.tx === tile.tx && seat.tile.ty === tile.ty);
      const roomTiles = Array.from(
        { length: room.bounds.width * room.bounds.height },
        (_, index) => ({
          tx: room.bounds.tx + (index % room.bounds.width),
          ty: room.bounds.ty + Math.floor(index / room.bounds.width),
        }),
      ).filter(free);
      const entry = roomTiles.flatMap((tile) =>
        [
          { tx: tile.tx - 1, ty: tile.ty },
          { tx: tile.tx + 1, ty: tile.ty },
          { tx: tile.tx, ty: tile.ty - 1 },
          { tx: tile.tx, ty: tile.ty + 1 },
        ]
          .filter(
            (outside) =>
              !contains(outside) &&
              free(outside) &&
              canStep(outside, tile, map.validated.bounds, map.validated.collision),
          )
          .map((outside) => ({ tile, outside })),
      )[0]!;
      const hostTile = roomTiles.find(
        (tile) => tile.tx !== entry.tile.tx || tile.ty !== entry.tile.ty,
      )!;
      const office = (
        runtime as unknown as {
          offices: Map<
            string,
            { participants: Map<string, { publicState: WorldSnapshot['participants'][number] }> }
          >;
        }
      ).offices.get(sender.officeId)!;
      const person = (id: string) => office.participants.get(id)!.publicState;
      const pixel = (tile: { tx: number; ty: number }) => ({
        x: tile.tx * 32 + 16,
        y: tile.ty * 32 + 16,
      });
      person(sender.participationId).position = pixel(hostTile);
      person(recipient.participationId).position = pixel(entry.outside);
      const command = async (index: number, event: string, payload: object) =>
        officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            sockets[index]!.emit(
              event,
              { eventId: randomUUID(), officeEpoch: sender.snapshot.officeEpoch, payload },
              resolve,
            ),
          ),
        );
      expect(await command(0, 'meeting:join', { zoneId: room.zoneId })).toMatchObject({ ok: true });
      const policy = app.get(MediaPolicyService);
      const installPolicy = async () => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        const challenge = {
          epoch: activeMediaPolicyEpoch ?? 'a'.repeat(64),
          nonce: randomBytes(32).toString('hex'),
        };
        activeMediaPolicyEpoch = challenge.epoch;
        const snapshot = mediaPolicySnapshotSchema.parse(
          JSON.parse((await policy.issueSnapshot(challenge)).body),
        );
        policy.acknowledgeInstallation({ ...challenge, sequence: snapshot.sequence });
        return snapshot;
      };
      await installPolicy();
      const before = { ...person(recipient.participationId).position };
      let pendingNotice = nextSocketEvent<unknown>(sockets[1]!, 'meeting:invitation');
      expect(
        await command(0, 'meeting:invite', {
          targetParticipationId: recipient.participationId,
          zoneId: room.zoneId,
        }),
      ).toMatchObject({ ok: true });
      const pending = meetingInvitationSchema.parse(await pendingNotice);
      expect(pending.status).toBe('pending');
      expect(
        runtime
          .proximityMediaPermits()
          .some((permit) => permit.identity === recipient.participationId),
      ).toBe(false);
      expect(
        await command(1, 'meeting:invitation:respond', {
          invitationId: pending.invitationId,
          decision: 'decline',
        }),
      ).toMatchObject({ ok: true });
      expect(person(recipient.participationId).position).toEqual(before);
      expect(
        await command(1, 'meeting:invitation:respond', {
          invitationId: pending.invitationId,
          decision: 'accept',
        }),
      ).toMatchObject({ ok: false });
      pendingNotice = nextSocketEvent<unknown>(sockets[1]!, 'meeting:invitation');
      expect(
        await command(0, 'meeting:invite', {
          targetParticipationId: recipient.participationId,
          zoneId: room.zoneId,
        }),
      ).toMatchObject({ ok: true });
      const second = meetingInvitationSchema.parse(await pendingNotice);
      const observedPositions: { x: number; y: number }[][] = [[], []];
      for (const [index, socket] of [sockets[0]!, sockets[2]!].entries())
        socket.on('world:delta', (raw) => {
          const delta = worldDeltaSchema.parse(raw);
          const moved = delta.participants.find(
            (participant) => participant.participationId === recipient.participationId,
          );
          if (moved) observedPositions[index]!.push(moved.position);
        });
      expect(
        await command(1, 'meeting:invitation:respond', {
          invitationId: second.invitationId,
          decision: 'accept',
        }),
      ).toMatchObject({ ok: true });
      expect(
        runtime
          .proximityMediaPermits()
          .some((permit) => permit.identity === recipient.participationId),
      ).toBe(false);
      await expect
        .poll(
          () =>
            runtime
              .proximityMediaPermits()
              .some((permit) => permit.identity === recipient.participationId),
          { timeout: 5000 },
        )
        .toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(observedPositions[0]!.length).toBeGreaterThan(1);
      expect(observedPositions[0]).toEqual(observedPositions[1]);
      expect(outsiderInvites).toEqual([]);
      const snapshot = await installPolicy();
      const senderPermit = snapshot.permits.find(
        (permit) => permit.identity === sender.participationId,
      )!;
      expect(
        snapshot.permits.find((permit) => permit.identity === recipient.participationId)
          ?.generation,
      ).toBe(senderPermit.generation);
      expect(
        await command(1, 'meeting:invitation:respond', {
          invitationId: second.invitationId,
          decision: 'accept',
        }),
      ).toMatchObject({ ok: false });
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });
});

describe('meeting screen-share socket flow', () => {
  it('allows only current meeting members to start and broadcasts one authoritative presenter state', async () => {
    const owner = await account();
    const member = await account();
    const observer = await account();
    const workspaceId = await workspace(owner);
    await join(owner, workspaceId, member);
    await join(owner, workspaceId, observer);
    const users = [owner, member, observer];
    const tickets = await Promise.all(users.map((user) => issueTicket(user, workspaceId)));
    const sockets = tickets.map(({ ticket }) =>
      officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
    );
    const ready: ReturnType<typeof officeReadySchema.parse>[] = [];
    const shareUpdates: ReturnType<typeof meetingScreenShareUpdateSchema.parse>[][] = [[], [], []];
    sockets.forEach((socket, index) =>
      socket.on('meeting:screen-share:update', (raw: unknown) => {
        const parsed = meetingScreenShareUpdateSchema.safeParse(raw);
        if (parsed.success) shareUpdates[index]!.push(parsed.data);
      }),
    );
    try {
      for (const socket of sockets) {
        const readyEvent = nextSocketEvent<unknown>(socket, 'office:ready');
        await connectSocket(socket);
        ready.push(officeReadySchema.parse(await readyEvent));
      }
      expect(ready.every((session) => session.features.screenSharing)).toBe(true);
      const firstReady = ready[0]!;
      const runtime = app.get(OfficeRuntimeService);
      const room = VIVO_GEOMETRY.zones.find((zone) => zone.kind === 'meeting')!;
      const office = (
        runtime as unknown as {
          offices: Map<
            string,
            { participants: Map<string, { publicState: WorldSnapshot['participants'][number] }> }
          >;
        }
      ).offices.get(firstReady.officeId)!;
      const inside = {
        x: (room.bounds.tx + 0.5) * VIVO_GEOMETRY.tileSize,
        y: (room.bounds.ty + 0.5) * VIVO_GEOMETRY.tileSize,
      };
      for (const session of ready.slice(0, 2))
        office.participants.get(session.participationId)!.publicState.position = inside;

      const command = async (index: number, event: string, payload: object) =>
        officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            sockets[index]!.emit(
              event,
              { eventId: randomUUID(), officeEpoch: firstReady.snapshot.officeEpoch, payload },
              resolve,
            ),
          ),
        );
      const meeting = () =>
        runtime
          .meetingZones(firstReady.officeId)!
          .zones.find((zoneState) => zoneState.zoneId === room.zoneId)!.meeting!;
      await vi.waitFor(
        () => {
          const zone = runtime
            .meetingZones(firstReady.officeId)!
            .zones.find((zoneState) => zoneState.zoneId === room.zoneId)!;
          expect(zone.admittedMembers).toEqual(
            expect.arrayContaining([ready[0]!.participationId, ready[1]!.participationId]),
          );
          expect(zone.meeting).not.toBeNull();
        },
        { timeout: 5000, interval: 25 },
      );
      const outsiderShareId = randomUUID();
      expect(
        await command(2, 'meeting:screen-share:start', {
          conversationId: meeting().conversationId,
          conversationVersion: meeting().version,
          shareId: outsiderShareId,
        }),
      ).toMatchObject({ ok: false, error: { code: 'unauthorized' } });

      const shareIds = [randomUUID(), randomUUID()];
      const starts = await Promise.all(
        [0, 1].map((index) =>
          command(index, 'meeting:screen-share:start', {
            conversationId: meeting().conversationId,
            conversationVersion: meeting().version,
            shareId: shareIds[index]!,
          }),
        ),
      );
      expect(starts.filter((result) => result.ok)).toHaveLength(1);
      expect(
        starts.filter((result) => !result.ok && result.error.code === 'conflict'),
      ).toHaveLength(1);
      const presenterIndex = starts[0]!.ok ? 0 : 1;
      const viewerIndex = presenterIndex === 0 ? 1 : 0;
      const shareId = shareIds[presenterIndex]!;
      await vi.waitFor(() => {
        for (const index of [0, 1])
          expect(
            shareUpdates[index]!.some((update) => update.presentation?.shareId === shareId),
          ).toBe(true);
      });

      const mediaPolicy = app.get(MediaPolicyService);
      const policyChallenge = {
        // The application service survives test cases, so reuse the active guard epoch instead
        // of simulating a restart that is correctly rejected for five seconds.
        epoch: activeMediaPolicyEpoch ?? 'a'.repeat(64),
        nonce: randomBytes(32).toString('hex'),
      };
      activeMediaPolicyEpoch = policyChallenge.epoch;
      const startingPolicy = mediaPolicySnapshotSchema.parse(
        JSON.parse((await mediaPolicy.issueSnapshot(policyChallenge)).body),
      );
      const presenterPermit = startingPolicy.permits.find(
        (permit) => permit.identity === ready[presenterIndex]!.participationId,
      )!;
      const viewerPermit = startingPolicy.permits.find(
        (permit) => permit.identity === ready[viewerIndex]!.participationId,
      )!;
      expect(presenterPermit.sources).toEqual(['microphone', 'camera', 'screen_share']);
      expect(viewerPermit.sources).toEqual(['microphone', 'camera']);
      mediaPolicy.acknowledgeInstallation({
        ...policyChallenge,
        sequence: startingPolicy.sequence,
      });
      expect(
        mediaPolicy.hasInstalledPermit(
          presenterPermit.generation,
          presenterPermit.identity,
          'screen_share',
          presenterPermit.version,
        ),
      ).toBe(true);
      expect(
        mediaPolicy.hasInstalledPermit(
          viewerPermit.generation,
          viewerPermit.identity,
          'screen_share',
          viewerPermit.version,
        ),
      ).toBe(false);
      const presenterTokenResponse = await users[presenterIndex]!.client.send(
        'post',
        `/api/conversations/${meeting().conversationId}/media-token`,
        {
          participationId: ready[presenterIndex]!.participationId,
          conversationVersion: meeting().version,
        },
      );
      status(presenterTokenResponse, 200);
      const presenterToken = mediaTokenResponseSchema.parse(presenterTokenResponse.body);
      const presenterClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
        presenterToken.token,
        0,
      );
      expect(presenterClaims.video?.canPublishSources).toEqual([
        'microphone',
        'camera',
        'screen_share',
      ]);
      const viewerTokenResponse = await users[viewerIndex]!.client.send(
        'post',
        `/api/conversations/${meeting().conversationId}/media-token`,
        {
          participationId: ready[viewerIndex]!.participationId,
          conversationVersion: meeting().version,
        },
      );
      status(viewerTokenResponse, 200);
      const viewerToken = mediaTokenResponseSchema.parse(viewerTokenResponse.body);
      const viewerClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
        viewerToken.token,
        0,
      );
      expect(viewerClaims.video?.canPublishSources).toEqual(['microphone', 'camera']);

      expect(
        await command(presenterIndex, 'meeting:screen-share:confirm', {
          conversationId: meeting().conversationId,
          shareId,
        }),
      ).toMatchObject({ ok: true });
      await vi.waitFor(() => {
        expect(shareUpdates[viewerIndex]!.at(-1)?.presentation).toMatchObject({
          shareId,
          status: 'live',
        });
      });
      expect(
        await command(viewerIndex, 'meeting:screen-share:stop', {
          conversationId: meeting().conversationId,
          shareId,
        }),
      ).toMatchObject({ ok: false, error: { code: 'conflict' } });

      const admittedState = nextSocketEvent<unknown>(sockets[2]!, 'meeting:screen-share:update');
      office.participants.get(ready[2]!.participationId)!.publicState.position = inside;
      await vi.waitFor(
        () => {
          const zone = runtime
            .meetingZones(firstReady.officeId)!
            .zones.find((zoneState) => zoneState.zoneId === room.zoneId)!;
          expect(zone.admittedMembers).toContain(ready[2]!.participationId);
        },
        { timeout: 5000, interval: 25 },
      );
      expect(meetingScreenShareUpdateSchema.parse(await admittedState).presentation).toMatchObject({
        shareId,
        status: 'live',
      });
      const frameReport = {
        conversationId: meeting().conversationId,
        shareId,
        elapsedMs: 183,
      };
      expect(
        await command(viewerIndex, 'meeting:screen-share:first-frame', frameReport),
      ).toMatchObject({ ok: true });
      expect(
        await command(viewerIndex, 'meeting:screen-share:first-frame', frameReport),
      ).toMatchObject({ ok: false, error: { code: 'conflict' } });

      await new Promise((resolve) => setTimeout(resolve, 1100));
      const webhookEndedStates = [0, 1, 2].map((index) =>
        nextSocketEvent<unknown>(sockets[index]!, 'meeting:screen-share:update'),
      );
      const endedEvent = {
        id: randomUUID(),
        event: 'track_unpublished',
        createdAt: String(Math.floor(Date.now() / 1000)),
        room: { name: presenterPermit.generation },
        participant: { identity: ready[presenterIndex]!.participationId },
        track: {
          name: meetingScreenShareTrackName(shareId),
          source: TrackSource.SCREEN_SHARE,
        },
      };
      const endedEventBody = JSON.stringify(endedEvent);
      status(
        await postLiveKitWebhook(endedEventBody, await liveKitWebhookAuthorization(endedEventBody)),
        204,
      );
      for (const event of await Promise.all(webhookEndedStates))
        expect(meetingScreenShareUpdateSchema.parse(event).presentation).toBeNull();
      expect(runtime.activeMeetingScreenShare(presenterPermit.generation)).toBeNull();

      const nextShareId = randomUUID();
      const nextShareStarted = [0, 1, 2].map((index) =>
        nextSocketEvent<unknown>(sockets[index]!, 'meeting:screen-share:update'),
      );
      expect(
        await command(presenterIndex, 'meeting:screen-share:start', {
          conversationId: meeting().conversationId,
          conversationVersion: meeting().version,
          shareId: nextShareId,
        }),
      ).toMatchObject({ ok: true });
      await Promise.all(nextShareStarted);
      expect(
        await command(presenterIndex, 'meeting:screen-share:confirm', {
          conversationId: meeting().conversationId,
          shareId: nextShareId,
        }),
      ).toMatchObject({ ok: true });

      const lateEventBody = JSON.stringify({
        ...endedEvent,
        id: randomUUID(),
        createdAt: String(Math.floor(Date.now() / 1000) + 1),
      });
      status(
        await postLiveKitWebhook(lateEventBody, await liveKitWebhookAuthorization(lateEventBody)),
        204,
      );
      expect(runtime.activeMeetingScreenShare(presenterPermit.generation)?.shareId).toBe(
        nextShareId,
      );

      await new Promise((resolve) => setTimeout(resolve, 120));
      const stalePolicyChallenge = {
        epoch: policyChallenge.epoch,
        nonce: randomBytes(32).toString('hex'),
      };
      const stalePolicy = mediaPolicySnapshotSchema.parse(
        JSON.parse((await mediaPolicy.issueSnapshot(stalePolicyChallenge)).body),
      );
      expect(
        stalePolicy.permits.some(
          (permit) =>
            permit.identity === ready[presenterIndex]!.participationId &&
            permit.sources.includes('screen_share'),
        ),
      ).toBe(true);
      const activeMeeting = meeting();
      const survivorIndices = [0, 1, 2].filter((index) => index !== presenterIndex);
      const clearedStates = survivorIndices.map((index) =>
        nextSocketEvent<unknown>(sockets[index]!, 'meeting:screen-share:update'),
      );
      expect(
        await command(presenterIndex, 'meeting:leave', {
          conversationId: activeMeeting.conversationId,
          conversationVersion: activeMeeting.version,
        }),
      ).toMatchObject({ ok: true });
      const cleared = await Promise.all(clearedStates);
      for (const event of cleared)
        expect(meetingScreenShareUpdateSchema.parse(event).presentation).toBeNull();
      expect(() =>
        mediaPolicy.acknowledgeInstallation({
          ...stalePolicyChallenge,
          sequence: stalePolicy.sequence,
        }),
      ).toThrow();
      await new Promise((resolve) => setTimeout(resolve, 120));
      const revokedPolicyChallenge = {
        epoch: policyChallenge.epoch,
        nonce: randomBytes(32).toString('hex'),
      };
      const revokedPolicy = mediaPolicySnapshotSchema.parse(
        JSON.parse((await mediaPolicy.issueSnapshot(revokedPolicyChallenge)).body),
      );
      mediaPolicy.acknowledgeInstallation({
        ...revokedPolicyChallenge,
        sequence: revokedPolicy.sequence,
      });
      expect(
        mediaPolicy.hasInstalledPermit(
          presenterPermit.generation,
          presenterPermit.identity,
          'screen_share',
          presenterPermit.version,
        ),
      ).toBe(false);
      expect(
        mediaPolicy.hasInstalledPermit(
          viewerPermit.generation,
          viewerPermit.identity,
          'microphone',
          viewerPermit.version,
        ),
      ).toBe(true);
      const postRevocationTokenResponse = await users[viewerIndex]!.client.send(
        'post',
        `/api/conversations/${meeting().conversationId}/media-token`,
        {
          participationId: ready[viewerIndex]!.participationId,
          conversationVersion: meeting().version,
        },
      );
      status(postRevocationTokenResponse, 200);
      const postRevocationClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
        mediaTokenResponseSchema.parse(postRevocationTokenResponse.body).token,
        0,
      );
      expect(postRevocationClaims.video?.canPublishSources).toEqual(['microphone', 'camera']);
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });
});

describe('two-way video-call media integration', () => {
  it.skipIf(!runLiveMediaFixture)(
    'rings either account, publishes both cameras and audio over LiveKit, toggles cameras, and ends from either side',
    async () => {
      const users = [await account(), await account()];
      const workspaceId = await workspace(users[0]!);
      await join(users[0]!, workspaceId, users[1]!);
      const tickets = await Promise.all(users.map((user) => issueTicket(user, workspaceId)));
      const sockets = tickets.map(({ ticket }) =>
        officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      );
      const callQueues = sockets.map((socket) =>
        socketEventQueue(socket, 'office:video-call:update'),
      );
      const conversationQueues = sockets.map((socket) =>
        socketEventQueue(socket, 'conversation:update'),
      );
      const ready: ReturnType<typeof officeReadySchema.parse>[] = [];
      const pages: import('@playwright/test').Page[] = [];
      const browserErrors: string[] = [];
      let livekit: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let fixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let guard: ApplicationGuard | undefined;
      let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
      let retirementDirectory: string | undefined;

      const command = async (index: number, event: string, payload: object) =>
        officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            sockets[index]!.emit(
              event,
              { eventId: randomUUID(), officeEpoch: ready[0]!.snapshot.officeEpoch, payload },
              resolve,
            ),
          ),
        );
      const waitCall = (index: number, callId: string, state: string) =>
        callQueues[index]!((raw) => {
          const parsed = videoCallUpdateSchema.safeParse(raw);
          return parsed.success && parsed.data.callId === callId && parsed.data.state === state;
        }).then((raw) => videoCallUpdateSchema.parse(raw));
      const waitConversation = (index: number, callId: string, state: string) =>
        conversationQueues[index]!((raw) => {
          const parsed = conversationUpdateSchema.safeParse(raw);
          return (
            parsed.success &&
            parsed.data.kind === 'video-call' &&
            parsed.data.conversationId === callId &&
            parsed.data.state === state
          );
        }).then((raw) => conversationUpdateSchema.parse(raw));

      try {
        for (const [index, socket] of sockets.entries()) {
          const readyEvent = nextSocketEvent<unknown>(socket, 'office:ready');
          try {
            await connectSocket(socket);
            ready.push(officeReadySchema.parse(await readyEvent));
          } catch (error) {
            throw new Error(
              `video-call account ${index} failed office admission: ${error instanceof Error ? error.message : 'unknown error'}`,
              { cause: error },
            );
          }
        }

        livekit = await startLiveKitFixture();
        fixture = await startViteMediaFixture();
        if (!liveMediaGuardPort) throw new Error('real media guard port is unavailable');
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-video-call-guard-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        guard = startApplicationGuard({
          apiBaseUrl: `http://127.0.0.1:${apiAddress.port}`,
          epoch: randomBytes(32).toString('hex'),
          host: '127.0.0.1',
          port: liveMediaGuardPort,
          retirementDirectory,
          sfuUpstream: `http://127.0.0.1:${livekit.signalingPort}`,
          origin: fixture.origin,
        });
        const roomService = new RoomServiceClient(
          `http://127.0.0.1:${livekit.signalingPort}`,
          livekitApiKey,
          livekitApiSecret,
        );
        const mediaPolicy = app.get(MediaPolicyService) as unknown as {
          installed?: {
            permits: Array<{
              generation: string;
              identity: string;
              version: number;
              sources: string[];
            }>;
          };
        };

        browser = await chromium.launch({
          headless: true,
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
          ],
        });
        const fixtureUrl = new URL('/test/video-call-media-fixture.html', fixture.url).toString();
        for (const [index] of users.entries()) {
          const page = await browser.newPage();
          pages.push(page);
          page.on('pageerror', (error) => browserErrors.push(`page ${index}: ${error.message}`));
          await page.goto(fixtureUrl);
        }

        const runCall = async (callerIndex: number, targetIndex: number) => {
          const callId = randomUUID();
          const ringingEvents = [waitCall(0, callId, 'ringing'), waitCall(1, callId, 'ringing')];
          expect(
            await command(callerIndex, 'office:video-call:start', {
              callId,
              targetParticipationId: ready[targetIndex]!.participationId,
            }),
          ).toMatchObject({ ok: true });
          const ringing = await Promise.all(ringingEvents);
          expect(ringing.map(({ targetParticipationId }) => targetParticipationId)).toEqual([
            ready[targetIndex]!.participationId,
            ready[targetIndex]!.participationId,
          ]);

          const joiningEvents = [
            waitConversation(0, callId, 'joining'),
            waitConversation(1, callId, 'joining'),
          ];
          const activeEvents = [
            waitConversation(0, callId, 'active'),
            waitConversation(1, callId, 'active'),
          ];
          expect(
            await command(targetIndex, 'office:video-call:respond', {
              callId,
              decision: 'accept',
            }),
          ).toMatchObject({ ok: true });
          const joining = await Promise.all(joiningEvents);
          expect(joining[0]!.generation).toBe(joining[1]!.generation);
          expect(joining[0]!.participants).toHaveLength(2);

          await vi.waitFor(
            () => {
              const installed = mediaPolicy.installed?.permits.filter(
                (permit) => permit.generation === joining[0]!.generation,
              );
              expect(installed).toHaveLength(2);
              for (const index of [0, 1]) {
                const permit = installed?.find(
                  (candidate) => candidate.identity === ready[index]!.participationId,
                );
                expect(permit?.sources).toEqual(['microphone', 'camera']);
              }
            },
            { timeout: 20000, interval: 50 },
          );
          const active = (await Promise.all(activeEvents))[0]!;
          expect(active.mediaReady).toBe(true);

          const grants = await Promise.all(
            [0, 1].map(async (index) => {
              const response = await users[index]!.client.send(
                'post',
                `/api/conversations/${callId}/media-token`,
                {
                  participationId: ready[index]!.participationId,
                  conversationVersion: active.version,
                },
              );
              status(response, 200);
              const grant = mediaTokenResponseSchema.parse(response.body);
              const claims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
                grant.token,
                0,
              );
              expect(claims.video?.room).toBe(active.generation);
              expect(claims.video?.canPublishSources).toEqual(['microphone', 'camera']);
              return grant;
            }),
          );

          const priorMediaSamples = await Promise.all(
            pages.map((page) =>
              page.evaluate(() => ({
                frames: window.__videoCallFixture.remoteCameraFrames,
                audioSamples: window.__videoCallFixture.remoteAudioSamples,
              })),
            ),
          );

          await Promise.all(
            pages.map(async (page, index) => {
              await page.evaluate(
                (grant) => window.postMessage({ kind: 'start', grant }, location.origin),
                { serverUrl: grants[index]!.serverUrl, token: grants[index]!.token },
              );
              await page.waitForFunction(
                () => ['connected', 'error'].includes(window.__videoCallFixture.status),
                null,
                { timeout: 25000 },
              );
              expect(
                await page.evaluate(() => window.__videoCallFixture),
                `video-call client ${index} failed to connect`,
              ).toMatchObject({
                status: 'connected',
                localCameraPublished: true,
                localMicrophonePublished: true,
              });
            }),
          );

          await Promise.all(
            pages.map((page, index) =>
              page.waitForFunction(
                ({ remoteIdentity, previousFrames, previousAudioSamples }) =>
                  window.__videoCallFixture.remoteCameraOwners.includes(remoteIdentity) &&
                  window.__videoCallFixture.remoteCameraFrames > previousFrames &&
                  window.__videoCallFixture.remoteAudioOwners.includes(remoteIdentity) &&
                  window.__videoCallFixture.remoteAudioSamples > previousAudioSamples,
                {
                  remoteIdentity: ready[1 - index]!.participationId,
                  previousFrames: priorMediaSamples[index]!.frames,
                  previousAudioSamples: priorMediaSamples[index]!.audioSamples,
                },
                { timeout: 20000 },
              ),
            ),
          );

          for (const senderIndex of [0, 1]) {
            const receiver = pages[1 - senderIndex]!;
            const sender = pages[senderIndex]!;
            const remoteIdentity = ready[senderIndex]!.participationId;
            const priorFrames = await receiver.evaluate(
              () => window.__videoCallFixture.remoteCameraFrames,
            );
            await sender.evaluate(() =>
              window.postMessage({ kind: 'camera', enabled: false }, location.origin),
            );
            await receiver.waitForFunction(
              (identity) => window.__videoCallFixture.remoteCameraMuted.includes(identity),
              remoteIdentity,
              { timeout: 10000 },
            );
            await sender.evaluate(() =>
              window.postMessage({ kind: 'camera', enabled: true }, location.origin),
            );
            await receiver.waitForFunction(
              ({ identity, frames }) =>
                window.__videoCallFixture.remoteCameraOwners.includes(identity) &&
                !window.__videoCallFixture.remoteCameraMuted.includes(identity) &&
                window.__videoCallFixture.remoteCameraFrames > frames,
              { identity: remoteIdentity, frames: priorFrames },
              { timeout: 15000 },
            );
          }

          const endedEvents = [
            waitConversation(0, callId, 'ended'),
            waitConversation(1, callId, 'ended'),
          ];
          expect(await command(callerIndex, 'office:video-call:end', { callId })).toMatchObject({
            ok: true,
          });
          await Promise.all(endedEvents);
          await vi.waitFor(
            () =>
              expect(
                mediaPolicy.installed?.permits.some(
                  (permit) => permit.generation === active.generation,
                ),
              ).toBe(false),
            { timeout: 20000, interval: 50 },
          );
          await vi.waitFor(
            async () => {
              let participants: Awaited<ReturnType<typeof roomService.listParticipants>> = [];
              try {
                participants = await roomService.listParticipants(active.generation);
              } catch {
                // LiveKit returns not-found after the guard retires an empty call room.
              }
              expect(participants).toHaveLength(0);
            },
            { timeout: 20000, interval: 100 },
          );
          await Promise.all(
            pages.map((page) =>
              page.evaluate(() => window.postMessage({ kind: 'hangup' }, location.origin)),
            ),
          );
          await Promise.all(
            pages.map((page) =>
              page.waitForFunction(() => window.__videoCallFixture.status === 'off', null, {
                timeout: 10000,
              }),
            ),
          );
          return callId;
        };

        await runCall(0, 1);
        await runCall(1, 0);
        expect(browserErrors).toEqual([]);
      } finally {
        for (const page of pages) await page.close().catch(() => undefined);
        if (browser) await browser.close();
        if (guard) await stopApplicationGuard(guard);
        if (fixture) await fixture.stop();
        if (livekit) await livekit.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        for (const socket of sockets) socket.disconnect();
      }
    },
    240000,
  );
});

describe('fixed meeting media room continuity', () => {
  it.skipIf(!runLiveMediaFixture)(
    'keeps stable LiveKit room audio through roster changes and revokes uncooperative members',
    async () => {
      const users: Awaited<ReturnType<typeof account>>[] = [];
      for (let index = 0; index < 3; index += 1) users.push(await account());
      const workspaceId = await workspace(users[0]!);
      for (const member of users.slice(1)) await join(users[0]!, workspaceId, member);
      const tickets = await Promise.all(users.map((user) => issueTicket(user, workspaceId)));
      const sockets = tickets.map(({ ticket }) =>
        officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      );
      const updateQueues = sockets.map((socket) => socketEventQueue(socket, 'conversation:update'));
      const mediaClients: ApplicationMediaClient[] = [];
      let livekit: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let fixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let guard: ApplicationGuard | undefined;
      let retirementDirectory: string | undefined;

      const waitForUpdate = (
        index: number,
        predicate: (update: ReturnType<typeof conversationUpdateSchema.parse>) => boolean,
      ) =>
        updateQueues[index]!((raw) => {
          const parsed = conversationUpdateSchema.safeParse(raw);
          return parsed.success && predicate(parsed.data);
        }).then((raw) => conversationUpdateSchema.parse(raw));

      const command = async (index: number, event: string, payload: object) =>
        officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            sockets[index]!.emit(
              event,
              { eventId: randomUUID(), officeEpoch: ready[0]!.snapshot.officeEpoch, payload },
              resolve,
            ),
          ),
        );

      const waitForInstalledPermits = async (generation: string, count: number, label: string) => {
        const policy = app.get(MediaPolicyService) as unknown as {
          installed?: { permits: Array<{ generation: string }> };
        };
        try {
          await vi.waitFor(
            () => {
              const installedCount =
                policy.installed?.permits.filter((permit) => permit.generation === generation)
                  .length ?? 0;
              expect(installedCount, label).toBe(count);
            },
            { timeout: 15000, interval: 50 },
          );
        } catch (error) {
          const runtimePermits = (
            app.get(OfficeRuntimeService) as OfficeRuntimeService
          ).conversationMediaPermits();
          const installedPermits = policy.installed?.permits ?? [];
          const guardTrace = guard?.messages
            .slice(-10)
            .map(({ kind, sequence, generation: room }) => ({
              kind,
              sequence,
              generation: room,
            }));
          throw new Error(
            `${String(error)}; requested generation=${generation}; ` +
              `installed matches=${installedPermits.filter((permit) => permit.generation === generation).length}; ` +
              `runtime permits=${JSON.stringify(runtimePermits)}; ` +
              `installed generations=${JSON.stringify([...new Set(installedPermits.map((permit) => permit.generation))])}; ` +
              `guard exit=${String(guard?.child.exitCode)} trace=${JSON.stringify(guardTrace)} ` +
              `stderr=${guard?.getStderr() ?? ''}`,
            { cause: error },
          );
        }
      };

      const ready: ReturnType<typeof officeReadySchema.parse>[] = [];
      try {
        for (const socket of sockets) {
          const notice = nextSocketEvent<unknown>(socket, 'office:ready');
          await connectSocket(socket);
          ready.push(officeReadySchema.parse(await notice));
        }

        const runtime = app.get(OfficeRuntimeService);
        const officeId = ready[0]!.officeId;
        const room = VIVO_GEOMETRY.zones.find((zone) => zone.kind === 'meeting')!;
        const map = trustedOfficeMap(vivoManifest.mapVersion)!;
        const roomTiles = Array.from(
          { length: room.bounds.width * room.bounds.height },
          (_, index) => ({
            tx: room.bounds.tx + (index % room.bounds.width),
            ty: room.bounds.ty + Math.floor(index / room.bounds.width),
          }),
        ).filter(
          (tile) =>
            map.validated.isReachable(tile) &&
            !map.seats.some((seat) => seat.tile.tx === tile.tx && seat.tile.ty === tile.ty),
        );
        if (roomTiles.length < 3)
          throw new Error('Expected three reachable tiles in a meeting room');
        const outsideTiles = Array.from(
          { length: map.geometry.widthTiles * map.geometry.heightTiles },
          (_, index) => ({
            tx: index % map.geometry.widthTiles,
            ty: Math.floor(index / map.geometry.widthTiles),
          }),
        )
          .filter(
            (tile) =>
              map.validated.isReachable(tile) &&
              !map.seats.some((seat) => seat.tile.tx === tile.tx && seat.tile.ty === tile.ty) &&
              !(
                tile.tx >= room.bounds.tx &&
                tile.tx < room.bounds.tx + room.bounds.width &&
                tile.ty >= room.bounds.ty &&
                tile.ty < room.bounds.ty + room.bounds.height
              ),
          )
          .sort(
            (left, right) =>
              Math.abs(left.tx - VIVO_GEOMETRY.spawn.x / 32) +
              Math.abs(left.ty - VIVO_GEOMETRY.spawn.y / 32) -
              (Math.abs(right.tx - VIVO_GEOMETRY.spawn.x / 32) +
                Math.abs(right.ty - VIVO_GEOMETRY.spawn.y / 32)),
          );
        if (outsideTiles.length === 0)
          throw new Error('Expected a reachable tile outside the room');
        const office = (
          runtime as unknown as {
            offices: Map<
              string,
              {
                participants: Map<string, { publicState: { position: { x: number; y: number } } }>;
              }
            >;
          }
        ).offices.get(officeId)!;
        const placeParticipant = (index: number, tile: { tx: number; ty: number }) => {
          const member = ready[index]!;
          office.participants.get(member.participationId)!.publicState.position = {
            x: tile.tx * 32 + 16,
            y: tile.ty * 32 + 16,
          };
        };
        placeParticipant(2, outsideTiles[0]!);
        placeParticipant(0, roomTiles[0]!);
        await vi.waitFor(() => {
          expect(
            runtime.meetingZones(officeId)?.zones.find(({ zoneId }) => zoneId === room.zoneId)
              ?.meeting?.hostParticipationId,
          ).toBe(ready[0]!.participationId);
        });
        placeParticipant(1, roomTiles[1]!);

        const initialJoiningEvents = [0, 1].map((index) =>
          waitForUpdate(
            index,
            (update) =>
              update.kind === 'meeting' &&
              update.zoneId === room.zoneId &&
              update.state === 'joining' &&
              update.participants.length === 2,
          ),
        );
        // The real office simulation admits both participants from their authoritative room
        // positions. This media test deliberately sends no legacy meeting:join command.
        const initialJoining = await Promise.all(initialJoiningEvents);
        expect(initialJoining[0]).toEqual(initialJoining[1]);
        expect(initialJoining[0]).toMatchObject({ kind: 'meeting', zoneId: room.zoneId });

        livekit = await startLiveKitFixture();
        fixture = await startViteMediaFixture();
        if (!liveMediaGuardPort) throw new Error('real media guard port is unavailable');
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-cp08-meeting-guard-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        guard = startApplicationGuard({
          apiBaseUrl: 'http://127.0.0.1:' + apiAddress.port,
          epoch: randomBytes(32).toString('hex'),
          host: '127.0.0.1',
          port: liveMediaGuardPort,
          retirementDirectory,
          sfuUpstream: 'http://127.0.0.1:' + livekit.signalingPort,
          origin: fixture.origin,
        });
        await waitForInstalledPermits(
          initialJoining[0]!.generation,
          2,
          'two meeting participant permits are installed',
        );

        const initialActiveEvents = [0, 1].map((index) =>
          waitForUpdate(
            index,
            (update) =>
              update.state === 'active' &&
              update.conversationId === initialJoining[0]!.conversationId &&
              update.participants.length === 2,
          ),
        );
        const initialActive = (await Promise.all(initialActiveEvents))[0]!;
        expect(initialActive.generation).toBe(initialJoining[0]!.generation);

        const issueGrant = async (index: number, conversation: typeof initialActive) => {
          const response = await users[index]!.client.send(
            'post',
            '/api/conversations/' + conversation.conversationId + '/media-token',
            {
              participationId: ready[index]!.participationId,
              conversationVersion: conversation.version,
            },
          );
          status(response, 200);
          const grant = mediaTokenResponseSchema.parse(response.body);
          const claims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
            grant.token,
            0,
          );
          expect(claims.sub).toBe(ready[index]!.participationId);
          expect(JSON.parse(String(claims.metadata))).toMatchObject({
            gatherMediaVersion: expect.any(Number),
          });
          expect(claims.video).toMatchObject({
            room: conversation.generation,
            roomJoin: true,
            canPublish: true,
            canPublishSources: ['microphone', 'camera'],
            canSubscribe: true,
          });
          return { ...grant, identity: ready[index]!.participationId };
        };
        const mediaVersionFor = async (grant: Awaited<ReturnType<typeof issueGrant>>) => {
          const claims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
            grant.token,
            0,
          );
          return (JSON.parse(String(claims.metadata)) as { gatherMediaVersion: number })
            .gatherMediaVersion;
        };

        const startClient = async (index: number, conversation: typeof initialActive) => {
          const client = startApplicationMediaClient({
            fixtureUrl: fixture!.url,
            grants: [await issueGrant(index, conversation)],
          });
          mediaClients.push(client);
          await waitForApplicationMediaMessage(
            client,
            (message) => message.kind === 'connected',
            'the meeting member to connect to LiveKit',
          );
          return client;
        };

        const expectAudioAdvancing = async (client: ApplicationMediaClient) => {
          const priorCount = client.messages.filter(
            (message) => message.kind === 'audio-advancing',
          ).length;
          client.send({ kind: 'expect-audio-advancing' });
          await vi.waitFor(
            () => {
              const reports = client.messages.filter(
                (message) => message.kind === 'audio-advancing',
              );
              if (reports.length <= priorCount)
                throw new Error('waiting for decoded meeting audio');
              const deltas = reports[priorCount]!['decodedAudioSampleDeltas'] as number[];
              expect(deltas.length).toBe(1);
              expect(deltas[0]).toBeGreaterThan(0);
            },
            { timeout: 10000, interval: 50 },
          );
        };

        const firstClient = await startClient(0, initialActive);
        const secondClient = await startClient(1, initialActive);
        await Promise.all([expectAudioAdvancing(firstClient), expectAudioAdvancing(secondClient)]);

        const lock = (index: number, locked: boolean, expectedLockVersion: number) =>
          command(index, 'meeting:lock:set', {
            conversationId: initialActive.conversationId,
            locked,
            expectedLockVersion,
          });
        expect(await lock(1, true, 0)).toMatchObject({
          ok: false,
          error: { code: 'unauthorized' },
        });
        const lockedMeetingProjection = {
          zones: expect.arrayContaining([
            expect.objectContaining({
              zoneId: room.zoneId,
              meeting: expect.objectContaining({
                locked: true,
                lockVersion: 1,
                hostParticipationId: ready[0]!.participationId,
              }),
            }),
          ]),
        };
        const lockEvents = sockets
          .slice(0, 2)
          .map((socket) => nextSocketEvent(socket, 'meeting:zones'));
        expect(await lock(0, true, 0)).toMatchObject({ ok: true });
        for (const event of lockEvents) {
          expect(await event).toMatchObject(lockedMeetingProjection);
        }
        expect(await lock(0, false, 0)).toMatchObject({
          ok: false,
          error: { code: 'stale_version' },
        });
        expect(await command(2, 'meeting:join', { zoneId: room.zoneId })).toMatchObject({
          ok: false,
          error: { code: 'meeting_locked' },
        });
        const outsiderGrant = await users[2]!.client.send(
          'post',
          '/api/conversations/' + initialActive.conversationId + '/media-token',
          {
            participationId: ready[2]!.participationId,
            conversationVersion: initialActive.version,
          },
        );
        expect(outsiderGrant.status).toBeGreaterThanOrEqual(400);
        const resynced = nextSocketEvent(sockets[2]!, 'meeting:zones');
        expect(
          await command(2, 'world:resync', {
            stateVersion: ready[2]!.snapshot.stateVersion,
          }),
        ).toMatchObject({ ok: true });
        expect(await resynced).toMatchObject(lockedMeetingProjection);

        const reconnectingMember = await account();
        await join(users[0]!, workspaceId, reconnectingMember);
        const connectObserver = async () => {
          const { ticket } = await issueTicket(reconnectingMember, workspaceId);
          const observer = officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION });
          try {
            const projection = nextSocketEvent(observer, 'meeting:zones');
            await connectSocket(observer);
            expect(await projection).toMatchObject(lockedMeetingProjection);
          } finally {
            observer.disconnect();
          }
        };
        await connectObserver();
        await vi.waitFor(() => {
          expect(office.participants.size).toBe(3);
        });
        await connectObserver();
        await waitForInstalledPermits(
          initialActive.generation,
          2,
          'lock leaves the admitted roster installed',
        );
        await Promise.all([expectAudioAdvancing(firstClient), expectAudioAdvancing(secondClient)]);
        placeParticipant(2, roomTiles[2]!);
        expect(await command(2, 'meeting:join', { zoneId: room.zoneId })).toMatchObject({
          ok: false,
          error: { code: 'meeting_locked' },
        });

        const thirdJoiningEvent = waitForUpdate(
          2,
          (update) =>
            update.kind === 'meeting' &&
            update.zoneId === room.zoneId &&
            update.conversationId === initialActive.conversationId &&
            update.state === 'joining' &&
            update.participants.length === 3,
        );
        expect(await lock(0, false, 1)).toMatchObject({ ok: true });
        await Promise.all([expectAudioAdvancing(firstClient), expectAudioAdvancing(secondClient)]);
        const thirdJoining = await thirdJoiningEvent;
        expect(thirdJoining).toMatchObject({
          conversationId: initialActive.conversationId,
          generation: initialActive.generation,
          mediaReady: false,
        });
        await waitForInstalledPermits(
          initialActive.generation,
          3,
          'all three meeting participant permits are installed',
        );
        const thirdActiveEvents = [0, 1, 2].map((index) =>
          waitForUpdate(
            index,
            (update) =>
              update.state === 'active' &&
              update.conversationId === initialActive.conversationId &&
              update.version > thirdJoining.version,
          ),
        );
        const thirdActive = (await Promise.all(thirdActiveEvents))[0]!;
        expect(thirdActive.generation).toBe(initialActive.generation);
        const thirdClient = await startClient(2, thirdActive);
        const staleThirdGrant = await issueGrant(2, thirdActive);
        const staleThirdVersion = await mediaVersionFor(staleThirdGrant);
        await Promise.all([
          expectAudioAdvancing(firstClient),
          expectAudioAdvancing(secondClient),
          expectAudioAdvancing(thirdClient),
        ]);

        const roomService = new RoomServiceClient(
          'http://127.0.0.1:' + livekit.signalingPort,
          livekitApiKey,
          livekitApiSecret,
        );
        await vi.waitFor(
          async () => {
            const participants = await roomService.listParticipants(initialActive.generation);
            expect(participants.map(({ identity }) => identity).sort()).toEqual(
              ready.map(({ participationId }) => participationId).sort(),
            );
          },
          { timeout: 5000, interval: 50 },
        );

        const remainingActiveEvent = waitForUpdate(
          0,
          (update) =>
            update.state === 'active' &&
            update.conversationId === thirdActive.conversationId &&
            update.participants.length === 2 &&
            update.version > thirdActive.version,
        );
        const thirdEndedEvent = waitForUpdate(
          2,
          (update) =>
            update.state === 'ended' && update.conversationId === thirdActive.conversationId,
        );
        const revocationStartedAt = Date.now();
        thirdClient.send({ kind: 'expect-server-cutoff', startedAt: revocationStartedAt });
        expect(
          await command(2, 'meeting:leave', {
            conversationId: thirdActive.conversationId,
            conversationVersion: thirdActive.version,
          }),
        ).toMatchObject({ ok: true });
        await waitForInstalledPermits(
          initialActive.generation,
          2,
          'the departed participant permit is revoked',
        );
        const remainingActive = await remainingActiveEvent;
        const thirdEnded = await thirdEndedEvent;
        expect(remainingActive.generation).toBe(initialActive.generation);
        expect(thirdEnded.generation).toBe(initialActive.generation);
        const cutoff = await waitForApplicationMediaMessage(
          thirdClient,
          (message) => message.kind === 'server-cutoff',
          'the uncooperative departed meeting participant to lose LiveKit media',
        );
        expect(cutoff.stable).toBe(true);
        expect(cutoff.cutoffMs).toEqual(expect.any(Number));
        const stableRosterTrace = guard!.messages
          .filter(({ kind }) => kind?.startsWith('stable_roster_'))
          .map(({ kind, participants, durationMs }) => ({ kind, participants, durationMs }));
        expect(
          cutoff.cutoffMs as number,
          `stable roster trace: ${JSON.stringify(stableRosterTrace)}`,
        ).toBeLessThanOrEqual(2000);
        const staleReplayUrl = new URL(`http://127.0.0.1:${liveMediaGuardPort}/rtc/v1/validate`);
        staleReplayUrl.searchParams.set('access_token', staleThirdGrant.token);
        staleReplayUrl.searchParams.set(
          'join_request',
          Buffer.from(JSON.stringify({ protocol: 12 })).toString('base64url'),
        );
        expect((await fetch(staleReplayUrl, { headers: { Origin: fixture!.origin } })).status).toBe(
          403,
        );
        status(
          await users[2]!.client.send(
            'post',
            `/api/conversations/${thirdActive.conversationId}/media-token`,
            {
              participationId: ready[2]!.participationId,
              conversationVersion: thirdActive.version,
            },
          ),
          409,
        );
        await vi.waitFor(
          async () => {
            const participants = await roomService.listParticipants(initialActive.generation);
            expect(participants.map(({ identity }) => identity).sort()).toEqual(
              ready
                .slice(0, 2)
                .map(({ participationId }) => participationId)
                .sort(),
            );
          },
          { timeout: 5000, interval: 50 },
        );
        await Promise.all([expectAudioAdvancing(firstClient), expectAudioAdvancing(secondClient)]);
        console.info(
          'stable meeting media revocation verification: ' +
            JSON.stringify({
              revokedParticipant: ready[2]!.participationId,
              survivorsStayedConnected: true,
              survivorAudioContinued: true,
              staleTokenRejected: true,
              credentialRefreshRejected: true,
              cutoffMs: cutoff.cutoffMs,
              cutoffDeadlineMs: 2000,
              roomGenerationPreserved: initialActive.generation,
            }),
        );

        const thirdRejoiningEvent = waitForUpdate(
          2,
          (update) =>
            update.kind === 'meeting' &&
            update.zoneId === room.zoneId &&
            update.state === 'joining' &&
            update.conversationId === initialActive.conversationId &&
            update.participants.length === 3 &&
            update.version > remainingActive.version,
        );
        placeParticipant(2, outsideTiles[0]!);
        await vi.waitFor(() => {
          const suppressed = (
            office as unknown as {
              suppressedMeetingAdmissions: Map<string, Set<string>>;
            }
          ).suppressedMeetingAdmissions;
          expect(suppressed.get(room.zoneId)?.has(ready[2]!.participationId) ?? false).toBe(false);
        });
        placeParticipant(2, roomTiles[2]!);
        const thirdRejoining = await thirdRejoiningEvent;
        expect(thirdRejoining.generation).toBe(initialActive.generation);
        await waitForInstalledPermits(
          initialActive.generation,
          3,
          'the re-entering participant permit is installed',
        );
        const reentryActiveEvents = [0, 1, 2].map((index) =>
          waitForUpdate(
            index,
            (update) =>
              update.state === 'active' &&
              update.conversationId === initialActive.conversationId &&
              update.version > thirdRejoining.version,
          ),
        );
        const reentryActive = (await Promise.all(reentryActiveEvents))[0]!;
        expect(reentryActive.generation).toBe(initialActive.generation);
        const rejoinedClient = await startClient(2, reentryActive);
        const rejoinedGrant = await issueGrant(2, reentryActive);
        const rejoinedVersion = await mediaVersionFor(rejoinedGrant);
        expect(rejoinedVersion).not.toBe(staleThirdVersion);
        expect((await fetch(staleReplayUrl, { headers: { Origin: fixture!.origin } })).status).toBe(
          403,
        );
        console.info(
          'stable meeting stale credential verification: ' +
            JSON.stringify({
              oldAttendanceVersion: staleThirdVersion,
              reentryAttendanceVersion: rejoinedVersion,
              oldTokenRejectedAfterReentry: true,
            }),
        );
        await Promise.all([
          expectAudioAdvancing(firstClient),
          expectAudioAdvancing(secondClient),
          expectAudioAdvancing(rejoinedClient),
        ]);

        const accessEnded = nextSocketEvent<Record<string, unknown>>(
          sockets[2]!,
          'office:access-ended',
        );
        const membershipRevocationStartedAt = Date.now();
        rejoinedClient.send({
          kind: 'expect-server-cutoff',
          startedAt: membershipRevocationStartedAt,
        });
        status(
          await users[0]!.client.send(
            'delete',
            `/api/workspaces/${workspaceId}/members/${users[2]!.id}`,
          ),
          200,
        );
        await expect(accessEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
        await waitForInstalledPermits(
          initialActive.generation,
          2,
          'workspace membership revocation removes the meeting permit',
        );
        const membershipCutoff = await waitForApplicationMediaMessage(
          rejoinedClient,
          (message) => message.kind === 'server-cutoff',
          'the uncooperative member to lose media after workspace authorization ends',
        );
        expect(membershipCutoff.stable).toBe(true);
        expect(membershipCutoff.cutoffMs as number).toBeLessThanOrEqual(2000);
        expect((await fetch(staleReplayUrl, { headers: { Origin: fixture!.origin } })).status).toBe(
          403,
        );
        status(
          await users[2]!.client.send(
            'post',
            `/api/conversations/${reentryActive.conversationId}/media-token`,
            {
              participationId: ready[2]!.participationId,
              conversationVersion: reentryActive.version,
            },
          ),
          409,
        );
        await Promise.all([expectAudioAdvancing(firstClient), expectAudioAdvancing(secondClient)]);
        console.info(
          'stable meeting membership revocation verification: ' +
            JSON.stringify({
              authorizationEnded: true,
              staleTokenRejected: true,
              credentialRefreshRejected: true,
              cutoffMs: membershipCutoff.cutoffMs,
              cutoffDeadlineMs: 2000,
              survivorsStayedConnected: true,
              survivorAudioContinued: true,
              roomGenerationPreserved: initialActive.generation,
            }),
        );

        console.info(
          'stable meeting media verification: ' +
            JSON.stringify({
              members: 3,
              oneRoomGeneration: initialActive.generation,
              liveAudioAfterJoin: true,
              liveAudioAfterDeparture: true,
              liveAudioAfterReentry: true,
              thirdMemberReentered: true,
            }),
        );
      } finally {
        await Promise.all(mediaClients.map(stopApplicationMediaClient));
        if (guard) await stopApplicationGuard(guard);
        if (fixture) await fixture.stop();
        if (livekit) await livekit.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        for (const socket of sockets) socket.disconnect();
      }
    },
    180000,
  );

  it.skipIf(!runLiveMediaFixture)(
    'captures from the Share Screen action and publishes through the existing meeting connection',
    async () => {
      const users: Awaited<ReturnType<typeof account>>[] = [await account(), await account()];
      const workspaceId = await workspace(users[0]!);
      await join(users[0]!, workspaceId, users[1]!);
      const tickets = await Promise.all(users.map((user) => issueTicket(user, workspaceId)));
      const sockets = tickets.map(({ ticket }) =>
        officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      );
      const updateQueues = sockets.map((socket) => socketEventQueue(socket, 'conversation:update'));
      const ready: ReturnType<typeof officeReadySchema.parse>[] = [];
      let livekit: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let fixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let guard: ApplicationGuard | undefined;
      let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
      let retirementDirectory: string | undefined;
      const pages: import('@playwright/test').Page[] = [];
      const browserErrors: string[] = [];

      const waitForUpdate = (
        index: number,
        predicate: (update: ReturnType<typeof conversationUpdateSchema.parse>) => boolean,
      ) =>
        updateQueues[index]!((raw) => {
          const parsed = conversationUpdateSchema.safeParse(raw);
          return parsed.success && predicate(parsed.data);
        }).then((raw) => conversationUpdateSchema.parse(raw));

      const command = async (index: number, event: string, payload: object) =>
        officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            sockets[index]!.emit(
              event,
              { eventId: randomUUID(), officeEpoch: ready[0]!.snapshot.officeEpoch, payload },
              resolve,
            ),
          ),
        );

      try {
        for (const socket of sockets) {
          const notice = nextSocketEvent<unknown>(socket, 'office:ready');
          await connectSocket(socket);
          ready.push(officeReadySchema.parse(await notice));
        }

        const runtime = app.get(OfficeRuntimeService);
        const room = VIVO_GEOMETRY.zones.find((zone) => zone.kind === 'meeting')!;
        const map = trustedOfficeMap(vivoManifest.mapVersion)!;
        const roomTiles = Array.from(
          { length: room.bounds.width * room.bounds.height },
          (_, index) => ({
            tx: room.bounds.tx + (index % room.bounds.width),
            ty: room.bounds.ty + Math.floor(index / room.bounds.width),
          }),
        ).filter(
          (tile) =>
            map.validated.isReachable(tile) &&
            !map.seats.some((seat) => seat.tile.tx === tile.tx && seat.tile.ty === tile.ty),
        );
        if (roomTiles.length < 2) throw new Error('Expected two free reachable meeting tiles');
        const office = (
          runtime as unknown as {
            offices: Map<
              string,
              { participants: Map<string, { publicState: { position: { x: number; y: number } } }> }
            >;
          }
        ).offices.get(ready[0]!.officeId)!;
        ready.forEach((member, index) => {
          const tile = roomTiles[index]!;
          office.participants.get(member.participationId)!.publicState.position = {
            x: tile.tx * 32 + 16,
            y: tile.ty * 32 + 16,
          };
        });
        const joiningEvents = [0, 1].map((index) =>
          waitForUpdate(
            index,
            (update) =>
              update.kind === 'meeting' &&
              update.state === 'joining' &&
              update.participants.length === 2,
          ),
        );
        await vi.waitFor(
          () => {
            const zone = runtime
              .meetingZones(ready[0]!.officeId)!
              .zones.find((state) => state.zoneId === room.zoneId)!;
            expect(zone.admittedMembers).toEqual(
              expect.arrayContaining([ready[0]!.participationId, ready[1]!.participationId]),
            );
          },
          { timeout: 5000, interval: 25 },
        );
        const joining = await Promise.all(joiningEvents);
        expect(joining[0]!.generation).toBe(joining[1]!.generation);
        const generation = joining[0]!.generation;

        livekit = await startLiveKitFixture();
        fixture = await startViteMediaFixture();
        if (!liveMediaGuardPort) throw new Error('real media guard port is unavailable');
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-cp09-screen-publish-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        guard = startApplicationGuard({
          apiBaseUrl: 'http://127.0.0.1:' + apiAddress.port,
          epoch: randomBytes(32).toString('hex'),
          host: '127.0.0.1',
          port: liveMediaGuardPort,
          retirementDirectory,
          sfuUpstream: 'http://127.0.0.1:' + livekit.signalingPort,
          origin: fixture.origin,
        });

        const mediaPolicy = app.get(MediaPolicyService) as unknown as {
          installed?: {
            permits: Array<{
              generation: string;
              identity: string;
              version: number;
              sources: string[];
            }>;
          };
        };
        await vi.waitFor(
          () => {
            const permits = mediaPolicy.installed?.permits.filter(
              (permit) => permit.generation === generation,
            );
            expect(permits).toHaveLength(2);
            for (const member of ready)
              expect(
                permits?.find((permit) => permit.identity === member.participationId)?.sources,
              ).toEqual(['microphone', 'camera']);
          },
          { timeout: 15000, interval: 50 },
        );

        const activeEvents = [0, 1].map((index) =>
          waitForUpdate(
            index,
            (update) =>
              update.state === 'active' && update.conversationId === joining[0]!.conversationId,
          ),
        );
        const active = (await Promise.all(activeEvents))[0]!;

        const mediaGrants = await Promise.all(
          users.map(async (user, index) => {
            const response = await user.client.send(
              'post',
              `/api/conversations/${active.conversationId}/media-token`,
              {
                participationId: ready[index]!.participationId,
                conversationVersion: active.version,
              },
            );
            status(response, 200);
            return mediaTokenResponseSchema.parse(response.body);
          }),
        );
        const roomService = new RoomServiceClient(
          'http://127.0.0.1:' + livekit.signalingPort,
          livekitApiKey,
          livekitApiSecret,
        );
        browser = await chromium.launch({
          headless: true,
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
          ],
        });

        const presenterPage = await browser.newPage();
        const viewerPage = await browser.newPage();
        pages.push(presenterPage, viewerPage);
        pages.forEach((page, index) => {
          page.on('pageerror', (error) => browserErrors.push(`page ${index}: ${error.message}`));
          page.on('requestfailed', (request) =>
            browserErrors.push(
              `page ${index} request ${request.url()}: ${request.failure()?.errorText}`,
            ),
          );
          page.on('console', (message) => {
            if (message.type() === 'error') browserErrors.push(`page ${index}: ${message.text()}`);
          });
        });
        const commandMeetingShare = async (
          event: 'start' | 'confirm' | 'stop',
          shareId: string,
        ) => {
          const eventName = `meeting:screen-share:${event}`;
          const payload =
            event === 'start'
              ? {
                  conversationId: active.conversationId,
                  conversationVersion: active.version,
                  shareId,
                }
              : { conversationId: active.conversationId, shareId };
          const ack = await command(0, eventName, payload);
          if (!ack.ok) throw new Error(ack.error.code);
        };
        await presenterPage.exposeFunction('__reserveMeetingScreenShare', (shareId: string) =>
          commandMeetingShare('start', shareId),
        );
        await presenterPage.exposeFunction('__confirmMeetingScreenShare', (shareId: string) =>
          commandMeetingShare('confirm', shareId),
        );
        await presenterPage.exposeFunction('__releaseMeetingScreenShare', (shareId: string) =>
          commandMeetingShare('stop', shareId),
        );

        await presenterPage.goto(
          new URL('/test/screen-share-publishing-fixture.html', fixture.url).toString(),
        );
        await viewerPage.goto(
          new URL('/test/screen-share-media-fixture.html', fixture.url).toString(),
        );
        await presenterPage.evaluate(() => {
          window.__meetingScreenPublishingFixture.holdConnection = true;
          window.__meetingScreenPublishingFixture.cancelNextCapture = true;
        });
        await presenterPage.evaluate(
          (value) => window.postMessage({ ...value, kind: 'start' }, location.origin),
          {
            grant: mediaGrants[0],
            publishMicrophone: false,
            identity: ready[0]!.participationId,
          },
        );
        await presenterPage.waitForFunction(
          () =>
            window.__meetingScreenPublishingFixture.status === 'connecting' &&
            window.__meetingScreenPublishingFixture.connectionRequested,
          null,
          { timeout: 15000 },
        );
        await presenterPage.getByRole('button', { name: 'Share screen' }).click();
        await presenterPage.waitForFunction(
          () => window.__meetingScreenPublishingFixture.shareState === 'error',
          null,
          { timeout: 10000 },
        );
        const cancelledWhileConnecting = await presenterPage.evaluate(() => ({
          ...window.__meetingScreenPublishingFixture,
        }));
        expect(cancelledWhileConnecting.captureRequests).toHaveLength(1);
        expect(cancelledWhileConnecting.captureRequests[0]?.audio).toBe(false);
        expect(cancelledWhileConnecting.status).toBe('connecting');
        expect(cancelledWhileConnecting.shareId).toBe('');
        expect(cancelledWhileConnecting.screenPublishAttempts).toBe(0);
        expect(cancelledWhileConnecting.microphoneEnableCalls).toBe(0);
        await presenterPage.evaluate(() => {
          window.__meetingScreenPublishingFixture.holdConnection = false;
          window.__releaseMeetingScreenConnection?.();
        });
        await viewerPage.evaluate(
          (value) => window.postMessage({ ...value, kind: 'start' }, location.origin),
          {
            grant: { serverUrl: mediaGrants[1]!.serverUrl, token: mediaGrants[1]!.token },
            publishMicrophone: true,
          },
        );
        try {
          await Promise.all([
            presenterPage.waitForFunction(
              () =>
                ['connected', 'error'].includes(
                  window.__meetingScreenPublishingFixture?.status ?? '',
                ),
              null,
              { timeout: 25000 },
            ),
            viewerPage.waitForFunction(
              () => ['connected', 'error'].includes(window.__meetingScreenFixture.status),
              null,
              { timeout: 25000 },
            ),
          ]);
        } catch (error) {
          const presenterBody = await presenterPage
            .locator('body')
            .innerText()
            .catch(() => '');
          throw new Error(
            `screen-share fixture did not initialize: ${JSON.stringify({ browserErrors, presenterUrl: presenterPage.url(), presenterBody })}`,
            { cause: error },
          );
        }
        expect(
          await presenterPage.evaluate(() => ({ ...window.__meetingScreenPublishingFixture })),
        ).toMatchObject({ status: 'connected', identity: ready[0]!.participationId });
        expect(
          await viewerPage.evaluate(() => ({ ...window.__meetingScreenFixture })),
        ).toMatchObject({ status: 'connected', identity: ready[1]!.participationId });
        expect(
          await presenterPage.evaluate(
            () => window.__meetingScreenPublishingFixture.captureRequests,
          ),
        ).toHaveLength(1);

        const beforeShare = await roomService.listParticipants(active.generation);
        expect(beforeShare.map((participant) => participant.identity).sort()).toEqual(
          ready.map((member) => member.participationId).sort(),
        );
        await presenterPage.waitForFunction(
          () => window.__meetingScreenPublishingFixture.remoteAudioSamples > 0,
          null,
          { timeout: 10000 },
        );
        const microphoneEnableCallsBeforeShare = await presenterPage.evaluate(
          () => window.__meetingScreenPublishingFixture.microphoneEnableCalls,
        );
        expect(microphoneEnableCallsBeforeShare).toBe(0);

        await presenterPage.getByRole('button', { name: 'Share screen' }).click();
        await presenterPage.waitForFunction(
          () => window.__meetingScreenPublishingFixture.shareState === 'live',
          null,
          { timeout: 30000 },
        );
        await viewerPage.waitForFunction(
          (identity) => window.__meetingScreenFixture.remoteScreenOwners.includes(identity),
          ready[0]!.participationId,
          { timeout: 10000 },
        );
        const activeShareState = await presenterPage.evaluate(() => ({
          ...window.__meetingScreenPublishingFixture,
        }));
        expect(activeShareState.captureRequests).toHaveLength(2);
        expect(activeShareState.captureRequests.every(({ audio }) => audio === false)).toBe(true);
        expect(activeShareState.screenPublished).toBe(true);
        expect(activeShareState.localMicrophonePublished).toBe(false);
        expect(activeShareState.microphoneEnableCalls).toBe(microphoneEnableCallsBeforeShare);
        expect(browserErrors).toEqual([]);

        const duringShare = await roomService.listParticipants(active.generation);
        const presenterDuringShare = duringShare.find(
          (participant) => participant.identity === ready[0]!.participationId,
        );
        expect(presenterDuringShare?.tracks.map(({ source }) => source).sort()).toEqual([
          TrackSource.SCREEN_SHARE,
        ]);
        expect(
          presenterDuringShare?.tracks.find((track) => track.source === TrackSource.SCREEN_SHARE)
            ?.name,
        ).toBe(meetingScreenShareTrackName(activeShareState.shareId));
        expect(duringShare.map((participant) => participant.identity).sort()).toEqual(
          beforeShare.map((participant) => participant.identity).sort(),
        );
        const samplesBeforeShare = await presenterPage.evaluate(
          () => window.__meetingScreenPublishingFixture.remoteAudioSamples,
        );
        await presenterPage.waitForFunction(
          (samples) => window.__meetingScreenPublishingFixture.remoteAudioSamples > samples,
          samplesBeforeShare,
          { timeout: 10000 },
        );

        await presenterPage.getByRole('button', { name: 'Stop sharing', exact: true }).click();
        await presenterPage.waitForFunction(
          () => window.__meetingScreenPublishingFixture.shareState === 'idle',
          null,
          { timeout: 10000 },
        );
        await viewerPage.waitForFunction(
          (identity) => !window.__meetingScreenFixture.remoteScreenOwners.includes(identity),
          ready[0]!.participationId,
          { timeout: 10000 },
        );
        await vi.waitFor(
          async () => {
            const participants = await roomService.listParticipants(active.generation);
            const presenter = participants.find(
              (participant) => participant.identity === ready[0]!.participationId,
            );
            expect(presenter?.tracks.map(({ source }) => source)).toEqual([]);
          },
          { timeout: 10000, interval: 50 },
        );

        await presenterPage.getByRole('button', { name: 'Share screen' }).click();
        await presenterPage.waitForFunction(
          () => window.__meetingScreenPublishingFixture.shareState === 'live',
          null,
          { timeout: 30000 },
        );
        await presenterPage.getByRole('button', { name: 'Native Stop Sharing' }).click();
        await presenterPage.waitForFunction(
          () => window.__meetingScreenPublishingFixture.shareState === 'idle',
          null,
          { timeout: 10000 },
        );
        await viewerPage.waitForFunction(
          (identity) => !window.__meetingScreenFixture.remoteScreenOwners.includes(identity),
          ready[0]!.participationId,
          { timeout: 10000 },
        );
        let afterNativeStop: Awaited<ReturnType<typeof roomService.listParticipants>> = [];
        await vi.waitFor(
          async () => {
            afterNativeStop = await roomService.listParticipants(active.generation);
            const presenter = afterNativeStop.find(
              (participant) => participant.identity === ready[0]!.participationId,
            );
            expect(presenter?.tracks.map(({ source }) => source)).toEqual([]);
          },
          { timeout: 10000, interval: 50 },
        );
        expect(afterNativeStop.map((participant) => participant.identity).sort()).toEqual(
          beforeShare.map((participant) => participant.identity).sort(),
        );
        expect(
          await presenterPage.evaluate(() => window.__meetingScreenPublishingFixture.status),
        ).toBe('connected');
        expect(
          await presenterPage.evaluate(
            () => window.__meetingScreenPublishingFixture.localMicrophonePublished,
          ),
        ).toBe(false);
        expect(browserErrors).toEqual([]);
      } finally {
        await pages[0]
          ?.evaluate(() => window.__releaseMeetingScreenConnection?.())
          .catch(() => undefined);
        for (const page of pages) await page.close().catch(() => undefined);
        if (browser) await browser.close();
        if (guard) await stopApplicationGuard(guard);
        if (fixture) await fixture.stop();
        if (livekit) await livekit.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        for (const socket of sockets) socket.disconnect();
      }
    },
    180000,
  );
});

describe('meeting media release readiness load profile', () => {
  it.skipIf(!runLiveMediaFixture || !runMeetingReadiness)(
    'keeps a 20-member meeting usable beside an isolated simultaneous huddle',
    async () => {
      const users: Awaited<ReturnType<typeof account>>[] = [];
      for (let offset = 0; offset < 22; offset += 3) {
        const batchSize = Math.min(3, 22 - offset);
        users.push(
          ...(await Promise.all(
            Array.from({ length: batchSize }, (_, index) =>
              account(undefined, `198.51.100.${offset + index + 1}`),
            ),
          )),
        );
      }
      const primaryWorkspaceId = await workspace(users[0]!);
      await Promise.all(
        users.slice(1, 20).map((member) => join(users[0]!, primaryWorkspaceId, member)),
      );
      const secondaryWorkspaceId = await workspace(users[20]!);
      await join(users[20]!, secondaryWorkspaceId, users[21]!);
      const tickets = await Promise.all([
        ...users.slice(0, 20).map((user) => issueTicket(user, primaryWorkspaceId)),
        ...users.slice(20).map((user) => issueTicket(user, secondaryWorkspaceId)),
      ]);
      const sockets = tickets.map(({ ticket }) =>
        officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      );
      const mediaClients: ApplicationMediaClient[] = [];
      const ready: ReturnType<typeof officeReadySchema.parse>[] = [];
      let livekit: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let fixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let guard: ApplicationGuard | undefined;
      let retirementDirectory: string | undefined;
      const updateQueues = sockets.map((socket) => socketEventQueue(socket, 'conversation:update'));

      const waitForUpdate = (
        index: number,
        predicate: (update: ReturnType<typeof conversationUpdateSchema.parse>) => boolean,
      ) =>
        updateQueues[index]!((raw) => {
          const parsed = conversationUpdateSchema.safeParse(raw);
          return parsed.success && predicate(parsed.data);
        }).then((raw) => conversationUpdateSchema.parse(raw));
      const command = async (index: number, event: string, payload: object) =>
        officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            sockets[index]!.emit(
              event,
              { eventId: randomUUID(), officeEpoch: ready[index]!.snapshot.officeEpoch, payload },
              resolve,
            ),
          ),
        );

      try {
        const readyNotices = sockets.map((socket) =>
          nextSocketEvent<unknown>(socket, 'office:ready'),
        );
        await Promise.all(sockets.map((socket) => connectSocket(socket)));
        ready.push(
          ...(await Promise.all(readyNotices)).map((notice) => officeReadySchema.parse(notice)),
        );
        expect(ready).toHaveLength(22);
        expect(ready.every(({ features }) => features.screenSharing)).toBe(true);

        const zones = VIVO_GEOMETRY.zones.filter((zone) => zone.kind === 'meeting');
        const primaryZone = zones[0]!;
        const secondaryZone = zones[1]!;
        const runtime = app.get(OfficeRuntimeService);
        const map = trustedOfficeMap(vivoManifest.mapVersion)!;
        const freeTilesFor = (zone: (typeof zones)[number]) =>
          Array.from({ length: zone.bounds.width * zone.bounds.height }, (_, index) => ({
            tx: zone.bounds.tx + (index % zone.bounds.width),
            ty: zone.bounds.ty + Math.floor(index / zone.bounds.width),
          })).filter(
            (tile) =>
              map.validated.isReachable(tile) &&
              !map.seats.some((seat) => seat.tile.tx === tile.tx && seat.tile.ty === tile.ty),
          );
        const primaryTiles = freeTilesFor(primaryZone);
        const secondaryTiles = freeTilesFor(secondaryZone);
        expect(primaryTiles.length).toBeGreaterThanOrEqual(20);
        expect(secondaryTiles.length).toBeGreaterThanOrEqual(2);
        const offices = (
          runtime as unknown as {
            offices: Map<
              string,
              { participants: Map<string, { publicState: { position: { x: number; y: number } } }> }
            >;
          }
        ).offices;
        const primaryOffice = offices.get(ready[0]!.officeId)!;
        const secondaryOffice = offices.get(ready[20]!.officeId)!;
        for (let index = 0; index < 20; index += 1) {
          const tile = primaryTiles[index]!;
          primaryOffice.participants.get(ready[index]!.participationId)!.publicState.position = {
            x: tile.tx * 32 + 16,
            y: tile.ty * 32 + 16,
          };
        }
        for (let index = 20; index < 22; index += 1) {
          const tile = secondaryTiles[index - 20]!;
          secondaryOffice.participants.get(ready[index]!.participationId)!.publicState.position = {
            x: tile.tx * 32 + 16,
            y: tile.ty * 32 + 16,
          };
        }

        const groups = [
          { indices: Array.from({ length: 20 }, (_, index) => index), zoneId: primaryZone.zoneId },
          { indices: [20, 21], zoneId: secondaryZone.zoneId },
        ];
        const joiningWaiters = groups.flatMap(({ indices, zoneId }) =>
          indices.map((index) =>
            waitForUpdate(
              index,
              (update) =>
                update.kind === 'meeting' &&
                update.zoneId === zoneId &&
                update.state === 'joining' &&
                update.participants.length === indices.length,
            ),
          ),
        );
        const joinAcks = await Promise.all(
          groups.flatMap(({ indices, zoneId }) =>
            indices.map((index) => command(index, 'meeting:join', { zoneId })),
          ),
        );
        expect(joinAcks.every(({ ok }) => ok)).toBe(true);
        const joining = await Promise.all(joiningWaiters);
        let joiningOffset = 0;
        const joiningByGroup = groups.map(({ indices }) => {
          const groupNotices = joining.slice(joiningOffset, joiningOffset + indices.length);
          joiningOffset += indices.length;
          expect(new Set(groupNotices.map((update) => update.generation)).size).toBe(1);
          return groupNotices[0]!;
        });
        expect(joiningByGroup[0]!.generation).not.toBe(joiningByGroup[1]!.generation);

        livekit = await startLiveKitFixture();
        if (runMediaWeakNetwork) await livekit.applyWeakNetwork();
        fixture = await startViteMediaFixture();
        if (!liveMediaGuardPort) throw new Error('real media guard port is unavailable');
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-cp09-meeting-readiness-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        guard = startApplicationGuard({
          apiBaseUrl: `http://127.0.0.1:${apiAddress.port}`,
          epoch: randomBytes(32).toString('hex'),
          host: '127.0.0.1',
          port: liveMediaGuardPort,
          retirementDirectory,
          sfuUpstream: `http://127.0.0.1:${livekit.signalingPort}`,
          origin: fixture.origin,
        });

        const activeWaiters = groups.flatMap(({ indices }, groupIndex) => {
          const generation = joiningByGroup[groupIndex]!.generation;
          return indices.map((index) =>
            waitForUpdate(
              index,
              (update) =>
                update.state === 'active' &&
                update.generation === generation &&
                update.participants.length === indices.length,
            ),
          );
        });
        const policy = app.get(MediaPolicyService) as unknown as {
          installed?: { permits: Array<{ generation: string }> };
        };
        for (const update of joiningByGroup)
          await vi.waitFor(
            () =>
              expect(
                policy.installed?.permits.filter(
                  (permit) => permit.generation === update.generation,
                ),
              ).toHaveLength(update.participants.length),
            { timeout: 30000, interval: 50 },
          );
        const active = await Promise.all(activeWaiters);
        let activeOffset = 0;
        const activeByGroup = groups.map(({ indices }) => {
          const groupNotices = active.slice(activeOffset, activeOffset + indices.length);
          activeOffset += indices.length;
          expect(new Set(groupNotices.map((update) => update.generation)).size).toBe(1);
          return groupNotices[0]!;
        });

        const issueGrant = async (index: number, conversation: (typeof active)[number]) => {
          const response = await users[index]!.client.send(
            'post',
            `/api/conversations/${conversation.conversationId}/media-token`,
            {
              participationId: ready[index]!.participationId,
              conversationVersion: conversation.version,
            },
          );
          status(response, 200);
          const grant = mediaTokenResponseSchema.parse(response.body);
          return {
            ...grant,
            conversationVersion: conversation.version,
            generation: conversation.generation,
            identity: ready[index]!.participationId,
          };
        };
        const grants = await Promise.all(
          groups.flatMap(({ indices }, groupIndex) =>
            indices.map(async (index) => ({
              index,
              grant: await issueGrant(index, activeByGroup[groupIndex]!),
            })),
          ),
        );
        const loadStartedAt = performance.now();
        const loadCpuStartedAt = process.cpuUsage();
        const batchDescriptors: Array<{ indices: number[]; client: ApplicationMediaClient }> = [];
        for (const group of groups)
          for (let offset = 0; offset < group.indices.length; offset += 5) {
            const indices = group.indices.slice(offset, offset + 5);
            const client = startApplicationMediaClient({
              fixtureUrl: fixture.url,
              deferPeerReadiness: true,
              grants: indices.map((index) => grants.find((entry) => entry.index === index)!.grant),
            });
            mediaClients.push(client);
            batchDescriptors.push({ indices, client });
          }
        await Promise.all(
          mediaClients.map((client) =>
            waitForApplicationMediaMessage(
              client,
              (message) => message.kind === 'connected',
              'a media participant to connect',
            ),
          ),
        );
        const identitiesByGroup = groups.map(({ indices }) =>
          indices.map((index) => ready[index]!.participationId),
        );
        for (const { indices, client } of batchDescriptors) {
          const groupIndex = indices[0]! < 20 ? 0 : 1;
          client.send({ kind: 'expect-room-peers', peerIdentities: identitiesByGroup[groupIndex] });
        }
        const peerReady = await Promise.all(
          mediaClients.map((client) =>
            waitForApplicationMediaMessage(
              client,
              (message) => message.kind === 'room-peer-set-ready',
              'every room peer and active decoded audio',
            ),
          ),
        );
        const roomService = new RoomServiceClient(
          `http://127.0.0.1:${livekit.signalingPort}`,
          livekitApiKey,
          livekitApiSecret,
        );
        for (const [groupIndex, identities] of identitiesByGroup.entries()) {
          const conversation = activeByGroup[groupIndex]!;
          await vi.waitFor(
            async () => {
              const participants = await roomService.listParticipants(conversation.generation);
              expect(participants.map(({ identity }) => identity).sort()).toEqual(
                [...identities].sort(),
              );
            },
            { timeout: 30000, interval: 100 },
          );
        }

        const loadDurationMs = Math.round(performance.now() - loadStartedAt);
        const cpuUsage = process.cpuUsage(loadCpuStartedAt);
        const memory = process.memoryUsage();
        console.info(
          'meeting release-readiness profile: ' +
            JSON.stringify({
              primaryMeetingParticipants: identitiesByGroup[0]!.length,
              simultaneousHuddleParticipants: identitiesByGroup[1]!.length,
              networkProfile: runMediaWeakNetwork ? '120ms ±40ms, 3% loss' : 'loopback baseline',
              loadDurationMs,
              remotePeerAudioReports: peerReady.length,
              apiProcess: {
                rssBytes: memory.rss,
                heapUsedBytes: memory.heapUsed,
                cpuUserMicros: cpuUsage.user,
                cpuSystemMicros: cpuUsage.system,
              },
              livekitRooms: 2,
              livekitParticipants: 22,
            }),
        );
      } finally {
        await Promise.all(mediaClients.map(stopApplicationMediaClient));
        if (guard) await stopApplicationGuard(guard);
        if (fixture) await fixture.stop();
        if (livekit) await livekit.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        for (const socket of sockets) socket.disconnect();
      }
    },
    600000,
  );
});

describe('meeting screen-share media policy enforcement', () => {
  it.skipIf(!runLiveMediaFixture)(
    'enforces presenter-only screen video publication and renders the live share for current and late meeting members',
    async () => {
      const users: Awaited<ReturnType<typeof account>>[] = [
        await account(),
        await account(),
        await account(),
      ];
      const workspaceId = await workspace(users[0]!);
      await join(users[0]!, workspaceId, users[1]!);
      await join(users[0]!, workspaceId, users[2]!);
      const tickets = await Promise.all(users.map((user) => issueTicket(user, workspaceId)));
      const sockets = tickets.map(({ ticket }) =>
        officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      );
      const updateQueues = sockets.map((socket) => socketEventQueue(socket, 'conversation:update'));
      const screenUpdateQueues = sockets.map((socket) =>
        socketEventQueue(socket, 'meeting:screen-share:update'),
      );
      const ready: ReturnType<typeof officeReadySchema.parse>[] = [];
      let livekit: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let fixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let guard: ApplicationGuard | undefined;
      let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
      let retirementDirectory: string | undefined;
      const pages: import('@playwright/test').Page[] = [];
      const browserErrors: string[] = [];

      const waitForUpdate = (
        index: number,
        predicate: (update: ReturnType<typeof conversationUpdateSchema.parse>) => boolean,
      ) =>
        updateQueues[index]!((raw) => {
          const parsed = conversationUpdateSchema.safeParse(raw);
          return parsed.success && predicate(parsed.data);
        }).then((raw) => conversationUpdateSchema.parse(raw));

      const command = async (index: number, event: string, payload: object) =>
        officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            sockets[index]!.emit(
              event,
              { eventId: randomUUID(), officeEpoch: ready[0]!.snapshot.officeEpoch, payload },
              resolve,
            ),
          ),
        );

      try {
        for (const socket of sockets) {
          const notice = nextSocketEvent<unknown>(socket, 'office:ready');
          await connectSocket(socket);
          ready.push(officeReadySchema.parse(await notice));
        }

        const runtime = app.get(OfficeRuntimeService);
        const room = VIVO_GEOMETRY.zones.find((zone) => zone.kind === 'meeting')!;
        const map = trustedOfficeMap(vivoManifest.mapVersion)!;
        const roomTiles = Array.from(
          { length: room.bounds.width * room.bounds.height },
          (_, index) => ({
            tx: room.bounds.tx + (index % room.bounds.width),
            ty: room.bounds.ty + Math.floor(index / room.bounds.width),
          }),
        ).filter(
          (tile) =>
            map.validated.isReachable(tile) &&
            !map.seats.some((seat) => seat.tile.tx === tile.tx && seat.tile.ty === tile.ty),
        );
        if (roomTiles.length < 3) throw new Error('Expected three free reachable meeting tiles');
        const office = (
          runtime as unknown as {
            offices: Map<
              string,
              { participants: Map<string, { publicState: { position: { x: number; y: number } } }> }
            >;
          }
        ).offices.get(ready[0]!.officeId)!;
        ready.slice(0, 2).forEach((member, index) => {
          const tile = roomTiles[index]!;
          office.participants.get(member.participationId)!.publicState.position = {
            x: tile.tx * 32 + 16,
            y: tile.ty * 32 + 16,
          };
        });

        const joiningEvents = [0, 1].map((index) =>
          waitForUpdate(
            index,
            (update) =>
              update.kind === 'meeting' &&
              update.state === 'joining' &&
              update.participants.length === 2,
          ),
        );
        expect(await command(0, 'meeting:join', { zoneId: room.zoneId })).toMatchObject({
          ok: true,
        });
        expect(await command(1, 'meeting:join', { zoneId: room.zoneId })).toMatchObject({
          ok: true,
        });
        const joining = await Promise.all(joiningEvents);
        expect(joining[0]!.generation).toBe(joining[1]!.generation);
        expect(joining[0]!.mediaReady).toBe(false);

        livekit = await startLiveKitFixture();
        fixture = await startViteMediaFixture();
        if (!liveMediaGuardPort) throw new Error('real media guard port is unavailable');
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-cp09-screen-policy-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        guard = startApplicationGuard({
          apiBaseUrl: 'http://127.0.0.1:' + apiAddress.port,
          epoch: randomBytes(32).toString('hex'),
          host: '127.0.0.1',
          port: liveMediaGuardPort,
          retirementDirectory,
          sfuUpstream: 'http://127.0.0.1:' + livekit.signalingPort,
          origin: fixture.origin,
        });

        const policy = app.get(MediaPolicyService) as unknown as {
          installed?: {
            permits: Array<{
              generation: string;
              identity: string;
              version: number;
              sources: string[];
            }>;
          };
        };
        const installedPermit = (identity: string) =>
          policy.installed?.permits.find(
            (permit) =>
              permit.generation === joining[0]!.generation && permit.identity === identity,
          );
        await vi.waitFor(
          () => {
            expect(
              policy.installed?.permits.filter(
                (permit) => permit.generation === joining[0]!.generation,
              ),
            ).toHaveLength(2);
            for (const member of ready.slice(0, 2))
              expect(installedPermit(member.participationId)?.sources).toEqual([
                'microphone',
                'camera',
              ]);
          },
          { timeout: 15000, interval: 50 },
        );
        const activeEvents = [0, 1].map((index) =>
          waitForUpdate(
            index,
            (update) =>
              update.state === 'active' && update.conversationId === joining[0]!.conversationId,
          ),
        );
        const active = (await Promise.all(activeEvents))[0]!;

        const issueGrant = async (index: number, conversationVersion = active.version) => {
          const response = await users[index]!.client.send(
            'post',
            `/api/conversations/${active.conversationId}/media-token`,
            {
              participationId: ready[index]!.participationId,
              conversationVersion,
            },
          );
          status(response, 200);
          const grant = mediaTokenResponseSchema.parse(response.body);
          const claims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
            grant.token,
            0,
          );
          expect(claims.video?.canPublishSources).toEqual(['microphone', 'camera']);
          return grant;
        };
        const grants = await Promise.all([issueGrant(0), issueGrant(1)]);
        const roomService = new RoomServiceClient(
          'http://127.0.0.1:' + livekit.signalingPort,
          livekitApiKey,
          livekitApiSecret,
        );

        browser = await chromium.launch({
          headless: true,
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
          ],
        });
        const screenFixtureUrl = new URL(
          '/test/screen-share-media-fixture.html',
          fixture.url,
        ).toString();
        const fixtureResponse = await fetch(screenFixtureUrl, {
          signal: AbortSignal.timeout(5000),
        });
        expect(fixtureResponse.status).toBe(200);
        expect(await fixtureResponse.text()).toContain('screen-share-media-fixture');
        for (const [index, grant] of grants.entries()) {
          const page = await browser.newPage();
          pages.push(page);
          page.on('requestfailed', (request) =>
            browserErrors.push(
              `page ${index}: ${request.url()} failed: ${request.failure()?.errorText ?? 'unknown'}`,
            ),
          );
          page.on('pageerror', (error) => browserErrors.push(`page ${index}: ${error.message}`));
          page.on('console', (message) => {
            if (message.type() === 'error') browserErrors.push(`page ${index}: ${message.text()}`);
          });
          await page.goto(screenFixtureUrl);
          await page.evaluate(
            (value) => window.postMessage({ ...value, kind: 'start' }, location.origin),
            {
              grant: { serverUrl: grant.serverUrl, token: grant.token },
              publishMicrophone: index !== 0,
            },
          );
          await page.waitForFunction(
            () => ['connected', 'error'].includes(window.__meetingScreenFixture.status),
            null,
            { timeout: 25000 },
          );
          expect(
            await page.evaluate(() => window.__meetingScreenFixture),
            `meeting media client ${index} failed to connect`,
          ).toMatchObject({ status: 'connected' });
        }

        const expectAudioAdvancing = async (audioPages = pages) => {
          const prior = await Promise.all(
            audioPages.map((page) =>
              page.evaluate(() => window.__meetingScreenFixture.remoteAudioSamples),
            ),
          );
          try {
            await Promise.all(
              audioPages.map((page, index) =>
                page.waitForFunction(
                  (samples) => window.__meetingScreenFixture.remoteAudioSamples > samples,
                  prior[index]!,
                  { timeout: 10000 },
                ),
              ),
            );
          } catch (error) {
            const observations = await Promise.all(
              audioPages.map((page) => page.evaluate(() => ({ ...window.__meetingScreenFixture }))),
            );
            const participants = await roomService.listParticipants(active.generation);
            const mediaState = participants.map((participant) => ({
              identity: participant.identity,
              permission: participant.permission,
              sources: participant.tracks.map(({ source }) => source),
            }));
            throw new Error(
              `meeting audio did not continue: ${JSON.stringify({ observations, mediaState })}`,
              {
                cause: error,
              },
            );
          }
        };
        await expectAudioAdvancing([pages[0]!]);

        const attemptScreen = async (
          page: import('@playwright/test').Page,
          bypassClientPermissions: boolean,
        ) => {
          const prior = await page.evaluate(
            () => window.__meetingScreenFixture.screenPublishAttempts,
          );
          await page.evaluate(
            (bypass) =>
              window.postMessage(
                { kind: 'publish-screen', bypassClientPermissions: bypass },
                location.origin,
              ),
            bypassClientPermissions,
          );
          await page.waitForFunction(
            (attempt) => window.__meetingScreenFixture.screenPublishAttempts > attempt,
            prior,
            { timeout: 10000 },
          );
          return page.evaluate(() => ({
            result: window.__meetingScreenFixture.screenPublishResult,
            error: window.__meetingScreenFixture.screenPublishError,
          }));
        };

        const expectServerRejectedScreen = async (
          page: import('@playwright/test').Page,
          identity: string,
          audioPages = pages,
        ) => {
          const attempt = await attemptScreen(page, true);
          expect(['attempted', 'rejected']).toContain(attempt.result);
          for (let observation = 0; observation < 5; observation += 1) {
            const participants = await roomService.listParticipants(active.generation);
            const participant = participants.find((value) => value.identity === identity);
            expect(participant, `LiveKit removed meeting participant ${identity}`).toBeDefined();
            expect(participant!.tracks.map(({ source }) => source)).toEqual([
              TrackSource.MICROPHONE,
            ]);
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
          await expectAudioAdvancing(audioPages);
        };

        const shareId = randomUUID();
        expect(
          await command(0, 'meeting:screen-share:start', {
            conversationId: active.conversationId,
            conversationVersion: active.version,
            shareId,
          }),
        ).toMatchObject({ ok: true });
        await vi.waitFor(
          () =>
            expect(installedPermit(ready[0]!.participationId)?.sources).toContain('screen_share'),
          { timeout: 15000, interval: 50 },
        );
        await pages[0]!.waitForFunction(
          () => window.__meetingScreenFixture.permissions.includes('screen_share'),
          null,
          { timeout: 10000 },
        );
        await attemptScreen(pages[0]!, false);
        await pages[0]!.waitForFunction(() => window.__meetingScreenFixture.screenPublished, null, {
          timeout: 10000,
        });
        await pages[1]!.waitForFunction(
          (identity) => window.__meetingScreenFixture.remoteScreenOwners.includes(identity),
          ready[0]!.participationId,
          { timeout: 10000 },
        );
        const presenterAfterPublish = (await roomService.listParticipants(active.generation)).find(
          ({ identity }) => identity === ready[0]!.participationId,
        );
        expect(presenterAfterPublish?.tracks.map(({ source }) => source)).toEqual([
          TrackSource.SCREEN_SHARE,
        ]);
        expect(presenterAfterPublish?.permission).toMatchObject({
          canSubscribe: true,
          canPublish: true,
          canPublishSources: [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE],
        });
        expect(
          await pages[0]!.evaluate(() => window.__meetingScreenFixture.localMicrophonePublished),
        ).toBe(false);
        await expectAudioAdvancing([pages[0]!]);
        await expectServerRejectedScreen(pages[1]!, ready[1]!.participationId, [pages[0]!]);
        expect(
          await pages[1]!.evaluate(() => window.__meetingScreenFixture.remoteScreenOwners),
        ).toContain(ready[0]!.participationId);

        expect(
          await command(0, 'meeting:screen-share:confirm', {
            conversationId: active.conversationId,
            shareId,
          }),
        ).toMatchObject({ ok: true });
        const liveShareStates = await Promise.all(
          [0, 1].map((index) =>
            screenUpdateQueues[index]!((raw) => {
              const parsed = meetingScreenShareUpdateSchema.safeParse(raw);
              return (
                parsed.success &&
                parsed.data.conversationId === active.conversationId &&
                parsed.data.presentation?.shareId === shareId &&
                parsed.data.presentation.status === 'live'
              );
            }).then((raw) => meetingScreenShareUpdateSchema.parse(raw)),
          ),
        );
        const presenterName =
          active.participants.find(
            (participant) => participant.participationId === ready[0]!.participationId,
          )?.displayName ?? 'Meeting presenter';
        await pages[1]!.evaluate(
          ({ presentation, presenterName }) =>
            window.postMessage(
              { kind: 'viewer-state', presentation, presenterName },
              location.origin,
            ),
          { presentation: liveShareStates[1]!.presentation, presenterName },
        );
        await pages[1]!.waitForFunction(() => {
          const video = document.querySelector('.meeting-screen-share-video');
          if (!video?.srcObject) return false;
          return (
            video.srcObject.getVideoTracks().some((track) => track.readyState === 'live') &&
            video.videoWidth > 0
          );
        });
        expect(await pages[1]!.locator('.meeting-screen-share-heading').innerText()).toContain(
          presenterName,
        );
        await pages[1]!.getByRole('button', { name: 'View fullscreen' }).click();
        await pages[1]!.waitForFunction(() => document.fullscreenElement !== null);
        await pages[1]!.getByRole('button', { name: 'Exit fullscreen' }).click();
        await pages[1]!.waitForFunction(() => document.fullscreenElement === null);

        const lateMeeting = waitForUpdate(
          2,
          (update) =>
            update.conversationId === active.conversationId &&
            update.kind === 'meeting' &&
            update.state === 'active' &&
            update.mediaReady &&
            update.participants.length === 3,
        );
        const lateShareState = screenUpdateQueues[2]!((raw) => {
          const parsed = meetingScreenShareUpdateSchema.safeParse(raw);
          return (
            parsed.success &&
            parsed.data.conversationId === active.conversationId &&
            parsed.data.presentation?.shareId === shareId &&
            parsed.data.presentation.status === 'live'
          );
        }).then((raw) => meetingScreenShareUpdateSchema.parse(raw));
        const lateTile = roomTiles[2]!;
        office.participants.get(ready[2]!.participationId)!.publicState.position = {
          x: lateTile.tx * 32 + 16,
          y: lateTile.ty * 32 + 16,
        };
        expect(await command(2, 'meeting:join', { zoneId: room.zoneId })).toMatchObject({
          ok: true,
        });
        const [lateConversation, latePresentation] = await Promise.all([
          lateMeeting,
          lateShareState,
        ]);
        expect(latePresentation.presentation).toMatchObject({
          shareId,
          presenterParticipationId: ready[0]!.participationId,
          status: 'live',
        });
        await vi.waitFor(
          () =>
            expect(installedPermit(ready[2]!.participationId)?.sources).toEqual([
              'microphone',
              'camera',
            ]),
          { timeout: 15000, interval: 50 },
        );
        const lateGrantResponse = await users[2]!.client.send(
          'post',
          `/api/conversations/${active.conversationId}/media-token`,
          {
            participationId: ready[2]!.participationId,
            conversationVersion: lateConversation.version,
          },
        );
        status(lateGrantResponse, 200);
        const lateGrant = mediaTokenResponseSchema.parse(lateGrantResponse.body);
        const lateClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
          lateGrant.token,
          0,
        );
        expect(lateClaims.video?.canPublishSources).toEqual(['microphone', 'camera']);
        const latePage = await browser.newPage();
        pages.push(latePage);
        latePage.on('pageerror', (error) => browserErrors.push(`page 2: ${error.message}`));
        latePage.on('console', (message) => {
          if (message.type() === 'error') browserErrors.push(`page 2: ${message.text()}`);
        });
        await latePage.goto(screenFixtureUrl);
        await latePage.evaluate(
          (value) => window.postMessage({ ...value, kind: 'start' }, location.origin),
          {
            grant: { serverUrl: lateGrant.serverUrl, token: lateGrant.token },
            publishMicrophone: false,
          },
        );
        await latePage.waitForFunction(
          () => ['connected', 'error'].includes(window.__meetingScreenFixture.status),
          null,
          { timeout: 25000 },
        );
        expect(await latePage.evaluate(() => window.__meetingScreenFixture.status)).toBe(
          'connected',
        );
        await latePage.evaluate(
          ({ presentation, presenterName }) =>
            window.postMessage(
              { kind: 'viewer-state', presentation, presenterName },
              location.origin,
            ),
          { presentation: latePresentation.presentation, presenterName },
        );
        await latePage.waitForFunction(
          (identity) => window.__meetingScreenFixture.remoteScreenOwners.includes(identity),
          ready[0]!.participationId,
          { timeout: 15000 },
        );
        await latePage.waitForFunction(() => {
          const video = document.querySelector('.meeting-screen-share-video');
          if (!video?.srcObject) return false;
          return (
            video.srcObject.getVideoTracks().some((track) => track.readyState === 'live') &&
            video.videoWidth > 0
          );
        });
        await expectAudioAdvancing([latePage]);

        const screenGrantResponse = await users[0]!.client.send(
          'post',
          `/api/conversations/${active.conversationId}/media-token`,
          {
            participationId: ready[0]!.participationId,
            conversationVersion: lateConversation.version,
          },
        );
        status(screenGrantResponse, 200);
        const screenGrant = mediaTokenResponseSchema.parse(screenGrantResponse.body);
        const screenClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
          screenGrant.token,
          0,
        );
        expect(screenClaims.video?.canPublishSources).toEqual([
          'microphone',
          'camera',
          'screen_share',
        ]);

        const stoppedShareStates = Promise.all(
          [1, 2].map((index) =>
            screenUpdateQueues[index]!((raw) => {
              const parsed = meetingScreenShareUpdateSchema.safeParse(raw);
              return (
                parsed.success &&
                parsed.data.conversationId === active.conversationId &&
                parsed.data.presentation === null
              );
            }).then((raw) => meetingScreenShareUpdateSchema.parse(raw)),
          ),
        );
        expect(
          await command(0, 'meeting:screen-share:stop', {
            conversationId: active.conversationId,
            shareId,
          }),
        ).toMatchObject({ ok: true });
        const stoppedUpdates = await stoppedShareStates;
        await vi.waitFor(
          () =>
            expect(installedPermit(ready[0]!.participationId)?.sources).toEqual([
              'microphone',
              'camera',
            ]),
          { timeout: 15000, interval: 50 },
        );
        await pages[0]!.waitForFunction(
          () => !window.__meetingScreenFixture.permissions.includes('screen_share'),
          null,
          { timeout: 10000 },
        );
        await pages[1]!.waitForFunction(
          (identity) => !window.__meetingScreenFixture.remoteScreenOwners.includes(identity),
          ready[0]!.participationId,
          { timeout: 10000 },
        );
        for (const [index, page] of [pages[1]!, pages[2]!].entries()) {
          await page.evaluate(
            ({ presenterName }) =>
              window.postMessage(
                { kind: 'viewer-state', presentation: null, presenterName },
                location.origin,
              ),
            { presenterName },
          );
          await page.waitForFunction(
            () => !document.querySelector('.meeting-screen-share-viewer'),
            null,
            { timeout: 5000 },
          );
          expect(stoppedUpdates[index]!.presentation).toBeNull();
        }
        await expectAudioAdvancing([pages[0]!]);
        await vi.waitFor(
          async () => {
            const participants = await roomService.listParticipants(active.generation);
            const presenter = participants.find(
              ({ identity }) => identity === ready[0]!.participationId,
            );
            expect(presenter?.tracks.map(({ source }) => source)).toEqual([]);
            expect(presenter?.permission?.canSubscribe).toBe(true);
          },
          { timeout: 10000, interval: 50 },
        );

        const validationUrl = new URL(`http://127.0.0.1:${liveMediaGuardPort}/rtc/v1/validate`);
        validationUrl.searchParams.set('access_token', screenGrant.token);
        validationUrl.searchParams.set(
          'join_request',
          Buffer.from(JSON.stringify({ protocol: 12 })).toString('base64url'),
        );
        expect((await fetch(validationUrl, { headers: { Origin: fixture.origin } })).status).toBe(
          403,
        );
        const revokedGrantResponse = await users[0]!.client.send(
          'post',
          `/api/conversations/${active.conversationId}/media-token`,
          {
            participationId: ready[0]!.participationId,
            conversationVersion: lateConversation.version,
          },
        );
        status(revokedGrantResponse, 200);
        expect(mediaTokenResponseSchema.parse(revokedGrantResponse.body).token).not.toBe(
          screenGrant.token,
        );
        const revokedClaims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
          mediaTokenResponseSchema.parse(revokedGrantResponse.body).token,
          0,
        );
        expect(revokedClaims.video?.canPublishSources).toEqual(['microphone', 'camera']);

        expect(
          await Promise.all(
            pages.map((page) =>
              page.evaluate(() => ({
                status: window.__meetingScreenFixture.status,
                permissions: window.__meetingScreenFixture.permissions,
                screenPublished: window.__meetingScreenFixture.screenPublished,
                localMicrophonePublished: window.__meetingScreenFixture.localMicrophonePublished,
                remoteScreens: window.__meetingScreenFixture.remoteScreenOwners,
              })),
            ),
          ),
        ).toMatchObject([
          {
            status: 'connected',
            permissions: ['microphone', 'camera'],
            screenPublished: false,
            localMicrophonePublished: false,
            remoteScreens: [],
          },
          {
            status: 'connected',
            permissions: ['microphone', 'camera'],
            localMicrophonePublished: true,
            remoteScreens: [],
          },
          {
            status: 'connected',
            permissions: ['microphone', 'camera'],
            screenPublished: false,
            localMicrophonePublished: false,
            remoteScreens: [],
          },
        ]);
      } finally {
        for (const page of pages) await page.close().catch(() => undefined);
        if (browser) await browser.close();
        if (guard) await stopApplicationGuard(guard);
        if (fixture) await fixture.stop();
        if (livekit) await livekit.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        for (const socket of sockets) socket.disconnect();
      }
    },
    180000,
  );
});

describe('personal-office screen-share media integration', () => {
  it.skipIf(!runLiveMediaFixture)(
    'shares live screen video in a private office, permits either presenter, and isolates another office',
    async () => {
      const users = [await account(), await account(), await account()];
      const createWorkspace = await users[0]!.client.send('post', '/api/workspaces', {
        name: 'Private office media',
        slug: `private-office-media-${randomUUID()}`,
        officeTemplate: 'startup',
        privateOfficeCount: 2,
      });
      status(createWorkspace, 201);
      const workspaceId = workspaceResponseSchema.parse(createWorkspace.body).workspace.id;
      await join(users[0]!, workspaceId, users[1]!);
      await join(users[0]!, workspaceId, users[2]!);
      const workspaceOffice = await tenancy.offices.findOne({ workspaceId }).lean();
      if (!workspaceOffice) throw new Error('Expected the published private-office workspace');
      const tickets = await Promise.all(
        users.map(async (user) => {
          const response = await user.client.send(
            'post',
            `/api/workspaces/${workspaceId}/offices/${workspaceOffice._id}/join-ticket`,
            {
              mapVersion: workspaceOffice.mapVersion,
              protocolVersion: OFFICE_PROTOCOL_VERSION,
            },
          );
          status(response, 201);
          return joinTicketResponseSchema.parse(response.body).ticket;
        }),
      );
      const sockets = tickets.map((ticket) =>
        officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      );
      const conversationQueues = sockets.map((socket) =>
        socketEventQueue(socket, 'conversation:update'),
      );
      const screenUpdateQueues = sockets.map((socket) =>
        socketEventQueue(socket, 'meeting:screen-share:update'),
      );
      const outsideShareEvents: unknown[] = [];
      sockets[2]!.on('meeting:screen-share:update', (update: unknown) =>
        outsideShareEvents.push(update),
      );
      const ready: ReturnType<typeof officeReadySchema.parse>[] = [];
      let privateMeetingZoneId: string | undefined;
      const pages: import('@playwright/test').Page[] = [];
      const browserErrors: string[] = [];
      let livekit: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let fixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let guard: ApplicationGuard | undefined;
      let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
      let retirementDirectory: string | undefined;

      const command = async (index: number, event: string, payload: object) =>
        officeCommandAckSchema.parse(
          await new Promise<unknown>((resolve) =>
            sockets[index]!.emit(
              event,
              { eventId: randomUUID(), officeEpoch: ready[0]!.snapshot.officeEpoch, payload },
              resolve,
            ),
          ),
        );
      const waitConversation = (
        index: number,
        conversationId: string | null,
        state: 'joining' | 'active',
        expectedParticipationIds?: readonly string[],
        expectedGeneration?: string,
      ) =>
        conversationQueues[index]!((raw) => {
          const parsed = conversationUpdateSchema.safeParse(raw);
          return (
            parsed.success &&
            parsed.data.kind === 'meeting' &&
            parsed.data.zoneId === privateMeetingZoneId &&
            (conversationId === null || parsed.data.conversationId === conversationId) &&
            (expectedGeneration === undefined || parsed.data.generation === expectedGeneration) &&
            (expectedParticipationIds === undefined ||
              parsed.data.participants
                .map(({ participationId }) => participationId)
                .sort()
                .join(':') === [...expectedParticipationIds].sort().join(':')) &&
            parsed.data.state === state
          );
        }).then((raw) => conversationUpdateSchema.parse(raw));
      const waitScreenUpdate = (index: number, conversationId: string, shareId: string | null) =>
        screenUpdateQueues[index]!((raw) => {
          const parsed = meetingScreenShareUpdateSchema.safeParse(raw);
          return (
            parsed.success &&
            parsed.data.conversationId === conversationId &&
            (shareId === null
              ? parsed.data.presentation === null
              : parsed.data.presentation?.shareId === shareId &&
                parsed.data.presentation.status === 'live')
          );
        }).then((raw) => meetingScreenShareUpdateSchema.parse(raw));
      let active!: ReturnType<typeof conversationUpdateSchema.parse>;

      try {
        for (const socket of sockets) {
          const readyEvent = nextSocketEvent<unknown>(socket, 'office:ready');
          await connectSocket(socket);
          ready.push(officeReadySchema.parse(await readyEvent));
        }

        const runtimeOffice = (
          app.get(OfficeRuntimeService) as unknown as {
            offices: Map<
              string,
              {
                map: {
                  layout?: Array<{
                    id: string;
                    templateId: string;
                    origin: { tx: number; ty: number };
                  }>;
                  layoutPreset?: Parameters<typeof getWorkspaceLayoutTemplate>[1];
                  geometry: { tileSize: number };
                };
                participants: Map<string, { publicState: { position: { x: number; y: number } } }>;
              }
            >;
          }
        ).offices.get(ready[0]!.officeId);
        if (!runtimeOffice?.map.layout)
          throw new Error('Expected the published private-office layout');
        const privateOffices = runtimeOffice.map.layout.filter(
          ({ templateId }) => templateId === 'private-office',
        );
        if (privateOffices.length < 2) throw new Error('Expected two published private offices');
        privateMeetingZoneId = privateOffices[0]!.id;
        const positionIn = (placement: (typeof privateOffices)[number]) => {
          const template = getWorkspaceLayoutTemplate(
            'private-office',
            runtimeOffice.map.layoutPreset,
            placement.origin,
          );
          const tile = {
            tx: placement.origin.tx + template.arrival.tx,
            ty: placement.origin.ty + template.arrival.ty,
          };
          return {
            x: (tile.tx + 0.5) * TILE_SIZE_PX,
            y: (tile.ty + 0.5) * TILE_SIZE_PX,
          };
        };
        // Keep the participants out of nearby pairing while this fixture places them in the
        // published rooms. Returning them to available uses the real presence event to trigger
        // reconciliation, so this assertion cannot consume the earlier spawn conversation.
        for (const index of [0, 1, 2])
          expect(await command(index, 'presence:update', { availability: 'away' })).toMatchObject({
            ok: true,
          });
        conversationQueues.forEach((queue) => queue.clear());
        const pairParticipationIds = [ready[0]!.participationId, ready[1]!.participationId];
        runtimeOffice.participants.get(ready[0]!.participationId)!.publicState.position =
          positionIn(privateOffices[0]!);
        runtimeOffice.participants.get(ready[1]!.participationId)!.publicState.position =
          positionIn(privateOffices[0]!);
        runtimeOffice.participants.get(ready[2]!.participationId)!.publicState.position =
          positionIn(privateOffices[1]!);

        for (const index of [0, 1])
          expect(
            await command(index, 'presence:update', { availability: 'available' }),
          ).toMatchObject({ ok: true });
        const runtime = app.get(OfficeRuntimeService);
        const pairPermitsAfterAdmission = runtime
          .proximityMediaPermits()
          .filter((permit) => pairParticipationIds.includes(permit.identity));
        expect(pairPermitsAfterAdmission.map(({ identity }) => identity).sort()).toEqual(
          [...pairParticipationIds].sort(),
        );
        const pairGenerations = [
          ...new Set(pairPermitsAfterAdmission.map(({ generation }) => generation)),
        ];
        expect(pairGenerations).toHaveLength(1);
        const pairGeneration = pairGenerations[0]!;
        expect(await command(2, 'presence:update', { availability: 'available' })).toMatchObject({
          ok: true,
        });
        const joiningEvents = [0, 1].map((index) =>
          waitConversation(index, null, 'joining', pairParticipationIds, pairGeneration),
        );
        const joining = await Promise.all(joiningEvents);
        expect(joining[0]!.conversationId).toBe(joining[1]!.conversationId);
        expect(joining[0]!.generation).toBe(joining[1]!.generation);
        expect(
          joining[0]!.participants.map(({ participationId }) => participationId).sort(),
        ).toEqual([ready[0]!.participationId, ready[1]!.participationId].sort());
        expect(
          runtime
            .proximityMediaPermits()
            .filter((permit) => permit.generation === joining[0]!.generation),
        ).toHaveLength(2);

        livekit = await startLiveKitFixture();
        fixture = await startViteMediaFixture();
        if (!liveMediaGuardPort) throw new Error('real media guard port is unavailable');
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-private-office-screen-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        guard = startApplicationGuard({
          apiBaseUrl: `http://127.0.0.1:${apiAddress.port}`,
          epoch: randomBytes(32).toString('hex'),
          host: '127.0.0.1',
          port: liveMediaGuardPort,
          retirementDirectory,
          sfuUpstream: `http://127.0.0.1:${livekit.signalingPort}`,
          origin: fixture.origin,
        });

        const policy = app.get(MediaPolicyService) as unknown as {
          installed?: {
            permits: Array<{
              generation: string;
              identity: string;
              version: number;
              sources: string[];
            }>;
          };
        };
        const installedPermit = (identity: string) =>
          policy.installed?.permits.find(
            (permit) =>
              permit.generation === joining[0]!.generation && permit.identity === identity,
          );
        const activeEvents = [0, 1].map((index) =>
          waitConversation(index, joining[0]!.conversationId, 'active', pairParticipationIds),
        );
        await vi.waitFor(
          () => {
            expect(
              policy.installed?.permits.filter(
                (permit) => permit.generation === joining[0]!.generation,
              ),
            ).toHaveLength(2);
            for (const member of ready.slice(0, 2))
              expect(installedPermit(member.participationId)?.sources).toEqual([
                'microphone',
                'camera',
              ]);
          },
          { timeout: 20000, interval: 50 },
        );
        active = (await Promise.all(activeEvents))[0]!;
        expect(active.mediaReady).toBe(true);

        const outsiderToken = await users[2]!.client.send(
          'post',
          `/api/conversations/${active.conversationId}/media-token`,
          {
            participationId: ready[2]!.participationId,
            conversationVersion: active.version,
          },
        );
        status(outsiderToken, 409);
        expect(outsiderToken.body.error.code).toBe('stale_version');
        expect(
          await command(2, 'meeting:screen-share:start', {
            conversationId: active.conversationId,
            conversationVersion: active.version,
            shareId: randomUUID(),
          }),
        ).toMatchObject({ ok: false, error: { code: 'unauthorized' } });

        const grants = await Promise.all(
          [0, 1].map(async (index) => {
            const response = await users[index]!.client.send(
              'post',
              `/api/conversations/${active.conversationId}/media-token`,
              {
                participationId: ready[index]!.participationId,
                conversationVersion: active.version,
              },
            );
            status(response, 200);
            const grant = mediaTokenResponseSchema.parse(response.body);
            const claims = await new TokenVerifier(livekitApiKey, livekitApiSecret).verify(
              grant.token,
              0,
            );
            expect(claims.video?.room).toBe(active.generation);
            expect(claims.video?.canPublishSources).toEqual(['microphone', 'camera']);
            return grant;
          }),
        );
        browser = await chromium.launch({
          headless: true,
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
          ],
        });
        const screenFixtureUrl = new URL(
          '/test/screen-share-media-fixture.html',
          fixture.url,
        ).toString();
        for (const [index, grant] of grants.entries()) {
          const page = await browser.newPage();
          pages.push(page);
          page.on('pageerror', (error) => browserErrors.push(`page ${index}: ${error.message}`));
          page.on('console', (message) => {
            if (message.type() === 'error') browserErrors.push(`page ${index}: ${message.text()}`);
          });
          await page.goto(screenFixtureUrl);
          await page.evaluate(
            (value) => window.postMessage({ ...value, kind: 'start' }, location.origin),
            { grant: { serverUrl: grant.serverUrl, token: grant.token } },
          );
          await page.waitForFunction(
            () => ['connected', 'error'].includes(window.__meetingScreenFixture.status),
            null,
            { timeout: 25000 },
          );
          expect(await page.evaluate(() => window.__meetingScreenFixture.status)).toBe('connected');
        }

        const roomService = new RoomServiceClient(
          `http://127.0.0.1:${livekit.signalingPort}`,
          livekitApiKey,
          livekitApiSecret,
        );
        const presenterName = active.participants.find(
          ({ participationId }) => participationId === ready[0]!.participationId,
        )!.displayName;
        const shareInDirection = async (presenterIndex: 0 | 1) => {
          const viewerIndex = presenterIndex === 0 ? 1 : 0;
          const shareId = randomUUID();
          expect(
            await command(presenterIndex, 'meeting:screen-share:start', {
              conversationId: active.conversationId,
              conversationVersion: active.version,
              shareId,
            }),
          ).toMatchObject({ ok: true });
          const presenterId = ready[presenterIndex]!.participationId;
          const runtimePermit = app
            .get(OfficeRuntimeService)
            .conversationMediaPermits()
            .find(
              (permit) =>
                permit.generation === active.generation && permit.identity === presenterId,
            );
          expect(runtimePermit?.sources).toContain('screen_share');
          try {
            await vi.waitFor(
              () => expect(installedPermit(presenterId)?.sources).toContain('screen_share'),
              { timeout: 15000, interval: 50 },
            );
          } catch (error) {
            throw new Error(
              JSON.stringify({
                runtimePermit,
                installedPermit: installedPermit(presenterId),
                guardMessages: guard?.messages,
                guardStderr: guard?.getStderr(),
              }),
              { cause: error },
            );
          }
          await pages[presenterIndex]!.waitForFunction(
            () => window.__meetingScreenFixture.permissions.includes('screen_share'),
            null,
            { timeout: 10000 },
          );
          await pages[presenterIndex]!.evaluate(() =>
            window.postMessage({ kind: 'publish-screen' }, location.origin),
          );
          await pages[presenterIndex]!.waitForFunction(
            () => window.__meetingScreenFixture.screenPublished,
            null,
            { timeout: 10000 },
          );
          const liveStateEvents = [0, 1].map((index) =>
            screenUpdateQueues[index]!((raw) => {
              const parsed = meetingScreenShareUpdateSchema.safeParse(raw);
              return (
                parsed.success &&
                parsed.data.conversationId === active.conversationId &&
                parsed.data.presentation?.shareId === shareId &&
                parsed.data.presentation.status === 'live'
              );
            }).then((raw) => meetingScreenShareUpdateSchema.parse(raw)),
          );
          expect(
            await command(presenterIndex, 'meeting:screen-share:confirm', {
              conversationId: active.conversationId,
              shareId,
            }),
          ).toMatchObject({ ok: true });
          const liveStates = await Promise.all(liveStateEvents);
          const presentation = liveStates[viewerIndex]!.presentation;
          expect(presentation).toMatchObject({ shareId, status: 'live' });
          await pages[viewerIndex]!.evaluate(
            ({ presentation, presenterName }) =>
              window.postMessage(
                { kind: 'viewer-state', presentation, presenterName },
                location.origin,
              ),
            { presentation, presenterName },
          );
          await pages[viewerIndex]!.waitForFunction(
            (identity) => window.__meetingScreenFixture.remoteScreenOwners.includes(identity),
            ready[presenterIndex]!.participationId,
            { timeout: 15000 },
          );
          await pages[viewerIndex]!.waitForFunction(() => {
            const video = document.querySelector('.meeting-screen-share-video');
            return Boolean(
              video?.srcObject?.getVideoTracks().some((track) => track.readyState === 'live') &&
              video.videoWidth > 0,
            );
          });
          expect(await roomService.listParticipants(active.generation)).toHaveLength(2);
          expect(outsideShareEvents).toEqual([]);
          return { shareId, viewerIndex, presenterIndex };
        };

        const stopShare = async (share: Awaited<ReturnType<typeof shareInDirection>>) => {
          const stoppedEvents = [0, 1].map((index) =>
            waitScreenUpdate(index, active.conversationId, null),
          );
          await pages[share.presenterIndex]!.evaluate(() =>
            window.postMessage({ kind: 'stop-screen' }, location.origin),
          );
          expect(
            await command(share.presenterIndex, 'meeting:screen-share:stop', {
              conversationId: active.conversationId,
              shareId: share.shareId,
            }),
          ).toMatchObject({ ok: true });
          await Promise.all(stoppedEvents);
          await pages[share.viewerIndex]!.waitForFunction(
            (identity) => !window.__meetingScreenFixture.remoteScreenOwners.includes(identity),
            ready[share.presenterIndex]!.participationId,
            { timeout: 10000 },
          );
          await pages[share.viewerIndex]!.evaluate(
            (name) =>
              window.postMessage(
                { kind: 'viewer-state', presentation: null, presenterName: name },
                location.origin,
              ),
            presenterName,
          );
          await pages[share.viewerIndex]!.waitForFunction(
            () => !window.__meetingScreenFixture.viewerPresent,
            null,
            { timeout: 5000 },
          );
          await vi.waitFor(
            () =>
              expect(
                installedPermit(ready[share.presenterIndex]!.participationId)?.sources,
              ).toEqual(['microphone', 'camera']),
            { timeout: 15000, interval: 50 },
          );
        };

        await stopShare(await shareInDirection(0));
        await stopShare(await shareInDirection(1));
        expect(outsideShareEvents).toEqual([]);
        expect(browserErrors).toEqual([]);
      } finally {
        for (const page of pages) await page.close().catch(() => undefined);
        if (browser) await browser.close();
        if (guard) await stopApplicationGuard(guard);
        if (fixture) await fixture.stop();
        if (livekit) await livekit.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        for (const socket of sockets) socket.disconnect();
      }
    },
    240000,
  );
});

describe('authoritative room audio isolation', () => {
  it.skipIf(!runLiveMediaFixture)(
    'isolates adjacent room meetings from doorway and wall outsiders and cuts off exited or revoked receivers',
    async () => {
      const users: Awaited<ReturnType<typeof account>>[] = [];
      for (let index = 0; index < 6; index += 1) users.push(await account());
      const workspaceId = await workspace(users[0]!);
      for (const member of users.slice(1)) await join(users[0]!, workspaceId, member);
      const tickets = await Promise.all(users.map((user) => issueTicket(user, workspaceId)));
      const sockets = tickets.map(({ ticket }) =>
        officeSocket({ ticket, protocolVersion: OFFICE_PROTOCOL_VERSION }),
      );
      let livekit: Awaited<ReturnType<typeof startLiveKitFixture>> | undefined;
      let fixture: Awaited<ReturnType<typeof startViteMediaFixture>> | undefined;
      let guard: ApplicationGuard | undefined;
      let retirementDirectory: string | undefined;
      const mediaClients: ApplicationMediaClient[] = [];
      try {
        const ready: ReturnType<typeof officeReadySchema.parse>[] = [];
        for (const socket of sockets) {
          const notice = nextSocketEvent<unknown>(socket, 'office:ready');
          await connectSocket(socket);
          ready.push(officeReadySchema.parse(await notice));
        }
        const officeId = ready[0]!.officeId;
        const runtime = app.get(OfficeRuntimeService);
        const map = trustedOfficeMap(vivoManifest.mapVersion)!;
        const rooms = VIVO_GEOMETRY.zones.filter((zone) => zone.kind === 'meeting');
        // Pick two genuinely adjacent rooms from the installed map, rather than synthetic rooms.
        const adjacent = rooms.flatMap((a) =>
          rooms
            .filter(
              (b) =>
                a.zoneId !== b.zoneId &&
                a.bounds.tx === b.bounds.tx &&
                a.bounds.width === b.bounds.width &&
                a.bounds.ty + a.bounds.height === b.bounds.ty,
            )
            .map((b) => [a, b] as const),
        )[0];
        if (!adjacent) throw new Error('Expected adjacent trusted meeting rooms');
        const [roomA, roomB] = adjacent;
        const inside = (zone: typeof roomA, tile: { tx: number; ty: number }) =>
          tile.tx >= zone.bounds.tx &&
          tile.tx < zone.bounds.tx + zone.bounds.width &&
          tile.ty >= zone.bounds.ty &&
          tile.ty < zone.bounds.ty + zone.bounds.height;
        const free = (tile: { tx: number; ty: number }) =>
          map.validated.isReachable(tile) &&
          !map.seats.some((seat) => seat.tile.tx === tile.tx && seat.tile.ty === tile.ty);
        const tilesIn = (zone: typeof roomA) =>
          Array.from({ length: zone.bounds.width * zone.bounds.height }, (_, index) => ({
            tx: zone.bounds.tx + (index % zone.bounds.width),
            ty: zone.bounds.ty + Math.floor(index / zone.bounds.width),
          })).filter(free);
        const boundary = tilesIn(roomA).flatMap((tile) =>
          [
            { tx: tile.tx - 1, ty: tile.ty },
            { tx: tile.tx + 1, ty: tile.ty },
            { tx: tile.tx, ty: tile.ty - 1 },
            { tx: tile.tx, ty: tile.ty + 1 },
          ]
            .filter((outside) => free(outside) && !rooms.some((zone) => inside(zone, outside)))
            .map((outside) => ({ tile, outside })),
        );
        const doorway = boundary.find(({ tile, outside }) =>
          canStep(tile, outside, map.validated.bounds, map.validated.collision),
        );
        if (!doorway) throw new Error('Expected a reachable doorway');
        const wall = boundary.find(
          ({ tile, outside }) =>
            !canStep(tile, outside, map.validated.bounds, map.validated.collision) &&
            Math.hypot(outside.tx - doorway.outside.tx, outside.ty - doorway.outside.ty) <= 2,
        );
        if (!wall) throw new Error('Expected a reachable exterior wall beside the doorway');
        const office = (
          runtime as unknown as {
            offices: Map<
              string,
              {
                participants: Map<
                  string,
                  {
                    publicState: { position: { x: number; y: number } };
                  }
                >;
              }
            >;
          }
        ).offices.get(officeId)!;
        const nextUpdate = sockets.map((socket) => socketEventQueue(socket, 'conversation:update'));
        const place = (index: number, tile: { tx: number; ty: number }) => {
          // Arrange authoritative positions; navigation itself has separate movement tests.
          office.participants.get(ready[index]!.participationId)!.publicState.position = {
            x: tile.tx * 32 + 16,
            y: tile.ty * 32 + 16,
          };
        };
        place(0, doorway.tile);
        place(
          1,
          tilesIn(roomA).find(
            (tile) => tile.tx !== doorway.tile.tx || tile.ty !== doorway.tile.ty,
          )!,
        );
        place(2, tilesIn(roomB)[0]!);
        place(3, tilesIn(roomB)[1]!);
        place(4, doorway.outside);
        place(5, doorway.outside);
        livekit = await startLiveKitFixture();
        fixture = await startViteMediaFixture();
        retirementDirectory = await mkdtemp(resolve(tmpdir(), 'gather-room-audio-'));
        const apiAddress = app.getHttpServer().address() as AddressInfo;
        guard = startApplicationGuard({
          apiBaseUrl: `http://127.0.0.1:${apiAddress.port}`,
          epoch: 'b'.repeat(64),
          host: '127.0.0.1',
          port: liveMediaGuardPort!,
          retirementDirectory,
          sfuUpstream: `http://127.0.0.1:${livekit.signalingPort}`,
          origin: fixture.origin,
        });
        await waitForGuardMessage(
          guard,
          (message) => message.kind === 'ack',
          'room policy installation',
        );
        const active = await Promise.all(
          [0, 2, 4].map(async (index) =>
            conversationUpdateSchema.parse(
              await nextUpdate[index]!((raw) => {
                const parsed = conversationUpdateSchema.safeParse(raw);
                return (
                  parsed.success &&
                  parsed.data.state === 'active' &&
                  parsed.data.participants.length === 2
                );
              }),
            ),
          ),
        );
        expect(new Set(active.map((conversation) => conversation.generation)).size).toBe(3);
        const grantFor = async (index: number, conversation: (typeof active)[number]) => {
          const response = await users[index]!.client.send(
            'post',
            `/api/conversations/${conversation.conversationId}/media-token`,
            {
              participationId: ready[index]!.participationId,
              conversationVersion: conversation.version,
            },
          );
          status(response, 200);
          return {
            ...mediaTokenResponseSchema.parse(response.body),
            identity: ready[index]!.participationId,
          };
        };
        const grants = await Promise.all(
          active.map((conversation, pair) =>
            Promise.all([pair * 2, pair * 2 + 1].map((index) => grantFor(index, conversation))),
          ),
        );
        for (const pairGrants of grants) {
          const client = startApplicationMediaClient({
            fixtureUrl: fixture.url,
            grants: pairGrants,
          });
          mediaClients.push(client);
          const connected = await waitForApplicationMediaMessage(
            client,
            (message) => message['kind'] === 'connected',
            'isolated pair decoded audio',
          );
          const observations = connected['observations'] as Array<{
            remoteIdentities: string[];
            remoteTrackIdentities: string[];
            activeAudioSamples: number;
            decodedAudioSamples: number;
          }>;
          observations.forEach((observation, index) => {
            const expected = [pairGrants[index === 0 ? 1 : 0]!.identity];
            expect(observation.remoteIdentities).toEqual(expected);
            expect(observation.remoteTrackIdentities).toEqual(expected);
            expect(observation.activeAudioSamples).toBeGreaterThanOrEqual(10);
            expect(observation.decodedAudioSamples).toBeGreaterThan(0);
          });
        }
        const assertAdvancing = async (client: ApplicationMediaClient) => {
          const baseline = client.messages.length;
          client.send({ kind: 'expect-audio-advancing' });
          await vi.waitFor(
            () => {
              const report = client.messages
                .slice(baseline)
                .find((message) => message['kind'] === 'audio-advancing');
              expect(report).toBeDefined();
              expect(
                (report!['decodedAudioSampleDeltas'] as number[]).every((delta) => delta > 0),
              ).toBe(true);
            },
            { timeout: 5000, interval: 50 },
          );
        };
        const denyOutsiders = async () => {
          for (const index of [4, 5]) {
            for (const conversation of active.slice(0, 2)) {
              status(
                await users[index]!.client.send(
                  'post',
                  `/api/conversations/${conversation.conversationId}/media-token`,
                  {
                    participationId: ready[index]!.participationId,
                    conversationVersion: conversation.version,
                  },
                ),
                409,
              );
            }
          }
          // All three pairs remain active at the same time, with exactly their own peer tracks.
          await Promise.all(mediaClients.map(assertAdvancing));
        };
        await denyOutsiders();
        place(4, wall.outside);
        place(5, wall.outside);
        runtime.reconcileProximity(officeId);
        await denyOutsiders();

        // Do not stop either browser: the media guard must cut off already connected receivers.
        mediaClients[0]!.send({ kind: 'expect-server-cutoff' });
        place(1, doorway.outside);
        runtime.reconcileProximity(officeId);
        const cutoffA = await waitForApplicationMediaMessage(
          mediaClients[0]!,
          (message) => message['kind'] === 'server-cutoff',
          'real room exit cutoff',
        );
        expect(cutoffA['stable']).toBe(true);
        expect(cutoffA['cutoffMs']).toBeLessThanOrEqual(8000);
        status(
          await users[1]!.client.send(
            'post',
            `/api/conversations/${active[0]!.conversationId}/media-token`,
            {
              participationId: ready[1]!.participationId,
              conversationVersion: active[0]!.version,
            },
          ),
          409,
        );
        const replay = async (token: string) => {
          const url = new URL(`http://127.0.0.1:${liveMediaGuardPort}/rtc/v1/validate`);
          url.searchParams.set('access_token', token);
          url.searchParams.set(
            'join_request',
            Buffer.from(JSON.stringify({ protocol: 12 })).toString('base64url'),
          );
          return fetch(url, { headers: { Origin: fixture!.origin } });
        };
        expect((await replay(grants[0]![1]!.token)).status).toBe(403);
        await assertAdvancing(mediaClients[1]!);

        mediaClients[1]!.send({ kind: 'expect-server-cutoff' });
        const admissionEnded = nextSocketEvent<Record<string, unknown>>(
          sockets[3]!,
          'office:access-ended',
        );
        status(
          await users[0]!.client.send(
            'delete',
            `/api/workspaces/${workspaceId}/members/${users[3]!.id}`,
          ),
          200,
        );
        await expect(admissionEnded).resolves.toMatchObject({ reason: 'authorization_ended' });
        const cutoffB = await waitForApplicationMediaMessage(
          mediaClients[1]!,
          (message) => message['kind'] === 'server-cutoff',
          'real room admission revocation cutoff',
        );
        expect(cutoffB['stable']).toBe(true);
        expect(cutoffB['cutoffMs']).toBeLessThanOrEqual(8000);
        expect((await replay(grants[1]![1]!.token)).status).toBe(403);
        await assertAdvancing(mediaClients[2]!);

        sockets[1]!.disconnect();
        await vi.waitFor(() =>
          expect(office.participants.has(ready[1]!.participationId)).toBe(false),
        );
        const freshTicket = await issueTicket(users[1]!, workspaceId);
        const freshSocket = officeSocket({
          ticket: freshTicket.ticket,
          protocolVersion: OFFICE_PROTOCOL_VERSION,
        });
        sockets.push(freshSocket);
        const freshReadyNotice = nextSocketEvent<unknown>(freshSocket, 'office:ready');
        await connectSocket(freshSocket);
        const fresh = officeReadySchema.parse(await freshReadyNotice);
        expect(fresh.participationId).not.toBe(ready[1]!.participationId);
        status(
          await users[1]!.client.send(
            'post',
            `/api/conversations/${active[0]!.conversationId}/media-token`,
            {
              participationId: fresh.participationId,
              conversationVersion: active[0]!.version,
            },
          ),
          409,
        );
        console.info(
          'Issue #31 room media evidence:',
          JSON.stringify({
            simultaneousPairs: 3,
            adjacentRooms: [roomA.zoneId, roomB.zoneId],
            outsiderLocations: ['doorway', 'wall'],
            exitCutoffMs: cutoffA['cutoffMs'],
            revocationCutoffMs: cutoffB['cutoffMs'],
            retiredTokensRejected: true,
            reconnectAdmissionRetained: false,
          }),
        );
      } finally {
        for (const client of mediaClients) await stopApplicationMediaClient(client);
        if (guard) await stopApplicationGuard(guard);
        if (fixture) await fixture.stop();
        if (livekit) await livekit.stop();
        if (retirementDirectory) await rm(retirementDirectory, { recursive: true, force: true });
        for (const socket of sockets) socket.disconnect();
      }
    },
    180000,
  );
});
