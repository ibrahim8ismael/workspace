/** Experimental guard process; supports the authenticated application-policy integration fixture. */
import { TokenVerifier } from '../../apps/api/node_modules/livekit-server-sdk/dist/AccessToken.js';
import { createSignalingGuard } from './signaling-guard.mjs';
import { performance } from 'node:perf_hooks';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { sourceGrantsAllowed } from './source-grants.mjs';
import { applicationTokenAllowed } from './application-token-authorization.mjs';
import { PermitState } from './permit-state.mjs';
import { pullPolicy } from './policy-pull.mjs';
import { RetirementStore } from './retirement-store.mjs';
import { retireSfuGeneration as retireRoomGeneration } from './sfu-generation-retirement.mjs';
import { reconcileSfuStableRoster } from './sfu-stable-roster-reconciliation.mjs';
import { RoomServiceClient } from '../../apps/api/node_modules/livekit-server-sdk/dist/RoomServiceClient.js';
const { CP07_KEY, CP07_SECRET, CP07_ORIGIN, CP07_RETIREMENTS } = process.env;
if (!CP07_KEY || !CP07_SECRET || !CP07_ORIGIN || !CP07_RETIREMENTS)
  throw new Error('missing fixture configuration');
const verifier = new TokenVerifier(CP07_KEY, CP07_SECRET);
const policyEnabled = Boolean(process.env.CP07_POLICY_ENDPOINT);
const applicationPolicy = process.env.CP07_APPLICATION_POLICY === '1';
if (
  applicationPolicy &&
  (!policyEnabled || !process.env.CP07_POLICY_ACK_ENDPOINT || !process.env.CP07_SFU_UPSTREAM)
)
  throw new Error('application media policy requires pull and installation-ACK endpoints');
const roomService = applicationPolicy
  ? new RoomServiceClient(process.env.CP07_SFU_UPSTREAM, CP07_KEY, CP07_SECRET, {
      requestTimeout: 1000,
      failover: false,
    })
  : null;
const epoch = process.env.CP07_GUARD_EPOCH;
if (!/^[a-f0-9]{64}$/.test(epoch ?? '')) throw new Error('missing unique guard boot epoch');
const permits = new PermitState(
  epoch,
  () => performance.now(),
  new RetirementStore(CP07_RETIREMENTS),
);
let pulling = false;
async function retireSfuGeneration(generation) {
  if (!roomService) return false;
  const result = await retireRoomGeneration({ roomService, generation, timeoutMs: 3000 });
  process.stdout.write(
    JSON.stringify({
      kind: result.retired ? 'retired' : 'retirement_pending',
      generation,
      participants: result.retired ? 0 : 'unknown_or_nonzero',
      durationMs: result.durationMs,
    }) + '\n',
  );
  return result.retired;
}
async function reconcileSfuRoomPermissions(generation, permits) {
  if (!roomService) return false;
  const result = await reconcileSfuStableRoster({ roomService, generation, permits });
  process.stdout.write(
    JSON.stringify({
      kind: result.reconciled ? 'room_policy_reconciled' : 'room_policy_pending',
      generation,
      participants: result.removed,
      permissionsUpdated: result.permissionsUpdated,
      durationMs: result.durationMs,
    }) + '\n',
  );
  return result.reconciled;
}
const pull = async () => {
  if (!policyEnabled || pulling) return;
  pulling = true;
  let leaseStarted;
  try {
    await pullPolicy({
      endpoint: process.env.CP07_POLICY_ENDPOINT,
      ackEndpoint: process.env.CP07_POLICY_ACK_ENDPOINT,
      key: process.env.CP07_POLICY_KEY,
      state: permits,
      onRequest: () => {
        if (process.env.CP07_LEASE_PATH)
          leaseStarted = Math.floor(
            Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0]) * 1000,
          );
      },
      onVerified: ({ nonce, sequence }) =>
        process.stdout.write(JSON.stringify({ kind: 'expect', nonce, version: sequence }) + '\n'),
      installPolicy: applicationPolicy
        ? (snapshot) =>
            permits.installWithRetirement(
              snapshot,
              retireSfuGeneration,
              reconcileSfuRoomPermissions,
            )
        : undefined,
      onInstalled: ({ nonce, sequence }) => {
        if (process.env.CP07_LEASE_PATH) {
          const path = process.env.CP07_LEASE_PATH;
          writeFileSync(
            path + '.tmp',
            process.env.CP07_SFU_EPOCH + ' ' + (leaseStarted + 5000) + '\n',
            { mode: 0o600 },
          );
          renameSync(path + '.tmp', path);
        }
        process.stdout.write(
          JSON.stringify({ kind: 'ack', epoch, nonce, sequence, version: sequence }) + '\n',
        );
      },
    });
  } finally {
    pulling = false;
  }
};
if (policyEnabled) {
  await pull();
  setInterval(pull, 500);
}

const guard = createSignalingGuard({
  upstream: process.env.CP07_SFU_UPSTREAM ?? 'http://127.0.0.1:7880',
  origin: CP07_ORIGIN,
  authorize: async (token) => {
    const claims = await verifier.verify(token, 0);
    const retired = new RetirementStore(CP07_RETIREMENTS);
    if (applicationPolicy) return applicationTokenAllowed(claims, permits, retired);
    const fixtureIdentityAllowed =
      (claims.video?.room === 'cutoff-fixture' && ['publisher', 'receiver'].includes(claims.sub)) ||
      (process.env.CP07_COMPANIES === '1' &&
        claims.video?.room === 'company-b-fixture' &&
        ['publisher-b', 'receiver-b'].includes(claims.sub));
    return (
      claims.video?.roomJoin === true &&
      fixtureIdentityAllowed &&
      !retired.has(claims.video.room) &&
      sourceGrantsAllowed(claims, policyEnabled ? permits : undefined) &&
      (!policyEnabled ||
        permits.allows({
          generation: claims.video.room,
          identity: claims.sub,
          room: claims.video.room,
          version: 1,
          source: 'microphone',
        }))
    );
  },
});
const guardPort = Number(process.env.CP07_GUARD_PORT ?? 7885);
const guardHost = process.env.CP07_GUARD_HOST ?? '0.0.0.0';
if (!Number.isInteger(guardPort) || guardPort < 1 || guardPort > 65535)
  throw new Error('invalid guard listen port');
guard.server.listen(guardPort, guardHost);
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, () => {
    guard.close();
    process.exit(0);
  });
