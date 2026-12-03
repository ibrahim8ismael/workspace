import { randomUUID } from 'node:crypto';
import { OFFICE_LIMITS } from '@gather/contracts';
import type {
  RoomAccess,
  RoomEntryRequest,
  RoomItemsChange,
  TemporaryRoomItems,
} from '@gather/contracts';
import { pixelToTile, TILE_SIZE_PX, workspaceLayoutPlacementLabel } from '@gather/world';
import type { TrustedOfficeMap } from '../office-map-registry.js';
import { enclosedWorkspaceRoomAt } from './workspace-room.js';

type Participant = {
  participationId: string;
  displayName: string;
  position: { x: number; y: number };
};

type Room = RoomAccess['rooms'][number] & {
  seatId?: string;
  temporaryItems?: TemporaryRoomItems['rooms'][number];
  occupants: Map<string, string>;
  admitted: Set<string>;
};
type Entry = {
  requestId: string;
  room: Room;
  requester: Participant;
  managerId: string;
  version: number;
  deadline: number;
  status: 'pending' | 'approved';
};
type EntryNotice = {
  participationId: string;
  update: RoomEntryRequest;
};

const entryLifetimeMs = 60_000;

export class WorkspaceRoomAccess {
  private readonly rooms = new Map<string, Room>();
  private readonly positions = new Map<string, string>();
  private readonly requests = new Map<string, Entry>();
  private readonly notices: EntryNotice[] = [];
  private readonly recentRequests = new Map<string, number[]>();
  private claimsReady = false;
  private claims: ReadonlyMap<string, string> | null = null;

  constructor(
    private readonly map: TrustedOfficeMap,
    private readonly officeEpoch: string,
    private readonly mapVersion: string,
  ) {
    const seatsByObject = new Map(
      map.geometry.objects.map(({ objectId, seats }) => [objectId, seats]),
    );
    for (const placement of map.layout ?? []) {
      const kind = placement.templateId;
      if (kind !== 'private-office' && kind !== 'team-studio') continue;
      const seatId =
        kind === 'private-office'
          ? seatsByObject.get(`${placement.id}-furniture`)?.[0]?.seatId
          : undefined;
      this.rooms.set(placement.id, {
        roomId: placement.id,
        label: workspaceLayoutPlacementLabel(placement),
        kind,
        locked: false,
        version: 0,
        managerParticipationId: null,
        ...(seatId && {
          seatId,
          temporaryItems: { roomId: placement.id, seatId, version: 0, items: [] },
        }),
        occupants: new Map(),
        admitted: new Set(),
      });
    }
    for (const zone of map.geometry.zones) {
      if (zone.kind !== 'meeting') continue;
      this.rooms.set(zone.zoneId, {
        roomId: zone.zoneId,
        label: zone.label,
        kind: 'meeting',
        locked: false,
        version: 0,
        managerParticipationId: null,
        occupants: new Map(),
        admitted: new Set(),
      });
    }
  }

  roomAt(position: Participant['position']) {
    const { tx, ty } = pixelToTile(position);
    const zone = this.map.geometry.zones.find(
      ({ kind, bounds }) =>
        kind === 'meeting' &&
        tx >= bounds.tx &&
        tx < bounds.tx + bounds.width &&
        ty >= bounds.ty &&
        ty < bounds.ty + bounds.height,
    );
    return (
      zone?.zoneId ?? enclosedWorkspaceRoomAt(this.map.layout, this.map.layoutPreset, position)
    );
  }

  setClaims(claims: ReadonlyMap<string, string> | null) {
    this.claimsReady = claims !== null;
    if (!claims) {
      for (const entry of this.requests.values()) {
        if (entry.room.seatId) this.finish(entry, 'cancelled');
      }
      return;
    }
    const previous = this.claims;
    this.claims = claims;
    for (const room of this.rooms.values()) {
      if (room.seatId && room.locked && previous?.get(room.seatId) !== claims?.get(room.seatId))
        this.changeLock(room, false);
      this.updateManager(room);
    }
  }

  track(person: Participant, userId: string) {
    const id = person.participationId;
    const previous = this.positions.get(id);
    const next = this.roomAt(person.position);
    if ((previous ?? null) === next) return;
    if (previous) this.exit(id, previous);
    if (!next) return;
    const room = this.rooms.get(next);
    if (!room) return;
    this.positions.set(id, next);
    room.occupants.set(id, userId);
    const request = this.requests.get(id);
    if (request?.status === 'approved' && request.room === room) {
      room.admitted.add(id);
      this.finish(request, 'entered');
    }
    this.updateManager(room);
  }

