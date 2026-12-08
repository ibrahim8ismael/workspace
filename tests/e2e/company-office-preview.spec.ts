import { readFileSync } from 'node:fs';
import type { OfficeBootstrapResponse, OfficeDesk, SpaceMessage } from '@gather/contracts';
import { mapManifestSchema } from '../../packages/contracts/dist/index.js';
import { expect, test } from '@playwright/test';
import { OFFICE_PROTOCOL_VERSION } from '../../packages/contracts/dist/versions.js';
import { VIVO_DESK_SEATS, VIVO_GEOMETRY } from '../../packages/world/dist/index.js';

const account = {
  id: '0d6c9f3e-4a2f-46cc-a66a-5f10d61c72ea',
  email: 'e2e@example.test',
  displayName: 'E2E Person',
  verifiedAt: '2026-11-09T00:00:00.000Z',
};
const anotherAccount = {
  ...account,
  id: '4d6c9f3e-4a2f-46cc-a66a-5f10d61c72ea',
  email: 'another-account@example.test',
};
const workspace = {
  id: '7b839c68-a211-48f2-a38f-d15e7558a4ea',
  name: 'E2E Company',
  slug: 'e2e-company',
  role: 'owner',
  memberCount: 2,
};
const officeId = 'df92b3ad-d3e9-430d-82f5-6e91cbe9dfe2';
const participationId = '8f34d8de-bddb-489d-9cde-f03f1a98b68e';
const teammateParticipationId = '41bbf5d6-37d7-4468-9892-9776ff19e008';
const proximityConversationId = 'd65d5a55-c917-448b-a203-1a226bc76319';
const proximityGeneration = 'a371c42a-aa7d-4082-ad22-74e1816af053';
const meetingConversationId = 'c720f217-923e-43c6-9a44-95d34d8055c9';
const meetingGeneration = '10e9c483-bd4a-45af-a1d4-4bf419e86055';
const meetingZoneId = 'vivo-e2e-meeting-room';
const officeEpoch = '668bde07-cc48-4623-a58c-2efbc8ac21d5';
const mapVersion = 'vivo-v1-0208da25a5cdc4cbb4036ae04a5bb8796962752a3d84de24961ebc15d8038e7b';
const fixtureMeetingZone = VIVO_GEOMETRY.zones.find((zone) => zone.kind === 'meeting');
if (!fixtureMeetingZone) throw new Error('Vivo map fixture needs a meeting room.');
const fixtureMeetingBounds = fixtureMeetingZone.bounds;
const fixtureMeetingCenter = {
  x: (fixtureMeetingBounds.tx + fixtureMeetingBounds.width / 2) * VIVO_GEOMETRY.tileSize,
  y: (fixtureMeetingBounds.ty + fixtureMeetingBounds.height / 2) * VIVO_GEOMETRY.tileSize,
};
const officeManifest: OfficeBootstrapResponse['manifest'] = {
  formatVersion: 1,
  mapId: 'vivo',
  mapVersion,
  contentHash: '0208da25a5cdc4cbb4036ae04a5bb8796962752a3d84de24961ebc15d8038e7b',
  coordinateUnits: 'pixels',
  tileSize: 32,
  bounds: { width: 1664, height: 1600 },
  spawn: { x: 656, y: 1264 },
  geometryPath: `/maps/${mapVersion}.json`,
  assetManifestVersion:
    'vivo-art-v1-cfbbea6919ccb8327b9ea370f2a5bf911d7bc76c328b51789da04d932bb417fb',
};
const sessionStart = Date.now();
const session = {
  id: 'f53b45ad-403c-4e68-82a4-f631313bc94b',
  current: true,
  createdAt: new Date(sessionStart - 60_000).toISOString(),
  absoluteExpiresAt: new Date(sessionStart + 2 * 60 * 60_000).toISOString(),
  idleExpiresAt: new Date(sessionStart + 60 * 60_000).toISOString(),
};
const requestId = 'dbe6efea-048d-4b34-9111-d43880daf189';

test.describe.configure({ retries: process.env['CI'] ? 1 : 0 });

test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

