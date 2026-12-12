import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { OFFICE_LIMITS, OFFICE_PROTOCOL_VERSION } from '@gather/contracts';
import type { WorldSnapshot } from '@gather/contracts';
import {
  COMMONS_GEOMETRY,
  VIVO_GEOMETRY,
  canStep,
  generateWorkspaceLayoutPreset,
  getWorkspaceLayoutTemplate,
  pixelToTile,
} from '@gather/world';
import commonsManifest from '@gather/assets/manifests/commons-map.json' with { type: 'json' };
import vivoManifest from '@gather/assets/manifests/vivo-map.json' with { type: 'json' };
import {
  claimableDesks,
  trustedOfficeMap,
  workspaceLayoutOfficeMap,
} from '../dist/modules/office/office-map-registry.js';
import { WorkspaceRoomAccess } from '../dist/modules/office/runtime/room-access.js';
import { OfficeRuntimeService } from '../dist/modules/office/runtime/office-runtime.service.js';
import type { ConsumedOfficeTicket } from '../dist/modules/office/runtime/office-runtime.service.js';

function ticket(userNumber: number, mapVersion = commonsManifest.mapVersion): ConsumedOfficeTicket {
  return {
    userId: `00000000-0000-4000-8000-${String(userNumber).padStart(12, '0')}`,
    displayName: `User ${userNumber}`,
    sessionId: `session-${userNumber}`,
    membershipGrantId: `grant-${userNumber}`,
    workspaceId: '10000000-0000-4000-8000-000000000001',
    officeId: '20000000-0000-4000-8000-000000000001',
    officeEpoch: '5fc87e60-62b8-4cf9-8edc-dcaa2a1d8249',
    mapVersion,
    protocolVersion: OFFICE_PROTOCOL_VERSION,
  };
}

function meetingFixture(count = 3, screenSharingEnabled = true) {
  const runtime = new OfficeRuntimeService(screenSharingEnabled);
  const actors = Array.from({ length: count }, (_, index) => ticket(index + 1));
  const reservations = actors.map((actor, index) =>
    runtime.reserve(actor, `screen-share-socket-${index + 1}`),
  );
  const office = (
    runtime as unknown as {
      offices: Map<
        string,
        { participants: Map<string, { publicState: WorldSnapshot['participants'][number] }> }
      >;
    }
  ).offices.get(actors[0]!.officeId)!;
  const room = COMMONS_GEOMETRY.zones.find((zone) => zone.kind === 'meeting')!;
  const position = {
    x: (room.bounds.tx + 0.5) * COMMONS_GEOMETRY.tileSize,
    y: (room.bounds.ty + 0.5) * COMMONS_GEOMETRY.tileSize,
  };
  const join = (index: number) => {
    office.participants.get(reservations[index]!.participationId)!.publicState.position = position;
    return runtime.reconcileProximity(actors[index]!.officeId);
  };
  const currentMeeting = () =>
    runtime.meetingZones(actors[0]!.officeId)!.zones.find((zone) => zone.zoneId === room.zoneId)!
      .meeting!;
  const operate = (
    operation: 'start' | 'confirm' | 'stop',
    index: number,
    shareId: string,
    conversationVersion = currentMeeting().version,
    socketId = `screen-share-socket-${index + 1}`,
  ) => {
    const actor = actors[index]!;
    const participationId = reservations[index]!.participationId;
    const common = [
      actor.officeId,
      actor.workspaceId,
      actor.userId,
      socketId,
      participationId,
      actor.officeEpoch,
      currentMeeting().conversationId,
    ] as const;
    if (operation === 'start')
      return runtime.startMeetingScreenShare(...common, conversationVersion, shareId);
    if (operation === 'confirm') return runtime.confirmMeetingScreenShare(...common, shareId);
    return runtime.stopMeetingScreenShare(...common, shareId);
  };
  return { runtime, actors, reservations, room, join, currentMeeting, operate };
}

describe('Gather layout versions', () => {
  it('resolves both published and compact desks by version without accepting mismatched layouts', () => {
    const preset = 'gather-hello-world';
    const layout = generateWorkspaceLayoutPreset(preset, 5);
    const compact = workspaceLayoutOfficeMap(layout, preset);
    const published = workspaceLayoutOfficeMap(layout, preset, 'full');
    const earlier = workspaceLayoutOfficeMap(layout, preset, 'compact-v1');
    expect(compact.manifest.mapVersion).not.toBe(published.manifest.mapVersion);
    for (const map of [published, earlier, compact]) {
      const version = map.manifest.mapVersion;
      const resolved = trustedOfficeMap(version, layout, preset);
      expect(resolved?.geometry).toEqual(map.geometry);
      expect(
        trustedOfficeMap(version, generateWorkspaceLayoutPreset(preset, 6), preset),
      ).toBeNull();
    }
    expect(claimableDesks(published)[0]).toMatchObject({ claimArea: { tx: 15, ty: 50 } });
    expect(claimableDesks(earlier)[0]).toMatchObject({ claimArea: { tx: 5, ty: 3 } });
    expect(claimableDesks(compact)[0]).toMatchObject({ claimArea: { tx: 1, ty: 1 } });
  });
});