  remove(id: string) {
    const roomId = this.positions.get(id);
    this.recentRequests.delete(id);
    if (roomId) this.exit(id, roomId);
    const request = this.requests.get(id);
    if (request) this.finish(request, 'cancelled');
  }

  setLock(roomId: string, actor: string, locked: boolean, expectedVersion: number) {
    const room = this.rooms.get(roomId);
    if (
      !room ||
      room.kind === 'meeting' ||
      !room.occupants.has(actor) ||
      room.managerParticipationId !== actor
    )
      return 'unauthorized' as const;
    if (room.seatId && !this.claimsReady) return 'service_unavailable' as const;
    if (room.version !== expectedVersion) return 'stale_version' as const;
    if (room.locked !== locked) this.changeLock(room, locked);
    return null;
  }

  changeTemporaryItems(actor: string, position: Participant['position'], change: RoomItemsChange) {
    const room = this.rooms.get(change.roomId);
    if (!room?.temporaryItems || this.roomAt(position) !== change.roomId)
      return 'unauthorized' as const;
    if (!this.claimsReady) return 'service_unavailable' as const;
    const { temporaryItems } = room;
    const ownerId = this.claims?.get(temporaryItems.seatId);
    if (!ownerId || room.occupants.get(actor) !== ownerId) return 'unauthorized' as const;
    if (temporaryItems.version !== change.expectedVersion) return 'stale_version' as const;

    if (change.action === 'clean') {
      if (temporaryItems.items.length > 0)
        room.temporaryItems = { ...temporaryItems, version: temporaryItems.version + 1, items: [] };
      return null;
    }

    const { tx, ty } = pixelToTile(position);
    const item = { x: (tx + 0.5) * TILE_SIZE_PX, y: (ty + 0.5) * TILE_SIZE_PX };
    if (temporaryItems.items.some(({ x, y }) => x === item.x && y === item.y))
      return 'conflict' as const;
    if (temporaryItems.items.length >= OFFICE_LIMITS.maxTemporaryItemsPerRoom)
      return 'conflict' as const;
    room.temporaryItems = {
      ...temporaryItems,
      version: temporaryItems.version + 1,
      items: [...temporaryItems.items, item],
    };
    return null;
  }

  roomItems(): TemporaryRoomItems {
    return {
      officeEpoch: this.officeEpoch,
      mapVersion: this.mapVersion,
      rooms: [...this.rooms.values()].flatMap(({ temporaryItems }) =>
        temporaryItems ? [temporaryItems] : [],
      ),
    };
  }

  setMeetingLock(roomId: string, locked: boolean, hostId: string | null) {
    const room = this.rooms.get(roomId);
    if (room?.kind !== 'meeting') return;
    if (room.locked !== locked || (locked && room.managerParticipationId !== hostId))
      this.changeLock(room, locked);
    room.managerParticipationId = hostId;
  }

  mayJoinMeeting(roomId: string, id: string, now: number) {
    const room = this.rooms.get(roomId);
    return Boolean(room && (room.admitted.has(id) || this.approval(room, id, now)));
  }

  useMeetingApproval(roomId: string, id: string, now: number) {
    const room = this.rooms.get(roomId);
    const entry = room && this.approval(room, id, now);
    if (entry) {
      room.admitted.add(id);
      this.finish(entry, 'entered');
    }
  }

  private approval(room: Room, id: string, now: number) {
    const request = this.requests.get(id);
    if (
      request?.room === room &&
      request.version === room.version &&
      request.status === 'approved' &&
      request.deadline > now
    )
      return request;
    return undefined;
  }

  blockedRoom(
    from: Participant['position'] | undefined,
    to: Participant['position'],
    id: string | undefined,
    now: number,
  ) {
    if (this.rooms.size === 0) return null;
    const roomId = this.roomAt(to);
    const room = roomId && this.rooms.get(roomId);
    if (!room || !room.locked || (from && this.roomAt(from) === roomId)) return null;
    if (id && this.approval(room, id, now)) return null;
    return roomId;
  }