test('mocked-API UI E2E: sign in, open the company preview, and return cleanly', async ({
  page,
}) => {
  // This scenario reloads and rejoins several offices on shared CI runners.
  test.setTimeout(180_000);
  // This test mocks signaling; supply a silent synthetic capture track without device access.
  await page.addInitScript(() => {
    const captures: MediaStream[] = [];
    Object.assign(window, { __entryCaptures: captures });
    let resolveCapture: (() => void) | undefined;
    const microphoneTest = {
      holdNext: false,
      denyNext: false,
      requests: 0,
      release: () => resolveCapture?.(),
    };
    Object.assign(window, { __microphoneTest: microphoneTest });
    const nativeCapture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (constraints?.video) {
        if (constraints.audio) throw new Error('Camera setup must request video only');
        const stream = await nativeCapture(constraints);
        captures.push(stream);
        return stream;
      }
      microphoneTest.requests += 1;
      if (microphoneTest.denyNext) {
        microphoneTest.denyNext = false;
        throw new DOMException('Denied', 'NotAllowedError');
      }
      if (microphoneTest.holdNext) {
        microphoneTest.holdNext = false;
        await new Promise<void>((resolve) => {
          resolveCapture = resolve;
        });
      }
      const context = new AudioContext();
      const stream = context.createMediaStreamDestination().stream;
      captures.push(stream);
      return stream;
    };
  });
  let authenticated = false;
  let fixtureWorkspaceId = workspace.id;
  let fixtureOfficeId = officeId;
  let signedInAccount = account;
  let workspaceName = workspace.name;
  let workspaceRevision = 0;
  let conflictNextRename = false;
  let workspaceRoomCount = 5;
  let inviteLink: { status: string; generation: string | null; url?: string; expiresAt?: string } =
    {
      status: 'inactive',
      generation: null,
    };
  const { seatId, label, tile, claimArea } = VIVO_DESK_SEATS[0]!;
  const desk = { seatId, label, tile, claimArea };
  const claimId = 'abe80cf0-a5ea-4ff2-8c02-6665486e041a';
  let deskState: OfficeDesk = { ...desk, status: 'available' };
  let failDeskAvailability = true;
  let setOfficePosition: ((position: { x: number; y: number }) => void) | undefined;
  let setTeammateNearby: ((nearby: boolean) => void) | undefined;
  const unexpectedApiCalls: string[] = [];
  const officeEvents: string[] = [];
  const meetingInviteRequests: Array<{ targetParticipationId?: string; zoneId?: string }> = [];
  type MovementInput = { dx: number; dy: number; waypoint?: { tx: number; ty: number } };
  const movementInputs: MovementInput[] = [];
  const isStopInput = ({ dx, dy, waypoint }: MovementInput) => dx === 0 && dy === 0 && !waypoint;
  const waitForStopAfter = async (inputCount: number) => {
    const stopIndex = () =>
      movementInputs.findIndex((input, index) => index >= inputCount && isStopInput(input));
    await expect
      .poll(stopIndex, { message: 'Opening the dialog should stop movement' })
      .toBeGreaterThanOrEqual(inputCount);
    return stopIndex();
  };
  const movementInputWaiters: Array<() => void> = [];
  const waitForMovementInput = () =>
    new Promise<void>((resolve, reject) => {
      const waiter = () => {
        clearTimeout(timeout);
        resolve();
      };
      const timeout = setTimeout(() => {
        const index = movementInputWaiters.indexOf(waiter);
        if (index >= 0) movementInputWaiters.splice(index, 1);
        reject(new Error('Timed out waiting for a movement input'));
      }, 5_000);
      movementInputWaiters.push(waiter);
    });
  const sentOfficeMessages: Array<{ clientMessageId: string; text: string }> = [];
  const mediaTokenRequests: Array<{ participationId: string; conversationVersion: number }> = [];
  const meetingMediaTokenRequests: Array<{
    participationId: string;
    conversationVersion: number;
  }> = [];
  let liveKitSocketAttempts = 0;
  let teammateNearby = false;
  let workspaceRole = 'owner';
  let activeManifest = officeManifest;
  let failNextOfficeMessage = true;
  const officeHistory = [
    {
      id: 'c8f3e6ec-0fc0-47f0-9270-a05ad980c5a7',
      senderId: '41bbf5d6-37d7-4468-9892-9776ff19e008',
      senderName: 'Office Teammate',
      text: 'Welcome to the team chat',
      createdAt: '2026-11-10T17:00:00.000Z',
    },
  ];
  let generalMessageHistoryRequests = 0;
  let reconnectedGeneralMessageHistoryRequests = 0;
  let readyOfficeConnections = 0;
  let olderHistoryRequests = 0;
  const historyCursor = 'b2xkZXI';
  const olderOfficeMessages = Array.from({ length: 100 }, (_, index) => ({
    ...officeHistory[0]!,
    id: crypto.randomUUID(),
    text: `Earlier team message ${index + 1}`,
    createdAt: new Date(
      Date.parse(officeHistory[0]!.createdAt) - (100 - index) * 1000,
    ).toISOString(),
    scope: { kind: 'channel', id: 'general' },
  }));
  let finishDirectSend: (() => void) | undefined;
  const scopedHistory: Record<string, SpaceMessage[]> = {};
  let officeBootstrapRequests = 0;
  let officeTicketRequests = 0;
  let holdReconnectTicket: Promise<void> | undefined;
  let officeConnections = 0;
  let officeServerSocket: import('@playwright/test').WebSocketRoute | undefined;
  let setOfficeStateVersion: ((version: number) => void) | undefined;
  let setInvitationTeammate: ((availability: 'available' | 'busy' | null) => void) | undefined;
  let holdNextMediaSocket = false;
  let heldLiveKitSocketClosed = false;
  let interruptOfficeConnection: (() => Promise<void>) | undefined;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });

    if (path === `/api/workspaces/${fixtureWorkspaceId}/invite-link`) {
      if (method === 'GET') return json(inviteLink);
      expect(request.headers()['idempotency-key']).toBeTruthy();
      expect(request.postDataJSON()).toEqual({ expectedGeneration: inviteLink.generation });
      if (method === 'PUT') {
        const generation = crypto.randomUUID();
        inviteLink = {
          status: 'active',
          generation,
          url: `http://127.0.0.1:4175/invitations/join#token=${generation.replaceAll('-', '').padEnd(43, 'A')}`,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        };
      } else if (method === 'DELETE') {
        inviteLink = { status: 'disabled', generation: inviteLink.generation };
      }
      return json(inviteLink);
    }
    if (method === 'PATCH' && path === `/api/workspaces/${fixtureWorkspaceId}`) {
      expect(request.headers()['idempotency-key']).toBeTruthy();
      const body = request.postDataJSON() as { name: string; expectedRevision: number };
      expect(body.expectedRevision).toBe(workspaceRevision);
      if (conflictNextRename) {
        conflictNextRename = false;
        workspaceName = 'E2E Updated Elsewhere';
        workspaceRevision += 1;
        return json(
          {
            error: {
              code: 'revision_conflict',
              message: 'revision_conflict',
              requestId,
            },
          },
          409,
        );
      }
      workspaceName = body.name;
      workspaceRevision += 1;
      return json({
        message: 'Space name updated.',
        name: workspaceName,
        revision: workspaceRevision,
      });
    }
    if (
      method === 'PATCH' &&
      path === `/api/workspaces/${fixtureWorkspaceId}/offices/${fixtureOfficeId}/rooms`
    ) {
      expect(request.headers()['idempotency-key']).toBeTruthy();
      const body = request.postDataJSON() as { roomCount: number; expectedRevision: number };
      expect(body.expectedRevision).toBe(workspaceRevision);
      workspaceRoomCount = body.roomCount;
      workspaceRevision += 1;
      return json({
        message: 'Office room count updated.',
        roomCount: workspaceRoomCount,
        revision: workspaceRevision,
      });
    }

    if (method === 'GET' && path === '/api/auth/csrf') return json({ csrfToken: 'A'.repeat(43) });
    if (method === 'GET' && path === '/api/auth/me')
      return authenticated
        ? json({ account: signedInAccount })
        : json({ error: { code: 'unauthorized', message: 'unauthorized', requestId } }, 401);
    if (method === 'POST' && path === '/api/auth/login') {
      const { email } = request.postDataJSON() as { email: string };
      expect([account.email, anotherAccount.email]).toContain(email);
      signedInAccount = email === anotherAccount.email ? anotherAccount : account;
      authenticated = true;
      return json({ account: signedInAccount, csrfToken: 'B'.repeat(43) });
    }
    if (method === 'POST' && path === '/api/auth/logout') {
      authenticated = false;
      return json({ message: 'Signed out.' });
    }
    if (method === 'GET' && path === '/api/auth/sessions')
      return authenticated ? json({ sessions: [session] }) : json({}, 401);
    if (method === 'GET' && path === '/api/workspaces/deletions')
      return authenticated ? json({ deletions: [] }) : json({}, 401);
    if (method === 'GET' && (path === '/api/workspaces' || path === '/api/workspaces/owned'))
      return authenticated
        ? json({ workspaces: [{ ...workspace, id: fixtureWorkspaceId, name: workspaceName }] })
        : json({}, 401);
    if (method === 'GET' && path === `/api/workspaces/${fixtureWorkspaceId}`)
      return authenticated
        ? json({
            workspace: {
              ...workspace,
              id: fixtureWorkspaceId,
              name: workspaceName,
              officeId: fixtureOfficeId,
              revision: workspaceRevision,
              roomCount: workspaceRoomCount,
              role: workspaceRole,
            },
          })
        : json({}, 401);
    if (method === 'GET' && path === `/api/workspaces/${fixtureWorkspaceId}/members`)
      return json({
        members: [
          {
            userId: signedInAccount.id,
            displayName: signedInAccount.displayName,
            role: 'owner',
            joinedAt: '2026-11-09T00:00:00.000Z',
          },
          {
            userId: '41bbf5d6-37d7-4468-9892-9776ff19e008',
            displayName: 'Office Teammate',
            role: 'member',
            joinedAt: '2026-11-09T00:00:00.000Z',
          },
        ],
      });
    if (
      method === 'GET' &&
      path ===
        `/api/workspaces/${fixtureWorkspaceId}/offices/${fixtureOfficeId}/channels/general/messages`
    ) {
      const before = url.searchParams.get('before');
      if (before === historyCursor) {
        olderHistoryRequests++;
        if (olderHistoryRequests === 1) {
          return json(
            { error: { code: 'temporarily_unavailable', message: 'Unavailable', requestId } },
            503,
          );
        }
        return json({ messages: olderOfficeMessages });
      }
      expect(before).toBe('latest');
      generalMessageHistoryRequests += 1;
      if (readyOfficeConnections > 1) reconnectedGeneralMessageHistoryRequests += 1;
      return json({
        messages: officeHistory.map((message) => ({
          ...message,
          scope: { kind: 'channel', id: 'general' },
        })),
        nextCursor: historyCursor,
      });
    }
    if (
      method === 'POST' &&
      path ===
        `/api/workspaces/${fixtureWorkspaceId}/offices/${fixtureOfficeId}/channels/general/messages`
    ) {
      const body = request.postDataJSON() as { clientMessageId: string; text: string };
      sentOfficeMessages.push(body);
      if (failNextOfficeMessage) {
        failNextOfficeMessage = false;
        return json(
          {
            error: {
              code: 'temporarily_unavailable',
              message: 'temporarily_unavailable',
              requestId,
            },
          },
          503,
        );
      }
      return json({
        message: {
          id: 'd43b20e4-940d-4f56-bd60-b18d6f9fa3dd',
          senderId: signedInAccount.id,
          senderName: signedInAccount.displayName,
          text: body.text,
          scope: { kind: 'channel', id: 'general' },
          createdAt: '2026-11-10T17:01:00.000Z',
        },
      });
    }
    if (path.endsWith('/channels/social/messages') || path.includes('/direct-messages/')) {
      if (method === 'GET') return json({ messages: scopedHistory[path] ?? [] });
      const body = request.postDataJSON() as { clientMessageId: string; text: string };
      if (body.text === 'Slow private send')
        await new Promise<void>((resolve) => {
          finishDirectSend = resolve;
        });
      const message: SpaceMessage = {
        id: crypto.randomUUID(),
        senderId: signedInAccount.id,
        senderName: signedInAccount.displayName,
        text: body.text,
        createdAt: new Date().toISOString(),
        scope: path.includes('/direct-messages/')
          ? {
              kind: 'dm',
              userIds: [signedInAccount.id, '41bbf5d6-37d7-4468-9892-9776ff19e008'].sort() as [
                string,
                string,
              ],
            }
          : { kind: 'channel', id: 'social' },
      };
      scopedHistory[path] = [...(scopedHistory[path] ?? []), message];
      return json({ message }, 201);
    }
    if (
      method === 'POST' &&
      [proximityConversationId, meetingConversationId].some(
        (conversationId) => path === `/api/conversations/${conversationId}/media-token`,
      )
    ) {
      const isMeeting = path.endsWith(`/api/conversations/${meetingConversationId}/media-token`);
      const body = request.postDataJSON() as {
        participationId: string;
        conversationVersion: number;
      };
      if (isMeeting) meetingMediaTokenRequests.push(body);
      else mediaTokenRequests.push(body);
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
        'base64url',
      );
      const payload = Buffer.from(
        JSON.stringify({
          iss: 'e2e-test',
          sub: participationId,
          name: signedInAccount.displayName,
          exp: Math.floor(Date.now() / 1000) + 60,
          video: {
            room: isMeeting ? meetingGeneration : proximityGeneration,
            roomJoin: true,
            canPublish: true,
            canPublishSources: ['microphone'],
            canSubscribe: true,
            canPublishData: false,
          },
        }),
      ).toString('base64url');
      return json({
        serverUrl: 'wss://media.example.test',
        token: `${header}.${payload}.e2e-test-signature`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        conversationVersion: body.conversationVersion,
        generation: isMeeting ? meetingGeneration : proximityGeneration,
      });
    }
    if (
      method === 'GET' &&
      path === `/api/workspaces/${fixtureWorkspaceId}/offices/${fixtureOfficeId}`
    ) {
      officeBootstrapRequests += 1;
      return json({
        officeId: fixtureOfficeId,
        workspaceId: fixtureWorkspaceId,
        mapVersion: activeManifest.mapVersion,
        protocolVersion: OFFICE_PROTOCOL_VERSION,
        manifest: activeManifest,
      });
    }
    if (
      method === 'GET' &&
      path === `/api/workspaces/${fixtureWorkspaceId}/offices/${fixtureOfficeId}/desks`
    ) {
      expect(url.searchParams.get('mapVersion')).toBe(activeManifest.mapVersion);
      if (failDeskAvailability)
        return json({ error: { code: 'service_unavailable', requestId } }, 503);
      return json({
        workspaceId: fixtureWorkspaceId,
        officeId: fixtureOfficeId,
        mapVersion: activeManifest.mapVersion,
        desks: activeManifest.mapId === 'vivo' ? [deskState] : [],
      });
    }
    const deskPath = `/api/workspaces/${fixtureWorkspaceId}/offices/${fixtureOfficeId}/desks/${encodeURIComponent(seatId)}`;
    if (method === 'POST' && path === `${deskPath}/claim`) {
      deskState = { ...desk, status: 'yours', claimId };
      return json({ seatId, claimId });
    }
    if (method === 'DELETE' && path === `${deskPath}/claims/${claimId}`) {
      deskState = { ...desk, status: 'available' };
      return json({ released: true });
    }
    if (
      method === 'POST' &&
      path === `/api/workspaces/${fixtureWorkspaceId}/offices/${fixtureOfficeId}/join-ticket`
    ) {
      officeTicketRequests += 1;
      await holdReconnectTicket;
      return json(
        { ticket: 'T'.repeat(43), expiresAt: new Date(Date.now() + 20_000).toISOString() },
        201,
      );
    }

    unexpectedApiCalls.push(`${method} ${path}`);
    return json({ error: { code: 'not_found', message: 'not_found', requestId } }, 404);
  });

  await page.routeWebSocket(/\/socket\.io\//, (socket) => {
    officeConnections += 1;
    officeServerSocket = socket;
    // Keep the mock session alive while later office and chat steps run under CI load.
    const pingInterval = 5_000;
    socket.send(
      `0${JSON.stringify({
        sid: 'e2e-engine',
        upgrades: [],
        pingInterval,
        pingTimeout: 45_000,
        maxPayload: 100_000,
      })}`,
    );
    // Engine.IO expects the server to send a ping to keep the connection open.
    const heartbeatTimer = setInterval(() => socket.send('2'), pingInterval);
    const stopHeartbeat = () => {
      clearInterval(heartbeatTimer);
      page.off('close', stopHeartbeat);
    };
    page.once('close', stopHeartbeat);
    if (officeConnections === 1) {
      interruptOfficeConnection = () => {
        stopHeartbeat();
        return socket.close({ code: 1011, reason: 'simulated office transport interruption' });
      };
    }
    socket.onClose(() => {
      stopHeartbeat();
      officeEvents.push('disconnect');
    });
    let stateVersion = 0;
    setOfficeStateVersion = (version) => {
      stateVersion = version;
    };
    setInvitationTeammate = (availability) => {
      socket.send(
        `42/office,["world:delta",${JSON.stringify({
          officeEpoch,
          baseVersion: stateVersion,
          stateVersion: ++stateVersion,
          serverTime: Date.now(),
          participants: availability
            ? [
                {
                  participationId: teammateParticipationId,
                  userId: teammateParticipationId,
                  displayName: 'Office Teammate',
                  appearance: { bodyId: 'commons-worker', paletteId: 'teal' },
                  position: { x: 720, y: 1264 },
                  facing: 'south',
                  availability,
                  seatId: null,
                  lastProcessedInputSequence: 0,
                },
              ]
            : [],
          removedParticipationIds: availability ? [] : [teammateParticipationId],
          seats: [],
        })}]`,
      );
    };
    let areaSequence = 0;
    let proximityVersion = 0;
    let proximityConversationActive = false;
    let proximitySuppressed = false;
    let availability = 'available';
    let sittingAt: string | null = null;
    let position = activeManifest.spawn;
    let meetingActive = false;
    let meetingLocked = false;
    let meetingLockVersion = 0;
    let meetingSuppressed = false;
    let meetingVersion = 0;
    const seatIds = ['24c48737:0', '52e00cff:0', 'd8fe8680:0', '88544309:0'];
    const emitMeetingZones = () => {
      const inside =
        position.x >= fixtureMeetingBounds.tx * VIVO_GEOMETRY.tileSize &&
        position.x <
          (fixtureMeetingBounds.tx + fixtureMeetingBounds.width) * VIVO_GEOMETRY.tileSize &&
        position.y >= fixtureMeetingBounds.ty * VIVO_GEOMETRY.tileSize &&
        position.y <
          (fixtureMeetingBounds.ty + fixtureMeetingBounds.height) * VIVO_GEOMETRY.tileSize;
      socket.send(
        `42/office,["meeting:zones",${JSON.stringify({
          workspaceId: fixtureWorkspaceId,
          officeId: fixtureOfficeId,
          officeEpoch,
          mapVersion,
          zones: [
            {
              zoneId: meetingZoneId,
              label: 'E2E meeting room',
              bounds: fixtureMeetingBounds,
              tileSize: 32,
              capacity: 6,
              accessPolicy: 'presence-based',
              occupancy: inside ? [participationId] : [],
              admittedMembers: meetingActive ? [participationId] : [],
              meeting: meetingActive
                ? {
                    conversationId: meetingConversationId,
                    version: 2,
                    state: 'active',
                    hostParticipationId: participationId,
                    hostActive: true,
                    locked: meetingLocked,
                    lockVersion: meetingLockVersion,
                  }
                : null,
              entrances: [{ side: 'north', at: 21, state: inside ? 'occupied' : 'open' }],
            },
          ],
        })}]`,
      );
    };
    const emitMeetingConversation = (state: 'joining' | 'active' | 'ended') => {
      meetingVersion += 1;
      socket.send(
        `42/office,["conversation:update",${JSON.stringify({
          officeEpoch,
          conversationId: meetingConversationId,
          kind: 'meeting',
          zoneId: meetingZoneId,
          state,
          version: meetingVersion,
          generation: meetingGeneration,
          mediaReady: state === 'active',
          participants:
            state === 'ended'
              ? []
              : [{ participationId, displayName: signedInAccount.displayName }],
        })}]`,
      );
    };
    const reconcileMeetingPresence = () => {
      const inside =
        position.x >= fixtureMeetingBounds.tx * VIVO_GEOMETRY.tileSize &&
        position.x <
          (fixtureMeetingBounds.tx + fixtureMeetingBounds.width) * VIVO_GEOMETRY.tileSize &&
        position.y >= fixtureMeetingBounds.ty * VIVO_GEOMETRY.tileSize &&
        position.y <
          (fixtureMeetingBounds.ty + fixtureMeetingBounds.height) * VIVO_GEOMETRY.tileSize;
      if (!inside) meetingSuppressed = false;
      const shouldParticipate = inside && availability === 'available' && !meetingSuppressed;
      if (shouldParticipate === meetingActive) return false;
      meetingActive = shouldParticipate;
      if (meetingActive) {
        emitMeetingZones();
        emitMeetingConversation('joining');
        emitMeetingConversation('active');
      } else {
        emitMeetingZones();
        emitMeetingConversation('ended');
      }
      return true;
    };
    const reconcileProximityPresence = () => {
      const partnerPosition = { x: officeManifest.spawn.x + 32, y: officeManifest.spawn.y };
      const distance = Math.hypot(position.x - partnerPosition.x, position.y - partnerPosition.y);
      if (distance > 64) proximitySuppressed = false;
      const shouldPair =
        teammateNearby && availability === 'available' && distance <= 64 && !proximitySuppressed;
      if (shouldPair === proximityConversationActive) return;
      proximityConversationActive = shouldPair;
      if (!shouldPair) {
        const endedVersion = ++proximityVersion;
        areaSequence += 1;
        socket.send(
          `42/office,["conversation:areas",${JSON.stringify({ officeEpoch, sequence: areaSequence, areas: [] })}]`,
        );
        socket.send(
          `42/office,["conversation:update",${JSON.stringify({
            officeEpoch,
            conversationId: proximityConversationId,
            kind: 'proximity',
            state: 'ended',
            version: endedVersion,
            generation: proximityGeneration,
            mediaReady: false,
            participants: [],
          })}]`,
        );
        return;
      }
      const joiningVersion = ++proximityVersion;
      const activeVersion = ++proximityVersion;
      areaSequence += 1;
      socket.send(
        `42/office,["conversation:areas",${JSON.stringify({
          officeEpoch,
          sequence: areaSequence,
          areas: [
            {
              areaId: proximityConversationId,
              version: areaSequence,
              shape: 'circle',
              center: {
                x: officeManifest.spawn.x + 16,
                y: officeManifest.spawn.y,
              },
              radius: 64,
              state: 'active',
            },
          ],
        })}]`,
      );
      const participants = [
        { participationId, displayName: signedInAccount.displayName },
        { participationId: teammateParticipationId, displayName: 'Office Teammate' },
      ];
      for (const [state, version, mediaReady] of [
        ['joining', joiningVersion, false],
        ['active', activeVersion, true],
      ] as const) {
        socket.send(
          `42/office,["conversation:update",${JSON.stringify({
            officeEpoch,
            conversationId: proximityConversationId,
            kind: 'proximity',
            state,
            version,
            generation: proximityGeneration,
            mediaReady,
            participants,
          })}]`,
        );
      }
    };
    const emitWorldDelta = () => {
      const firstSeat = sittingAt === seatIds[0];
      socket.send(
        `42/office,["world:delta",${JSON.stringify({
          officeEpoch,
          baseVersion: stateVersion,
          stateVersion: ++stateVersion,
          serverTime: Date.now(),
          participants: [
            {
              participationId,
              userId: signedInAccount.id,
              displayName: signedInAccount.displayName,
              appearance: { bodyId: 'commons-worker', paletteId: 'teal' },
              position: firstSeat ? { x: 624, y: 1168 } : position,
              facing: 'south',
              availability,
              seatId: sittingAt,
              lastProcessedInputSequence: 0,
            },
          ],
          removedParticipationIds: [],
          seats: seatIds.map((seatId) => ({
            seatId,
            occupantParticipationId: seatId === sittingAt ? participationId : null,
          })),
        })}]`,
      );
      const meetingChanged = reconcileMeetingPresence();
      reconcileProximityPresence();
      if (!meetingChanged) emitMeetingZones();
    };
    setOfficePosition = (nextPosition) => {
      position = nextPosition;
      emitWorldDelta();
    };
    setTeammateNearby = (nearby) => {
      teammateNearby = nearby;
      reconcileProximityPresence();
    };
    socket.onMessage((message) => {
      if (typeof message !== 'string') return;
      if (message.startsWith('40/office,')) {
        officeEvents.push('connect');
        socket.send('40/office,{"sid":"e2e-office"}');
        socket.send(
          `42/office,["office:ready",${JSON.stringify({
            participationId,
            workspaceId: fixtureWorkspaceId,
            officeId: fixtureOfficeId,
            mapVersion: activeManifest.mapVersion,
            protocolVersion: OFFICE_PROTOCOL_VERSION,
            features: { screenSharing: false },
            snapshot: {
              officeEpoch,
              stateVersion: 0,
              serverTime: Date.now(),
              participants: [
                {
                  participationId,
                  userId: signedInAccount.id,
                  displayName: signedInAccount.displayName,
                  appearance: { bodyId: 'commons-worker', paletteId: 'teal' },
                  position,
                  facing: 'south',
                  availability: 'available',
                  seatId: null,
                  lastProcessedInputSequence: 0,
                },
              ],
              seats: seatIds.map((seatId) => ({ seatId, occupantParticipationId: null })),
            },
          })}]`,
        );
        readyOfficeConnections += 1;
        socket.send(
          `42/office,["conversation:areas",${JSON.stringify({
            officeEpoch,
            sequence: areaSequence,
            areas: [],
          })}]`,
        );
        if (activeManifest.mapId === 'vivo') emitMeetingZones();
        return;
      }
      if (message.startsWith('42/office,')) {
        try {
          const packetStart = message.indexOf('[');
          const ackId = message.slice('42/office,'.length, packetStart);
          const packet = JSON.parse(message.slice(packetStart)) as [
            string,
            {
              eventId?: string;
              payload?: {
                availability?: string;
                seatId?: string;
                dx?: number;
                dy?: number;
                waypoint?: MovementInput['waypoint'];
                enabled?: boolean;
                zoneId?: string;
                targetParticipationId?: string;
                conversationId?: string;
                conversationVersion?: number;
                invitationId?: string;
                decision?: 'accept' | 'decline';
              };
            },
          ];
          officeEvents.push(packet[0]);
          if (
            packet[0] === 'world:input' &&
            packet[1].payload?.dx !== undefined &&
            packet[1].payload.dy !== undefined
          ) {
            const { dx, dy, waypoint } = packet[1].payload;
            movementInputs.push({ dx, dy, ...(waypoint && { waypoint }) });
            if (dx !== 0 || dy !== 0) {
              movementInputWaiters.shift()?.();
              const scale = 19.2 / Math.hypot(dx, dy);
              position = { x: position.x + dx * scale, y: position.y + dy * scale };
              emitWorldDelta();
            }
          }
          if (packet[0] === 'meeting:invite' && ackId) {
            const { targetParticipationId, zoneId } = packet[1].payload ?? {};
            meetingInviteRequests.push({ targetParticipationId, zoneId });
            const result =
              meetingInviteRequests.length === 1
                ? { ok: false, error: { code: 'conflict' } }
                : { ok: true };
            socket.send(
              `43/office,${ackId}[${JSON.stringify({ eventId: packet[1].eventId, ...result })}]`,
            );
            return;
          }
          if (ackId) {
            socket.send(
              `43/office,${ackId}[${JSON.stringify({ eventId: packet[1].eventId, ok: true })}]`,
            );
          }
          if (packet[0] === 'presence:update' && packet[1].payload?.availability) {
            availability = packet[1].payload.availability;
            emitWorldDelta();
          } else if (packet[0] === 'conversation:leave') {
            proximitySuppressed = true;
            proximityConversationActive = false;
            const endedVersion = ++proximityVersion;
            areaSequence += 1;
            socket.send(
              `42/office,["conversation:areas",${JSON.stringify({
                officeEpoch,
                sequence: areaSequence,
                areas: [],
              })}]`,
            );
            socket.send(
              `42/office,["conversation:update",${JSON.stringify({
                officeEpoch,
                conversationId: proximityConversationId,
                kind: 'proximity',
                state: 'ended',
                version: endedVersion,
                generation: proximityGeneration,
                mediaReady: false,
                participants: [],
              })}]`,
            );
          } else if (
            packet[0] === 'meeting:lock:set' &&
            packet[1].payload?.expectedLockVersion === meetingLockVersion
          ) {
            meetingLocked = packet[1].payload.locked;
            meetingLockVersion += 1;
            emitMeetingZones();
          } else if (packet[0] === 'meeting:leave') {
            meetingSuppressed = true;
            meetingActive = false;
            emitMeetingZones();
            socket.send(
              `42/office,["conversation:update",${JSON.stringify({
                officeEpoch,
                conversationId: meetingConversationId,
                kind: 'meeting',
                zoneId: meetingZoneId,
                state: 'ended',
                version: (packet[1].payload?.conversationVersion ?? 2) + 1,
                generation: meetingGeneration,
                mediaReady: false,
                participants: [],
              })}]`,
            );
          } else if (
            packet[0] === 'meeting:invitation:respond' &&
            packet[1].payload?.invitationId
          ) {
            const status = packet[1].payload.decision === 'accept' ? 'arriving' : 'declined';
            const response = {
              invitationId: packet[1].payload.invitationId,
              officeEpoch,
              senderParticipationId: teammateParticipationId,
              senderDisplayName: 'Office Teammate',
              recipientParticipationId: participationId,
              recipientDisplayName: signedInAccount.displayName,
              zoneId: meetingZoneId,
              zoneLabel: 'E2E meeting room',
              status,
              expiresAt: Date.now() + 60_000,
            };
            socket.send(`42/office,["meeting:invitation",${JSON.stringify(response)}]`);
          } else if (packet[0] === 'seat:sit' && packet[1].payload?.seatId) {
            sittingAt = packet[1].payload.seatId;
            emitWorldDelta();
          } else if (packet[0] === 'seat:stand') {
            sittingAt = null;
            emitWorldDelta();
          }
        } catch {
          officeEvents.push('invalid-packet');
        }
      }
    });
  });

  await page.routeWebSocket('wss://media.example.test/**', (socket) => {
    liveKitSocketAttempts += 1;
    if (holdNextMediaSocket) {
      holdNextMediaSocket = false;
      socket.onClose(() => {
        heldLiveKitSocketClosed = true;
      });
      return;
    }
    socket.close({ code: 1001, reason: 'mock media service unavailable' });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeFocused();
  const accountSkipLink = page.getByRole('link', { name: 'Skip to main content' });
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('link', { name: 'Open Office home' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(accountSkipLink).toBeFocused();
  await expect(accountSkipLink).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill('a long e2e-only password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByText('E2E Company', { exact: true })).toBeVisible();
  await expect(page.getByText('SIGN-IN STATUS', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await page.getByRole('link', { name: 'Account security' }).click();
  await expect(page.getByRole('heading', { name: 'Account security' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Signed-in sessions' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Verify password' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to companies' }).click();
  await expect(page.getByText('E2E Company', { exact: true })).toBeVisible();
  await expect(page.getByText('SIGN-IN STATUS', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Open office', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Company details' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Workspace invitation link' })).toHaveCount(0);
  await expect(page.getByText('SIGN-IN STATUS', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Audio preview', { exact: true })).toBeVisible();
  await expect(page.getByText('Joining as', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Your camera is off')).toHaveCount(0);
  await expect(page.locator('.office-prejoin-camera')).toHaveCount(0);
  const entryMicrophone = page.getByRole('button', { name: 'Turn microphone on', exact: true });
  await expect(entryMicrophone).toHaveAttribute('aria-pressed', 'false');
  await entryMicrophone.click();
  await expect(
    page.getByRole('button', { name: 'Turn microphone off', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Turn microphone off', exact: true }).click();
  await expect(entryMicrophone).toHaveAttribute('aria-pressed', 'false');
  expect(
    await page.evaluate(() =>
      (window as unknown as { __entryCaptures: MediaStream[] }).__entryCaptures.every((stream) =>
        stream.getTracks().every((track) => track.readyState === 'ended'),
      ),
    ),
  ).toBe(true);
  await page.screenshot({ path: test.info().outputPath('office-entry.png') });
  await expect(page.getByRole('button', { name: 'Join' })).toBeVisible();
  await expect(page.locator('.office-scene, .office-map-heading')).toHaveCount(0);
  expect(officeBootstrapRequests).toBe(0);
  await expect(page).toHaveURL(`/companies/${workspace.id}/offices/${officeId}/entry`);

  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByText('1 person in the office')).toBeVisible();
  const officeControls = page.getByRole('group', { name: 'Office connection controls' });
  await expect(officeControls.getByRole('status')).toHaveCSS('clip-path', 'inset(50%)');
  await expect(officeControls.getByRole('button', { name: 'Leave office' })).toBeVisible();
  await expect(page).toHaveURL(`/companies/${workspace.id}/offices/${officeId}`);
  await expect(page.getByText('Live Vivo office', { exact: true })).toBeVisible();
  await expect(page.locator('.office-scene .office-map')).toHaveCount(1);
  const claimDesk = page.getByRole('button', { name: 'Claim desk', exact: true });
  const deskMarker = page.locator(`[data-desk-id="${seatId}"]`);
  await expect(page.getByText('Could not load desk availability.')).toBeVisible();
  failDeskAvailability = false;
  await page.getByRole('button', { name: 'Retry desk availability' }).click();
  await expect(page.getByText('Could not load desk availability.')).toHaveCount(0);
  await expect(deskMarker).toHaveAttribute('data-desk-status', 'available');
  await expect(page.getByRole('combobox', { name: 'Personal desks' })).toHaveCount(0);
  await expect(claimDesk).toHaveCount(0);
  const insideDesk = { x: (tile.tx + 0.5) * 32, y: (tile.ty + 0.5) * 32 };
  setOfficePosition!(insideDesk);
  await expect(claimDesk).toBeVisible();
  deskState = { ...desk, status: 'claimed' };
  await expect(deskMarker).toHaveAttribute('data-desk-status', 'claimed', { timeout: 8000 });
  await expect(claimDesk).toHaveCount(0);
  deskState = { ...desk, status: 'available' };
  await expect(deskMarker).toHaveAttribute('data-desk-status', 'available', { timeout: 8000 });
  await expect(claimDesk).toBeVisible();
  setOfficePosition!(officeManifest.spawn);
  await expect(claimDesk).toHaveCount(0);
  setOfficePosition!(insideDesk);
  await claimDesk.focus();
  await claimDesk.press('Enter');
  await expect(deskMarker).toHaveAttribute('data-desk-status', 'yours');
  setOfficePosition!(officeManifest.spawn);
  await expect(claimDesk).toHaveCount(0);
  await page.getByRole('button', { name: 'Release desk', exact: true }).click();
  await expect(deskMarker).toHaveAttribute('data-desk-status', 'available');
  const rooms = VIVO_GEOMETRY.zones.filter((zone) => zone.kind === 'meeting');
  const roomDoors = page.locator('[data-room-id][data-room-state]');
  await expect(roomDoors).toHaveCount(6);
  const sendRoomOccupancy = (occupants: string[], roomIndex = 0) => {
    officeServerSocket?.send(
      `42/office,["meeting:zones",${JSON.stringify({
        workspaceId: workspace.id,
        officeId,
        officeEpoch,
        mapVersion,
        zones: rooms.map((room, index) => ({
          ...room,
          kind: undefined,
          tileSize: 32,
          capacity: 6,
          accessPolicy: 'presence-based',
          occupancy: index === roomIndex ? occupants : [],
          admittedMembers: [],
          meeting: null,
          entrances: [],
        })),
      })}]`,
    );
  };
  for (const room of rooms) {
    await expect(page.getByRole('img', { name: `${room.label} door open` }).first()).toBeAttached();
  }
  const mediaRoomDoors = page.locator(`[data-room-id="${rooms[0]!.zoneId}"]`);
  const lighting = page.locator('.office-scene [data-room-lighting="dimmed"]');
  const roomCenterDimmed = (index: number) => {
    const { tx, ty, width, height } = rooms[index]!.bounds;
    return lighting.locator('rect').evaluateAll(
      (rectangles, { x, y }) =>
        rectangles.some((rectangle) => {
          const bounds = (rectangle as SVGRectElement).getBBox();
          return (
            x >= bounds.x &&
            x < bounds.x + bounds.width &&
            y >= bounds.y &&
            y < bounds.y + bounds.height
          );
        }),
      {
        x: (tx + width / 2) * VIVO_GEOMETRY.tileSize,
        y: (ty + height / 2) * VIVO_GEOMETRY.tileSize,
      },
    );
  };
  // The real VIVO spawn is outside this room; only server-reported occupancy lights it.
  await expect(lighting).toHaveCount(0);
  sendRoomOccupancy([]);
  await expect(lighting).toHaveCount(0);
  await expect(mediaRoomDoors).toHaveCount(2);
  const openArt = await mediaRoomDoors.evaluateAll((doors) => doors.map((door) => door.innerHTML));
  sendRoomOccupancy([teammateParticipationId]);
  await expect(
    mediaRoomDoors.filter({ visible: true }).and(page.locator('[data-room-state="closed"]')),
  ).toHaveCount(2);
  await expect(lighting).toHaveCount(0);
  const closedArt = await mediaRoomDoors.evaluateAll((doors) =>
    doors.map((door) => door.innerHTML),
  );
  expect(closedArt.every((art, index) => art !== openArt[index])).toBe(true);
  sendRoomOccupancy([teammateParticipationId, participationId]);
  await expect(lighting).toHaveCount(1);
  await expect(lighting).toHaveAttribute('pointer-events', 'none');
  expect(await roomCenterDimmed(0)).toBe(false);
  expect(await roomCenterDimmed(1)).toBe(true);
  sendRoomOccupancy([participationId], 1);
  await expect.poll(() => roomCenterDimmed(0)).toBe(true);
  expect(await roomCenterDimmed(1)).toBe(false);
  await page.locator('.office-map').focus();
  const dimmedMovement = waitForMovementInput();
  await page.keyboard.down('ArrowRight');
  await dimmedMovement;
  await page.keyboard.up('ArrowRight');
  sendRoomOccupancy([participationId]);
  await expect(mediaRoomDoors.and(page.locator('[data-room-state="closed"]'))).toHaveCount(2);
  sendRoomOccupancy([]);
  await expect(lighting).toHaveCount(0);
  await expect(mediaRoomDoors.and(page.locator('[data-room-state="open"]'))).toHaveCount(2);
  await expect.poll(() => officeBootstrapRequests).toBe(1);
  await expect(page.getByRole('group', { name: 'Office connection controls' })).toBeVisible();
  const memberSidebar = page.locator('#office-member-sidebar');
  await expect(memberSidebar.getByText('Online (1)')).toBeVisible();
  await expect(memberSidebar.getByText('Offline (1)')).toBeVisible();
  const peopleSearch = memberSidebar.getByRole('searchbox', { name: 'Search people' });
  await peopleSearch.fill('Office Teammate');
  await expect(memberSidebar.getByText('Online (0)')).toBeVisible();
  await expect(memberSidebar.getByText('Offline (1)')).toBeVisible();
  await memberSidebar.getByRole('button', { name: 'Office Teammate Offline' }).click();
  await expect(page.getByRole('dialog', { name: 'Member actions' })).toContainText('Offline');
  await page.getByRole('button', { name: 'Close member actions' }).click();
  await memberSidebar.getByRole('button', { name: 'Clear people search' }).click();
  await expect(memberSidebar.getByText('Online (1)')).toBeVisible();
  await memberSidebar.getByRole('button', { name: 'Close member sidebar' }).click();
  await expect(memberSidebar).toBeHidden();
  await page.getByRole('button', { name: 'Open member sidebar' }).click();
  await expect(memberSidebar.getByText('Online (1)')).toBeVisible();
  expect(officeConnections).toBe(1);
  const invitationMicrophoneRequests = await page.evaluate(
    () => (window as Window & { __microphoneTest: { requests: number } }).__microphoneTest.requests,
  );
  const sendMeetingInvitation = (invitationId: string) =>
    officeServerSocket?.send(
      `42/office,["meeting:invitation",${JSON.stringify({
        invitationId,
        officeEpoch,
        senderParticipationId: teammateParticipationId,
        senderDisplayName: 'Office Teammate',
        recipientParticipationId: participationId,
        recipientDisplayName: account.displayName,
        zoneId: meetingZoneId,
        zoneLabel: 'E2E meeting room',
        status: 'pending',
        expiresAt: Date.now() + 60_000,
      })}]`,
    );
  sendMeetingInvitation('c9f5cc47-d7c9-4300-967b-0dfb94d71340');
  await expect(page.getByText('Office Teammate invited you to E2E meeting room.')).toBeVisible();
  expect(mediaTokenRequests).toHaveLength(0);
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByText(/Walking to E2E meeting room/)).toBeVisible();
  expect(mediaTokenRequests).toHaveLength(0);
  sendMeetingInvitation('346a6c3e-e1df-491b-a63d-8bb1c48df701');
  await expect(page.getByText('Office Teammate invited you to E2E meeting room.')).toBeVisible();
  await page.getByRole('button', { name: 'Decline', exact: true }).click();
  await expect(page.getByText('The meeting invitation was declined.')).toBeVisible();
  expect(mediaTokenRequests).toHaveLength(0);
  expect(
    await page.evaluate(
      () =>
        (window as Window & { __microphoneTest: { requests: number } }).__microphoneTest.requests,
    ),
  ).toBe(invitationMicrophoneRequests);
  const livePath = `/companies/${workspace.id}/offices/${officeId}`;
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(
    page
      .getByRole('navigation', { name: 'Office navigation' })
      .getByRole('link', { name: 'Back to companies' }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Calendar' })).toHaveCount(0);
  const settingsButton = page.getByRole('button', { name: 'Settings', exact: true });
  await settingsButton.click();
  await expect(settings.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await settings.getByRole('button', { name: 'Account security', exact: true }).click();
  await expect(settings.getByRole('heading', { name: 'Signed-in sessions' })).toBeVisible();
  await settings.getByRole('button', { name: 'Workspace', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Edit office map' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(livePath);
  await expect(settings).toHaveCount(0);
  await expect(settingsButton).toBeFocused();
  await page.getByRole('button', { name: 'Invite people', exact: true }).click();
  await expect(page).toHaveURL(`${livePath}?panel=invitations`);
  await expect(page.getByRole('heading', { name: 'Workspace invitation link' })).toBeVisible();
  await expect(page.getByText('This workspace has no active invitation link.')).toBeVisible();
  await page.getByRole('button', { name: 'Create link', exact: true }).click();
  const link = page.getByRole('textbox', { name: 'Invitation link', exact: true });
  await expect(link).toHaveValue(/\/invitations\/join#token=/);
  const firstUrl = await link.inputValue();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(link).toHaveValue(firstUrl);
  await page.getByRole('button', { name: 'Replace link', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm replacement', exact: true }).click();
  await expect(link).not.toHaveValue(firstUrl);
  await page.getByRole('button', { name: 'Disable link', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm disable', exact: true }).click();
  await expect(page.getByText('Invitation link disabled.')).toBeVisible();
  await expect(link).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL(livePath);
  await expect(page.getByText('1 person in the office')).toBeVisible();
  expect(officeConnections).toBe(1);
  const officeSkipLink = page.getByRole('link', { name: 'Skip to office map' });
  await officeSkipLink.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#office-map')).toBeFocused();
  const officeSidebar = page.locator('#office-member-sidebar');
  await expect(officeSidebar.getByRole('region', { name: 'People in the office' })).toBeVisible();
  await expect(officeSidebar).not.toContainText(
    /Your availability|Nearby voice|Meeting room|Seats|Click a chair/,
  );
  await officeSidebar.getByRole('button', { name: 'Close member sidebar' }).click();
  await expect(officeSidebar).toHaveAttribute('aria-hidden', 'true');
  const availabilityButton = page.getByRole('button', { name: 'Set availability' });
  const desktopViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  await availabilityButton.click();
  await expect(page.getByRole('button', { name: 'Busy', exact: true })).toBeInViewport();
  await availabilityButton.press('Escape');
  await expect(availabilityButton).toBeFocused();
  await expect(availabilityButton).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('button[aria-describedby="office-microphone-help"]')).toBeInViewport();
  await page.setViewportSize(desktopViewport);
  const microphoneButton = page.locator('button[aria-describedby="office-microphone-help"]');
  await expect(page.getByRole('button', { name: /opt (in|out) of nearby voice/i })).toHaveCount(0);
  // The accepted invitation fixture reports arrival into a meeting. Preserve whatever media
  // session that created, then verify microphone permission does not create another one.
  const mediaConnectionsBeforeMicrophone = liveKitSocketAttempts;
  await expect.poll(() => liveKitSocketAttempts).toBe(mediaConnectionsBeforeMicrophone);
  // A microphone click requests browser access independently of nearby pairing or media readiness.
  const captureRequestsBeforePermission = await page.evaluate(() => {
    const controls = (
      window as Window & {
        __microphoneTest: { holdNext: boolean; requests: number };
      }
    ).__microphoneTest;
    controls.holdNext = true;
    return controls.requests;
  });
  await microphoneButton.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { __microphoneTest: { requests: number } }).__microphoneTest.requests,
      ),
    )
    .toBe(captureRequestsBeforePermission + 1);
  await expect(page.locator('#office-microphone-help')).toContainText(
    'Waiting for browser microphone access',
  );
  expect(mediaTokenRequests).toHaveLength(0);
  expect(liveKitSocketAttempts).toBe(mediaConnectionsBeforeMicrophone);
  await expect(page.locator('#office-microphone-help')).toContainText('check site permissions', {
    timeout: 7000,
  });
  await page.getByRole('button', { name: 'Cancel microphone access', exact: true }).click();
  const capturesBeforeLateGrant = await page.evaluate(() => {
    const count = (window as Window & { __entryCaptures: MediaStream[] }).__entryCaptures.length;
    (window as Window & { __microphoneTest: { release: () => void } }).__microphoneTest.release();
    return count;
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { __entryCaptures: MediaStream[] }).__entryCaptures.length,
      ),
    )
    .toBe(capturesBeforeLateGrant + 1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as Window & { __entryCaptures: MediaStream[] }).__entryCaptures.every((stream) =>
          stream.getTracks().every((track) => track.readyState === 'ended'),
        ),
      ),
    )
    .toBe(true);
  await expect(microphoneButton).toHaveAttribute('aria-pressed', 'false');
  expect(mediaTokenRequests).toHaveLength(0);
  expect(liveKitSocketAttempts).toBe(mediaConnectionsBeforeMicrophone);
  // Denial is actionable, does not opt in or authorize media, and permits a fresh retry.
  await page.evaluate(() => {
    (window as Window & { __microphoneTest: { denyNext: boolean } }).__microphoneTest.denyNext =
      true;
  });
  await microphoneButton.click();
  await expect(page.locator('#office-microphone-help')).toContainText(
    'Microphone access was denied',
  );
  expect(mediaTokenRequests).toHaveLength(0);
  expect(liveKitSocketAttempts).toBe(mediaConnectionsBeforeMicrophone);
  // Permission is granted from the explicit click; the probe stream is stopped while waiting.
  await microphoneButton.click();
  await expect(page.locator('#office-microphone-help')).toContainText(
    'will turn on when a nearby coworker joins a conversation',
  );
  expect(
    await page.evaluate(() =>
      (window as Window & { __entryCaptures: MediaStream[] }).__entryCaptures.every((stream) =>
        stream.getTracks().every((track) => track.readyState === 'ended'),
      ),
    ),
  ).toBe(true);
  expect(mediaTokenRequests).toHaveLength(0);
  await expect(page.getByRole('button', { name: /opt (in|out) of nearby voice/i })).toHaveCount(0);
  // Cancel the microphone intent while there is no nearby participant. No media session is created.
  await microphoneButton.click();
  expect(mediaTokenRequests).toHaveLength(0);
  await expect(page.getByRole('button', { name: /opt (in|out) of nearby voice/i })).toHaveCount(0);
  setTeammateNearby?.(true);
  // Presence alone creates the group; the authorized member connects as a muted listener.
  await expect
    .poll(() => mediaTokenRequests)
    .toEqual([{ participationId, conversationVersion: 2 }]);
  const proximityBoundary = page.locator(`[data-conversation-area="${proximityConversationId}"]`);
  await expect(proximityBoundary).toHaveAttribute('r', '64');
  await expect(proximityBoundary).toHaveAttribute('stroke-dasharray', '2 7');
  await expect.poll(() => liveKitSocketAttempts).toBeGreaterThan(0);
  await expect(page.getByRole('alert')).toContainText('Could not connect proximity audio');
  const mapAfterMediaError = page.locator('.office-scene svg.office-map');
  await expect(mapAfterMediaError).toHaveCount(1);
  await mapAfterMediaError.focus();
  const mediaErrorMovement = waitForMovementInput();
  await page.keyboard.down('ArrowRight');
  await mediaErrorMovement;
  await page.keyboard.up('ArrowRight');
  await expect(mapAfterMediaError).toHaveCount(1);
  await page.getByRole('button', { name: 'Leave conversation' }).click();
  await expect.poll(() => officeEvents.includes('conversation:leave')).toBe(true);
  await expect(page.getByRole('button', { name: 'Leave conversation' })).toHaveCount(0);
  await expect(proximityBoundary).toHaveCount(0);
  await expect(microphoneButton).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(mapAfterMediaError).toHaveCount(1);
  await mapAfterMediaError.focus();
  const postConversationMovement = waitForMovementInput();
  await page.keyboard.down('ArrowRight');
  await postConversationMovement;
  await page.keyboard.up('ArrowRight');
  setOfficePosition?.(fixtureMeetingCenter);
  const meetingGroup = page.getByRole('group', { name: 'Meeting room' });
  await expect(meetingGroup).toContainText('In E2E meeting room');
  await expect(meetingGroup).toContainText('1/6 participants');
  await expect(page.getByRole('button', { name: 'Leave meeting' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Join meeting' })).toHaveCount(0);
  setInvitationTeammate?.('available');
  const teammateAvatar = page.getByRole('button', { name: /^Office Teammate\./ });
  const memberCard = page.getByRole('dialog', { name: 'Member actions' });
  const invitationAction = memberCard.getByRole('button', { name: 'Invitation', exact: true });
  await teammateAvatar.press('Enter');
  await expect(memberCard.getByRole('button', { name: 'Go to', exact: true })).toBeVisible();
  await expect(memberCard.getByRole('button', { name: 'Wave to Office Teammate' })).toBeVisible();
  await expect(invitationAction).toBeEnabled();
  expect(meetingInviteRequests).toHaveLength(0);
  await memberCard.getByRole('button', { name: 'Close member actions' }).click();
  await expect(meetingGroup).toContainText('1/6 participants');
  await expect(meetingGroup).toContainText('E2E Person (you)');
  await meetingGroup.getByRole('button', { name: 'Lock meeting room', exact: true }).click();
  await expect(meetingGroup.getByRole('status')).toHaveText('Meeting room is locked');
  await meetingGroup.getByRole('button', { name: 'Unlock meeting room', exact: true }).click();
  await expect(meetingGroup.getByRole('status')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share screen' })).toHaveCount(0);
  await expect
    .poll(() => meetingMediaTokenRequests)
    .toEqual([{ participationId, conversationVersion: 2 }]);
  await teammateAvatar.press('Enter');
  await expect(invitationAction).toBeEnabled();
  setInvitationTeammate?.('busy');
  await expect(invitationAction).toBeDisabled();
  await expect(invitationAction).toHaveAccessibleDescription(
    'Office Teammate is unavailable for meeting invitations.',
  );
  setInvitationTeammate?.('available');
  await invitationAction.click();
  await expect(memberCard.getByRole('status')).toContainText('Could not invite Office Teammate.');
  await invitationAction.click();
  await expect(memberCard.getByRole('status')).toHaveText('Invitation sent to Office Teammate.');
  expect(meetingInviteRequests).toEqual(
    Array.from({ length: 2 }, () => ({
      targetParticipationId: teammateParticipationId,
      zoneId: meetingZoneId,
    })),
  );
  await memberCard.getByRole('button', { name: 'Close member actions' }).click();
  setInvitationTeammate?.(null);
  await page.getByRole('button', { name: 'Leave meeting' }).click();
  await expect.poll(() => officeEvents.includes('meeting:leave')).toBe(true);
  await expect(page.getByRole('button', { name: 'Leave meeting' })).toHaveCount(0);
  await expect(meetingGroup).not.toContainText('1/6 participants');
  await expect(
    page.getByText(
      'Nearby conversations connect automatically when available coworkers are close. Your microphone is off.',
    ),
  ).toBeVisible();
  teammateNearby = false;
  setOfficePosition?.(officeManifest.spawn);
  await expect(page.getByRole('button', { name: 'Choose a seat' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open member sidebar' }).click();
  await expect(officeSidebar.getByText(account.displayName)).toBeVisible();
  await expect(page.locator('.sidebar-foot .connection')).toHaveText('Connected');
  const liveMap = page.locator('.office-scene svg.office-map');
  const mountedMap = await liveMap.elementHandle();
  const messagesButton = page.getByRole('button', { name: 'Messages', exact: true });
  const movementBeforeMessages = movementInputs.length;
  await liveMap.focus();
  await page.keyboard.down('ArrowRight');
  await expect
    .poll(() => movementInputs.slice(movementBeforeMessages).some(({ dx }) => dx > 0))
    .toBe(true);
  const inputsBeforeMessagesOpened = movementInputs.length;
  await messagesButton.click();
  await expect(page).toHaveURL(`${livePath}?panel=messages`);
  await expect(page.getByRole('dialog', { name: 'Messages' })).toBeVisible();
  const vivoStop = await waitForStopAfter(inputsBeforeMessagesOpened);
  const seatActionsInMessages = officeEvents.filter((event) => event.startsWith('seat:')).length;
  await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await page.keyboard.press('w');
  await page.keyboard.press('e');
  expect(movementInputs.slice(vivoStop + 1).filter((input) => !isStopInput(input))).toEqual([]);
  expect(officeEvents.filter((event) => event.startsWith('seat:'))).toHaveLength(
    seatActionsInMessages,
  );
  expect(await liveMap.evaluate((map, original) => map === original, mountedMap)).toBe(true);
  expect(officeConnections).toBe(1);
  const generalChat = page.getByRole('region', { name: 'Conversation: General', exact: true });
  await expect(generalChat.getByText('Welcome to the team chat')).toBeVisible();
  await expect(page.getByText('Office Teammate').first()).toBeVisible();
  const loadOlder = page.getByRole('button', { name: 'Load older messages' });
  await loadOlder.click();
  await expect(page.getByText('Could not load older messages. Try again.')).toBeVisible();
  await loadOlder.click();
  await expect(page.getByText('Earlier team message 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Welcome to the team chat')).toBeVisible();
  await expect(page.locator('[data-chat-message]')).toHaveCount(101);
  await expect(loadOlder).toHaveCount(0);
  expect(olderHistoryRequests).toBe(2);
  const officeMessageBox = page.getByRole('textbox', { name: 'Message General' });
  await officeMessageBox.fill('A message that should survive a retry');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.locator('.chat-view-status')).toContainText('could not be sent');
  await expect(officeMessageBox).toHaveValue('A message that should survive a retry');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('A message that should survive a retry')).toBeVisible();
  expect(sentOfficeMessages).toHaveLength(2);
  expect(sentOfficeMessages[0]?.text).toBe(sentOfficeMessages[1]?.text);
  expect(sentOfficeMessages[0]?.clientMessageId).toBe(sentOfficeMessages[1]?.clientMessageId);
  await expect(officeMessageBox).toHaveValue('');
  await officeMessageBox.fill('General draft stays here');
  await page.getByRole('button', { name: 'Social', exact: true }).click();
  const socialBox = page.getByRole('textbox', { name: 'Message Social' });
  await expect(socialBox).toHaveValue('');
  await expect(page.getByText('Welcome to the team chat')).toHaveCount(0);
  await socialBox.fill('Social channel message');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('Social channel message', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Office Teammate', exact: true }).click();
  const directBox = page.getByRole('textbox', { name: 'Message Office Teammate' });
  await expect(directBox).toBeEnabled();
  await expect(page.getByText('Social channel message', { exact: true })).toHaveCount(0);
  await directBox.fill('Private message to my teammate');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('Private message to my teammate', { exact: true })).toBeVisible();
  officeServerSocket?.send(
    `42/office,["space:message",${JSON.stringify({
      id: '92b2c7c6-e6cd-45e1-8e2d-b6b5f7b7dcb1',
      senderId: teammateParticipationId,
      senderName: 'Office Teammate',
      text: 'Realtime private reply',
      createdAt: new Date().toISOString(),
      scope: { kind: 'dm', userIds: [account.id, teammateParticipationId].sort() },
    })}]`,
  );
  await expect(page.getByText('Realtime private reply')).toBeVisible();
  await directBox.fill('Slow private send');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => Boolean(finishDirectSend)).toBe(true);
  await page.getByRole('button', { name: 'General', exact: true }).click();
  await expect(officeMessageBox).toHaveValue('General draft stays here');
  await officeMessageBox.fill('General draft edited during a private send');
  finishDirectSend!();
  await expect
    .poll(() =>
      Object.values(scopedHistory)
        .flat()
        .some((message) => message.text === 'Slow private send'),
    )
    .toBe(true);
  await expect(officeMessageBox).toHaveValue('General draft edited during a private send');
  await expect(page.getByText('Private message to my teammate', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Realtime private reply')).toHaveCount(0);
  await page.getByRole('button', { name: 'Social', exact: true }).click();
  await expect(page.getByText('Social channel message', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Office Teammate', exact: true }).click();
  await expect(page.getByText('Private message to my teammate', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'General', exact: true }).click();
  await page.getByRole('button', { name: 'Close Messages', exact: true }).click();
  await expect(page.locator('.office-scene .office-map')).toHaveCount(1);
  await availabilityButton.press('Enter');
  const busyButton = page.getByRole('button', { name: 'Busy', exact: true });
  await busyButton.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(busyButton).toBeFocused();
  const busyFocusStyle = await busyButton.evaluate(
    (button) => getComputedStyle(button).outlineStyle,
  );
  expect(busyFocusStyle).toBe('solid');
  await busyButton.click();
  await expect(busyButton).toHaveAttribute('aria-pressed', 'true');
  const historyRequestsBeforeReconnect = generalMessageHistoryRequests;
  officeHistory.push({
    id: '7db151ba-fbf2-42a3-ad73-59bdad580f0e',
    senderId: '41bbf5d6-37d7-4468-9892-9776ff19e008',
    senderName: 'Office Teammate',
    text: 'This arrived during the reconnect',
    createdAt: '2026-11-10T17:02:00.000Z',
  });
  expect(interruptOfficeConnection).toBeDefined();
  let releaseReconnectTicket!: () => void;
  holdReconnectTicket = new Promise<void>((resolve) => {
    releaseReconnectTicket = resolve;
  });
  try {
    await interruptOfficeConnection!();
    await expect(page.locator('.sidebar-foot .connection')).toHaveText('Reconnecting…');
    await expect(page.locator('.office-scene .office-map')).toHaveCount(1);
    await expect.poll(() => officeEvents.filter((event) => event === 'disconnect').length).toBe(1);
  } finally {
    holdReconnectTicket = undefined;
    releaseReconnectTicket();
  }
  await expect(page.getByText('1 person in the office')).toBeVisible();
  await expect.poll(() => officeConnections).toBe(2);
  await expect.poll(() => readyOfficeConnections).toBe(2);
  await expect(page.locator('.sidebar-foot .connection')).toHaveText('Connected');
  await expect(page.locator('.office-scene .office-map')).toHaveCount(1);
  await page.getByRole('button', { name: 'Messages' }).click();
  await expect(page).toHaveURL(`/companies/${workspace.id}/offices/${officeId}?panel=messages`);
  await expect
    .poll(() => generalMessageHistoryRequests)
    .toBeGreaterThan(historyRequestsBeforeReconnect);
  await expect.poll(() => reconnectedGeneralMessageHistoryRequests).toBeGreaterThan(0);
  await expect(page.getByText('This arrived during the reconnect')).toBeVisible();
  await page.getByRole('button', { name: 'Close Messages', exact: true }).click();
  expect(officeBootstrapRequests).toBe(2);
  expect(officeTicketRequests).toBe(2);
  expect(officeConnections).toBe(2);
  await officeSidebar.getByRole('button', { name: 'Close member sidebar' }).click();
  const seatTarget = page.locator('.office-scene [data-seat-id="24c48737:0"]');
  const movementCountBeforeSeat = movementInputs.length;
  await seatTarget.click();
  await expect
    .poll(() =>
      movementInputs.slice(movementCountBeforeSeat).some(({ dx, dy }) => dx !== 0 || dy !== 0),
    )
    .toBe(true);
  await expect.poll(() => officeEvents.includes('seat:sit')).toBe(true);
  await expect.poll(() => seatTarget.getAttribute('aria-label')).toContain('Stand up');
  await page.getByRole('button', { name: 'Stand up', exact: true }).click();
  await expect.poll(() => officeEvents.filter((event) => event === 'seat:stand').length).toBe(1);
  const map = page.locator('.office-scene svg.office-map');
  await map.focus();
  await expect(map).toBeFocused();
  await page.keyboard.down('ArrowRight');
  await expect.poll(() => officeEvents.includes('world:input')).toBe(true);
  await page.keyboard.up('ArrowRight');
  await expect.poll(() => movementInputs.at(-1)).toEqual({ dx: 0, dy: 0 });
  await availabilityButton.click();
  await page.getByRole('button', { name: 'Away', exact: true }).focus();
  const inputsBeforeControlKey = movementInputs.length;
  await page.keyboard.down('ArrowRight');
  await page.waitForTimeout(250);
  await page.keyboard.up('ArrowRight');
  expect(
    movementInputs.slice(inputsBeforeControlKey).every(({ dx, dy }) => dx === 0 && dy === 0),
  ).toBe(true);

  await page.getByRole('button', { name: 'Open member sidebar' }).click();

  holdNextMediaSocket = true;
  setOfficePosition?.(officeManifest.spawn);
  setTeammateNearby?.(true);
  await expect(
    page.getByText(
      'In a 2-person conversation with Office Teammate. Turn on your microphone when ready.',
    ),
  ).toBeVisible();
  await page.locator('button[aria-describedby="office-microphone-help"]').click();
  await expect
    .poll(() => mediaTokenRequests)
    .toEqual([
      { participationId, conversationVersion: 2 },
      { participationId, conversationVersion: 2 },
    ]);
  await expect.poll(() => liveKitSocketAttempts).toBe(3);
  await expect.poll(() => heldLiveKitSocketClosed).toBe(false);
  await expect(
    page.getByRole('button', { name: 'Cancel microphone setup', exact: true }),
  ).toBeVisible();
  officeServerSocket?.send(
    `42/office,["office:access-ended",${JSON.stringify({
      officeEpoch,
      reason: 'authorization_ended',
    })}]`,
  );
  await expect(page.getByText('Office access ended. Re-enter to reconnect.')).toBeVisible();
  // Access loss must tear down the pending media attempt owned by the mounted office preview.
  await expect.poll(() => heldLiveKitSocketClosed).toBe(true);
  await expect(page.locator('.office-call-feedback').getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.office-scene svg.office-map')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Join' })).toBeVisible();
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByText('1 person in the office')).toBeVisible();
  await expect(page.locator('.office-map-heading strong')).toHaveText('Live Vivo office');

  await page.getByRole('button', { name: 'Leave office' }).click();
  await expect(page).toHaveURL('/companies');
  await expect(page.getByRole('heading', { name: 'Your companies' })).toBeVisible();
  await expect(page.locator('.office-scene .office-map')).toHaveCount(0);
  await expect.poll(() => officeEvents.filter((event) => event === 'disconnect').length).toBe(3);

  // An explicit microphone choice at entry carries into nearby voice after admission.
  teammateNearby = false;
  await page.getByRole('link', { name: 'Open office', exact: true }).click();
  await page.getByRole('button', { name: 'Turn microphone on', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Turn microphone off', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Mute proximity microphone', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#office-microphone-help')).toContainText(
    'will turn on when a nearby coworker joins a conversation',
  );
  expect(
    await page.evaluate(() =>
      (window as unknown as { __entryCaptures: MediaStream[] }).__entryCaptures.every((stream) =>
        stream.getTracks().every((track) => track.readyState === 'ended'),
      ),
    ),
  ).toBe(true);
  await page.getByRole('button', { name: 'Leave office' }).click();
  await expect(page).toHaveURL('/companies');
  await page.goBack();
  await expect(page).toHaveURL(`/companies/${workspace.id}/offices/${officeId}`);
  await expect(page.getByText('1 person in the office')).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(`/companies/${workspace.id}/offices/${officeId}`);
  await expect(page.getByText('1 person in the office')).toBeVisible();
  await expect(lighting).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Activate proximity microphone', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Messages', exact: true }).click();
  await expect(page).toHaveURL(`/companies/${workspace.id}/offices/${officeId}?panel=messages`);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Message General' })).toBeVisible();
  await expect(page).toHaveURL(`/companies/${workspace.id}/offices/${officeId}?panel=messages`);
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 720 });
  const mobileDialog = page.getByRole('dialog', { name: 'Messages' });
  await expect(mobileDialog).toBeVisible();
  const bounds = (await mobileDialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
  await page.setViewportSize(viewport);
  await page.getByRole('button', { name: 'Close Messages', exact: true }).click();
  // Observe real oscillator starts in the mounted UI; the socket transport remains mocked.
  await page.evaluate(() => {
    const probe = { notes: [] as number[], blocked: false };
    Object.assign(window, { __waveSoundProbe: probe });
    const state = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state')!;
    Object.defineProperty(AudioContext.prototype, 'state', {
      configurable: true,
      get() {
        return probe.blocked ? 'suspended' : state.get!.call(this);
      },
    });
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = function () {
      return probe.blocked
        ? Promise.reject(new DOMException('Blocked', 'NotAllowedError'))
        : resume.call(this);
    };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when) {
      if ([880, 1174.6600341796875].includes(this.frequency.value)) {
        probe.notes.push(this.frequency.value);
      }
      return start.call(this, when);
    };
  });
  officeServerSocket?.send(
    `42/office,["world:snapshot",${JSON.stringify({
      officeEpoch,
      stateVersion: 1000000,
      serverTime: Date.now(),
      participants: [participationId, teammateParticipationId].map((id) => ({
        participationId: id,
        userId: id === participationId ? account.id : teammateParticipationId,
        displayName: id === participationId ? account.displayName : 'Office Teammate',
        appearance: { bodyId: 'commons-worker', paletteId: 'teal' },
        position: officeManifest.spawn,
        facing: 'south',
        availability: 'available',
        seatId: null,
        lastProcessedInputSequence: 0,
      })),
      seats: [],
    })}]`,
  );
  setOfficeStateVersion?.(1000000);
  await expect(page.getByText('2 people in the office')).toBeVisible();
  await expect(memberSidebar.getByText('Online (2)')).toBeVisible();
  await expect(memberSidebar.getByText('Offline (0)')).toBeVisible();
  const directoryParticipant = (id: string) => ({
    participationId: id,
    userId: id === participationId ? account.id : teammateParticipationId,
    displayName: id === participationId ? account.displayName : 'Office Teammate',
    appearance: { bodyId: 'commons-worker', paletteId: 'teal' },
    position: officeManifest.spawn,
    facing: 'south',
    availability: 'available',
    seatId: null,
    lastProcessedInputSequence: 0,
  });
  const sendDirectorySnapshot = (version: number, includeTeammate: boolean) => {
    setOfficeStateVersion?.(version);
    officeServerSocket?.send(
      `42/office,["world:snapshot",${JSON.stringify({
        officeEpoch,
        stateVersion: version,
        serverTime: Date.now(),
        participants: [participationId, ...(includeTeammate ? [teammateParticipationId] : [])].map(
          directoryParticipant,
        ),
        seats: [],
      })}]`,
    );
  };
  sendDirectorySnapshot(1000001, false);
  await expect(memberSidebar.getByText('Online (2)')).toBeVisible();
  await expect(memberSidebar.getByText('Reconnecting', { exact: true })).toBeVisible();
  await page.waitForTimeout(7100);
  await expect(memberSidebar.getByText('Online (1)')).toBeVisible();
  await expect(memberSidebar.getByText('Offline (1)')).toBeVisible();
  sendDirectorySnapshot(1000002, true);
  await expect(memberSidebar.getByText('Online (2)')).toBeVisible();
  await expect(memberSidebar.getByText('Offline (0)')).toBeVisible();
  const waveId = 'f3e6c7c8-49f2-49ef-92b6-609ddca1c111';
  const sendWave = (eventId: string, recipientId = participationId) =>
    officeServerSocket?.send(
      `42/office,["office:wave",${JSON.stringify({
        eventId,
        officeEpoch,
        senderParticipationId: teammateParticipationId,
        senderName: 'Office Teammate',
        recipientParticipationId: recipientId,
        recipientName: account.displayName,
        durationMs: 2200,
      })}]`,
    );
  const noteCount = () =>
    page.evaluate(
      () =>
        (window as Window & { __waveSoundProbe: { notes: number[] } }).__waveSoundProbe.notes
          .length,
    );
  sendWave(waveId);
  await expect(page.getByText('Office Teammate waved to you.', { exact: true })).toBeVisible();
  await expect.poll(noteCount).toBe(2);
  // A duplicate and a wave for another member must not schedule more notes.
  sendWave(waveId);
  sendWave('f3e6c7c8-49f2-49ef-92b6-609ddca1c112', teammateParticipationId);
  await page.waitForTimeout(300);
  expect(await noteCount()).toBe(2);
  await page.evaluate(() => localStorage.setItem('office-effects-volume', '0'));
  sendWave('f3e6c7c8-49f2-49ef-92b6-609ddca1c113');
  await expect(page.locator('[data-wave-id="f3e6c7c8-49f2-49ef-92b6-609ddca1c113"]')).toBeVisible();
  expect(await noteCount()).toBe(2);
  await page.evaluate(() => {
    localStorage.setItem('office-effects-volume', '0.7');
    (window as Window & { __waveSoundProbe: { blocked: boolean } }).__waveSoundProbe.blocked = true;
  });
  sendWave('f3e6c7c8-49f2-49ef-92b6-609ddca1c114');
  await expect(page.locator('[data-wave-id="f3e6c7c8-49f2-49ef-92b6-609ddca1c114"]')).toBeVisible();
  expect(await noteCount()).toBe(2);
  await page.evaluate(() => {
    (window as Window & { __waveSoundProbe: { blocked: boolean } }).__waveSoundProbe.blocked =
      false;
  });
  await page.locator('#office-map').click({ position: { x: 10, y: 10 } });
  sendWave('f3e6c7c8-49f2-49ef-92b6-609ddca1c115');
  await expect.poll(noteCount).toBe(4);

  const camera = page.getByRole('button', { name: 'Turn camera preview on' });
  await page.context().grantPermissions(['camera']);
  const micCalls = await page.evaluate(
    () => (window as Window & { __microphoneTest: { requests: number } }).__microphoneTest.requests,
  );
  await camera.click();
  const privatePreview = page.getByLabel('Private camera preview');
  await expect(privatePreview).toBeVisible();
  await expect
    .poll(() => privatePreview.evaluate((element: HTMLVideoElement) => element.videoWidth))
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Turn camera preview off' }).click();
  await expect(privatePreview).toHaveCount(0);
  await camera.hover();
  await expect(page.locator('#office-camera-help')).toContainText('setup is saved');
  await camera.click();
  await expect(privatePreview).toBeVisible();
  await page.context().clearPermissions();
  await expect(privatePreview).toHaveCount(0);
  await expect(camera).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#office-camera-help')).toContainText(
    /access is needed again|disconnected/,
  );
  expect(
    await page.evaluate(
      () =>
        (window as Window & { __microphoneTest: { requests: number } }).__microphoneTest.requests,
    ),
  ).toBe(micCalls);
  await page.context().grantPermissions(['camera']);
  await page.reload();
  await camera.hover();
  await expect(page.locator('#office-camera-help')).toContainText('setup is saved');
  await expect(camera).toHaveAttribute('aria-pressed', 'false');
  await expect(privatePreview).toHaveCount(0);

  await page.getByRole('button', { name: 'Leave office', exact: true }).click();
  // Leaving the entry screen also releases a microphone that was explicitly opened there.
  await expect(page).toHaveURL('/companies');
  await page.getByRole('link', { name: 'Open office', exact: true }).click();
  await page.getByRole('button', { name: 'Turn microphone on', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Turn microphone off', exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Back to companies' }).click();
  await expect(page.getByRole('heading', { name: 'Your companies' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as { __entryCaptures: MediaStream[] }).__entryCaptures.every((stream) =>
        stream.getTracks().every((track) => track.readyState === 'ended'),
      ),
    ),
  ).toBe(true);
  await expect(page.locator('.office-scene .office-map')).toHaveCount(0);
  await page.getByRole('link', { name: 'Company details' }).click();
  await page.getByRole('link', { name: 'Space settings' }).click();
  await expect(page.getByRole('heading', { name: 'E2E Company' })).toBeVisible();
  await expect(
    page.locator('.space-member-list').getByText('Office Teammate', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Workspace invitation link' })).toBeVisible();
  await page.getByLabel('Display name').fill('E2E Updated Company');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Space name updated.' })).toBeVisible();
  conflictNextRename = true;
  await page.getByLabel('Display name').fill('E2E Conflict Draft');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('alert')).toContainText('Your draft is preserved');
  await expect(page.getByLabel('Display name')).toHaveValue('E2E Conflict Draft');
  await expect(page.getByRole('heading', { name: 'E2E Updated Elsewhere' })).toBeVisible();
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Space name updated.' })).toBeVisible();
  await page.getByLabel('Meeting room count').fill('20');
  await page.getByRole('button', { name: 'Save room count' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Office layout saved with 20 rooms.' }),
  ).toBeVisible();
  await page.context().grantPermissions(['camera', 'microphone']);
  const cameraHelp = page.locator('#office-camera-help');
  const enterFixtureOffice = async () => {
    await page.goto(`/companies/${fixtureWorkspaceId}/offices/${fixtureOfficeId}/entry`);
    await expect(
      page.getByRole('button', { name: 'Turn microphone on', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await camera.hover();
    await expect(camera).toHaveAttribute('aria-pressed', 'false');
    await expect(privatePreview).toHaveCount(0);
  };
  const signOutAndBackIn = async (email: string) => {
    await page.goto('/companies');
    await expect(page.getByRole('heading', { name: 'Your companies' })).toBeVisible();
    await page.getByRole('link', { name: 'Profile', exact: true }).click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill('an accepted browser-test password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL('/companies');
  };

  await enterFixtureOffice();
  await expect(cameraHelp).toContainText('setup is saved');
  fixtureWorkspaceId = '8b839c68-a211-48f2-a38f-d15e7558a4ea';
  fixtureOfficeId = 'cf92b3ad-d3e9-430d-82f5-6e91cbe9dfe2';
  await enterFixtureOffice();
  await expect(cameraHelp).toContainText('setup is saved');
  await signOutAndBackIn(account.email);
  await enterFixtureOffice();
  await expect(cameraHelp).toContainText('setup is saved');
  await signOutAndBackIn(anotherAccount.email);
  await enterFixtureOffice();
  await expect(cameraHelp).toContainText('Camera preview is off.');
  await camera.click();
  await expect(privatePreview).toBeVisible();

  workspaceRole = 'member';
  const otherOffice = `/companies/${fixtureWorkspaceId}/offices/${fixtureOfficeId}`;
  await page.goto(`${otherOffice}/invitations`);
  await expect(page).toHaveURL(`${otherOffice}/entry?panel=profile`);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(settings.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Workspace', exact: true })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: 'Invitations', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close Settings' }).click();
  await expect(page.getByRole('button', { name: 'Invite people' })).toHaveCount(0);
  await page.goto(`${otherOffice}?panel=workspace`);
  await expect(settings.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Workspace', exact: true })).toHaveCount(0);

  workspaceRole = 'admin';
  await page.goto(`${otherOffice}/chat`);
  await expect(page).toHaveURL(`${otherOffice}/entry?panel=messages`);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Messages' })).toBeVisible();
  await page.getByRole('button', { name: 'Close Messages' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings.getByRole('button', { name: 'Workspace', exact: true }).click();
  await expect(settings.getByRole('heading', { name: 'Office rooms' })).toBeVisible();
  await expect(settings.getByRole('heading', { name: 'Transfer ownership' })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: 'Invitations', exact: true })).toBeVisible();

  activeManifest = mapManifestSchema.parse(
    JSON.parse(
      readFileSync(
        new URL('../../packages/assets/manifests/commons-map.json', import.meta.url),
        'utf8',
      ),
    ),
  );
  await page.goto(`${otherOffice}/entry`);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  const commonsMap = page.getByRole('group', {
    name: 'Live Commons office map with server-positioned participants',
  });
  const canvas = commonsMap.locator('canvas');
  await expect(canvas).toBeVisible();
  await commonsMap.focus();
  const previousInputs = movementInputs.length;
  const commonsConnections = officeConnections;
  await page.keyboard.down('ArrowRight');
  await expect.poll(() => movementInputs.slice(previousInputs).some(({ dx }) => dx > 0)).toBe(true);
  const inputsBeforeActivityOpened = movementInputs.length;
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Activity' })).toBeVisible();
  const commonsStop = await waitForStopAfter(inputsBeforeActivityOpened);
  const seatActionsInActivity = officeEvents.filter((event) => event.startsWith('seat:')).length;
  await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await page.keyboard.press('w');
  await page.keyboard.press('e');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Activity' })).toHaveCount(0);
  await expect(canvas).toBeVisible();
  expect(movementInputs.slice(commonsStop + 1).filter((input) => !isStopInput(input))).toEqual([]);
  expect(officeEvents.filter((event) => event.startsWith('seat:'))).toHaveLength(
    seatActionsInActivity,
  );
  expect(officeConnections).toBe(commonsConnections);
  await commonsMap.focus();
  const inputsBeforeResuming = movementInputs.length;
  await page.keyboard.down('ArrowLeft');
  await expect
    .poll(() => movementInputs.slice(inputsBeforeResuming).some(({ dx }) => dx < 0))
    .toBe(true);
  await page.keyboard.up('ArrowLeft');

  expect(unexpectedApiCalls).toEqual([]);
  expect(officeEvents).toContain('connect');
  expect(officeEvents).toContain('presence:update');
  expect(officeEvents).toContain('seat:sit');
  expect(officeEvents).toContain('seat:stand');
  expect(officeEvents).toContain('world:input');
  // Removing the status card must not remove expiry cleanup.
  await page.clock.install({ time: new Date(session.idleExpiresAt) });
  await page.clock.fastForward(1_100);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(
    page.getByText('Your session has expired. Sign in again to continue.'),
  ).toBeVisible();
});