describe('personal office entry', () => {
  it('cleans only temporary items in the actor’s currently occupied, claimed office', () => {
    const preset = 'studio-orthogonal';
    const layout = generateWorkspaceLayoutPreset(preset, 4);
    const map = workspaceLayoutOfficeMap(layout, preset);
    const actor = ticket(1);
    const other = ticket(2);
    const roomAccess = new WorkspaceRoomAccess(map, actor.officeEpoch, map.manifest.mapVersion);
    const firstRoom = 'private-office-1';
    const secondRoom = 'private-office-2';
    const firstSeat = `${firstRoom}-furniture:0`;
    const secondSeat = `${secondRoom}-furniture:0`;
    const claims = new Map([
      [firstSeat, actor.userId],
      [secondSeat, other.userId],
    ]);
    roomAccess.setClaims(claims);
    const room = (roomId: string) =>
      roomAccess.roomItems().rooms.find((item) => item.roomId === roomId)!;
    const owner = {
      participationId: randomUUID(),
      displayName: actor.displayName,
      position: { x: 144, y: 496 },
    };
    const visitor = {
      participationId: randomUUID(),
      displayName: other.displayName,
      position: { x: 1040, y: 496 },
    };
    roomAccess.track(owner, actor.userId);
    roomAccess.track(visitor, other.userId);
    const change = (
      person: typeof owner,
      roomId: string,
      action: 'place' | 'clean',
      expectedVersion = room(roomId).version,
    ) =>
      roomAccess.changeTemporaryItems(person.participationId, person.position, {
        roomId,
        action,
        expectedVersion,
      });

    expect(change(owner, firstRoom, 'place')).toBeNull();
    expect(change(visitor, secondRoom, 'place')).toBeNull();
    expect(change(owner, firstRoom, 'place')).toBe('conflict');
    expect(change(owner, firstRoom, 'clean', 0)).toBe('stale_version');

    // Move out after the control was displayed, before the command is processed.
    const pendingVersion = room(firstRoom).version;
    const inside = owner.position;
    owner.position = { x: 112, y: 592 };
    roomAccess.track(owner, actor.userId);
    expect(change(owner, firstRoom, 'clean', pendingVersion)).toBe('unauthorized');
    visitor.position = inside;
    roomAccess.track(visitor, other.userId);
    expect(change(visitor, firstRoom, 'clean')).toBe('unauthorized');
    expect(room(firstRoom).items).toHaveLength(1);
    expect(room(secondRoom).items).toHaveLength(1);

    owner.position = inside;
    roomAccess.track(owner, actor.userId);
    expect(change(owner, firstRoom, 'clean', pendingVersion)).toBeNull();
    expect(room(firstRoom).items).toHaveLength(0);
    expect(room(secondRoom).items).toHaveLength(1);
    expect(map.seats.some(({ seatId }) => seatId === firstSeat)).toBe(true);
    expect(change(owner, firstRoom, 'clean', pendingVersion)).toBe('stale_version');

    roomAccess.setClaims(new Map([[secondSeat, other.userId]]));
    expect(change(owner, firstRoom, 'clean')).toBe('unauthorized');
  });

  it('blocks the doorway, issues a one-use visitor approval, and unlocks when the desk claim ends', () => {
    const preset = 'repo-campus-hall';
    const layout = generateWorkspaceLayoutPreset(preset, 4);
    const map = workspaceLayoutOfficeMap(layout, preset);
    const placement = layout.find(({ templateId }) => templateId === 'private-office')!;
    const template = getWorkspaceLayoutTemplate(placement.templateId, preset, placement.origin);
    const { door, height } = template;
    const { tx, ty } = placement.origin;
    const outside = { tx: tx + door.offset, ty: door.side === 'south' ? ty + height : ty - 1 };
    const inside = { tx: outside.tx, ty: outside.ty + (door.side === 'south' ? -1 : 1) };
    expect(canStep(outside, inside, map.validated.bounds, map.validated.collision)).toBe(true);
    const center = ({ tx, ty }: { tx: number; ty: number }) => ({
      x: tx * 32 + 16,
      y: ty * 32 + 16,
    });
    const seat = claimableDesks(map).find(({ seatId }) => seatId.startsWith(placement.id))!;
    const runtime = new OfficeRuntimeService();
    const owner: ConsumedOfficeTicket = {
      ...ticket(1, map.manifest.mapVersion),
      publishedLayout: layout,
      publishedPreset: preset,
    };
    const visitor = { ...owner, userId: ticket(2).userId, displayName: 'Visitor' };
    const observer = { ...owner, userId: ticket(3).userId, displayName: 'Observer' };
    const host = runtime.reserve(owner, 'host');
    const guest = runtime.reserve(visitor, 'guest');
    const third = runtime.reserve(observer, 'third');
    const { officeId, workspaceId, officeEpoch } = owner;
    const office = (
      runtime as unknown as {
        offices: Map<
          string,
          {
            participants: Map<string, { publicState: WorldSnapshot['participants'][number] }>;
            meetingGroups: Map<string, { members: Array<{ participationId: string }> }>;
          }
        >;
      }
    ).offices.get(officeId)!;
    const hostState = office.participants.get(host.participationId)!.publicState;
    const guestState = office.participants.get(guest.participationId)!.publicState;
    const thirdState = office.participants.get(third.participationId)!.publicState;
    hostState.position = center(seat.tile);
    guestState.position = center(outside);
    thirdState.position = center(outside);
    let now = performance.now();
    let sequence = 0;
    const step = () => {
      now += 50;
      runtime.tick(officeId, now);
    };
    const move = (
      actor: typeof guest,
      userId: string,
      socketId: string,
      waypoint?: typeof inside,
    ) =>
      runtime.setMovementIntent(
        officeId,
        workspaceId,
        userId,
        socketId,
        actor.participationId,
        {
          eventId: randomUUID(),
          officeEpoch,
          sequence: ++sequence,
          dx: 0,
          dy: 0,
          ...(waypoint && { waypoint }),
        },
        now,
      );
    const room = () =>
      runtime.roomAccess(officeId)!.rooms.find(({ roomId }) => roomId === placement.id)!;
    const lock = (locked: boolean, id = host.participationId, socket = 'host') =>
      runtime.setRoomLock(officeId, workspaceId, socket, id, officeEpoch, {
        roomId: placement.id,
        expectedVersion: room().version,
        locked,
      });
    const respond = (
      requestId: string,
      decision: 'approve' | 'decline',
      id = host.participationId,
      socket = 'host',
    ) =>
      runtime.respondToRoomEntry(officeId, workspaceId, socket, id, officeEpoch, {
        requestId,
        decision,
      });

    step();
    runtime.setRoomDeskOwners(
      officeId,
      workspaceId,
      officeEpoch,
      new Map([[seat.seatId, owner.userId]]),
    );
    expect(lock(true, guest.participationId, 'guest')).toBe('unauthorized');
    expect(lock(true)).toBeNull();
    expect(move(guest, visitor.userId, 'guest', inside)).toBeNull();
    for (let tick = 0; tick < 5; tick++) step();
    expect(pixelToTile(guestState.position)).toEqual(outside);
    const pending = runtime.roomEntryNotices(officeId);
    expect(pending).toEqual([
      {
        socketId: 'guest',
        update: expect.objectContaining({
          audience: 'requester',
          status: 'pending',
          requesterName: 'Visitor',
        }),
      },
      {
        socketId: 'host',
        update: expect.objectContaining({
          audience: 'manager',
          status: 'pending',
          requesterName: 'Visitor',
        }),
      },
    ]);
    const requestId = pending[0]!.update.requestId;
    expect(runtime.roomEntryNotices(officeId, guest.participationId)[0]?.update.requestId).toBe(
      requestId,
    );
    expect(runtime.roomEntryNotices(officeId, third.participationId)).toEqual([]);
    expect(respond(requestId, 'approve', third.participationId, 'third')).toBe('unauthorized');
    expect(respond(requestId, 'decline')).toBeNull();
    expect(respond(requestId, 'approve')).toBe('conflict');
    expect(move(guest, visitor.userId, 'guest', inside)).toBeNull();
    step();
    expect(runtime.roomEntryNotices(officeId).map(({ update }) => update.status)).toEqual([
      'declined',
      'declined',
    ]);

    expect(move(guest, visitor.userId, 'guest')).toBeNull();
    expect(move(guest, visitor.userId, 'guest', inside)).toBeNull();
    step();
    const next = runtime.roomEntryNotices(officeId, guest.participationId)[0]!.update.requestId;
    expect(next).not.toBe(requestId);
    expect(respond(next, 'approve')).toBeNull();
    expect(pixelToTile(guestState.position)).toEqual(outside);
    expect(
      office.meetingGroups
        .get(placement.id)
        ?.members.map(({ participationId }) => participationId) ?? [],
    ).not.toContain(guest.participationId);

    expect(move(third, observer.userId, 'third', inside)).toBeNull();
    for (let tick = 0; tick < 4; tick++) step();
    expect(pixelToTile(guestState.position)).toEqual(inside);
    expect(
      office.meetingGroups.get(placement.id)?.members.map(({ participationId }) => participationId),
    ).toContain(guest.participationId);
    expect(pixelToTile(thirdState.position)).toEqual(outside);
    expect(room().locked).toBe(true);
    expect(
      runtime
        .roomEntryNotices(officeId)
        .some(({ update }) => update.requestId === next && update.status === 'entered'),
    ).toBe(true);

    expect(move(guest, visitor.userId, 'guest', outside)).toBeNull();
    for (let tick = 0; tick < 5; tick++) step();
    expect(move(guest, visitor.userId, 'guest', inside)).toBeNull();
    for (let tick = 0; tick < 5; tick++) step();
    expect(pixelToTile(guestState.position)).toEqual(outside);
    runtime.setRoomDeskOwners(officeId, workspaceId, officeEpoch, new Map());
    expect(room().locked).toBe(false);
    expect(runtime.roomEntryNotices(officeId, guest.participationId)).toEqual([]);
    step();
    expect(pixelToTile(guestState.position)).toEqual(inside);
  });
});