  request(roomId: string, requester: Participant, now: number) {
    const room = this.rooms.get(roomId);
    if (!room?.locked || !room.managerParticipationId) return;
    const previous = this.requests.get(requester.participationId);
    if (previous?.room === room && previous.deadline > now) return;
    if (previous) this.finish(previous, previous.deadline <= now ? 'expired' : 'cancelled');
    if (this.requests.size >= OFFICE_LIMITS.maxParticipants) return;
    const recent = (this.recentRequests.get(requester.participationId) ?? []).filter(
      (at) => now - at < 10_000,
    );
    if (recent.length >= 6) return;
    recent.push(now);
    this.recentRequests.set(requester.participationId, recent);
    const entry: Entry = {
      requestId: randomUUID(),
      room,
      requester,
      managerId: room.managerParticipationId,
      version: room.version,
      deadline: now + entryLifetimeMs,
      status: 'pending',
    };
    this.requests.set(requester.participationId, entry);
    this.notify(entry, 'pending');
  }

  respond(id: string, requestId: string, decision: 'approve' | 'decline' | 'cancel', now: number) {
    const entry = [...this.requests.values()].find((request) => request.requestId === requestId);
    if (!entry) return 'conflict' as const;
    if (decision === 'cancel' ? id !== entry.requester.participationId : id !== entry.managerId)
      return 'unauthorized' as const;
    if (decision !== 'cancel' && entry.room.seatId && !this.claimsReady)
      return 'service_unavailable' as const;
    if (entry.deadline <= now) {
      this.finish(entry, 'expired');
      return 'conflict' as const;
    }
    if (decision === 'cancel') this.finish(entry, 'cancelled');
    else if (entry.status !== 'pending') return 'conflict' as const;
    else if (decision === 'decline') this.finish(entry, 'declined');
    else {
      entry.status = 'approved';
      entry.deadline = now + entryLifetimeMs;
      this.notify(entry, 'approved');
    }
    return null;
  }

  expire(now: number) {
    for (const entry of this.requests.values()) {
      if (entry.deadline <= now) this.finish(entry, 'expired');
    }
  }

  snapshot(): RoomAccess {
    return {
      officeEpoch: this.officeEpoch,
      mapVersion: this.mapVersion,
      rooms: [...this.rooms.values()].map(
        ({ roomId, label, kind, locked, version, managerParticipationId }) => ({
          roomId,
          label,
          kind,
          locked,
          version,
          managerParticipationId,
        }),
      ),
    };
  }

  requestsFor(id: string) {
    return [...this.requests.values()].flatMap((entry) =>
      this.entryNotices(entry, entry.status).filter(
        ({ participationId }) => participationId === id,
      ),
    );
  }

  drainNotices() {
    return this.notices.splice(0);
  }

  private exit(id: string, roomId: string) {
    this.positions.delete(id);
    const room = this.rooms.get(roomId);
    room?.occupants.delete(id);
    room?.admitted.delete(id);
    if (room) this.updateManager(room);
  }

  private updateManager(room: Room) {
    if (room.kind === 'meeting') return;
    const ownerId = room.seatId ? this.claims?.get(room.seatId) : undefined;
    const manager =
      room.seatId && !this.claims
        ? null
        : ownerId
          ? ([...room.occupants].find(([, userId]) => userId === ownerId)?.[0] ?? null)
          : (room.occupants.keys().next().value ?? null);
    if (room.managerParticipationId !== manager) {
      if (room.locked) this.changeLock(room, false);
      room.managerParticipationId = manager;
      room.version++;
    }
  }

  private changeLock(room: Room, locked: boolean) {
    room.locked = locked;
    room.version++;
    room.admitted.clear();
    if (!locked) {
      for (const entry of this.requests.values()) {
        if (entry.room === room) this.finish(entry, 'unlocked');
      }
    }
  }

  private finish(entry: Entry, status: RoomEntryRequest['status']) {
    this.requests.delete(entry.requester.participationId);
    this.notify(entry, status);
  }

  private notify(entry: Entry, status: RoomEntryRequest['status']) {
    this.notices.push(...this.entryNotices(entry, status));
  }

  private entryNotices(entry: Entry, status: RoomEntryRequest['status']): EntryNotice[] {
    const common = {
      officeEpoch: this.officeEpoch,
      requestId: entry.requestId,
      roomId: entry.room.roomId,
      roomLabel: entry.room.label,
      requesterName: entry.requester.displayName,
      status,
    };
    return [
      {
        participationId: entry.requester.participationId,
        update: { ...common, audience: 'requester' },
      },
      { participationId: entry.managerId, update: { ...common, audience: 'manager' } },
    ];
  }
}