describe('office runtime reservations', () => {
  it('keeps occupied private-office media scoped to the room and preserves its generation as members change', () => {
    const runtime = new OfficeRuntimeService(true);
    const publishedPreset = 'studio-orthogonal';
    const publishedLayout = generateWorkspaceLayoutPreset(publishedPreset, 6);
    const map = workspaceLayoutOfficeMap(publishedLayout, publishedPreset);
    const actors = [1, 2, 3].map<ConsumedOfficeTicket>((id) => ({
      ...ticket(id, map.manifest.mapVersion),
      publishedLayout,
      publishedPreset,
    }));
    const [first, second, third] = actors.map(
      (actor, index) => runtime.reserve(actor, `private-room-${index}`).participationId,
    ) as [string, string, string];
    const actor = actors[0]!;
    const office = (
      runtime as unknown as {
        offices: Map<
          string,
          { participants: Map<string, { publicState: WorldSnapshot['participants'][number] }> }
        >;
      }
    ).offices.get(actor.officeId)!;
    const [room, nearbyRoom] = publishedLayout.filter(
      ({ templateId }) => templateId === 'private-office',
    );
    const place = (id: string, target: typeof room) => {
      const placement = target!;
      const { origin, templateId } = placement;
      const { arrival } = getWorkspaceLayoutTemplate(templateId, publishedPreset, origin);
      const { tileSize } = map.geometry;
      office.participants.get(id)!.publicState.position = {
        x: (origin.tx + arrival.tx + 0.5) * tileSize,
        y: (origin.ty + arrival.ty + 0.5) * tileSize,
      };
    };
    place(first, room);
    place(third, nearbyRoom);
    expect(runtime.reconcileProximity(actor.officeId)).toEqual([]);

    place(second, room);
    const [joining] = runtime.reconcileProximity(actor.officeId);
    const generation = joining!.update.generation;
    const [active] = runtime.activateProximityGeneration(generation, new Set([first, second]));
    expect(active?.update).toMatchObject({ zoneId: room!.id, state: 'active', generation });
    expect(new Set(active?.socketIds)).toEqual(new Set(['private-room-0', 'private-room-1']));
    expect(runtime.conversationMediaPermits()).toEqual(
      expect.arrayContaining(
        [first, second].map((identity) =>
          expect.objectContaining({ generation, identity, sources: ['microphone', 'camera'] }),
        ),
      ),
    );
    const { conversationId, version } = active!.update;
    const shareId = randomUUID();
    const startSharing = (index: number, identity: string) =>
      runtime.startMeetingScreenShare(
        actor.officeId,
        actor.workspaceId,
        actors[index]!.userId,
        `private-room-${index}`,
        identity,
        actor.officeEpoch,
        conversationId,
        version,
        shareId,
      );
    expect(startSharing(2, third)).toBe('unauthorized');
    expect(startSharing(0, first)).toBeNull();
    expect(
      runtime.conversationMediaPermits().find(({ identity }) => identity === first)?.sources,
    ).toEqual(['microphone', 'camera', 'screen_share']);

    place(third, room);
    runtime.reconcileProximity(actor.officeId);
    expect(
      runtime.activateProximityGeneration(generation, new Set([first, second, third]))[0]?.update,
    ).toMatchObject({ conversationId, generation });
    place(third, nearbyRoom);
    runtime.reconcileProximity(actor.officeId);
    expect(
      runtime
        .conversationMediaPermits()
        .map(({ identity }) => identity)
        .sort(),
    ).toEqual([first, second].sort());
    expect(runtime.activeMeetingScreenShare(generation)?.shareId).toBe(shareId);

    place(first, nearbyRoom);
    runtime.reconcileProximity(actor.officeId);
    expect(runtime.activeMeetingScreenShare(generation)).toBeNull();
    expect(
      runtime.conversationMediaPermits().some((permit) => permit.generation === generation),
    ).toBe(false);
  });

  it('projects stable meeting rooms with authoritative occupancy, admission, and entrances', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1);
    const reservation = runtime.reserve(active, 'socket-1');
    const office = (
      runtime as unknown as {
        offices: Map<
          string,
          { participants: Map<string, { publicState: WorldSnapshot['participants'][number] }> }
        >;
      }
    ).offices.get(active.officeId)!;
    office.participants.get(reservation.participationId)!.publicState.position = {
      x: 2 * COMMONS_GEOMETRY.tileSize + 16,
      y: 4 * COMMONS_GEOMETRY.tileSize + 16,
    };
    office.participants.get(reservation.participationId)!.publicState.seatId = 'seat-inside-room';
    const rooms = runtime.meetingZones(active.officeId);
    expect(rooms?.zones.map((zone) => zone.zoneId)).toEqual([
      'commons-northwest-meeting',
      'commons-southeast-meeting',
    ]);
    expect(rooms?.zones[0]).toMatchObject({
      occupancy: [reservation.participationId],
      admittedMembers: [],
      accessPolicy: 'presence-based',
      meeting: null,
      entrances: [{ side: 'south', at: 4, state: 'occupied' }],
    });
    runtime.reconcileProximity(active.officeId);
    expect(runtime.meetingZones(active.officeId)?.zones[0]?.admittedMembers).toEqual([
      reservation.participationId,
    ]);
    expect(runtime.meetingZones(active.officeId)?.zones[0]?.meeting).toMatchObject({
      hostParticipationId: reservation.participationId,
      state: 'joining',
    });
    office.participants.get(reservation.participationId)!.publicState.position = {
      ...COMMONS_GEOMETRY.spawn,
    };
    runtime.reconcileProximity(active.officeId);
    expect(runtime.meetingZones(active.officeId)?.zones[0]?.admittedMembers).toEqual([]);
    expect(runtime.proximityMediaPermits()).toEqual([]);
  });

  it('retires media authorization as soon as authoritative position leaves an admitted room', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1);
    const reservation = runtime.reserve(active, 'socket-1');
    const office = (
      runtime as unknown as {
        offices: Map<
          string,
          { participants: Map<string, { publicState: { position: { x: number; y: number } } }> }
        >;
      }
    ).offices.get(active.officeId)!;
    const participant = office.participants.get(reservation.participationId)!;
    participant.publicState.position = {
      x: 2 * COMMONS_GEOMETRY.tileSize + 16,
      y: 4 * COMMONS_GEOMETRY.tileSize + 16,
    };
    expect(runtime.proximityMediaPermits()).toMatchObject([
      { identity: reservation.participationId, sources: ['microphone', 'camera'] },
    ]);
    runtime.reconcileProximity(active.officeId);
    // The presence read admitted the occupant and meeting state is queued separately.
    const meetingRuntime = (
      runtime as unknown as {
        offices: Map<string, { meetingGroups: Map<string, { generation: string }> }>;
      }
    ).offices.get(active.officeId)!;
    const generation = meetingRuntime.meetingGroups.get('commons-northwest-meeting')!.generation;
    expect(runtime.activateProximityGeneration(generation)[0]?.update.state).toBe('active');
    const meeting = runtime.meetingZones(active.officeId)!.zones[0]!.meeting!;
    expect(runtime.proximityMediaPermits()).toMatchObject([
      { identity: reservation.participationId, generation },
    ]);
    participant.publicState.position = { ...COMMONS_GEOMETRY.spawn };
    expect(
      runtime.conversationMediaParticipation(
        reservation.participationId,
        meeting.conversationId,
        meeting.version,
      ),
    ).toBeNull();
    runtime.reconcileProximity(active.officeId);
    expect(runtime.proximityMediaPermits()).toEqual([]);
    expect(runtime.meetingZones(active.officeId)?.zones[0]?.admittedMembers).toEqual([]);
  });

  it('admits by presence, suppresses re-entry after manual leave, and keeps stable room identity', () => {
    const runtime = new OfficeRuntimeService();
    const actors = [ticket(1), ticket(2), ticket(3)];
    const reservations = actors.map((actor, index) =>
      runtime.reserve(actor, `meeting-socket-${index + 1}`),
    );
    const office = (
      runtime as unknown as {
        offices: Map<
          string,
          {
            participants: Map<string, { publicState: { position: { x: number; y: number } } }>;
          }
        >;
      }
    ).offices.get(actors[0]!.officeId)!;
    office.participants.get(reservations[2]!.participationId)!.publicState.position = {
      x: 1200,
      y: 1200,
    };
    const roomPosition = {
      x: 2 * COMMONS_GEOMETRY.tileSize + 16,
      y: 4 * COMMONS_GEOMETRY.tileSize + 16,
    };
    const position = (index: number, inside: boolean) => {
      office.participants.get(reservations[index]!.participationId)!.publicState.position = inside
        ? roomPosition
        : COMMONS_GEOMETRY.spawn;
      return runtime.reconcileProximity(actors[0]!.officeId);
    };
    const currentMeeting = () =>
      runtime
        .meetingZones(actors[0]!.officeId)!
        .zones.find((zone) => zone.zoneId === 'commons-northwest-meeting')!.meeting!;
    const permits = () => runtime.proximityMediaPermits();
    const identitiesFor = (generation: string) =>
      new Set(
        permits()
          .filter((permit) => permit.generation === generation)
          .map((p) => p.identity),
      );

    const firstJoin = position(0, true);
    expect(firstJoin[0]?.socketIds).toEqual(['meeting-socket-1']);
    const first = currentMeeting();
    const firstGeneration = permits().find(
      (permit) => permit.identity === reservations[0]!.participationId,
    )!.generation;
    expect(
      runtime.activateProximityGeneration(firstGeneration, identitiesFor(firstGeneration))[0]
        ?.update.state,
    ).toBe('active');

    const secondJoinNotices = position(1, true);
    const secondJoinNotice = secondJoinNotices.find(
      (notice) =>
        notice.socketIds.includes('meeting-socket-2') && notice.update.state === 'joining',
    );
    expect(secondJoinNotice).toBeDefined();
    expect(secondJoinNotice!.socketIds).toContain('meeting-socket-2');
    expect(secondJoinNotice!.update).toMatchObject({
      state: 'joining',
      conversationId: first.conversationId,
      generation: firstGeneration,
    });
    expect(secondJoinNotice!.update.participants.map((p) => p.participationId).sort()).toEqual(
      [reservations[0]!.participationId, reservations[1]!.participationId].sort(),
    );
    expect(currentMeeting()).toMatchObject({
      conversationId: first.conversationId,
      state: 'active',
    });
    expect(currentMeeting().version).toBeGreaterThan(first.version);
    expect(
      runtime.activateProximityGeneration(
        firstGeneration,
        new Set([reservations[0]!.participationId]),
      ),
    ).toEqual([]);
    const afterJoinReady = runtime.activateProximityGeneration(
      firstGeneration,
      identitiesFor(firstGeneration),
    )[0]!.update;
    expect(afterJoinReady).toMatchObject({
      state: 'active',
      conversationId: first.conversationId,
      generation: firstGeneration,
    });
    expect(afterJoinReady.participants.map((p) => p.participationId).sort()).toEqual(
      [reservations[0]!.participationId, reservations[1]!.participationId].sort(),
    );
    expect(
      runtime.conversationMediaParticipation(
        reservations[0]!.participationId,
        first.conversationId,
        afterJoinReady.version,
      )?.generation,
    ).toBe(firstGeneration);

    const leaveSecond = runtime.leaveProximityConversation(
      actors[1]!.officeId,
      actors[1]!.workspaceId,
      actors[1]!.userId,
      'meeting-socket-2',
      reservations[1]!.participationId,
      actors[1]!.officeEpoch,
      first.conversationId,
      afterJoinReady.version,
    );
    expect(typeof leaveSecond).toBe('object');
    const departureNotices = runtime.reconcileProximity(actors[0]!.officeId);
    expect(departureNotices.map((notice) => notice.update.state)).toEqual(['ended', 'active']);
    const departureVersion = departureNotices[0]!.update.version;
    expect(departureNotices[0]!.update.generation).toBe(firstGeneration);
    expect(departureNotices[1]!.update.generation).toBe(firstGeneration);
    expect(
      runtime.conversationMediaParticipation(
        reservations[1]!.participationId,
        first.conversationId,
        departureVersion,
      ),
    ).toBeNull();

    const suppressedNotices = runtime.reconcileProximity(actors[0]!.officeId);
    expect(suppressedNotices).toEqual([]);
    expect(
      runtime.joinMeetingZone(
        actors[1]!.officeId,
        actors[1]!.workspaceId,
        actors[1]!.userId,
        'meeting-socket-2',
        reservations[1]!.participationId,
        actors[1]!.officeEpoch,
        'commons-northwest-meeting',
      ),
    ).toBe('conflict');

    expect(position(1, false)).toEqual([]);
    const reentryNotices = position(1, true);
    const reentryNotice = reentryNotices.find((notice) =>
      notice.socketIds.includes('meeting-socket-2'),
    )!;
    expect(reentryNotice.socketIds).toEqual(['meeting-socket-2']);
    expect(reentryNotice.update).toMatchObject({
      state: 'joining',
      conversationId: first.conversationId,
      generation: firstGeneration,
      version: expect.any(Number),
    });
    expect(reentryNotice.update.version).toBeGreaterThan(departureVersion);
    const reentryReady = runtime.activateProximityGeneration(
      firstGeneration,
      identitiesFor(firstGeneration),
    )[0]!.update;
    expect(reentryReady.participants).toHaveLength(2);
    expect(reentryReady.generation).toBe(firstGeneration);

    position(0, false);
    position(1, false);
    expect(currentMeeting()).toBeNull();

    position(2, true);
    const newMeeting = currentMeeting();
    const newGeneration = permits().find(
      (permit) => permit.identity === reservations[2]!.participationId,
    )!.generation;
    expect(newMeeting.conversationId).not.toBe(first.conversationId);
    expect(newGeneration).not.toBe(firstGeneration);
  });

  it('excludes unavailable occupants and retains locked-room approval before automatic admission', () => {
    const fixture = meetingFixture(3);
    fixture.join(0);
    const host = fixture.actors[0]!;
    const hostId = fixture.reservations[0]!.participationId;
    const meeting = fixture.currentMeeting();
    const generation = fixture.runtime
      .proximityMediaPermits()
      .find((permit) => permit.identity === hostId)!.generation;
    fixture.runtime.activateProximityGeneration(generation);
    expect(
      fixture.runtime.setMeetingLock(
        host.officeId,
        host.workspaceId,
        host.userId,
        'screen-share-socket-1',
        hostId,
        host.officeEpoch,
        {
          conversationId: meeting.conversationId,
          locked: true,
          expectedLockVersion: meeting.lockVersion,
        },
      ),
    ).toBeNull();

    const office = (
      fixture.runtime as unknown as {
        offices: Map<
          string,
          { participants: Map<string, { publicState: WorldSnapshot['participants'][number] }> }
        >;
      }
    ).offices.get(host.officeId)!;
    const roomPosition = {
      x: (fixture.room.bounds.tx + 0.5) * COMMONS_GEOMETRY.tileSize,
      y: (fixture.room.bounds.ty + 0.5) * COMMONS_GEOMETRY.tileSize,
    };
    const invitedId = fixture.reservations[1]!.participationId;
    const busyId = fixture.reservations[2]!.participationId;
    office.participants.get(invitedId)!.publicState.position = roomPosition;
    office.participants.get(busyId)!.publicState.position = roomPosition;
    office.participants.get(busyId)!.publicState.availability = 'busy';
    fixture.runtime.reconcileProximity(host.officeId);

    expect(fixture.currentMeeting().conversationId).toBe(meeting.conversationId);
    expect(fixture.runtime.meetingZones(host.officeId)!.zones[0]!.admittedMembers).toEqual([
      hostId,
    ]);
    expect(fixture.runtime.roomEntryNotices(host.officeId, busyId)).toEqual([]);
    const pending = fixture.runtime.roomEntryNotices(host.officeId, invitedId)[0]!.update;
    expect(pending.status).toBe('pending');
    expect(
      fixture.runtime.respondToRoomEntry(
        host.officeId,
        host.workspaceId,
        'screen-share-socket-1',
        hostId,
        host.officeEpoch,
        { requestId: pending.requestId, decision: 'approve' },
      ),
    ).toBeNull();
    fixture.runtime.reconcileProximity(host.officeId);
    expect(fixture.runtime.meetingZones(host.officeId)!.zones[0]!.admittedMembers).toEqual(
      [hostId, invitedId].sort(),
    );

    office.participants.get(busyId)!.publicState.availability = 'available';
    fixture.runtime.reconcileProximity(host.officeId);
    expect(fixture.runtime.meetingZones(host.officeId)!.zones[0]!.admittedMembers).toEqual(
      [hostId, invitedId].sort(),
    );
    expect(fixture.runtime.roomEntryNotices(host.officeId, busyId)[0]!.update.status).toBe(
      'pending',
    );

    const lockedMeeting = fixture.currentMeeting();
    expect(
      fixture.runtime.setMeetingLock(
        host.officeId,
        host.workspaceId,
        host.userId,
        'screen-share-socket-1',
        hostId,
        host.officeEpoch,
        {
          conversationId: lockedMeeting.conversationId,
          locked: false,
          expectedLockVersion: lockedMeeting.lockVersion,
        },
      ),
    ).toBeNull();
    fixture.runtime.reconcileProximity(host.officeId);
    expect(fixture.runtime.meetingZones(host.officeId)!.zones[0]!.admittedMembers).toEqual(
      [hostId, invitedId, busyId].sort(),
    );
    expect(
      fixture.runtime
        .proximityMediaPermits()
        .filter((permit) => permit.generation === generation)
        .map((permit) => permit.generation),
    ).toEqual([generation, generation, generation]);
  });

  it('runs Vivo offices against the registered 52 by 50 map and its seat layout', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1, vivoManifest.mapVersion);
    const reservation = runtime.reserve(active, 'socket-vivo');
    const self = reservation.ready.snapshot.participants[0]!;
    expect(reservation.ready.mapVersion).toBe(vivoManifest.mapVersion);
    expect(reservation.ready.snapshot.seats).toHaveLength(
      VIVO_GEOMETRY.objects.reduce((count, object) => count + object.seats.length, 0),
    );
    expect(self.position).toEqual(VIVO_GEOMETRY.spawn);
    expect(self.position.x).toBeLessThan(VIVO_GEOMETRY.widthTiles * VIVO_GEOMETRY.tileSize);
    expect(self.position.y).toBeLessThan(VIVO_GEOMETRY.heightTiles * VIVO_GEOMETRY.tileSize);
  });

  it('caps admission, prevents duplicate actors and frees capacity on release', () => {
    const runtime = new OfficeRuntimeService();
    const reservations = Array.from({ length: OFFICE_LIMITS.maxParticipants }, (_, index) =>
      runtime.reserve(ticket(index + 1), `socket-${index + 1}`),
    );
    expect(reservations.at(-1)?.ready.snapshot.participants).toHaveLength(
      OFFICE_LIMITS.maxParticipants,
    );

    expect(() => runtime.reserve(ticket(1), 'duplicate-socket')).toThrow('participation_conflict');
    expect(() =>
      runtime.reserve(ticket(OFFICE_LIMITS.maxParticipants + 1), 'overflow-socket'),
    ).toThrow('room_full');

    const first = reservations[0]!;
    const removed = runtime.release(
      '20000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000001',
      ticket(1).userId,
      'socket-1',
      first.participationId,
    );
    expect(removed?.delta.removedParticipationIds).toEqual([first.participationId]);
    expect(() =>
      runtime.reserve(ticket(OFFICE_LIMITS.maxParticipants + 1), 'overflow-socket'),
    ).not.toThrow();
  });

  it('moves Gather routes faster than keyboard input and stops at the authorized tile center', () => {
    const publishedPreset = 'gather-hello-world';
    const publishedLayout = generateWorkspaceLayoutPreset(publishedPreset, 10);
    const map = workspaceLayoutOfficeMap(publishedLayout, publishedPreset);
    const actor = {
      ...ticket(1, map.manifest.mapVersion),
      publishedLayout,
      publishedPreset,
    } as const;
    const move = (route: boolean) => {
      const runtime = new OfficeRuntimeService();
      const { participationId, ready } = runtime.reserve(actor, 'walker');
      const start = ready.snapshot.participants[0]!.position;
      const { tx, ty } = pixelToTile(start);
      const now = performance.now();
      const send = (steps: number) =>
        runtime.setMovementIntent(
          actor.officeId,
          actor.workspaceId,
          actor.userId,
          'walker',
          participationId,
          {
            eventId: randomUUID(),
            officeEpoch: actor.officeEpoch,
            sequence: 1,
            dx: 0,
            dy: route ? 0 : -1,
            ...(route && { waypoint: { tx, ty: ty - steps } }),
          },
          now,
        );
      if (route) expect(send(2)).toBe('conflict');
      expect(send(1)).toBeNull();
      runtime.tick(actor.officeId, now + 50);
      const next = runtime.tick(actor.officeId, now + 100)?.delta.participants[0]!.position;
      expect(next?.x).toBe(start.x);
      return start.y - next!.y;
    };
    expect(move(false)).toBeCloseTo(OFFICE_LIMITS.movementSpeedPixelsPerSecond / 10);
    expect(move(true)).toBe(map.geometry.tileSize);
  });

  it('coalesces monotonic movement intent and broadcasts bounded server-time motion', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1);
    const reservation = runtime.reserve(active, 'socket-1');
    const start = reservation.ready.snapshot.participants[0]!.position;
    const now = performance.now();
    const input = {
      eventId: randomUUID(),
      officeEpoch: active.officeEpoch,
      sequence: 1,
      dx: 1 as const,
      dy: 0 as const,
    };
    expect(
      runtime.setMovementIntent(
        active.officeId,
        active.workspaceId,
        active.userId,
        'socket-1',
        reservation.participationId,
        input,
        now,
      ),
    ).toBeNull();
    expect(
      runtime.setMovementIntent(
        active.officeId,
        active.workspaceId,
        active.userId,
        'socket-1',
        reservation.participationId,
        input,
        now + 1,
      ),
    ).toBe('stale_version');

    runtime.tick(active.officeId, now + 50, 1050);
    const update = runtime.tick(active.officeId, now + 100, 1100);
    const moved = update?.delta.participants[0];
    expect(moved?.position.x).toBeGreaterThan(start.x);
    expect(moved?.position.y).toBe(start.y);
    expect(moved?.lastProcessedInputSequence).toBe(1);
    expect(update?.delta.stateVersion).toBeGreaterThan(update?.delta.baseVersion ?? 0);
  });

  it('enforces per-participation movement input budgets and rejects old epochs', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1);
    const reservation = runtime.reserve(active, 'socket-1');
    const submit = (sequence: number, now: number, officeEpoch = active.officeEpoch) =>
      runtime.setMovementIntent(
        active.officeId,
        active.workspaceId,
        active.userId,
        'socket-1',
        reservation.participationId,
        { eventId: randomUUID(), officeEpoch, sequence, dx: 1, dy: 0 },
        now,
      );

    for (let sequence = 1; sequence <= OFFICE_LIMITS.movementInputsPerSecond; sequence += 1)
      expect(submit(sequence, sequence)).toBeNull();
    expect(submit(OFFICE_LIMITS.movementInputsPerSecond + 1, 31)).toBe('rate_limited');
    expect(submit(OFFICE_LIMITS.movementInputsPerSecond + 1, 1001)).toBeNull();
    expect(submit(OFFICE_LIMITS.movementInputsPerSecond + 2, 1002, randomUUID())).toBe(
      'stale_epoch',
    );
  });

  it('normalizes diagonal intent to the same server speed as cardinal movement', () => {
    const distanceAfterTwoTicks = (dx: -1 | 0 | 1, dy: -1 | 0 | 1) => {
      const runtime = new OfficeRuntimeService();
      const active = ticket(1);
      const reservation = runtime.reserve(active, 'socket-1');
      const start = reservation.ready.snapshot.participants[0]!.position;
      const now = performance.now();
      runtime.setMovementIntent(
        active.officeId,
        active.workspaceId,
        active.userId,
        'socket-1',
        reservation.participationId,
        { eventId: randomUUID(), officeEpoch: active.officeEpoch, sequence: 1, dx, dy },
        now,
      );
      runtime.tick(active.officeId, now + 50, 1050);
      const update = runtime.tick(active.officeId, now + 100, 1100);
      const end = update!.delta.participants[0]!.position;
      return Math.hypot(end.x - start.x, end.y - start.y);
    };
    expect(distanceAfterTwoTicks(1, 1)).toBeCloseTo(distanceAfterTwoTicks(1, 0), 3);
  });

  it('keeps repeated movement inputs inside the approved map bounds', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1);
    const reservation = runtime.reserve(active, 'socket-1');
    const start = reservation.ready.snapshot.participants[0]!.position;
    let now = performance.now() + 1;
    let lastPosition = start;
    for (let sequence = 1; sequence <= 100; sequence += 1) {
      expect(
        runtime.setMovementIntent(
          active.officeId,
          active.workspaceId,
          active.userId,
          'socket-1',
          reservation.participationId,
          {
            eventId: randomUUID(),
            officeEpoch: active.officeEpoch,
            sequence,
            dx: 1,
            dy: 0,
          },
          now,
        ),
      ).toBeNull();
      const update = runtime.tick(active.officeId, now + 50, 1000 + sequence * 50);
      const moved = update?.delta.participants[0];
      if (moved) lastPosition = moved.position;
      now += 50;
    }
    expect(lastPosition.x).toBeGreaterThan(start.x);
    expect(lastPosition.x).toBeLessThan(COMMONS_GEOMETRY.widthTiles * COMMONS_GEOMETRY.tileSize);
    expect(lastPosition.y).toBe(start.y);
  });

  it('stops movement at an approved Commons wall edge', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1);
    const reservation = runtime.reserve(active, 'socket-1');
    let now = performance.now() + 1;
    let lastPosition = reservation.ready.snapshot.participants[0]!.position;
    let sequence = 0;
    for (const direction of [
      { dx: -1 as const, dy: 0 as const },
      { dx: 0 as const, dy: -1 as const },
    ]) {
      for (let tick = 0; tick < OFFICE_LIMITS.simulationHz; tick += 1) {
        sequence += 1;
        runtime.setMovementIntent(
          active.officeId,
          active.workspaceId,
          active.userId,
          'socket-1',
          reservation.participationId,
          {
            eventId: randomUUID(),
            officeEpoch: active.officeEpoch,
            sequence,
            ...direction,
          },
          now,
        );
        const update = runtime.tick(active.officeId, now + 50, 1000 + sequence * 50);
        const moved = update?.delta.participants[0];
        if (moved) lastPosition = moved.position;
        now += 50;
      }
    }
    const finalTile = pixelToTile(lastPosition);
    expect(finalTile.tx).toBe(5);
    expect(finalTile.ty).toBe(6);
  });

  it('serializes seat claims, applies availability, stands through a valid exit and frees seats', () => {
    const runtime = new OfficeRuntimeService();
    const firstTicket = ticket(1);
    const secondTicket = ticket(2);
    const first = runtime.reserve(firstTicket, 'socket-1');
    const second = runtime.reserve(secondTicket, 'socket-2');
    let now = performance.now() + 1;
    let sequence = 0;
    const walkNearSeat = (
      active: ConsumedOfficeTicket,
      reservation: typeof first,
      socket: string,
    ) => {
      const run = (dx: -1 | 0 | 1, dy: -1 | 0 | 1, ticks: number) => {
        for (let index = 0; index < ticks; index += 1) {
          sequence += 1;
          expect(
            runtime.setMovementIntent(
              active.officeId,
              active.workspaceId,
              active.userId,
              socket,
              reservation.participationId,
              { eventId: randomUUID(), officeEpoch: active.officeEpoch, sequence, dx, dy },
              now,
            ),
          ).toBeNull();
          runtime.tick(active.officeId, now + 50);
          now += 50;
        }
      };
      run(1, 0, active.userId === firstTicket.userId ? 24 : 20);
      run(0, 1, 7);
      run(-1, 0, 4);
      sequence += 1;
      runtime.setMovementIntent(
        active.officeId,
        active.workspaceId,
        active.userId,
        socket,
        reservation.participationId,
        {
          eventId: randomUUID(),
          officeEpoch: active.officeEpoch,
          sequence,
          dx: 0,
          dy: 0,
        },
        now,
      );
      runtime.tick(active.officeId, now + 50);
      now += 50;
    };
    walkNearSeat(firstTicket, first, 'socket-1');
    walkNearSeat(secondTicket, second, 'socket-2');

    const seatId = 'commons-southeast-table:0';
    const moveSecond = (dx: -1 | 0 | 1, dy: -1 | 0 | 1, ticks: number) => {
      for (let index = 0; index < ticks; index += 1) {
        sequence += 1;
        runtime.setMovementIntent(
          secondTicket.officeId,
          secondTicket.workspaceId,
          secondTicket.userId,
          'socket-2',
          second.participationId,
          { eventId: randomUUID(), officeEpoch: secondTicket.officeEpoch, sequence, dx, dy },
          now,
        );
        runtime.tick(secondTicket.officeId, now + 50);
        now += 50;
      }
    };
    // Enter the southeast room through its north doorway at column 18, then reach the chair.
    moveSecond(1, 0, 6);
    moveSecond(0, 1, 2);
    moveSecond(-1, 0, 3);
    moveSecond(0, 1, 4);
    expect(
      runtime.sit(
        firstTicket.officeId,
        firstTicket.workspaceId,
        firstTicket.userId,
        'socket-1',
        first.participationId,
        firstTicket.officeEpoch,
        seatId,
        now,
      ),
    ).toBe('seat_unavailable');
    moveSecond(0, -1, 4);

    const claim = runtime.sit(
      firstTicket.officeId,
      firstTicket.workspaceId,
      firstTicket.userId,
      'socket-1',
      first.participationId,
      firstTicket.officeEpoch,
      seatId,
      now,
    );
    expect(typeof claim).not.toBe('string');
    if (typeof claim === 'string') throw new Error(claim);
    expect(claim.delta.seats).toEqual([{ seatId, occupantParticipationId: first.participationId }]);
    expect(claim.delta.participants[0]?.seatId).toBe(seatId);
    expect(
      runtime.sit(
        secondTicket.officeId,
        secondTicket.workspaceId,
        secondTicket.userId,
        'socket-2',
        second.participationId,
        secondTicket.officeEpoch,
        seatId,
        now,
      ),
    ).toBe('seat_unavailable');

    const availability = runtime.setAvailability(
      firstTicket.officeId,
      firstTicket.workspaceId,
      firstTicket.userId,
      'socket-1',
      first.participationId,
      firstTicket.officeEpoch,
      'away',
    );
    expect(
      availability &&
        typeof availability !== 'string' &&
        availability.delta.participants[0]?.availability,
    ).toBe('away');
    const stand = runtime.stand(
      firstTicket.officeId,
      firstTicket.workspaceId,
      firstTicket.userId,
      'socket-1',
      first.participationId,
      firstTicket.officeEpoch,
    );
    expect(typeof stand).not.toBe('string');
    if (typeof stand === 'string') throw new Error(stand);
    expect(stand.delta.seats).toEqual([{ seatId, occupantParticipationId: null }]);
    expect(stand.delta.participants[0]?.position).toEqual({ x: 528, y: 368 });

    const sitAgain = runtime.sit(
      firstTicket.officeId,
      firstTicket.workspaceId,
      firstTicket.userId,
      'socket-1',
      first.participationId,
      firstTicket.officeEpoch,
      seatId,
      now,
    );
    expect(typeof sitAgain).not.toBe('string');
    const released = runtime.release(
      firstTicket.officeId,
      firstTicket.workspaceId,
      firstTicket.userId,
      'socket-1',
      first.participationId,
    );
    expect(released?.delta.seats).toEqual([{ seatId, occupantParticipationId: null }]);
  });

  it('returns a current safe snapshot for a known gap and rejects impossible future versions', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1);
    const reservation = runtime.reserve(active, 'socket-1');
    const originalVersion = reservation.ready.snapshot.stateVersion;

    const availability = runtime.setAvailability(
      active.officeId,
      active.workspaceId,
      active.userId,
      'socket-1',
      reservation.participationId,
      active.officeEpoch,
      'busy',
    );
    expect(availability && typeof availability !== 'string').toBe(true);

    const repaired = runtime.resync(
      active.officeId,
      active.workspaceId,
      active.userId,
      'socket-1',
      reservation.participationId,
      active.officeEpoch,
      originalVersion,
    );
    expect(typeof repaired).not.toBe('string');
    if (typeof repaired === 'string') throw new Error(repaired);
    expect(repaired.snapshot.stateVersion).toBe(originalVersion + 1);
    expect(repaired.snapshot.participants[0]?.availability).toBe('busy');

    expect(
      runtime.resync(
        active.officeId,
        active.workspaceId,
        active.userId,
        'socket-1',
        reservation.participationId,
        active.officeEpoch,
        repaired.snapshot.stateVersion + 1,
      ),
    ).toBe('stale_version');
    expect(
      runtime.resync(
        active.officeId,
        active.workspaceId,
        'another-user',
        'socket-1',
        reservation.participationId,
        active.officeEpoch,
        originalVersion,
      ),
    ).toBe('unauthorized');
  });

  it('consumes takeover references once and atomically replaces the bound participation', () => {
    const runtime = new OfficeRuntimeService();
    const active = ticket(1);
    const oldReservation = runtime.reserve(active, 'socket-old');
    const binding = {
      userId: active.userId,
      sessionId: active.sessionId,
      membershipGrantId: active.membershipGrantId,
      workspaceId: active.workspaceId,
      officeId: active.officeId,
      officeEpoch: active.officeEpoch,
      participationId: oldReservation.participationId,
    };
    const result = runtime.issueTakeoverReference(binding, Date.now() + 30_000);
    expect(typeof result).not.toBe('string');
    if (typeof result === 'string') throw new Error(result);
    const expired = runtime.issueTakeoverReference(binding, Date.now() - 1);
    expect(typeof expired).not.toBe('string');
    if (typeof expired === 'string') throw new Error(expired);
    expect(runtime.consumeTakeoverReference(expired.reference, binding)).toBe('invalid_token');

    expect(
      runtime.consumeTakeoverReference(result.reference, {
        ...binding,
        sessionId: 'other-session',
      }),
    ).toBe('unauthorized');
    expect(runtime.consumeTakeoverReference(result.reference, binding)).toEqual({
      participationId: oldReservation.participationId,
      officeEpoch: active.officeEpoch,
    });
    expect(runtime.consumeTakeoverReference(result.reference, binding)).toBe('invalid_token');

    const replacement = runtime.reserve(
      {
        ...active,
        takeoverParticipationId: oldReservation.participationId,
        takeoverOfficeEpoch: active.officeEpoch,
      },
      'socket-new',
    );
    expect(replacement.retiredReason).toBe('taken_over');
    expect(replacement.retiredSocketIds).toEqual(['socket-old']);
    expect(replacement.joined.removedParticipationIds).toEqual([oldReservation.participationId]);
    expect(
      replacement.joined.participants.map((participant) => participant.participationId),
    ).toEqual([replacement.participationId]);
    expect(
      replacement.ready.snapshot.participants.map((participant) => participant.participationId),
    ).toEqual([replacement.participationId]);
    expect(
      runtime.release(
        active.officeId,
        active.workspaceId,
        active.userId,
        'socket-old',
        oldReservation.participationId,
      ),
    ).toBeNull();
  });
});

describe('authoritative meeting screen-share state', () => {
  it('denies reservations and publish permits while screen sharing is disabled', () => {
    const fixture = meetingFixture(1, false);
    fixture.join(0);
    fixture.runtime.drainMeetingScreenShareNotices();
    const actor = fixture.actors[0]!;
    const participationId = fixture.reservations[0]!.participationId;
    const conversation = fixture.currentMeeting();
    const shareId = '30000000-0000-4000-8000-000000000099';

    expect(
      fixture.runtime.startMeetingScreenShare(
        actor.officeId,
        actor.workspaceId,
        actor.userId,
        'screen-share-socket-1',
        participationId,
        actor.officeEpoch,
        conversation.conversationId,
        conversation.version,
        shareId,
      ),
    ).toBe('media_unavailable');
    expect(
      fixture.runtime.confirmMeetingScreenShare(
        actor.officeId,
        actor.workspaceId,
        actor.userId,
        'screen-share-socket-1',
        participationId,
        actor.officeEpoch,
        conversation.conversationId,
        shareId,
      ),
    ).toBe('media_unavailable');
    const permits = fixture.runtime.conversationMediaPermits();
    expect(fixture.runtime.activeMeetingScreenShare(permits[0]!.generation)).toBeNull();
    expect(permits).toMatchObject([
      { identity: participationId, sources: ['microphone', 'camera'] },
    ]);
  });

  it('records a first frame only once for an admitted viewer of the current live share', () => {
    const fixture = meetingFixture(2);
    fixture.join(0);
    fixture.join(1);
    fixture.runtime.drainMeetingScreenShareNotices();
    const conversation = fixture.currentMeeting();
    const shareId = '30000000-0000-4000-8000-000000000098';
    expect(fixture.operate('start', 0, shareId)).toBeNull();
    expect(fixture.operate('confirm', 0, shareId)).toBeNull();

    const viewer = fixture.actors[1]!;
    const viewerParticipationId = fixture.reservations[1]!.participationId;
    const recordFrame = (participationId: string, socketId: string, id = shareId) =>
      fixture.runtime.recordMeetingScreenShareFirstFrame(
        viewer.officeId,
        viewer.workspaceId,
        viewer.userId,
        socketId,
        participationId,
        viewer.officeEpoch,
        conversation.conversationId,
        id,
      );

    expect(recordFrame(viewerParticipationId, 'screen-share-socket-2')).toBe(true);
    expect(recordFrame(viewerParticipationId, 'screen-share-socket-2')).toBe(false);
    expect(recordFrame(fixture.reservations[0]!.participationId, 'screen-share-socket-1')).toBe(
      false,
    );
    expect(recordFrame(viewerParticipationId, 'screen-share-socket-2', 'stale-share')).toBe(false);
  });

  it('serializes competing presenters and makes start, confirm, and stop retries idempotent', async () => {
    const fixture = meetingFixture();
    fixture.join(0);
    fixture.join(1);
    fixture.runtime.drainMeetingScreenShareNotices();
    const firstShare = '30000000-0000-4000-8000-000000000001';
    const secondShare = '30000000-0000-4000-8000-000000000002';
    const starts = await Promise.all([
      Promise.resolve().then(() => fixture.operate('start', 0, firstShare)),
      Promise.resolve().then(() => fixture.operate('start', 1, secondShare)),
    ]);
    expect(starts.filter((result) => result === null)).toHaveLength(1);
    expect(starts.filter((result) => result === 'conflict')).toHaveLength(1);
    const startingNotice = fixture.runtime.drainMeetingScreenShareNotices();
    expect(startingNotice).toHaveLength(1);
    expect(startingNotice[0]!.socketIds.sort()).toEqual([
      'screen-share-socket-1',
      'screen-share-socket-2',
    ]);
    const winningShare = startingNotice[0]!.update.presentation!.shareId;
    const winningPresenter = winningShare === firstShare ? 0 : 1;
    const meetingMemberIds = fixture.reservations
      .slice(0, 2)
      .map(({ participationId }) => participationId);
    const grantedPermits = fixture.runtime
      .conversationMediaPermits()
      .filter((permit) => meetingMemberIds.includes(permit.identity));
    expect(
      grantedPermits.find(
        (permit) => permit.identity === fixture.reservations[winningPresenter]!.participationId,
      )?.sources,
    ).toEqual(['microphone', 'camera', 'screen_share']);
    expect(
      grantedPermits
        .filter(
          (permit) => permit.identity !== fixture.reservations[winningPresenter]!.participationId,
        )
        .every(({ sources }) => !sources.some((source) => source === 'screen_share')),
    ).toBe(true);

    expect(fixture.operate('start', winningPresenter, winningShare)).toBeNull();
    const retriedStart = fixture.runtime.drainMeetingScreenShareNotices();
    expect(retriedStart).toHaveLength(1);
    expect(retriedStart[0]!.update.version).toBe(startingNotice[0]!.update.version);
    expect(fixture.operate('confirm', winningPresenter, winningShare)).toBeNull();
    expect(fixture.operate('confirm', winningPresenter, winningShare)).toBeNull();
    const liveNotices = fixture.runtime.drainMeetingScreenShareNotices();
    expect(liveNotices).toHaveLength(1);
    expect(liveNotices[0]!.update.presentation).toMatchObject({
      shareId: winningShare,
      presenterParticipationId: fixture.reservations[winningPresenter]!.participationId,
      status: 'live',
    });

    expect(fixture.operate('stop', winningPresenter, winningShare)).toBeNull();
    expect(fixture.operate('stop', winningPresenter, winningShare)).toBeNull();
    const stoppedNotices = fixture.runtime.drainMeetingScreenShareNotices();
    expect(stoppedNotices).toHaveLength(2);
    expect(stoppedNotices[0]!.update.version).toBe(stoppedNotices[1]!.update.version);
    expect(stoppedNotices[0]!.update.presentation).toBeNull();
    expect(
      fixture.runtime
        .conversationMediaPermits()
        .filter(
          (permit) => permit.identity === fixture.reservations[winningPresenter]!.participationId,
        )
        .every(({ sources }) => !sources.some((source) => source === 'screen_share')),
    ).toBe(true);
    expect(fixture.operate('start', winningPresenter, secondShare)).toBeNull();
    fixture.runtime.drainMeetingScreenShareNotices();
    expect(fixture.operate('stop', winningPresenter, winningShare)).toBe('conflict');
    expect(
      fixture.runtime.meetingScreenShareState(
        fixture.actors[0]!.officeId,
        fixture.reservations[winningPresenter]!.participationId,
      )[0]!.update.presentation?.shareId,
    ).toBe(secondShare);
  });

  it('rejects nonmembers and nonpresenters and clears an owner share on departure', () => {
    const fixture = meetingFixture(3);
    fixture.join(0);
    fixture.join(1);
    const meeting = fixture.currentMeeting();
    fixture.runtime.drainMeetingScreenShareNotices();
    const shareId = '30000000-0000-4000-8000-000000000003';
    expect(fixture.operate('start', 0, shareId)).toBeNull();
    fixture.runtime.drainMeetingScreenShareNotices();
    expect(fixture.operate('stop', 1, shareId)).toBe('conflict');
    expect(fixture.operate('start', 2, '30000000-0000-4000-8000-000000000004')).toBe(
      'unauthorized',
    );

    const result = fixture.runtime.leaveProximityConversation(
      fixture.actors[0]!.officeId,
      fixture.actors[0]!.workspaceId,
      fixture.actors[0]!.userId,
      'screen-share-socket-1',
      fixture.reservations[0]!.participationId,
      fixture.actors[0]!.officeEpoch,
      meeting.conversationId,
      meeting.version,
    );
    expect(typeof result).toBe('object');
    const ended = fixture.runtime.drainMeetingScreenShareNotices();
    expect(ended).toHaveLength(1);
    expect(ended[0]!.socketIds).toEqual(['screen-share-socket-2']);
    expect(ended[0]!.update.presentation).toBeNull();
  });

  it('expires abandoned starts and rejects their late confirm and replay', () => {
    const fixture = meetingFixture(1);
    fixture.join(0);
    fixture.runtime.drainMeetingScreenShareNotices();
    const actor = fixture.actors[0]!;
    const participationId = fixture.reservations[0]!.participationId;
    const conversation = fixture.currentMeeting();
    const shareId = '30000000-0000-4000-8000-000000000005';
    const now = performance.now();
    expect(
      fixture.runtime.startMeetingScreenShare(
        actor.officeId,
        actor.workspaceId,
        actor.userId,
        'screen-share-socket-1',
        participationId,
        actor.officeEpoch,
        conversation.conversationId,
        conversation.version,
        shareId,
        now,
        Date.now(),
      ),
    ).toBeNull();
    fixture.runtime.drainMeetingScreenShareNotices();
    fixture.runtime.tick(actor.officeId, now + OFFICE_LIMITS.meetingScreenShareStartTimeoutMs + 1);
    const expired = fixture.runtime.drainMeetingScreenShareNotices();
    expect(expired).toHaveLength(1);
    expect(expired[0]!.update.presentation).toBeNull();
    expect(
      fixture.runtime
        .conversationMediaPermits()
        .every(({ sources }) => !sources.some((source) => source === 'screen_share')),
    ).toBe(true);
    expect(fixture.operate('confirm', 0, shareId)).toBe('conflict');
    expect(fixture.operate('start', 0, shareId)).toBe('conflict');
  });

  it('releases a live presenter when the bounded confirmation lease is not renewed', () => {
    const fixture = meetingFixture(1);
    fixture.join(0);
    fixture.runtime.drainMeetingScreenShareNotices();
    const shareId = '30000000-0000-4000-8000-000000000022';
    expect(fixture.operate('start', 0, shareId)).toBeNull();
    expect(fixture.operate('confirm', 0, shareId)).toBeNull();
    fixture.runtime.drainMeetingScreenShareNotices();

    const now = performance.now();
    fixture.runtime.tick(
      fixture.actors[0]!.officeId,
      now + OFFICE_LIMITS.meetingScreenShareLeaseMs - 1,
    );
    expect(
      fixture.runtime.activeMeetingScreenShare(
        fixture.runtime.conversationMediaPermits()[0]!.generation,
      ),
    ).toMatchObject({
      shareId,
      status: 'live',
    });
    fixture.runtime.tick(
      fixture.actors[0]!.officeId,
      now + OFFICE_LIMITS.meetingScreenShareLeaseMs + 1,
    );
    expect(
      fixture.runtime.activeMeetingScreenShare(
        fixture.runtime.conversationMediaPermits()[0]!.generation,
      ),
    ).toBeNull();
    expect(fixture.runtime.drainMeetingScreenShareNotices()[0]!.update.presentation).toBeNull();
  });

  it('clears only the matching observed share and ignores stale media events', () => {
    const fixture = meetingFixture(2);
    fixture.join(0);
    fixture.join(1);
    const room = fixture.currentMeeting().conversationId;
    const roomGeneration = fixture.runtime.conversationMediaPermits()[0]!.generation;
    const presenter = fixture.reservations[0]!.participationId;
    const firstShare = '30000000-0000-4000-8000-000000000020';
    const nextShare = '30000000-0000-4000-8000-000000000021';

    expect(fixture.operate('start', 0, firstShare)).toBeNull();
    expect(fixture.operate('confirm', 0, firstShare)).toBeNull();
    expect(fixture.runtime.activeMeetingScreenShare(roomGeneration)).toMatchObject({
      shareId: firstShare,
      presenterParticipationId: presenter,
      status: 'live',
    });

    expect(
      fixture.runtime.clearMeetingScreenShareFromMediaObservation(
        roomGeneration,
        presenter,
        '30000000-0000-4000-8000-000000000099',
      ),
    ).toBe(false);
    expect(
      fixture.runtime.clearMeetingScreenShareFromMediaObservation(
        roomGeneration,
        fixture.reservations[1]!.participationId,
        firstShare,
      ),
    ).toBe(false);
    expect(
      fixture.runtime.clearMeetingScreenShareFromMediaObservation(
        roomGeneration,
        presenter,
        firstShare,
      ),
    ).toBe(true);
    fixture.runtime.drainMeetingScreenShareNotices();

    expect(fixture.operate('start', 0, nextShare)).toBeNull();
    expect(
      fixture.runtime.clearMeetingScreenShareFromMediaObservation(
        roomGeneration,
        presenter,
        firstShare,
      ),
    ).toBe(false);
    expect(fixture.runtime.activeMeetingScreenShare(roomGeneration)?.shareId).toBe(nextShare);
    expect(fixture.runtime.activeMeetingScreenShare(room)).toBeNull();
  });

  it('clears presenter state when the presenter authorization is released', () => {
    const fixture = meetingFixture(2);
    fixture.join(0);
    fixture.join(1);
    const shareId = '30000000-0000-4000-8000-000000000008';
    expect(fixture.operate('start', 0, shareId)).toBeNull();
    fixture.runtime.drainMeetingScreenShareNotices();
    fixture.runtime.release(
      fixture.actors[0]!.officeId,
      fixture.actors[0]!.workspaceId,
      fixture.actors[0]!.userId,
      'screen-share-socket-1',
      fixture.reservations[0]!.participationId,
    );
    const updates = fixture.runtime.drainMeetingScreenShareNotices();
    expect(updates).toHaveLength(1);
    expect(updates[0]!.socketIds).toEqual(['screen-share-socket-2']);
    expect(updates[0]!.update.presentation).toBeNull();
  });

  it('sends current presentation state to newly admitted and reconnected viewers without changing proximity', () => {
    const fixture = meetingFixture(5);
    fixture.join(0);
    fixture.join(1);
    const officeId = fixture.actors[0]!.officeId;
    const office = (
      fixture.runtime as unknown as {
        offices: Map<
          string,
          { participants: Map<string, { publicState: WorldSnapshot['participants'][number] }> }
        >;
      }
    ).offices.get(officeId)!;
    const proximityIds = [
      fixture.reservations[3]!.participationId,
      fixture.reservations[4]!.participationId,
    ];
    for (const id of proximityIds)
      office.participants.get(id)!.publicState.position = COMMONS_GEOMETRY.spawn;
    for (const index of [3, 4]) {
      const actor = fixture.actors[index]!;
      fixture.runtime.setProximityOptIn(
        actor.officeId,
        actor.workspaceId,
        actor.userId,
        `screen-share-socket-${index + 1}`,
        fixture.reservations[index]!.participationId,
        actor.officeEpoch,
        true,
      );
    }
    const permitsBeforeShare = fixture.runtime
      .proximityMediaPermits()
      .filter((permit) => proximityIds.includes(permit.identity));
    expect(permitsBeforeShare).toHaveLength(2);
    const shareId = '30000000-0000-4000-8000-000000000006';
    expect(fixture.operate('start', 0, shareId)).toBeNull();
    fixture.runtime.drainMeetingScreenShareNotices();
    expect(
      fixture.runtime
        .proximityMediaPermits()
        .filter((permit) => proximityIds.includes(permit.identity)),
    ).toEqual(permitsBeforeShare);

    const viewer = fixture.actors[2]!;
    const oldViewer = fixture.reservations[2]!;
    const roomPosition = {
      x: (fixture.room.bounds.tx + 0.5) * COMMONS_GEOMETRY.tileSize,
      y: (fixture.room.bounds.ty + 0.5) * COMMONS_GEOMETRY.tileSize,
    };
    office.participants.get(oldViewer.participationId)!.publicState.position = roomPosition;
    fixture.join(2);
    const admitted = fixture.runtime.drainMeetingScreenShareNotices();
    expect(admitted).toHaveLength(1);
    expect(admitted[0]!.socketIds).toEqual(['screen-share-socket-3']);
    expect(admitted[0]!.update.presentation?.shareId).toBe(shareId);

    fixture.runtime.release(
      viewer.officeId,
      viewer.workspaceId,
      viewer.userId,
      'screen-share-socket-3',
      oldViewer.participationId,
    );
    fixture.runtime.drainMeetingScreenShareNotices();
    const reconnect = fixture.runtime.reserve(viewer, 'screen-share-reconnected');
    office.participants.get(reconnect.participationId)!.publicState.position = roomPosition;
    fixture.runtime.reconcileProximity(viewer.officeId);
    const restored = fixture.runtime.drainMeetingScreenShareNotices();
    expect(restored).toHaveLength(1);
    expect(restored[0]!.socketIds).toEqual(['screen-share-reconnected']);
    expect(restored[0]!.update.presentation?.shareId).toBe(shareId);
    expect(
      fixture.runtime.meetingScreenShareState(viewer.officeId, reconnect.participationId)[0]!.update
        .presentation?.shareId,
    ).toBe(shareId);
  });
});

describe('authoritative two-person video call state', () => {
  function videoCallFixture(count = 3) {
    const runtime = new OfficeRuntimeService();
    const actors = Array.from({ length: count }, (_, index) => ticket(index + 11));
    const reservations = actors.map((actor, index) =>
      runtime.reserve(actor, `video-call-socket-${index + 1}`),
    );
    return { runtime, actors, reservations };
  }

  it('grants camera and microphone only after the invited member accepts, and either member can end', () => {
    const fixture = videoCallFixture();
    const callId = '30000000-0000-4000-8000-000000000201';
    const caller = fixture.actors[0]!;
    const target = fixture.actors[1]!;
    const outsider = fixture.actors[2]!;
    const callerId = fixture.reservations[0]!.participationId;
    const targetId = fixture.reservations[1]!.participationId;
    const outsiderId = fixture.reservations[2]!.participationId;

    expect(
      fixture.runtime.startVideoCall(
        caller.officeId,
        caller.workspaceId,
        caller.userId,
        'video-call-socket-1',
        callerId,
        caller.officeEpoch,
        callId,
        targetId,
      ),
    ).toBeNull();
    const ringing = fixture.runtime.drainVideoCallNotices();
    expect(ringing).toHaveLength(1);
    expect([...ringing[0]!.socketIds].sort()).toEqual([
      'video-call-socket-1',
      'video-call-socket-2',
    ]);
    expect(fixture.runtime.proximityMediaPermits()).toEqual([]);
    expect(fixture.runtime.conversationMediaParticipation(callerId, callId, 1)).toBeNull();

    expect(
      fixture.runtime.respondVideoCall(
        outsider.officeId,
        outsider.workspaceId,
        outsider.userId,
        'video-call-socket-3',
        outsiderId,
        outsider.officeEpoch,
        callId,
        'accept',
      ),
    ).toBe('unauthorized');
    expect(
      fixture.runtime.respondVideoCall(
        target.officeId,
        target.workspaceId,
        target.userId,
        'video-call-socket-2',
        targetId,
        target.officeEpoch,
        callId,
        'accept',
      ),
    ).toBeNull();

    const permits = fixture.runtime.proximityMediaPermits();
    expect(permits).toHaveLength(2);
    expect(permits.map((permit) => permit.identity).sort()).toEqual([callerId, targetId].sort());
    expect(permits.every((permit) => permit.sources.includes('camera'))).toBe(true);
    expect(permits.every((permit) => permit.sources.includes('microphone'))).toBe(true);
    expect(permits.some((permit) => permit.identity === outsiderId)).toBe(false);
    expect(
      fixture.runtime.startVideoCall(
        outsider.officeId,
        outsider.workspaceId,
        outsider.userId,
        'video-call-socket-3',
        outsiderId,
        outsider.officeEpoch,
        '30000000-0000-4000-8000-000000000202',
        callerId,
      ),
    ).toBe('conflict');

    const generation = permits[0]!.generation;
    const activated = fixture.runtime.activateProximityGeneration(
      generation,
      new Set([callerId, targetId]),
    );
    expect(activated).toHaveLength(1);
    expect([...activated[0]!.socketIds].sort()).toEqual([
      'video-call-socket-1',
      'video-call-socket-2',
    ]);
    expect(activated[0]!.update).toMatchObject({
      kind: 'video-call',
      state: 'active',
      mediaReady: true,
    });
    expect(
      activated[0]!.update.participants.map(({ participationId }) => participationId).sort(),
    ).toEqual([callerId, targetId].sort());
    fixture.runtime.drainMeetingNotices();
    const activeVersion = activated[0]!.update.version;
    expect(
      fixture.runtime.conversationMediaParticipation(callerId, callId, activeVersion),
    ).toMatchObject({
      participationId: callerId,
      generation,
      mediaVersion: expect.any(Number),
    });
    expect(
      fixture.runtime.conversationMediaParticipation(outsiderId, callId, activeVersion),
    ).toBeNull();

    expect(
      fixture.runtime.endVideoCall(
        target.officeId,
        target.workspaceId,
        target.userId,
        'video-call-socket-2',
        targetId,
        target.officeEpoch,
        callId,
      ),
    ).toBeNull();
    const resumedProximity = fixture.runtime.proximityMediaPermits();
    expect(resumedProximity.map((permit) => permit.identity).sort()).toEqual(
      [callerId, targetId, outsiderId].sort(),
    );
    expect(resumedProximity.every((permit) => permit.sources.length === 1)).toBe(true);
    expect(resumedProximity.every((permit) => permit.sources[0] === 'microphone')).toBe(true);
    const ended = fixture.runtime.drainMeetingNotices();
    const endedCall = ended.find(
      (notice) => notice.update.kind === 'video-call' && notice.update.state === 'ended',
    );
    expect(endedCall).toBeDefined();
    expect([...endedCall!.socketIds].sort()).toEqual([
      'video-call-socket-1',
      'video-call-socket-2',
    ]);
    expect(endedCall?.update).toMatchObject({
      kind: 'video-call',
      state: 'ended',
      mediaReady: false,
      participants: [],
    });
    expect(
      fixture.runtime.conversationMediaParticipation(callerId, callId, activeVersion),
    ).toBeNull();
  });

  it('rejects spoofed and non-target call operations and declines without granting media', () => {
    const fixture = videoCallFixture(2);
    const callId = '30000000-0000-4000-8000-000000000203';
    const caller = fixture.actors[0]!;
    const target = fixture.actors[1]!;
    const callerId = fixture.reservations[0]!.participationId;
    const targetId = fixture.reservations[1]!.participationId;

    expect(
      fixture.runtime.startVideoCall(
        caller.officeId,
        caller.workspaceId,
        caller.userId,
        'wrong-socket',
        callerId,
        caller.officeEpoch,
        callId,
        targetId,
      ),
    ).toBe('unauthorized');
    expect(
      fixture.runtime.startVideoCall(
        caller.officeId,
        caller.workspaceId,
        caller.userId,
        'video-call-socket-1',
        callerId,
        caller.officeEpoch,
        callId,
        targetId,
      ),
    ).toBeNull();
    expect(
      fixture.runtime.respondVideoCall(
        caller.officeId,
        caller.workspaceId,
        caller.userId,
        'video-call-socket-1',
        callerId,
        caller.officeEpoch,
        callId,
        'accept',
      ),
    ).toBe('unauthorized');
    expect(
      fixture.runtime.respondVideoCall(
        target.officeId,
        target.workspaceId,
        target.userId,
        'video-call-socket-2',
        targetId,
        target.officeEpoch,
        callId,
        'decline',
      ),
    ).toBeNull();
    const resumedProximity = fixture.runtime.proximityMediaPermits();
    expect(resumedProximity.map((permit) => permit.identity).sort()).toEqual(
      [callerId, targetId].sort(),
    );
    expect(resumedProximity.map((permit) => permit.sources)).toEqual(
      Array.from({ length: resumedProximity.length }, () => ['microphone']),
    );
    expect(
      fixture.runtime.respondVideoCall(
        target.officeId,
        target.workspaceId,
        target.userId,
        'video-call-socket-2',
        targetId,
        target.officeEpoch,
        callId,
        'accept',
      ),
    ).toBe('conflict');
  });

  it('revokes both camera and microphone permits when either caller disconnects', () => {
    const fixture = videoCallFixture(2);
    const callId = '30000000-0000-4000-8000-000000000204';
    const caller = fixture.actors[0]!;
    const target = fixture.actors[1]!;
    const callerId = fixture.reservations[0]!.participationId;
    const targetId = fixture.reservations[1]!.participationId;
    expect(
      fixture.runtime.startVideoCall(
        caller.officeId,
        caller.workspaceId,
        caller.userId,
        'video-call-socket-1',
        callerId,
        caller.officeEpoch,
        callId,
        targetId,
      ),
    ).toBeNull();
    expect(
      fixture.runtime.respondVideoCall(
        target.officeId,
        target.workspaceId,
        target.userId,
        'video-call-socket-2',
        targetId,
        target.officeEpoch,
        callId,
        'accept',
      ),
    ).toBeNull();
    const permits = fixture.runtime.proximityMediaPermits();
    expect(permits).toHaveLength(2);
    fixture.runtime.activateProximityGeneration(
      permits[0]!.generation,
      new Set([callerId, targetId]),
    );
    fixture.runtime.drainMeetingNotices();

    fixture.runtime.release(
      caller.officeId,
      caller.workspaceId,
      caller.userId,
      'video-call-socket-1',
      callerId,
    );
    expect(fixture.runtime.proximityMediaPermits()).toEqual([]);
    expect(fixture.runtime.conversationMediaParticipation(targetId, callId, 2)).toBeNull();
    expect(fixture.runtime.drainMeetingNotices().at(-1)?.update).toMatchObject({
      kind: 'video-call',
      state: 'ended',
      mediaReady: false,
      participants: [],
    });
  });
});
