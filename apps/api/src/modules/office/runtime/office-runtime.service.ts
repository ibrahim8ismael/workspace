import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  OFFICE_LIMITS,
  conversationUpdateSchema,
  meetingScreenSharePresentationSchema,
  meetingScreenShareUpdateSchema,
  videoCallUpdateSchema,
  meetingInvitationSchema,
  meetingZonesSchema,
  officeReadySchema,
  worldDeltaSchema,
  worldSnapshotSchema,
} from '@gather/contracts';
import type {
  MeetingInvitation,
  MeetingScreenSharePresentation,
  MeetingScreenShareUpdate,
  VideoCallUpdate,
  MediaPolicyPermit,
  RoomItemsChange,
  WorkspaceLayoutPlacementDto,
  WorkspaceLayoutPreset,
  WorldDelta,
  WorldSnapshot,
} from '@gather/contracts';
import { canStep, containsTile, pixelToTile } from '@gather/world';
import type { TileRect } from '@gather/world';
import { invariant } from '../../../platform/http/errors.js';
import { digest, newSecret } from '../../identity/security/secrets.js';
import { trustedOfficeMap } from '../office-map-registry.js';
import type { TrustedOfficeMap } from '../office-map-registry.js';
import { ProximityPairing } from './proximity-pairing.js';
import type { PrivateConversationNotice, ProximityCandidate } from './proximity-pairing.js';
import { enclosedWorkspaceRoomAt } from './workspace-room.js';
import { WorkspaceRoomAccess } from './room-access.js';

export interface ConsumedOfficeTicket {
  userId: string;
  displayName: string;
  sessionId: string;
  membershipGrantId: string;
  workspaceId: string;
  officeId: string;
  officeEpoch: string;
  mapVersion: string;
  claimedSeatId?: string;
  publishedLayout?: WorkspaceLayoutPlacementDto[];
  publishedPreset?: WorkspaceLayoutPreset;
  protocolVersion: number;
  takeoverParticipationId?: string;
  takeoverOfficeEpoch?: string;
}

interface RuntimeParticipant {
  readonly socketId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly membershipGrantId: string;
  readonly publicState: WorldSnapshot['participants'][number];
  lastAcceptedInputSequence: number;
  hasAcceptedInput: boolean;
  inputTimestamps: number[];
  inputIntent: { dx: number; dy: number; expiresAt: number; waypoint?: { tx: number; ty: number } };
  blockedRoomAttempt?: { roomId: string; dx: number; dy: number; waypoint?: Tile };
  meetingRoute?: { tx: number; ty: number }[];
  meetingInvitationId?: string;
}

interface MeetingInvitationState {
  readonly invitationId: string;
  readonly commandEventId?: string;
  readonly senderParticipationId: string;
  readonly recipientParticipationId: string;
  readonly zoneId: string;
  readonly conversationId: string;
  readonly generation: string;
  readonly expiresAt: number;
  deadlineMonotonic: number;
  status: 'pending' | 'arriving' | 'joined' | 'declined' | 'expired' | 'cancelled';
  reason?: MeetingInvitation['reason'];
}
interface MeetingGroupState {
  zoneId: string;
  automatic: boolean;
  conversationId: string;
  generation: string;
  version: number;
  members: {
    participationId: string;
    socketId: string;
    displayName: string;
    mediaVersion: number;
  }[];
  pendingMemberIds: Set<string>;
  hostParticipationId: string;
  locked: boolean;
  lockVersion: number;
  active: boolean;
  presentationVersion: number;
  presentation:
    | (MeetingScreenSharePresentation & {
        deadlineMonotonic: number;
        livekitParticipantSid?: string;
        firstFrameParticipationIds: Set<string>;
      })
    | null;
  usedShareIds: Map<string, { presenterParticipationId: string; usedAt: number }>;
}
interface MeetingScreenShareNotice {
  readonly socketIds: string[];
  readonly update: MeetingScreenShareUpdate;
}
interface MeetingInvitationNotice {
  readonly socketId: string;
  readonly invitation: ReturnType<typeof meetingInvitationSchema.parse>;
}

interface VideoCallMember {
  participationId: string;
  socketId: string;
  displayName: string;
  mediaVersion: number;
}

interface VideoCallState {
  readonly callId: string;
  readonly callerParticipationId: string;
  readonly targetParticipationId: string;
  readonly callerDisplayName: string;
  readonly targetDisplayName: string;
  state: 'ringing' | 'active' | 'declined' | 'ended' | 'expired';
  updateVersion: number;
  conversationVersion: number;
  deadlineMonotonic: number;
  generation?: string;
  mediaReady: boolean;
  members: VideoCallMember[];
  pendingMemberIds: Set<string>;
}

interface VideoCallNotice {
  readonly socketIds: readonly string[];
  readonly update: VideoCallUpdate;
}

interface OfficeRuntime {
  readonly officeId: string;
  readonly workspaceId: string;
  readonly officeEpoch: string;
  readonly mapVersion: string;
  readonly map: TrustedOfficeMap;
  stateVersion: number;
  readonly participants: Map<string, RuntimeParticipant>;
  readonly participationByActor: Map<string, string>;
  readonly seats: Map<string, string | null>;
  readonly proximity: ProximityPairing;
  readonly roomAccess: WorkspaceRoomAccess;
  lastSimulationAt: number;
  lastBroadcastAt: number;
  readonly dirtyParticipants: Set<string>;
  readonly meetingInvitations: Map<string, MeetingInvitationState>;
  readonly meetingNotices: PrivateConversationNotice[];
  readonly meetingScreenShareNotices: MeetingScreenShareNotice[];
  readonly meetingGroups: Map<string, MeetingGroupState>;
  readonly suppressedMeetingAdmissions: Map<string, Set<string>>;
  readonly meetingInvitationNotices: MeetingInvitationNotice[];
  readonly videoCalls: Map<string, VideoCallState>;
  readonly videoCallNotices: VideoCallNotice[];
}

type Tile = { tx: number; ty: number };

type MeetingRoomDefinition = {
  readonly zone: TrustedOfficeMap['geometry']['zones'][number];
  readonly entrances: readonly { side: 'north' | 'south' | 'east' | 'west'; at: number }[];
};
const meetingRoomDefinitions = new WeakMap<TrustedOfficeMap, readonly MeetingRoomDefinition[]>();

function meetingRoomsFor(map: TrustedOfficeMap): readonly MeetingRoomDefinition[] {
  const cached = meetingRoomDefinitions.get(map);
  if (cached) return cached;
  const definitions = map.geometry.zones
    .filter((zone) => zone.kind === 'meeting')
    .map((zone) => {
      const { tx, ty, width, height } = zone.bounds;
      const entrances: { side: 'north' | 'south' | 'east' | 'west'; at: number }[] = [];
      for (let x = tx; x < tx + width; x += 1) {
        if (
          canStep(
            { tx: x, ty: ty - 1 },
            { tx: x, ty },
            map.validated.bounds,
            map.validated.collision,
          )
        )
          entrances.push({ side: 'north', at: x });
        if (
          canStep(
            { tx: x, ty: ty + height },
            { tx: x, ty: ty + height - 1 },
            map.validated.bounds,
            map.validated.collision,
          )
        )
          entrances.push({ side: 'south', at: x });
      }
      for (let y = ty; y < ty + height; y += 1) {
        if (
          canStep(
            { tx: tx - 1, ty: y },
            { tx, ty: y },
            map.validated.bounds,
            map.validated.collision,
          )
        )
          entrances.push({ side: 'west', at: y });
        if (
          canStep(
            { tx: tx + width, ty: y },
            { tx: tx + width - 1, ty: y },
            map.validated.bounds,
            map.validated.collision,
          )
        )
          entrances.push({ side: 'east', at: y });
      }
      return { zone, entrances };
    });
  meetingRoomDefinitions.set(map, definitions);
  return definitions;
}

export interface OfficeReservation {
  readonly roomId: string;
  readonly participationId: string;
  readonly retiredOfficeEpoch: string | null;
  readonly retiredSocketIds: readonly string[];
  readonly retiredReason: 'taken_over' | 'server_unavailable' | null;
  readonly ready: {
    participationId: string;
    workspaceId: string;
    officeId: string;
    mapVersion: string;
    protocolVersion: number;
    snapshot: WorldSnapshot;
  };
  readonly joined: WorldDelta;
}

export interface MovementIntent {
  readonly eventId: string;
  readonly officeEpoch: string;
  readonly sequence: number;
  readonly dx: -1 | 0 | 1;
  readonly dy: -1 | 0 | 1;
  readonly waypoint?: { tx: number; ty: number } | undefined;
}

export interface TakeoverReferenceBinding {
  readonly userId: string;
  readonly sessionId: string;
  readonly membershipGrantId: string;
  readonly workspaceId: string;
  readonly officeId: string;
  readonly officeEpoch: string;
  readonly participationId: string;
}

interface StoredTakeoverReference extends TakeoverReferenceBinding {
  readonly expiresAt: number;
}

@Injectable()
export class OfficeRuntimeService {
  private readonly offices = new Map<string, OfficeRuntime>();
  private readonly takeoverReferences = new Map<string, StoredTakeoverReference>();
  private readonly reconfiguringOffices = new Set<string>();
  private mediaAuthorizationVersion = 0;
  private readonly deskOwnershipQueues = new Map<string, Promise<void>>();

  constructor(private readonly screenSharingEnabled = false) {}

  async withOfficeReconfiguration<T>(officeId: string, action: () => Promise<T>): Promise<T> {
    invariant(!this.reconfiguringOffices.has(officeId), 409, 'office_in_use');
    const office = this.offices.get(officeId);
    invariant(!office || office.participants.size === 0, 409, 'office_in_use');
    this.reconfiguringOffices.add(officeId);
    if (office) this.offices.delete(officeId);
    try {
      return await action();
    } finally {
      this.reconfiguringOffices.delete(officeId);
    }
  }

  isActorInDeskArea(
    scope: {
      officeId: string;
      workspaceId: string;
      mapVersion: string;
      officeEpoch: string | null;
    },
    actor: { userId: string; sessionId: string },
    area: TileRect,
  ) {
    const office = this.offices.get(scope.officeId);
    if (
      !office ||
      office.workspaceId !== scope.workspaceId ||
      office.mapVersion !== scope.mapVersion ||
      office.officeEpoch !== scope.officeEpoch
    )
      return false;

    const id = office.participationByActor.get(`${scope.workspaceId}:${actor.userId}`);
    const participant = id ? office.participants.get(id) : undefined;
    return (
      participant?.sessionId === actor.sessionId &&
      containsTile(area, pixelToTile(participant.publicState.position))
    );
  }

  async withDeskOwnership<T>(officeId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.deskOwnershipQueues.get(officeId);
    let release!: () => void;
    const tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.deskOwnershipQueues.set(officeId, tail);
    await previous;
    try {
      return await action();
    } finally {
      release();
      if (this.deskOwnershipQueues.get(officeId) === tail)
        this.deskOwnershipQueues.delete(officeId);
    }
  }

  setRoomDeskOwners(
    officeId: string,
    workspaceId: string,
    officeEpoch: string,
    claims: ReadonlyMap<string, string> | null,
  ) {
    const office = this.offices.get(officeId);
    if (office?.workspaceId === workspaceId && office.officeEpoch === officeEpoch)
      office.roomAccess.setClaims(claims);
  }

  roomAccess(officeId: string) {
    return this.offices.get(officeId)?.roomAccess.snapshot();
  }

  roomEntryNotices(officeId: string, participationId?: string) {
    const office = this.offices.get(officeId);
    if (!office) return [];
    const notices = participationId
      ? office.roomAccess.requestsFor(participationId)
      : office.roomAccess.drainNotices();
    return notices.flatMap(({ participationId, update }) => {
      const person = office.participants.get(participationId);
      return person ? [{ socketId: person.socketId, update }] : [];
    });
  }

  setRoomLock(
    officeId: string,
    workspaceId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    command: { roomId: string; locked: boolean; expectedVersion: number },
  ) {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (office.participants.get(participationId)?.socketId !== socketId)
      return 'unauthorized' as const;
    return office.roomAccess.setLock(
      command.roomId,
      participationId,
      command.locked,
      command.expectedVersion,
    );
  }

  roomItems(officeId: string) {
    return this.offices.get(officeId)?.roomAccess.roomItems();
  }

  changeRoomItems(
    officeId: string,
    workspaceId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    change: RoomItemsChange,
  ) {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    const participant = office.participants.get(participationId);
    if (participant?.socketId !== socketId) return 'unauthorized' as const;
    return office.roomAccess.changeTemporaryItems(
      participationId,
      participant.publicState.position,
      change,
    );
  }

  respondToRoomEntry(
    officeId: string,
    workspaceId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    command: { requestId: string; decision: 'approve' | 'decline' | 'cancel' },
  ) {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (office.participants.get(participationId)?.socketId !== socketId)
      return 'unauthorized' as const;
    return office.roomAccess.respond(
      participationId,
      command.requestId,
      command.decision,
      performance.now(),
    );
  }

  liveParticipation(
    officeId: string,
    workspaceId: string,
    officeEpoch: string,
    participationId: string,
  ) {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return null;
    const participant = office.participants.get(participationId);
    if (!participant) return null;
    return {
      socketId: participant.socketId,
      userId: participant.userId,
      displayName: participant.publicState.displayName,
      participationId,
    };
  }

  issueTakeoverReference(binding: TakeoverReferenceBinding, expiresAt: number) {
    const office = this.offices.get(binding.officeId);
    const activeParticipationId = office?.participationByActor.get(
      `${binding.workspaceId}:${binding.userId}`,
    );
    const participant = activeParticipationId
      ? office?.participants.get(activeParticipationId)
      : undefined;
    if (
      !office ||
      office.workspaceId !== binding.workspaceId ||
      office.officeEpoch !== binding.officeEpoch ||
      activeParticipationId !== binding.participationId ||
      !participant ||
      participant.userId !== binding.userId ||
      participant.sessionId !== binding.sessionId ||
      participant.membershipGrantId !== binding.membershipGrantId
    )
      return 'invalid_target' as const;

    this.pruneTakeoverReferences();
    if (this.takeoverReferences.size >= OFFICE_LIMITS.maxTrackedTakeoverReferences)
      return 'rate_limited' as const;

    const reference = newSecret();
    this.takeoverReferences.set(digest(reference), {
      ...binding,
      expiresAt: performance.now() + Math.max(0, expiresAt - Date.now()),
    });
    return {
      reference,
      participationId: binding.participationId,
      officeEpoch: binding.officeEpoch,
    };
  }

  consumeTakeoverReference(reference: string, binding: TakeoverReferenceBinding) {
    this.pruneTakeoverReferences();
    const key = digest(reference);
    const stored = this.takeoverReferences.get(key);
    if (!stored) return 'invalid_token' as const;
    if (
      stored.userId !== binding.userId ||
      stored.sessionId !== binding.sessionId ||
      stored.membershipGrantId !== binding.membershipGrantId ||
      stored.workspaceId !== binding.workspaceId ||
      stored.officeId !== binding.officeId ||
      stored.officeEpoch !== binding.officeEpoch ||
      stored.participationId !== binding.participationId
    )
      return 'unauthorized' as const;
    const office = this.offices.get(stored.officeId);
    const participant = office?.participants.get(stored.participationId);
    if (
      !office ||
      office.officeEpoch !== stored.officeEpoch ||
      !participant ||
      participant.userId !== stored.userId ||
      participant.sessionId !== stored.sessionId ||
      participant.membershipGrantId !== stored.membershipGrantId
    ) {
      this.takeoverReferences.delete(key);
      return 'invalid_target' as const;
    }
    this.takeoverReferences.delete(key);
    return {
      participationId: stored.participationId,
      officeEpoch: stored.officeEpoch,
    };
  }

  reserve(ticket: ConsumedOfficeTicket, socketId: string): OfficeReservation {
    invariant(!this.reconfiguringOffices.has(ticket.officeId), 409, 'office_in_use');
    const map = trustedOfficeMap(ticket.mapVersion, ticket.publishedLayout, ticket.publishedPreset);
    invariant(map, 409, 'office_not_ready');
    const current = this.offices.get(ticket.officeId);
    let retiredOfficeEpoch: string | null = null;
    let retiredSocketIds: string[] = [];
    let retiredReason: OfficeReservation['retiredReason'] = null;
    if (current && current.officeEpoch !== ticket.officeEpoch) {
      // A new process epoch cannot inherit stale in-memory participants.
      retiredOfficeEpoch = current.officeEpoch;
      retiredReason = 'server_unavailable';
      retiredSocketIds = [...current.participants.values()].map(
        (participant) => participant.socketId,
      );
    }
    const office: OfficeRuntime =
      current?.officeEpoch === ticket.officeEpoch
        ? current
        : {
            officeId: ticket.officeId,
            workspaceId: ticket.workspaceId,
            officeEpoch: ticket.officeEpoch,
            mapVersion: ticket.mapVersion,
            map,
            stateVersion: 0,
            participants: new Map(),
            participationByActor: new Map(),
            seats: this.emptySeats(map),
            proximity: new ProximityPairing(ticket.officeEpoch, map.geometry.tileSize),
            roomAccess: new WorkspaceRoomAccess(map, ticket.officeEpoch, ticket.mapVersion),
            lastSimulationAt: performance.now(),
            lastBroadcastAt: performance.now(),
            dirtyParticipants: new Set(),
            meetingInvitations: new Map(),
            meetingNotices: [],
            meetingScreenShareNotices: [],
            meetingGroups: new Map(),
            suppressedMeetingAdmissions: new Map(),
            meetingInvitationNotices: [],
            videoCalls: new Map(),
            videoCallNotices: [],
          };

    invariant(office.workspaceId === ticket.workspaceId, 401, 'unauthorized');
    invariant(office.mapVersion === ticket.mapVersion, 409, 'map_version_mismatch');
    const actorKey = `${ticket.workspaceId}:${ticket.userId}`;
    const activeParticipationId = office.participationByActor.get(actorKey);
    const removedParticipationIds: string[] = [];
    const changedSeats: WorldSnapshot['seats'] = [];
    let retiringParticipant: RuntimeParticipant | undefined;
    let releasedSeatId: string | null = null;
    invariant(
      Boolean(ticket.takeoverParticipationId) === Boolean(ticket.takeoverOfficeEpoch),
      409,
      'participation_conflict',
    );
    if (ticket.takeoverParticipationId && ticket.takeoverOfficeEpoch) {
      invariant(
        activeParticipationId === ticket.takeoverParticipationId &&
          ticket.takeoverOfficeEpoch === office.officeEpoch,
        409,
        'participation_conflict',
      );
      const previous = office.participants.get(ticket.takeoverParticipationId);
      invariant(
        previous &&
          previous.userId === ticket.userId &&
          previous.sessionId === ticket.sessionId &&
          previous.membershipGrantId === ticket.membershipGrantId,
        409,
        'participation_conflict',
      );
      retiringParticipant = previous;
      releasedSeatId = previous.publicState.seatId;
      if (releasedSeatId) {
        changedSeats.push({ seatId: releasedSeatId, occupantParticipationId: null });
      }
      removedParticipationIds.push(ticket.takeoverParticipationId);
      retiredSocketIds.push(previous.socketId);
      retiredReason = 'taken_over';
    } else {
      invariant(!activeParticipationId, 409, 'participation_conflict');
    }
    const nextParticipants = new Map(office.participants);
    const nextParticipationByActor = new Map(office.participationByActor);
    const nextSeats = new Map(office.seats);
    const setChangedSeat = (seatId: string, occupantParticipationId: string | null) => {
      const current = changedSeats.findIndex((change) => change.seatId === seatId);
      const change = { seatId, occupantParticipationId };
      if (current < 0) changedSeats.push(change);
      else changedSeats[current] = change;
    };
    if (retiringParticipant && ticket.takeoverParticipationId) {
      nextParticipants.delete(ticket.takeoverParticipationId);
      nextParticipationByActor.delete(actorKey);
      if (releasedSeatId) {
        nextSeats.set(releasedSeatId, null);
        setChangedSeat(releasedSeatId, null);
      }
    }
    invariant(nextParticipants.size < OFFICE_LIMITS.maxParticipants, 409, 'room_full');
    const reservationOffice: OfficeRuntime = {
      ...office,
      participants: nextParticipants,
      participationByActor: nextParticipationByActor,
      seats: nextSeats,
    };

    const participationId = randomUUID();
    const claimedSeat = ticket.claimedSeatId
      ? map.seats.find((seat) => seat.seatId === ticket.claimedSeatId)
      : undefined;
    const claimedSeatPosition = claimedSeat && this.tileCenter(reservationOffice, claimedSeat.tile);
    const claimedSeatOccupied =
      !claimedSeat ||
      nextSeats.get(claimedSeat.seatId) !== null ||
      [...nextParticipants.values()].some(({ publicState }) => {
        const occupantTile = pixelToTile(publicState.position);
        return occupantTile.tx === claimedSeat.tile.tx && occupantTile.ty === claimedSeat.tile.ty;
      }) ||
      Boolean(
        claimedSeatPosition &&
        reservationOffice.roomAccess.blockedRoom(
          undefined,
          claimedSeatPosition,
          undefined,
          performance.now(),
        ),
      );
    const arrivalSeat = claimedSeat && !claimedSeatOccupied ? claimedSeat : undefined;
    const participant: WorldSnapshot['participants'][number] = {
      participationId,
      userId: ticket.userId,
      displayName: ticket.displayName,
      appearance: map.defaultAppearance,
      position: arrivalSeat
        ? this.tileCenter(reservationOffice, arrivalSeat.tile)
        : this.spawnFor(reservationOffice),
      facing: 'south',
      availability: 'available',
      seatId: arrivalSeat?.seatId ?? null,
      lastProcessedInputSequence: 0,
    };
    if (arrivalSeat) {
      nextSeats.set(arrivalSeat.seatId, participationId);
      setChangedSeat(arrivalSeat.seatId, participationId);
    }
    const baseVersion = office.stateVersion;
    const nextVersion = baseVersion + 1;
    const snapshot = worldSnapshotSchema.parse(
      this.snapshot(reservationOffice, participant, nextVersion),
    );
    const ready = officeReadySchema.parse({
      participationId,
      workspaceId: ticket.workspaceId,
      officeId: ticket.officeId,
      mapVersion: ticket.mapVersion,
      protocolVersion: ticket.protocolVersion,
      features: { screenSharing: this.screenSharingEnabled },
      snapshot,
    });
    const joined = worldDeltaSchema.parse({
      officeEpoch: office.officeEpoch,
      baseVersion,
      stateVersion: nextVersion,
      serverTime: Date.now(),
      participants: [participant],
      removedParticipationIds,
      seats: changedSeats,
    });
    const roomId = this.roomId(ticket.workspaceId, ticket.officeId);
    if (retiringParticipant && ticket.takeoverParticipationId) {
      this.removeMeetingMember(office, ticket.takeoverParticipationId);
      office.participants.delete(ticket.takeoverParticipationId);
      office.roomAccess.remove(ticket.takeoverParticipationId);
      office.participationByActor.delete(actorKey);
      office.dirtyParticipants.delete(ticket.takeoverParticipationId);
      if (releasedSeatId) office.seats.set(releasedSeatId, null);
      this.invalidateTakeoverReferences(ticket.takeoverParticipationId);
    }
    office.stateVersion = nextVersion;
    office.participants.set(participationId, {
      socketId,
      userId: ticket.userId,
      sessionId: ticket.sessionId,
      membershipGrantId: ticket.membershipGrantId,
      publicState: participant,
      lastAcceptedInputSequence: 0,
      hasAcceptedInput: false,
      inputTimestamps: [],
      inputIntent: { dx: 0, dy: 0, expiresAt: 0 },
    });
    if (arrivalSeat) office.seats.set(arrivalSeat.seatId, participationId);
    office.roomAccess.track(participant, ticket.userId);
    office.participationByActor.set(actorKey, participationId);
    this.offices.set(ticket.officeId, office);
    return {
      roomId,
      participationId,
      retiredOfficeEpoch,
      retiredSocketIds,
      retiredReason,
      ready,
      joined,
    };
  }

  release(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
  ): { roomId: string; delta: WorldDelta } | null {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (
      !office ||
      office.workspaceId !== workspaceId ||
      !participant ||
      participant.userId !== userId ||
      participant.socketId !== socketId
    )
      return null;

    for (const invite of office.meetingInvitations.values()) {
      if (
        (invite.senderParticipationId === participationId ||
          invite.recipientParticipationId === participationId) &&
        (invite.status === 'pending' || invite.status === 'arriving')
      )
        this.finishMeetingInvitation(office, invite, 'cancelled', 'disconnected');
    }
    this.removeMeetingMember(office, participationId);

    const baseVersion = office.stateVersion;
    office.participants.delete(participationId);
    office.roomAccess.remove(participationId);
    office.participationByActor.delete(`${workspaceId}:${userId}`);
    this.invalidateTakeoverReferences(participationId);
    const releasedSeatId = participant.publicState.seatId;
    if (releasedSeatId) office.seats.set(releasedSeatId, null);
    office.stateVersion += 1;
    const delta = worldDeltaSchema.parse({
      officeEpoch: office.officeEpoch,
      baseVersion,
      stateVersion: office.stateVersion,
      serverTime: Date.now(),
      participants: [],
      removedParticipationIds: [participationId],
      seats: releasedSeatId ? [{ seatId: releasedSeatId, occupantParticipationId: null }] : [],
    });
    if (office.participants.size === 0) this.offices.delete(officeId);
    return { roomId: this.roomId(workspaceId, officeId), delta };
  }

  setMovementIntent(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    input: MovementIntent,
    now = performance.now(),
  ):
    | 'stale_epoch'
    | 'stale_version'
    | 'rate_limited'
    | 'unauthorized'
    | 'conflict'
    | 'meeting_locked'
    | null {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== input.officeEpoch)
      return 'stale_epoch';
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    if (participant.publicState.seatId !== null) return 'conflict';
    if (input.waypoint) {
      const from = pixelToTile(participant.publicState.position);
      const to = input.waypoint;
      if (
        (from.tx !== to.tx || from.ty !== to.ty) &&
        !canStep(from, to, office.map.validated.bounds, office.map.validated.collision)
      )
        return 'conflict';
    }
    if (participant.hasAcceptedInput && input.sequence <= participant.lastAcceptedInputSequence)
      return 'stale_version';

    participant.inputTimestamps = participant.inputTimestamps.filter((at) => now - at < 1000);
    if (participant.inputTimestamps.length >= OFFICE_LIMITS.movementInputsPerSecond)
      return 'rate_limited';
    participant.inputTimestamps.push(now);
    participant.lastAcceptedInputSequence = input.sequence;
    participant.hasAcceptedInput = true;
    const blockedAttempt = participant.blockedRoomAttempt;
    if (
      blockedAttempt &&
      (blockedAttempt.dx !== input.dx ||
        blockedAttempt.dy !== input.dy ||
        blockedAttempt.waypoint?.tx !== input.waypoint?.tx ||
        blockedAttempt.waypoint?.ty !== input.waypoint?.ty)
    )
      delete participant.blockedRoomAttempt;
    if (
      input.waypoint &&
      this.lockedMeetingEntry(office, input.waypoint, pixelToTile(participant.publicState.position))
    ) {
      const roomId = office.roomAccess.blockedRoom(
        participant.publicState.position,
        this.tileCenter(office, input.waypoint),
        participationId,
        now,
      );
      if (roomId) {
        this.requestRoomEntry(office, roomId, participant, now, input);
        return 'meeting_locked';
      }
    }
    if (participant.meetingRoute && !input.waypoint && input.dx === 0 && input.dy === 0)
      return null;
    participant.inputIntent = {
      dx: input.dx,
      dy: input.dy,
      expiresAt:
        now +
        (input.waypoint
          ? OFFICE_LIMITS.movementWaypointTimeoutMs
          : OFFICE_LIMITS.movementIntentTimeoutMs),
      ...(input.waypoint && { waypoint: input.waypoint }),
    };
    if (participant.meetingRoute) {
      const invitationId = participant.meetingInvitationId;
      const invite = invitationId ? office.meetingInvitations.get(invitationId) : undefined;
      if (invite && (input.dx !== 0 || input.dy !== 0 || input.waypoint)) {
        invite.status = 'cancelled';
        this.queueMeetingInvitationNotice(
          office,
          invitationId!,
          'cancelled',
          participant.socketId,
          'obstructed',
        );
        const sender = office.participants.get(invite.senderParticipationId);
        if (sender)
          this.queueMeetingInvitationNotice(
            office,
            invitationId!,
            'cancelled',
            sender.socketId,
            'obstructed',
          );
      }
      delete participant.meetingRoute;
      delete participant.meetingInvitationId;
    }
    return null;
  }

  createMeetingInvitation(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    senderParticipationId: string,
    officeEpoch: string,
    recipientParticipationId: string,
    zoneId: string,
    now = Date.now(),
    commandEventId?: string,
  ) {
    const office = this.offices.get(officeId);
    const sender = office?.participants.get(senderParticipationId);
    const recipient = office?.participants.get(recipientParticipationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!sender || sender.userId !== userId || sender.socketId !== socketId)
      return 'unauthorized' as const;
    const zone = office.map.geometry.zones.find(
      (item) => item.zoneId === zoneId && item.kind === 'meeting',
    );
    if (!zone || !recipient || recipientParticipationId === senderParticipationId)
      return 'zone_unavailable' as const;
    const senderTile = pixelToTile(sender.publicState.position);
    if (
      senderTile.tx < zone.bounds.tx ||
      senderTile.tx >= zone.bounds.tx + zone.bounds.width ||
      senderTile.ty < zone.bounds.ty ||
      senderTile.ty >= zone.bounds.ty + zone.bounds.height
    )
      return 'zone_unavailable' as const;
    if (
      sender.publicState.availability !== 'available' ||
      recipient.publicState.availability !== 'available'
    )
      return 'conflict' as const;
    this.reconcileMeetingState(office, performance.now());
    const group = office.meetingGroups.get(zoneId);
    if (group?.locked) return 'meeting_locked' as const;
    if (
      commandEventId &&
      [...office.meetingInvitations.values()].some(
        (invite) =>
          invite.senderParticipationId === senderParticipationId &&
          invite.commandEventId === commandEventId,
      )
    )
      return 'conflict' as const;
    const activeForRecipient = [...office.meetingInvitations.values()].some(
      (invite) =>
        invite.recipientParticipationId === recipientParticipationId &&
        (invite.status === 'pending' || invite.status === 'arriving'),
    );
    if (activeForRecipient || recipient.meetingInvitationId || recipient.publicState.seatId)
      return 'conflict' as const;
    if (
      !group ||
      group.members.some((member) => member.participationId === recipientParticipationId)
    )
      return 'conflict' as const;
    if (
      !group.active ||
      !group.members.some((member) => member.participationId === senderParticipationId)
    )
      return 'conflict' as const;
    const invitationId = randomUUID();
    const expiresAt = now + OFFICE_LIMITS.meetingInvitationLifetimeMs;
    office.meetingInvitations.set(invitationId, {
      invitationId,
      ...(commandEventId ? { commandEventId } : {}),
      senderParticipationId,
      recipientParticipationId,
      zoneId,
      conversationId: group.conversationId,
      generation: group.generation,
      expiresAt,
      deadlineMonotonic: performance.now() + OFFICE_LIMITS.meetingInvitationLifetimeMs,
      status: 'pending',
    });
    this.queueMeetingInvitationNotice(office, invitationId, 'pending', recipient.socketId);
    this.queueMeetingInvitationNotice(office, invitationId, 'pending', sender.socketId);
    return {
      invitationId,
      expiresAt,
      zoneLabel: zone.label,
      recipientSocketId: recipient.socketId,
      recipientDisplayName: recipient.publicState.displayName,
    };
  }

  joinMeetingZone(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    zoneId: string,
  ) {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized' as const;
    const zone = office.map.geometry.zones.find(
      (item) => item.zoneId === zoneId && item.kind === 'meeting',
    );
    const existing = office.meetingGroups.get(zoneId);
    if (existing?.members.some((member) => member.participationId === participationId))
      return { notices: [] as PrivateConversationNotice[] };
    if (
      existing?.locked &&
      !office.roomAccess.mayJoinMeeting(zoneId, participationId, performance.now())
    ) {
      if (zone && containsTile(zone.bounds, pixelToTile(participant.publicState.position)))
        office.roomAccess.request(zoneId, participant.publicState, performance.now());
      return 'meeting_locked' as const;
    }
    if (!zone || !containsTile(zone.bounds, pixelToTile(participant.publicState.position)))
      return 'zone_unavailable' as const;
    if (office.suppressedMeetingAdmissions.get(zoneId)?.has(participationId))
      return 'conflict' as const;
    if (participant.publicState.availability !== 'available' || participant.meetingInvitationId)
      return 'conflict' as const;
    const prior = [...office.meetingGroups.values()].find((group) =>
      group.members.some((member) => member.participationId === participationId),
    );
    if (prior) return 'conflict' as const;
    const reserved = [...office.meetingInvitations.values()].filter(
      (invite) => invite.zoneId === zoneId && invite.status === 'arriving',
    ).length;
    if ((existing?.members.length ?? 0) + reserved >= OFFICE_LIMITS.maxMeetingParticipants)
      return 'room_full' as const;
    const group = existing ?? this.createMeetingGroup(zoneId, participationId, false);
    if (group.members.length >= OFFICE_LIMITS.maxMeetingParticipants) return 'room_full' as const;
    office.meetingGroups.set(zoneId, group);
    office.suppressedMeetingAdmissions.get(zoneId)?.delete(participationId);
    if (group.locked)
      office.roomAccess.useMeetingApproval(zoneId, participationId, performance.now());
    this.addMeetingMember(office, group, {
      participationId,
      socketId,
      displayName: participant.publicState.displayName,
    });
    const notices = office.proximity.reconcile(this.proximityCandidates(office));
    return { notices };
  }

  setMeetingLock(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    command: { conversationId: string; locked: boolean; expectedLockVersion: number },
  ) {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized' as const;
    this.reconcileMeetingState(office, performance.now());
    const group = [...office.meetingGroups.values()].find(
      ({ conversationId }) => conversationId === command.conversationId,
    );
    if (!group || group.hostParticipationId !== participationId) return 'unauthorized' as const;
    if (!group.active || group.pendingMemberIds.has(participationId)) return 'conflict' as const;
    if (group.lockVersion !== command.expectedLockVersion) return 'stale_version' as const;
    if (group.locked === command.locked) return null;

    group.locked = command.locked;
    group.lockVersion += 1;
    office.roomAccess.setMeetingLock(group.zoneId, group.locked, group.hostParticipationId);
    if (!group.locked) return null;

    for (const invite of office.meetingInvitations.values()) {
      if (invite.status !== 'pending' && invite.status !== 'arriving') continue;
      const recipient = office.participants.get(invite.recipientParticipationId);
      const route = recipient?.meetingRoute;
      if (
        invite.zoneId === group.zoneId ||
        (recipient &&
          route?.some((tile, index) =>
            this.lockedMeetingEntry(
              office,
              tile,
              route[index - 1] ?? pixelToTile(recipient.publicState.position),
            ),
          ))
      )
        this.finishMeetingInvitation(office, invite, 'cancelled', 'meeting_locked');
    }
    for (const person of office.participants.values()) {
      const waypoint = person.inputIntent.waypoint;
      if (
        waypoint &&
        this.lockedMeetingEntry(office, waypoint, pixelToTile(person.publicState.position))
      )
        person.inputIntent = { dx: 0, dy: 0, expiresAt: 0 };
    }
    return null;
  }

  respondMeetingInvitation(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    recipientParticipationId: string,
    officeEpoch: string,
    invitationId: string,
    decision: 'accept' | 'decline',
  ) {
    const office = this.offices.get(officeId);
    const recipient = office?.participants.get(recipientParticipationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!recipient || recipient.userId !== userId || recipient.socketId !== socketId)
      return 'unauthorized' as const;
    const invite = office.meetingInvitations.get(invitationId);
    if (!invite || invite.recipientParticipationId !== recipientParticipationId)
      return 'conflict' as const;
    if (invite.reason === 'meeting_locked') return 'meeting_locked' as const;
    if (invite.status !== 'pending') return 'conflict' as const;
    const sender = office.participants.get(invite.senderParticipationId);
    if (invite.deadlineMonotonic <= performance.now()) {
      invite.status = 'expired';
      this.queueMeetingInvitationNotice(office, invitationId, 'expired', recipient.socketId);
      if (sender)
        this.queueMeetingInvitationNotice(office, invitationId, 'expired', sender.socketId);
      return {
        status: 'expired' as const,
        senderSocketId: sender?.socketId ?? null,
        zoneId: invite.zoneId,
      };
    }
    if (!sender) {
      invite.status = 'cancelled';
      return { status: 'cancelled' as const, senderSocketId: null, zoneId: invite.zoneId };
    }
    const zone = office.map.geometry.zones.find(
      (item) => item.zoneId === invite.zoneId && item.kind === 'meeting',
    );
    const senderTile = pixelToTile(sender.publicState.position);
    const senderInZone = Boolean(
      zone &&
      senderTile.tx >= zone.bounds.tx &&
      senderTile.tx < zone.bounds.tx + zone.bounds.width &&
      senderTile.ty >= zone.bounds.ty &&
      senderTile.ty < zone.bounds.ty + zone.bounds.height,
    );
    const group = office.meetingGroups.get(invite.zoneId);
    if (group?.locked) {
      this.finishMeetingInvitation(office, invite, 'cancelled', 'meeting_locked');
      return 'meeting_locked' as const;
    }
    if (
      !senderInZone ||
      !group ||
      group.conversationId !== invite.conversationId ||
      group.members.some((member) => member.participationId === recipientParticipationId) ||
      !group.members.some((member) => member.participationId === invite.senderParticipationId)
    ) {
      invite.status = 'cancelled';
      return {
        status: 'destination_unavailable' as const,
        senderSocketId: sender.socketId,
        zoneId: invite.zoneId,
      };
    }
    if (decision === 'decline') {
      invite.status = 'declined';
      this.queueMeetingInvitationNotice(office, invitationId, 'declined', recipient.socketId);
      this.queueMeetingInvitationNotice(office, invitationId, 'declined', sender.socketId);
      return {
        status: 'declined' as const,
        senderSocketId: sender.socketId,
        zoneId: invite.zoneId,
      };
    }
    if (!zone) {
      invite.status = 'cancelled';
      return {
        status: 'cancelled' as const,
        senderSocketId: sender.socketId,
        zoneId: invite.zoneId,
      };
    }
    if (recipient.publicState.availability !== 'available' || recipient.publicState.seatId) {
      this.finishMeetingInvitation(office, invite, 'cancelled', 'destination_unavailable');
      return {
        status: 'destination_unavailable' as const,
        senderSocketId: sender.socketId,
        zoneId: zone.zoneId,
      };
    }
    const arrivals = [...office.meetingInvitations.values()].filter(
      (candidate) => candidate.zoneId === zone.zoneId && candidate.status === 'arriving',
    ).length;
    if (group.members.length + arrivals >= OFFICE_LIMITS.maxMeetingParticipants) {
      this.finishMeetingInvitation(office, invite, 'cancelled', 'destination_full');
      return {
        status: 'destination_full' as const,
        senderSocketId: sender.socketId,
        zoneId: zone.zoneId,
      };
    }
    const reservedDestinations = new Set(
      [...office.participants.values()].flatMap((person) => {
        const destination = person.meetingRoute?.at(-1);
        return destination ? [`${destination.tx}:${destination.ty}`] : [];
      }),
    );
    const start = pixelToTile(recipient.publicState.position);
    const queue = [start];
    const parent = new Map<string, string | null>([[`${start.tx}:${start.ty}`, null]]);
    let destination: { tx: number; ty: number } | null = null;
    while (queue.length && !destination) {
      const tile = queue.shift()!;
      const occupied = [...office.participants.entries()].some(
        ([id, person]) =>
          id !== recipientParticipationId &&
          pixelToTile(person.publicState.position).tx === tile.tx &&
          pixelToTile(person.publicState.position).ty === tile.ty,
      );
      const inZone =
        tile.tx >= zone.bounds.tx &&
        tile.tx < zone.bounds.tx + zone.bounds.width &&
        tile.ty >= zone.bounds.ty &&
        tile.ty < zone.bounds.ty + zone.bounds.height;
      if (
        inZone &&
        !occupied &&
        !reservedDestinations.has(`${tile.tx}:${tile.ty}`) &&
        office.map.validated.isReachable(tile) &&
        !office.map.seats.some((seat) => seat.tile.tx === tile.tx && seat.tile.ty === tile.ty)
      ) {
        destination = tile;
        break;
      }
      for (const next of [
        { tx: tile.tx + 1, ty: tile.ty },
        { tx: tile.tx - 1, ty: tile.ty },
        { tx: tile.tx, ty: tile.ty + 1 },
        { tx: tile.tx, ty: tile.ty - 1 },
      ]) {
        const key = `${next.tx}:${next.ty}`;
        if (
          parent.has(key) ||
          office.roomAccess.blockedRoom(
            this.tileCenter(office, tile),
            this.tileCenter(office, next),
            undefined,
            0,
          ) ||
          !canStep(tile, next, office.map.validated.bounds, office.map.validated.collision)
        )
          continue;
        if (
          [...office.participants.entries()].some(
            ([id, person]) =>
              id !== recipientParticipationId &&
              pixelToTile(person.publicState.position).tx === next.tx &&
              pixelToTile(person.publicState.position).ty === next.ty,
          )
        )
          continue;
        parent.set(key, `${tile.tx}:${tile.ty}`);
        queue.push(next);
      }
    }
    if (!destination) {
      this.finishMeetingInvitation(office, invite, 'cancelled', 'obstructed');
      return {
        status: 'obstructed' as const,
        senderSocketId: sender.socketId,
        zoneId: zone.zoneId,
      };
    }
    const route: { tx: number; ty: number }[] = [];
    let key: string | null = `${destination.tx}:${destination.ty}`;
    while (key) {
      const [tx, ty] = key.split(':').map(Number);
      route.unshift({ tx: tx!, ty: ty! });
      key = parent.get(key) ?? null;
    }
    if (route.length && route[0]!.tx === start.tx && route[0]!.ty === start.ty) route.shift();
    this.removeMeetingMember(office, recipientParticipationId);
    recipient.inputIntent = { dx: 0, dy: 0, expiresAt: 0 };
    recipient.meetingRoute = route;
    recipient.meetingInvitationId = invitationId;
    invite.status = 'arriving';
    office.meetingNotices.push(...office.proximity.reconcile(this.proximityCandidates(office)));
    invite.deadlineMonotonic = performance.now() + 120_000;
    this.queueMeetingInvitationNotice(office, invitationId, 'arriving', recipient.socketId);
    this.queueMeetingInvitationNotice(office, invitationId, 'arriving', sender.socketId);
    return { status: 'arriving' as const, senderSocketId: sender.socketId, zoneId: zone.zoneId };
  }

  cancelMeetingInvitation(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    invitationId: string,
  ) {
    const office = this.offices.get(officeId);
    const sender = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!sender || sender.userId !== userId || sender.socketId !== socketId)
      return 'unauthorized' as const;
    const invite = office.meetingInvitations.get(invitationId);
    if (
      !invite ||
      invite.senderParticipationId !== participationId ||
      !['pending', 'arriving'].includes(invite.status)
    )
      return 'conflict' as const;
    invite.status = 'cancelled';
    const recipient = office.participants.get(invite.recipientParticipationId);
    if (recipient?.meetingInvitationId === invitationId) {
      delete recipient.meetingInvitationId;
      delete recipient.meetingRoute;
    }
    return {
      status: 'cancelled' as const,
      recipientSocketId: recipient?.socketId ?? null,
      zoneId: invite.zoneId,
    };
  }

  setAvailability(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    availability: WorldSnapshot['participants'][number]['availability'],
  ): { roomId: string; delta: WorldDelta } | 'stale_epoch' | 'unauthorized' | null {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    if (participant.publicState.availability === availability) return null;
    participant.publicState.availability = availability;
    this.reconcileMeetingState(office, performance.now());
    return this.change(office, [participant.publicState]);
  }

  setProximityOptIn(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    enabled: boolean,
    now = performance.now(),
  ): PrivateConversationNotice[] | 'stale_epoch' | 'unauthorized' {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    // Legacy clients may still send this command. Proximity membership is presence-driven;
    // accepting it is deliberately not a way to pause or grant media participation.
    void enabled;
    return office.proximity.setOptIn(
      participationId,
      enabled,
      this.proximityCandidates(office),
      now,
    );
  }

  leaveProximityConversation(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    conversationVersion: number,
  ):
    | { notices: PrivateConversationNotice[] }
    | { error: 'stale_version' }
    | 'stale_epoch'
    | 'stale_version'
    | 'unauthorized' {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    const meeting = [...office.meetingGroups.entries()].find(
      ([, group]) => group.conversationId === conversationId,
    );
    if (meeting) {
      const [, group] = meeting;
      if (group.automatic) return 'unauthorized';
      if (
        group.version !== conversationVersion ||
        !group.members.some((member) => member.participationId === participationId)
      )
        return { error: 'stale_version' as const };
      const zone = office.map.geometry.zones.find(
        (item) => item.zoneId === group.zoneId && item.kind === 'meeting',
      );
      if (zone && this.isInMeetingZone(office, zone.zoneId, participant)) {
        const suppressed =
          office.suppressedMeetingAdmissions.get(group.zoneId) ?? new Set<string>();
        suppressed.add(participationId);
        office.suppressedMeetingAdmissions.set(group.zoneId, suppressed);
      }
      this.removeMeetingMember(office, participationId);
      this.reconcileMeetingState(office, performance.now());
      return { notices: [] };
    }
    const result = office.proximity.leave(participationId, conversationId, conversationVersion);
    return 'error' in result ? result.error : result;
  }

  reconcileProximity(officeId: string): PrivateConversationNotice[] {
    const office = this.offices.get(officeId);
    if (!office) return [];
    this.reconcileMeetingState(office, performance.now());
    const meetingNotices = office.meetingNotices.splice(0);
    return [...meetingNotices, ...office.proximity.reconcile(this.proximityCandidates(office))];
  }

  startMeetingScreenShare(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    conversationVersion: number,
    shareId: string,
    nowMonotonic = performance.now(),
    startedAt = Date.now(),
  ): 'stale_epoch' | 'unauthorized' | 'stale_version' | 'conflict' | 'media_unavailable' | null {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    const participant = office.participants.get(participationId);
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    this.reconcileMeetingState(office, nowMonotonic);
    const group = [...office.meetingGroups.values()].find(
      (candidate) => candidate.conversationId === conversationId,
    );
    if (!group?.members.some((member) => member.participationId === participationId))
      return 'unauthorized';
    if (!this.screenSharingEnabled) return 'media_unavailable';
    if (group.presentation) {
      if (
        group.presentation.shareId !== shareId ||
        group.presentation.presenterParticipationId !== participationId
      )
        return 'conflict';
      this.queueMeetingScreenShareNotice(office, group);
      return null;
    }
    if (group.version !== conversationVersion) return 'stale_version';
    this.pruneMeetingScreenShareIds(group, nowMonotonic);
    if (group.usedShareIds.has(shareId)) return 'conflict';
    group.usedShareIds.set(shareId, {
      presenterParticipationId: participationId,
      usedAt: nowMonotonic,
    });
    group.presentation = {
      shareId,
      presenterParticipationId: participationId,
      status: 'starting',
      startedAt,
      deadlineMonotonic: nowMonotonic + OFFICE_LIMITS.meetingScreenShareStartTimeoutMs,
      firstFrameParticipationIds: new Set(),
    };
    group.presentationVersion += 1;
    this.queueMeetingScreenShareNotice(office, group);
    return null;
  }

  confirmMeetingScreenShare(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    shareId: string,
    nowMonotonic = performance.now(),
  ): 'stale_epoch' | 'unauthorized' | 'conflict' | 'media_unavailable' | null {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    const participant = office.participants.get(participationId);
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    this.reconcileMeetingState(office, nowMonotonic);
    const group = [...office.meetingGroups.values()].find(
      (candidate) => candidate.conversationId === conversationId,
    );
    if (!group?.members.some((member) => member.participationId === participationId))
      return 'unauthorized';
    if (!this.screenSharingEnabled) return 'media_unavailable';
    const presentation = group.presentation;
    if (
      !presentation ||
      presentation.shareId !== shareId ||
      presentation.presenterParticipationId !== participationId
    )
      return 'conflict';
    if (presentation.status === 'live') {
      group.presentation = {
        ...presentation,
        deadlineMonotonic: nowMonotonic + OFFICE_LIMITS.meetingScreenShareLeaseMs,
      };
      return null;
    }
    group.presentation = {
      ...presentation,
      status: 'live',
      deadlineMonotonic: nowMonotonic + OFFICE_LIMITS.meetingScreenShareLeaseMs,
    };
    group.presentationVersion += 1;
    this.queueMeetingScreenShareNotice(office, group);
    return null;
  }

  stopMeetingScreenShare(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    shareId: string,
    nowMonotonic = performance.now(),
  ): 'stale_epoch' | 'unauthorized' | 'conflict' | null {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    const participant = office.participants.get(participationId);
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    this.reconcileMeetingState(office, nowMonotonic);
    const group = [...office.meetingGroups.values()].find(
      (candidate) => candidate.conversationId === conversationId,
    );
    if (!group?.members.some((member) => member.participationId === participationId))
      return 'unauthorized';
    const presentation = group.presentation;
    if (!presentation) {
      if (group.usedShareIds.get(shareId)?.presenterParticipationId !== participationId)
        return 'conflict';
      this.queueMeetingScreenShareNotice(office, group);
      return null;
    }
    if (
      presentation.shareId !== shareId ||
      presentation.presenterParticipationId !== participationId
    )
      return 'conflict';
    this.clearMeetingScreenShare(office, group);
    return null;
  }

  drainMeetingScreenShareNotices() {
    return [...this.offices.values()].flatMap((office) =>
      office.meetingScreenShareNotices.splice(0),
    );
  }

  meetingScreenShareState(officeId: string, participationId: string) {
    const office = this.offices.get(officeId);
    if (!office) return [];
    this.reconcileMeetingState(office, performance.now());
    return [...office.meetingGroups.values()].flatMap((group) =>
      group.members.some((member) => member.participationId === participationId)
        ? [
            this.meetingScreenShareNotice(office, group, [
              group.members.find((member) => member.participationId === participationId)!.socketId,
            ]),
          ]
        : [],
    );
  }

  startProximityScreenShare(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    conversationVersion: number,
    shareId: string,
  ) {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized' as const;
    if (!this.screenSharingEnabled) return 'media_unavailable' as const;
    return office.proximity.startScreenShare(
      participationId,
      conversationId,
      conversationVersion,
      shareId,
      this.screenSharingEnabled,
    );
  }

  confirmProximityScreenShare(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    shareId: string,
  ) {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized' as const;
    if (!this.screenSharingEnabled) return 'media_unavailable' as const;
    return office.proximity.confirmScreenShare(participationId, conversationId, shareId);
  }

  stopProximityScreenShare(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    shareId: string,
  ) {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized' as const;
    return office.proximity.stopScreenShare(participationId, conversationId, shareId);
  }

  recordProximityScreenShareFirstFrame(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    shareId: string,
  ) {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    return Boolean(
      office &&
      office.workspaceId === workspaceId &&
      office.officeEpoch === officeEpoch &&
      participant &&
      participant.userId === userId &&
      participant.socketId === socketId &&
      office.proximity.recordScreenShareFirstFrame(participationId, conversationId, shareId),
    );
  }

  drainProximityScreenShareNotices() {
    return [...this.offices.values()].flatMap((office) =>
      office.proximity.drainScreenShareNotices(),
    );
  }

  startVideoCall(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    callId: string,
    targetParticipationId: string,
  ) {
    const office = this.offices.get(officeId);
    const caller = office?.participants.get(participationId);
    const target = office?.participants.get(targetParticipationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    if (!caller || caller.userId !== userId || caller.socketId !== socketId || !target)
      return 'unauthorized' as const;
    const existing = office.videoCalls.get(callId);
    if (
      existing &&
      existing.state === 'ringing' &&
      existing.callerParticipationId === participationId &&
      existing.targetParticipationId === targetParticipationId
    )
      return null;
    if (existing || participationId === targetParticipationId) return 'conflict' as const;
    if (
      caller.publicState.availability !== 'available' ||
      target.publicState.availability !== 'available' ||
      this.isMeetingMember(office, participationId) ||
      this.isMeetingMember(office, targetParticipationId) ||
      this.hasLiveVideoCall(office, participationId) ||
      this.hasLiveVideoCall(office, targetParticipationId)
    )
      return 'conflict' as const;

    const call: VideoCallState = {
      callId,
      callerParticipationId: participationId,
      targetParticipationId,
      callerDisplayName: caller.publicState.displayName,
      targetDisplayName: target.publicState.displayName,
      state: 'ringing',
      updateVersion: 1,
      conversationVersion: 0,
      deadlineMonotonic: performance.now() + OFFICE_LIMITS.meetingInvitationLifetimeMs,
      mediaReady: false,
      members: [],
      pendingMemberIds: new Set(),
    };
    office.videoCalls.set(callId, call);
    this.queueVideoCallNotice(office, call, 'ringing');
    office.meetingNotices.push(...office.proximity.reconcile(this.proximityCandidates(office)));
    return null;
  }

  respondVideoCall(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    callId: string,
    decision: 'accept' | 'decline',
  ) {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    const participant = office.participants.get(participationId);
    const call = office.videoCalls.get(callId);
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized' as const;
    if (!call || call.targetParticipationId !== participationId) return 'unauthorized' as const;
    if (call.state === 'active' && decision === 'accept') return null;
    if (call.state !== 'ringing') return 'conflict' as const;
    if (call.deadlineMonotonic <= performance.now()) {
      this.finishVideoCall(office, call, 'expired');
      return 'conflict' as const;
    }
    if (decision === 'decline') {
      this.finishVideoCall(office, call, 'declined');
      office.meetingNotices.push(...office.proximity.reconcile(this.proximityCandidates(office)));
      return null;
    }
    const caller = office.participants.get(call.callerParticipationId);
    if (!caller || participant.publicState.availability !== 'available') {
      this.finishVideoCall(office, call, 'ended');
      return 'conflict' as const;
    }
    if (
      this.isMeetingMember(office, call.callerParticipationId) ||
      this.isMeetingMember(office, participationId)
    )
      return 'conflict' as const;

    call.state = 'active';
    call.updateVersion += 1;
    call.deadlineMonotonic = Number.POSITIVE_INFINITY;
    call.generation = randomUUID();
    call.conversationVersion = 1;
    call.mediaReady = false;
    call.members = [
      {
        participationId: call.callerParticipationId,
        socketId: caller.socketId,
        displayName: call.callerDisplayName,
        mediaVersion: this.nextMediaAuthorizationVersion(),
      },
      {
        participationId: call.targetParticipationId,
        socketId: participant.socketId,
        displayName: call.targetDisplayName,
        mediaVersion: this.nextMediaAuthorizationVersion(),
      },
    ].sort((left, right) => left.participationId.localeCompare(right.participationId));
    call.pendingMemberIds = new Set(call.members.map(({ participationId: id }) => id));
    this.queueVideoCallNotice(office, call, 'accepted');
    office.meetingNotices.push(this.videoCallConversationNotice(office, call, 'joining'));
    office.meetingNotices.push(...office.proximity.reconcile(this.proximityCandidates(office)));
    return null;
  }

  endVideoCall(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    callId: string,
  ) {
    const office = this.offices.get(officeId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch' as const;
    const participant = office.participants.get(participationId);
    const call = office.videoCalls.get(callId);
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized' as const;
    if (
      !call ||
      ![call.callerParticipationId, call.targetParticipationId].includes(participationId)
    )
      return 'unauthorized' as const;
    if (call.state === 'ended' || call.state === 'declined' || call.state === 'expired')
      return null;
    this.finishVideoCall(office, call, 'ended');
    office.meetingNotices.push(...office.proximity.reconcile(this.proximityCandidates(office)));
    return null;
  }

  drainVideoCallNotices() {
    return [...this.offices.values()].flatMap((office) => office.videoCallNotices.splice(0));
  }

  activeMeetingScreenShare(room: string) {
    for (const office of this.offices.values()) {
      const group = [...office.meetingGroups.values()].find(
        (candidate) => candidate.generation === room,
      );
      if (group?.presentation)
        return {
          room: group.generation,
          conversationId: group.conversationId,
          shareId: group.presentation.shareId,
          presenterParticipationId: group.presentation.presenterParticipationId,
          status: group.presentation.status,
          startedAt: group.presentation.startedAt,
          ...(group.presentation.livekitParticipantSid
            ? { livekitParticipantSid: group.presentation.livekitParticipantSid }
            : {}),
        } as const;
    }
    return null;
  }

  activeMeetingScreenShareForPresenter(participationId: string) {
    for (const office of this.offices.values()) {
      for (const group of office.meetingGroups.values()) {
        if (group.presentation?.presenterParticipationId === participationId)
          return {
            room: group.generation,
            conversationId: group.conversationId,
            shareId: group.presentation.shareId,
          } as const;
      }
    }
    return null;
  }

  meetingScreenShareMetricCounts() {
    let active = 0;
    let starting = 0;
    for (const office of this.offices.values())
      for (const group of office.meetingGroups.values()) {
        if (group.presentation?.status === 'live') active += 1;
        else if (group.presentation?.status === 'starting') starting += 1;
      }
    return { active, starting };
  }

  recordMeetingScreenShareFirstFrame(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    conversationId: string,
    shareId: string,
  ) {
    const office = this.offices.get(officeId);
    if (
      !this.screenSharingEnabled ||
      !office ||
      office.workspaceId !== workspaceId ||
      office.officeEpoch !== officeEpoch
    )
      return false;
    const participant = office.participants.get(participationId);
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return false;
    const group = [...office.meetingGroups.values()].find(
      (candidate) => candidate.conversationId === conversationId,
    );
    const presentation = group?.presentation;
    if (
      !group?.members.some((member) => member.participationId === participationId) ||
      !presentation ||
      presentation.status !== 'live' ||
      presentation.shareId !== shareId ||
      presentation.presenterParticipationId === participationId
    )
      return false;
    if (presentation.firstFrameParticipationIds.has(participationId)) return false;
    presentation.firstFrameParticipationIds.add(participationId);
    return true;
  }

  observeMeetingScreenSharePublication(
    room: string,
    presenterParticipationId: string,
    shareId: string,
    livekitParticipantSid: string,
  ) {
    for (const office of this.offices.values()) {
      const group = [...office.meetingGroups.values()].find(
        (candidate) => candidate.generation === room,
      );
      if (
        !group?.presentation ||
        group.presentation.presenterParticipationId !== presenterParticipationId ||
        group.presentation.shareId !== shareId
      )
        continue;
      group.presentation = { ...group.presentation, livekitParticipantSid };
      return true;
    }
    return false;
  }

  clearMeetingScreenShareFromMediaObservation(
    room: string,
    presenterParticipationId: string,
    shareId: string,
  ) {
    for (const office of this.offices.values()) {
      const group = [...office.meetingGroups.values()].find(
        (candidate) => candidate.generation === room,
      );
      if (
        !group?.presentation ||
        group.presentation.presenterParticipationId !== presenterParticipationId ||
        group.presentation.shareId !== shareId
      )
        continue;
      this.clearMeetingScreenShare(office, group);
      return true;
    }
    return false;
  }

  conversationAreas(officeId: string) {
    return this.offices.get(officeId)?.proximity.currentAreas() ?? null;
  }

  proximityMediaPermits(): MediaPolicyPermit[] {
    const permits = [...this.offices.values()].flatMap((office) => {
      this.reconcileMediaAccess(office);
      return [
        ...office.proximity.mediaPermits(),
        ...[...office.meetingGroups.values()].flatMap((group) =>
          group.members.map((member) => ({
            generation: group.generation,
            identity: member.participationId,
            room: group.generation,
            roomLifecycle: 'stable' as const,
            version: member.mediaVersion,
            sources:
              this.screenSharingEnabled &&
              group.presentation?.presenterParticipationId === member.participationId
                ? (['microphone', 'camera', 'screen_share'] as const)
                : (['microphone', 'camera'] as const),
          })),
        ),
        ...[...office.videoCalls.values()].flatMap((call) =>
          call.state === 'active' && call.generation
            ? call.members.map((member) => ({
                generation: call.generation!,
                identity: member.participationId,
                room: call.generation!,
                roomLifecycle: 'stable' as const,
                version: member.mediaVersion,
                sources: ['microphone', 'camera'] as const,
              }))
            : [],
        ),
      ];
    });
    return permits.map((permit) => ({
      generation: permit.generation,
      identity: permit.identity,
      room: permit.room,
      ...(permit.roomLifecycle ? { roomLifecycle: permit.roomLifecycle } : {}),
      version: permit.version,
      sources: [...permit.sources],
    }));
  }

  meetingZones(officeId: string) {
    const office = this.offices.get(officeId);
    if (!office) return null;
    return meetingZonesSchema.parse({
      workspaceId: office.workspaceId,
      officeId: office.officeId,
      officeEpoch: office.officeEpoch,
      mapVersion: office.mapVersion,
      zones: meetingRoomsFor(office.map).map(({ zone, entrances }) => {
        const occupancy = [...office.participants.entries()]
          .filter(([, participant]) => this.isInMeetingZone(office, zone.zoneId, participant))
          .map(([id]) => id)
          .sort();
        const group = office.meetingGroups.get(zone.zoneId);
        return {
          zoneId: zone.zoneId,
          label: zone.label,
          bounds: zone.bounds,
          tileSize: office.map.geometry.tileSize,
          capacity: OFFICE_LIMITS.maxMeetingParticipants,
          accessPolicy: 'presence-based' as const,
          occupancy,
          admittedMembers: (group?.members ?? [])
            .map(({ participationId }) => participationId)
            .sort(),
          meeting: group
            ? {
                conversationId: group.conversationId,
                version: group.version,
                state: group.active ? ('active' as const) : ('joining' as const),
                hostParticipationId: group.hostParticipationId,
                hostActive: group.active && !group.pendingMemberIds.has(group.hostParticipationId),
                locked: group.locked,
                lockVersion: group.lockVersion,
              }
            : null,
          entrances: entrances.map((entrance) => ({
            ...entrance,
            state: occupancy.length > 0 ? ('occupied' as const) : ('open' as const),
          })),
        };
      }),
    });
  }

  conversationMediaPermits() {
    return this.proximityMediaPermits();
  }

  conversationMediaParticipation(
    participationId: string,
    conversationId: string,
    conversationVersion: number,
  ) {
    for (const office of this.offices.values()) {
      this.reconcileMediaAccess(office);
      const participant = office.participants.get(participationId);
      const conversation = office.proximity.mediaConversation(
        participationId,
        conversationId,
        conversationVersion,
      );
      const meeting = [...office.meetingGroups.values()].find(
        (group) =>
          group.conversationId === conversationId &&
          group.version === conversationVersion &&
          group.active &&
          group.members.some((member) => member.participationId === participationId),
      );
      const meetingMember = meeting?.members.find(
        (member) => member.participationId === participationId,
      );
      const videoCall = [...office.videoCalls.values()].find(
        (call) =>
          call.state === 'active' &&
          call.mediaReady &&
          call.callId === conversationId &&
          call.conversationVersion === conversationVersion &&
          call.members.some((member) => member.participationId === participationId),
      );
      const videoCallMember = videoCall?.members.find(
        (member) => member.participationId === participationId,
      );
      if (!participant || (!conversation && !meetingMember && !videoCallMember)) continue;
      return {
        participationId,
        userId: participant.userId,
        sessionId: participant.sessionId,
        membershipGrantId: participant.membershipGrantId,
        displayName: participant.publicState.displayName,
        workspaceId: office.workspaceId,
        officeId: office.officeId,
        officeEpoch: office.officeEpoch,
        mapVersion: office.mapVersion,
        conversationId:
          conversation?.conversationId ?? meeting?.conversationId ?? videoCall!.callId,
        conversationVersion:
          conversation?.conversationVersion ?? meeting?.version ?? videoCall!.conversationVersion,
        generation: conversation?.generation ?? meeting?.generation ?? videoCall!.generation!,
        room: conversation?.room ?? meeting?.generation ?? videoCall!.generation!,
        mediaVersion: meetingMember?.mediaVersion ?? videoCallMember?.mediaVersion ?? 1,
      };
    }
    return null;
  }

  private reconcileMediaAccess(office: OfficeRuntime) {
    this.reconcileMeetingState(office, performance.now());
    office.meetingNotices.push(...office.proximity.reconcile(this.proximityCandidates(office)));
  }

  activateProximityGeneration(
    generation: string,
    installedIdentities?: ReadonlySet<string>,
  ): PrivateConversationNotice[] {
    for (const office of this.offices.values()) {
      const notices = office.proximity.activateGeneration(generation);
      if (notices.length > 0) return notices;
      const group = [...office.meetingGroups.values()].find(
        (candidate) => candidate.generation === generation,
      );
      if (
        group &&
        (installedIdentities === undefined ||
          group.members.every((member) => installedIdentities.has(member.participationId))) &&
        (!group.active || group.pendingMemberIds.size > 0)
      ) {
        group.active = true;
        group.pendingMemberIds.clear();
        group.version += 1;
        const notice = this.meetingNotice(office, group, 'active');
        return [{ socketIds: notice.socketIds, update: notice.update }];
      }
      const videoCall = [...office.videoCalls.values()].find(
        (candidate) => candidate.generation === generation && candidate.state === 'active',
      );
      if (
        videoCall &&
        (installedIdentities === undefined ||
          videoCall.members.every((member) => installedIdentities.has(member.participationId))) &&
        (!videoCall.mediaReady || videoCall.pendingMemberIds.size > 0)
      ) {
        videoCall.mediaReady = true;
        videoCall.pendingMemberIds.clear();
        videoCall.conversationVersion += 1;
        return [this.videoCallConversationNotice(office, videoCall, 'active')];
      }
    }
    return [];
  }

  drainMeetingNotices() {
    const notices = [...this.offices.values()].flatMap((office) => office.meetingNotices.splice(0));
    return notices;
  }

  drainMeetingInvitationNotices() {
    return [...this.offices.values()].flatMap((office) =>
      office.meetingInvitationNotices.splice(0),
    );
  }

  meetingInvitationProjection(
    officeId: string,
    invitationId: string,
    status: 'pending' | 'accepted' | 'declined' | 'expired' | 'cancelled' | 'arriving' | 'joined',
    reason?: MeetingInvitation['reason'],
  ) {
    const office = this.offices.get(officeId);
    const invite = office?.meetingInvitations.get(invitationId);
    if (!office || !invite) return null;
    const sender = office.participants.get(invite.senderParticipationId);
    const recipient = office.participants.get(invite.recipientParticipationId);
    const zone = office.map.geometry.zones.find((item) => item.zoneId === invite.zoneId);
    return meetingInvitationSchema.parse({
      invitationId,
      officeEpoch: office.officeEpoch,
      senderParticipationId: invite.senderParticipationId,
      senderDisplayName: sender?.publicState.displayName ?? 'Former member',
      recipientParticipationId: invite.recipientParticipationId,
      recipientDisplayName: recipient?.publicState.displayName ?? 'Former member',
      zoneId: invite.zoneId,
      zoneLabel: zone?.label ?? invite.zoneId,
      status,
      expiresAt: invite.expiresAt,
      ...(reason ? { reason } : {}),
    });
  }

  private queueMeetingInvitationNotice(
    office: OfficeRuntime,
    invitationId: string,
    status: 'pending' | 'accepted' | 'declined' | 'expired' | 'cancelled' | 'arriving' | 'joined',
    socketId: string,
    reason?: MeetingInvitation['reason'],
  ) {
    const invitation = this.meetingInvitationProjection(
      office.officeId,
      invitationId,
      status,
      reason,
    );
    if (invitation) office.meetingInvitationNotices.push({ socketId, invitation });
  }

  private meetingNotice(
    office: OfficeRuntime,
    group: MeetingGroupState,
    state: 'joining' | 'active' | 'retiring' | 'ended',
    generation = group.generation,
    version = group.version,
    members = group.members,
    recipients = members.map((member) => member.socketId),
  ): PrivateConversationNotice {
    return {
      socketIds: recipients,
      update: conversationUpdateSchema.parse({
        officeEpoch: office.officeEpoch,
        conversationId: group.conversationId,
        kind: 'meeting',
        zoneId: group.zoneId,
        state,
        version,
        generation,
        mediaReady: state === 'active',
        participants:
          state === 'ended'
            ? []
            : members.map(({ participationId, displayName }) => ({ participationId, displayName })),
      }),
    };
  }

  resync(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    knownStateVersion: number,
  ):
    { roomId: string; snapshot: WorldSnapshot } | 'stale_epoch' | 'stale_version' | 'unauthorized' {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    if (knownStateVersion > office.stateVersion) return 'stale_version';
    return {
      roomId: this.roomId(workspaceId, officeId),
      snapshot: this.currentSnapshot(office),
    };
  }

  sit(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
    seatId: string,
    now = performance.now(),
  ):
    | { roomId: string; delta: WorldDelta }
    | 'stale_epoch'
    | 'unauthorized'
    | 'seat_unavailable'
    | 'meeting_locked'
    | 'conflict' {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    if (participant.meetingInvitationId) return 'conflict';
    const seat = office.map.seats.find((row) => row.seatId === seatId);
    if (!seat || office.seats.get(seatId) !== null || participant.publicState.seatId !== null)
      return 'seat_unavailable';
    if (
      participant.inputIntent.expiresAt > now &&
      (participant.inputIntent.dx !== 0 || participant.inputIntent.dy !== 0)
    )
      return 'conflict';
    const positionTile = pixelToTile(participant.publicState.position);
    const blockedRoom = office.roomAccess.blockedRoom(
      participant.publicState.position,
      this.tileCenter(office, seat.tile),
      participationId,
      now,
    );
    if (blockedRoom)
      return this.lockedMeetingEntry(office, seat.tile, positionTile)
        ? 'meeting_locked'
        : 'seat_unavailable';
    const onSeatTile = positionTile.tx === seat.tile.tx && positionTile.ty === seat.tile.ty;
    if (
      !onSeatTile &&
      !canStep(positionTile, seat.tile, office.map.validated.bounds, office.map.validated.collision)
    )
      return 'seat_unavailable';
    if (
      [...office.participants.entries()].some(([otherId, other]) => {
        if (otherId === participationId) return false;
        const occupied = pixelToTile(other.publicState.position);
        return occupied.tx === seat.tile.tx && occupied.ty === seat.tile.ty;
      })
    )
      return 'seat_unavailable';

    participant.inputIntent = { dx: 0, dy: 0, expiresAt: 0 };
    participant.publicState.seatId = seatId;
    participant.publicState.position = {
      x: seat.tile.tx * office.map.geometry.tileSize + office.map.geometry.tileSize / 2,
      y: seat.tile.ty * office.map.geometry.tileSize + office.map.geometry.tileSize / 2,
    };
    office.roomAccess.track(participant.publicState, participant.userId);
    office.seats.set(seatId, participationId);
    return this.change(
      office,
      [participant.publicState],
      [{ seatId, occupantParticipationId: participationId }],
    );
  }

  stand(
    officeId: string,
    workspaceId: string,
    userId: string,
    socketId: string,
    participationId: string,
    officeEpoch: string,
  ):
    | { roomId: string; delta: WorldDelta }
    | 'stale_epoch'
    | 'unauthorized'
    | 'seat_unavailable'
    | 'seat_exit_blocked' {
    const office = this.offices.get(officeId);
    const participant = office?.participants.get(participationId);
    if (!office || office.workspaceId !== workspaceId || office.officeEpoch !== officeEpoch)
      return 'stale_epoch';
    if (!participant || participant.userId !== userId || participant.socketId !== socketId)
      return 'unauthorized';
    const seatId = participant.publicState.seatId;
    if (!seatId) return 'seat_unavailable';
    const seat = office.map.seats.find((row) => row.seatId === seatId);
    if (!seat) return 'seat_unavailable';
    const exit = seat.exits.find((candidate) => {
      if (
        office.roomAccess.blockedRoom(
          participant.publicState.position,
          this.tileCenter(office, candidate),
          participationId,
          performance.now(),
        ) ||
        !canStep(seat.tile, candidate, office.map.validated.bounds, office.map.validated.collision)
      )
        return false;
      return ![...office.participants.entries()].some(([otherId, other]) => {
        if (otherId === participationId) return false;
        const occupied = pixelToTile(other.publicState.position);
        return occupied.tx === candidate.tx && occupied.ty === candidate.ty;
      });
    });
    if (!exit) return 'seat_exit_blocked';

    participant.publicState.position = {
      x: exit.tx * office.map.geometry.tileSize + office.map.geometry.tileSize / 2,
      y: exit.ty * office.map.geometry.tileSize + office.map.geometry.tileSize / 2,
    };
    participant.publicState.seatId = null;
    office.roomAccess.track(participant.publicState, participant.userId);
    participant.inputIntent = { dx: 0, dy: 0, expiresAt: 0 };
    office.seats.set(seatId, null);
    return this.change(
      office,
      [participant.publicState],
      [{ seatId, occupantParticipationId: null }],
    );
  }

  hasOffice(officeId: string) {
    return this.offices.has(officeId);
  }

  tick(
    officeId: string,
    now = performance.now(),
    serverTime = Date.now(),
  ): { roomId: string; delta: WorldDelta } | null {
    const office = this.offices.get(officeId);
    if (!office) return null;
    const elapsedMs = Math.max(
      0,
      Math.min(1000 / OFFICE_LIMITS.simulationHz, now - office.lastSimulationAt),
    );
    office.lastSimulationAt = now;
    office.roomAccess.expire(now);
    const seconds = elapsedMs / 1000;
    const pixels = OFFICE_LIMITS.movementSpeedPixelsPerSecond * seconds;
    const fastRoute = office.map.layoutPreset === 'gather-hello-world';
    let waypointReached = false;
    this.reconcileMeetingState(office, now);
    for (const [participationId, participant] of office.participants) {
      office.roomAccess.track(participant.publicState, participant.userId);
      const previous = participant.publicState.position;
      const nextSequence = Math.max(
        participant.publicState.lastProcessedInputSequence,
        participant.lastAcceptedInputSequence,
      );
      let nextPosition = previous;
      let dx = participant.inputIntent.dx;
      let dy = participant.inputIntent.dy;
      let routeArrived =
        participant.meetingRoute?.length === 0 && Boolean(participant.meetingInvitationId);
      if (participant.meetingRoute?.length) {
        const nextTile = participant.meetingRoute[0]!;
        const target = {
          x: nextTile.tx * office.map.geometry.tileSize + office.map.geometry.tileSize / 2,
          y: nextTile.ty * office.map.geometry.tileSize + office.map.geometry.tileSize / 2,
        };
        const distance = Math.hypot(target.x - previous.x, target.y - previous.y);
        const travel = Math.min(pixels, distance);
        const nextPosition =
          distance === 0
            ? target
            : {
                x: previous.x + ((target.x - previous.x) / distance) * travel,
                y: previous.y + ((target.y - previous.y) / distance) * travel,
              };
        const occupied = [...office.participants.entries()].some(
          ([id, person]) =>
            id !== participationId &&
            pixelToTile(person.publicState.position).tx === nextTile.tx &&
            pixelToTile(person.publicState.position).ty === nextTile.ty,
        );
        if (!occupied && this.canMoveBetween(office, participationId, previous, nextPosition)) {
          participant.publicState.position = nextPosition;
          office.roomAccess.track(participant.publicState, participant.userId);
          participant.publicState.facing = this.facingFor(
            target.x - previous.x,
            target.y - previous.y,
            participant.publicState.facing,
          );
          office.dirtyParticipants.add(participationId);
          if (travel >= distance) {
            participant.meetingRoute.shift();
            routeArrived = participant.meetingRoute.length === 0;
          }
        } else {
          const invite = participant.meetingInvitationId
            ? office.meetingInvitations.get(participant.meetingInvitationId)
            : undefined;
          if (invite) invite.status = 'cancelled';
          if (invite) {
            this.queueMeetingInvitationNotice(
              office,
              invite.invitationId,
              'cancelled',
              participant.socketId,
              'obstructed',
            );
            const sender = office.participants.get(invite.senderParticipationId);
            if (sender)
              this.queueMeetingInvitationNotice(
                office,
                invite.invitationId,
                'cancelled',
                sender.socketId,
                'obstructed',
              );
          }
          delete participant.meetingRoute;
          delete participant.meetingInvitationId;
        }
      }
      if (routeArrived) {
        const invitationId = participant.meetingInvitationId;
        const invite = invitationId ? office.meetingInvitations.get(invitationId) : undefined;
        const group = invite ? office.meetingGroups.get(invite.zoneId) : undefined;
        const sender = invite ? office.participants.get(invite.senderParticipationId) : undefined;
        const zone = invite
          ? office.map.geometry.zones.find((item) => item.zoneId === invite.zoneId)
          : undefined;
        const tile = pixelToTile(participant.publicState.position);
        const inZone = Boolean(
          zone &&
          tile.tx >= zone.bounds.tx &&
          tile.tx < zone.bounds.tx + zone.bounds.width &&
          tile.ty >= zone.bounds.ty &&
          tile.ty < zone.bounds.ty + zone.bounds.height,
        );
        if (
          invite &&
          invite.status === 'arriving' &&
          group &&
          !group.locked &&
          group.members.length < OFFICE_LIMITS.maxMeetingParticipants &&
          sender &&
          this.isInMeetingZone(office, invite.zoneId, sender) &&
          inZone &&
          group.conversationId === invite.conversationId &&
          group.members.some((member) => member.participationId === invite.senderParticipationId)
        ) {
          this.addMeetingMember(office, group, {
            participationId,
            socketId: participant.socketId,
            displayName: participant.publicState.displayName,
          });
          invite.status = 'joined';
          this.queueMeetingInvitationNotice(
            office,
            invite.invitationId,
            'joined',
            participant.socketId,
          );
          this.queueMeetingInvitationNotice(office, invite.invitationId, 'joined', sender.socketId);
        } else if (invite)
          this.finishMeetingInvitation(
            office,
            invite,
            'cancelled',
            group?.locked
              ? 'meeting_locked'
              : group && group.members.length >= OFFICE_LIMITS.maxMeetingParticipants
                ? 'destination_full'
                : 'destination_unavailable',
          );
        delete participant.meetingRoute;
        delete participant.meetingInvitationId;
      }
      if (participant.meetingRoute) {
        participant.publicState.lastProcessedInputSequence = nextSequence;
        continue;
      }
      if (
        routeArrived ||
        (participant.meetingInvitationId === undefined &&
          nextSequence !== participant.publicState.lastProcessedInputSequence)
      ) {
        // Route movement is already applied above; don't apply an unrelated input in the same tick.
        if (routeArrived) continue;
      }
      if (participant.inputIntent.expiresAt <= now) {
        dx = 0;
        dy = 0;
        participant.inputIntent = { dx: 0, dy: 0, expiresAt: 0 };
      }
      const waypoint = participant.inputIntent.waypoint;
      if (waypoint && pixels > 0) {
        const here = pixelToTile(previous);
        const x = (waypoint.tx + 0.5) * office.map.geometry.tileSize;
        const y = (waypoint.ty + 0.5) * office.map.geometry.tileSize;
        // Align with the corridor before crossing an edge, then stop at the server-owned center.
        const moveAlongX = here.tx === waypoint.tx ? previous.x !== x : previous.y === y;
        const offset = moveAlongX ? x - previous.x : y - previous.y;
        // A waypoint was validated as adjacent. Never cross its center or skip the room check.
        const routePixels = fastRoute ? pixels * 2 : pixels;
        const arrivesOnAxis = Math.abs(offset) <= routePixels;
        const step = arrivesOnAxis ? offset : Math.sign(offset) * routePixels;
        const candidate = moveAlongX
          ? { x: arrivesOnAxis ? x : previous.x + step, y: previous.y }
          : { x: previous.x, y: arrivesOnAxis ? y : previous.y + step };
        if (
          this.canMoveBetween(office, participationId, previous, candidate, { participant, now })
        ) {
          nextPosition = candidate;
          dx = moveAlongX ? step : 0;
          dy = moveAlongX ? 0 : step;
          if (candidate.x === x && candidate.y === y) {
            participant.inputIntent = { dx: 0, dy: 0, expiresAt: 0 };
            waypointReached = fastRoute;
          }
        }
      } else if (seconds > 0 && (dx !== 0 || dy !== 0)) {
        const magnitude = Math.hypot(dx, dy);
        const stepX = (dx / magnitude) * pixels;
        const stepY = (dy / magnitude) * pixels;
        let x = previous.x;
        let y = previous.y;
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(stepX), Math.abs(stepY)) / 8));
        for (let step = 0; step < steps; step += 1) {
          const candidateX = x + stepX / steps;
          if (
            this.canMoveBetween(
              office,
              participationId,
              { x, y },
              { x: candidateX, y },
              { participant, now },
            )
          )
            x = candidateX;
          const candidateY = y + stepY / steps;
          if (
            this.canMoveBetween(
              office,
              participationId,
              { x, y },
              { x, y: candidateY },
              { participant, now },
            )
          )
            y = candidateY;
        }
        nextPosition = { x, y };
      }

      const facing = this.facingFor(dx, dy, participant.publicState.facing);
      if (
        nextSequence !== participant.publicState.lastProcessedInputSequence ||
        nextPosition.x !== previous.x ||
        nextPosition.y !== previous.y ||
        facing !== participant.publicState.facing
      ) {
        participant.publicState.position = nextPosition;
        office.roomAccess.track(participant.publicState, participant.userId);
        participant.publicState.facing = facing;
        participant.publicState.lastProcessedInputSequence = nextSequence;
        office.dirtyParticipants.add(participationId);
      }
    }
    this.reconcileMeetingState(office, performance.now());
    if (
      office.dirtyParticipants.size === 0 ||
      // The client waits for the confirmed center before sending its next tile.
      (!waypointReached && now - office.lastBroadcastAt < 1000 / OFFICE_LIMITS.broadcastHz)
    )
      return null;

    const baseVersion = office.stateVersion;
    office.stateVersion += 1;
    office.lastBroadcastAt = now;
    const changed = [...office.dirtyParticipants]
      .map((id) => office.participants.get(id)?.publicState)
      .filter((participant): participant is WorldSnapshot['participants'][number] => !!participant);
    office.dirtyParticipants.clear();
    return {
      roomId: this.roomId(office.workspaceId, office.officeId),
      delta: worldDeltaSchema.parse({
        officeEpoch: office.officeEpoch,
        baseVersion,
        stateVersion: office.stateVersion,
        serverTime,
        participants: changed,
        removedParticipationIds: [],
        seats: [],
      }),
    };
  }

  private isInMeetingZone(office: OfficeRuntime, zoneId: string, participant: RuntimeParticipant) {
    const zone = office.map.geometry.zones.find(
      (item) => item.zoneId === zoneId && item.kind === 'meeting',
    );
    const tile = pixelToTile(participant.publicState.position);
    return Boolean(
      zone &&
      tile.tx >= zone.bounds.tx &&
      tile.tx < zone.bounds.tx + zone.bounds.width &&
      tile.ty >= zone.bounds.ty &&
      tile.ty < zone.bounds.ty + zone.bounds.height,
    );
  }

  private finishMeetingInvitation(
    office: OfficeRuntime,
    invite: MeetingInvitationState,
    status: 'cancelled' | 'expired' | 'declined' | 'joined',
    reason?: MeetingInvitation['reason'],
  ) {
    invite.status = status;
    invite.reason = reason;
    const recipient = office.participants.get(invite.recipientParticipationId);
    if (recipient?.meetingInvitationId === invite.invitationId) {
      delete recipient.meetingRoute;
      delete recipient.meetingInvitationId;
      recipient.inputIntent = { dx: 0, dy: 0, expiresAt: 0 };
    }
    for (const id of [invite.senderParticipationId, invite.recipientParticipationId]) {
      const participant = office.participants.get(id);
      if (participant)
        this.queueMeetingInvitationNotice(
          office,
          invite.invitationId,
          status,
          participant.socketId,
          reason,
        );
    }
  }

  private removeMeetingMember(office: OfficeRuntime, participationId: string) {
    for (const call of office.videoCalls.values()) {
      if (
        (call.state === 'ringing' || call.state === 'active') &&
        (call.callerParticipationId === participationId ||
          call.targetParticipationId === participationId)
      )
        this.finishVideoCall(office, call, 'ended');
    }
    for (const [zoneId, group] of office.meetingGroups) {
      if (!group.members.some((member) => member.participationId === participationId)) continue;
      const departing = group.members.filter(
        (member) => member.participationId === participationId,
      );
      const retained = group.members.filter((member) => member.participationId !== participationId);
      group.members = retained;
      group.pendingMemberIds.delete(participationId);
      if (group.hostParticipationId === participationId && retained.length) {
        const nextHost = retained.reduce((earliest, member) =>
          member.mediaVersion < earliest.mediaVersion ? member : earliest,
        );
        group.hostParticipationId = nextHost.participationId;
        group.locked = false;
        group.lockVersion += 1;
        office.roomAccess.setMeetingLock(zoneId, false, nextHost.participationId);
      }
      if (group.presentation?.presenterParticipationId === participationId)
        this.clearMeetingScreenShare(office, group);
      group.version += 1;
      office.meetingNotices.push(
        this.meetingNotice(
          office,
          group,
          'ended',
          group.generation,
          group.version,
          departing,
          departing.map((member) => member.socketId),
        ),
      );
      if (!group.members.length) {
        office.meetingGroups.delete(zoneId);
        office.roomAccess.setMeetingLock(zoneId, false, null);
      } else office.meetingNotices.push(...this.meetingRosterNotices(office, group));
    }
  }

  private createMeetingGroup(
    zoneId: string,
    hostParticipationId: string,
    automatic: boolean,
  ): MeetingGroupState {
    return {
      zoneId,
      automatic,
      conversationId: randomUUID(),
      generation: randomUUID(),
      version: 0,
      members: [],
      pendingMemberIds: new Set(),
      hostParticipationId,
      locked: false,
      lockVersion: 0,
      active: false,
      presentationVersion: 0,
      presentation: null,
      usedShareIds: new Map(),
    };
  }

  private addMeetingMember(
    office: OfficeRuntime,
    group: MeetingGroupState,
    member: Omit<MeetingGroupState['members'][number], 'mediaVersion'>,
  ) {
    invariant(Number.isSafeInteger(this.mediaAuthorizationVersion + 1), 503, 'media_unavailable');
    const authorizedMember = { ...member, mediaVersion: ++this.mediaAuthorizationVersion };
    group.members = [...group.members, authorizedMember].sort((left, right) =>
      left.participationId.localeCompare(right.participationId),
    );
    group.pendingMemberIds.add(authorizedMember.participationId);
    group.version += 1;
    const recipients = group.active
      ? [authorizedMember.socketId]
      : group.members.map((current) => current.socketId);
    office.meetingNotices.push(
      this.meetingNotice(
        office,
        group,
        'joining',
        group.generation,
        group.version,
        group.members,
        recipients,
      ),
    );
    this.queueMeetingScreenShareNotice(office, group, [authorizedMember.socketId]);
  }

  private queueMeetingScreenShareNotice(
    office: OfficeRuntime,
    group: MeetingGroupState,
    socketIds = group.members.map((member) => member.socketId),
  ) {
    if (!socketIds.length) return;
    office.meetingScreenShareNotices.push(this.meetingScreenShareNotice(office, group, socketIds));
  }

  private meetingScreenShareNotice(
    office: OfficeRuntime,
    group: MeetingGroupState,
    socketIds: string[],
  ): MeetingScreenShareNotice {
    const presentation = group.presentation
      ? meetingScreenSharePresentationSchema.parse({
          shareId: group.presentation.shareId,
          presenterParticipationId: group.presentation.presenterParticipationId,
          status: group.presentation.status,
          startedAt: group.presentation.startedAt,
        })
      : null;
    return {
      socketIds,
      update: meetingScreenShareUpdateSchema.parse({
        officeEpoch: office.officeEpoch,
        conversationId: group.conversationId,
        zoneId: group.zoneId,
        version: group.presentationVersion,
        presentation,
      }),
    };
  }

  private clearMeetingScreenShare(office: OfficeRuntime, group: MeetingGroupState) {
    if (!group.presentation) return;
    group.presentation = null;
    group.presentationVersion += 1;
    this.queueMeetingScreenShareNotice(office, group);
  }

  private pruneMeetingScreenShareIds(group: MeetingGroupState, now: number) {
    for (const [shareId, { usedAt }] of group.usedShareIds)
      if (now - usedAt > OFFICE_LIMITS.replayWindowMs) group.usedShareIds.delete(shareId);
    while (group.usedShareIds.size >= OFFICE_LIMITS.replayCacheEntries)
      group.usedShareIds.delete(group.usedShareIds.keys().next().value!);
  }

  private meetingRosterNotices(office: OfficeRuntime, group: MeetingGroupState) {
    if (!group.active)
      return [this.meetingNotice(office, group, 'joining', group.generation, group.version)];
    const pending = group.members.filter((member) =>
      group.pendingMemberIds.has(member.participationId),
    );
    const installed = group.members.filter(
      (member) => !group.pendingMemberIds.has(member.participationId),
    );
    return [
      ...(installed.length
        ? [
            this.meetingNotice(
              office,
              group,
              'active',
              group.generation,
              group.version,
              group.members,
              installed.map((member) => member.socketId),
            ),
          ]
        : []),
      ...(pending.length
        ? [
            this.meetingNotice(
              office,
              group,
              'joining',
              group.generation,
              group.version,
              group.members,
              pending.map((member) => member.socketId),
            ),
          ]
        : []),
    ];
  }

  private reconcileMeetingState(office: OfficeRuntime, now: number) {
    for (const [zoneId, participationIds] of office.suppressedMeetingAdmissions) {
      for (const participationId of participationIds) {
        const participant = office.participants.get(participationId);
        if (!participant || !this.isInMeetingZone(office, zoneId, participant))
          participationIds.delete(participationId);
      }
      if (participationIds.size === 0) office.suppressedMeetingAdmissions.delete(zoneId);
    }
    for (const [callId, call] of office.videoCalls) {
      if (call.state === 'ringing' && call.deadlineMonotonic <= now) {
        this.finishVideoCall(office, call, 'expired');
      } else if (
        call.state === 'active' &&
        (!office.participants.has(call.callerParticipationId) ||
          !office.participants.has(call.targetParticipationId))
      ) {
        this.finishVideoCall(office, call, 'ended');
      } else if (
        call.state !== 'ringing' &&
        call.state !== 'active' &&
        call.deadlineMonotonic <= now
      ) {
        office.videoCalls.delete(callId);
      }
    }
    for (const [zoneId, group] of [...office.meetingGroups]) {
      if (group.presentation && group.presentation.deadlineMonotonic <= now)
        this.clearMeetingScreenShare(office, group);
      for (const member of [...group.members]) {
        const participant = office.participants.get(member.participationId);
        if (
          !participant ||
          participant.publicState.availability !== 'available' ||
          (group.automatic
            ? this.automaticMeetingZone(office, participant) !== zoneId
            : !this.isInMeetingZone(office, zoneId, participant))
        )
          this.removeMeetingMember(office, member.participationId);
      }
    }
    for (const invite of office.meetingInvitations.values()) {
      if (invite.status !== 'pending' && invite.status !== 'arriving') continue;
      const sender = office.participants.get(invite.senderParticipationId);
      const recipient = office.participants.get(invite.recipientParticipationId);
      const group = office.meetingGroups.get(invite.zoneId);
      if (invite.deadlineMonotonic <= now) this.finishMeetingInvitation(office, invite, 'expired');
      else if (!sender || !recipient)
        this.finishMeetingInvitation(office, invite, 'cancelled', 'disconnected');
      else if (
        !group ||
        group.conversationId !== invite.conversationId ||
        !group.members.some((member) => member.participationId === invite.senderParticipationId) ||
        !this.isInMeetingZone(office, invite.zoneId, sender) ||
        sender.publicState.availability !== 'available' ||
        recipient.publicState.availability !== 'available'
      )
        this.finishMeetingInvitation(office, invite, 'cancelled', 'destination_unavailable');
    }
    this.reconcileAutomaticMeetings(office);
    // Terminal IDs remain briefly for replay rejection, with a strict per-office bound.
    const terminal = [...office.meetingInvitations.values()].filter(
      (invite) => invite.status !== 'pending' && invite.status !== 'arriving',
    );
    for (const invite of terminal.slice(
      0,
      Math.max(0, terminal.length - OFFICE_LIMITS.replayCacheEntries),
    ))
      office.meetingInvitations.delete(invite.invitationId);
  }

  private automaticMeetingZone(office: OfficeRuntime, participant: RuntimeParticipant) {
    if (
      participant.publicState.availability !== 'available' ||
      participant.meetingInvitationId ||
      this.hasLiveVideoCall(office, participant.publicState.participationId)
    )
      return null;
    const zoneId = this.proximityRoomId(office, participant);
    return office.map.layout?.some(
      (room) => room.id === zoneId && room.templateId === 'private-office',
    )
      ? zoneId
      : null;
  }

  private reconcileAutomaticMeetings(office: OfficeRuntime) {
    if (office.map.layout?.some((room) => room.templateId === 'private-office')) {
      const occupants = new Map<
        string,
        Omit<MeetingGroupState['members'][number], 'mediaVersion'>[]
      >();
      for (const [participationId, participant] of office.participants) {
        const zoneId = this.automaticMeetingZone(office, participant);
        if (!zoneId) continue;
        const member = {
          participationId,
          socketId: participant.socketId,
          displayName: participant.publicState.displayName,
        };
        const members = occupants.get(zoneId);
        if (members) members.push(member);
        else occupants.set(zoneId, [member]);
      }

      for (const group of office.meetingGroups.values()) {
        if (!group.automatic || (occupants.get(group.zoneId)?.length ?? 0) >= 2) continue;
        for (const member of [...group.members])
          this.removeMeetingMember(office, member.participationId);
      }

      for (const [zoneId, members] of occupants) {
        if (members.length < 2) continue;
        const group =
          office.meetingGroups.get(zoneId) ??
          this.createMeetingGroup(zoneId, members[0]!.participationId, true);
        if (!group.automatic) continue;
        office.meetingGroups.set(zoneId, group);
        const existing = new Set(group.members.map((member) => member.participationId));
        for (const member of members) {
          if (group.members.length >= OFFICE_LIMITS.maxMeetingParticipants) break;
          if (!existing.has(member.participationId)) this.addMeetingMember(office, group, member);
        }
      }
    }

    this.reconcilePresentMeetingZones(office);
  }

  private reconcilePresentMeetingZones(office: OfficeRuntime) {
    const now = performance.now();
    for (const { zone } of meetingRoomsFor(office.map)) {
      let group = office.meetingGroups.get(zone.zoneId);
      const arrivingReservations = [...office.meetingInvitations.values()].filter(
        (invite) => invite.zoneId === zone.zoneId && invite.status === 'arriving',
      ).length;
      const alreadyPresent = new Set(group?.members.map((member) => member.participationId) ?? []);
      const eligible: Omit<MeetingGroupState['members'][number], 'mediaVersion'>[] = [];

      for (const [participationId, participant] of [...office.participants.entries()].sort(
        ([left], [right]) => left.localeCompare(right),
      )) {
        if (
          alreadyPresent.has(participationId) ||
          !this.isInMeetingZone(office, zone.zoneId, participant) ||
          participant.publicState.availability !== 'available' ||
          participant.meetingInvitationId ||
          this.hasLiveVideoCall(office, participationId) ||
          this.isMeetingMember(office, participationId) ||
          office.suppressedMeetingAdmissions.get(zone.zoneId)?.has(participationId)
        )
          continue;

        if (group?.locked && !office.roomAccess.mayJoinMeeting(zone.zoneId, participationId, now)) {
          office.roomAccess.request(zone.zoneId, participant.publicState, now);
          continue;
        }
        eligible.push({
          participationId,
          socketId: participant.socketId,
          displayName: participant.publicState.displayName,
        });
      }

      const slots = Math.max(
        0,
        OFFICE_LIMITS.maxMeetingParticipants - (group?.members.length ?? 0) - arrivingReservations,
      );
      for (const member of eligible.slice(0, slots)) {
        group ??= this.createMeetingGroup(zone.zoneId, member.participationId, false);
        office.meetingGroups.set(zone.zoneId, group);
        if (group.locked)
          office.roomAccess.useMeetingApproval(zone.zoneId, member.participationId, now);
        this.addMeetingMember(office, group, member);
      }
    }
  }

  private lockedMeetingEntry(office: OfficeRuntime, to: Tile, from?: Tile) {
    return meetingRoomsFor(office.map).some(
      ({ zone }) =>
        office.meetingGroups.get(zone.zoneId)?.locked &&
        containsTile(zone.bounds, to) &&
        (!from || !containsTile(zone.bounds, from)),
    );
  }

  private tileCenter(office: OfficeRuntime, tile: Tile) {
    const size = office.map.geometry.tileSize;
    return { x: (tile.tx + 0.5) * size, y: (tile.ty + 0.5) * size };
  }

  private canMoveBetween(
    office: OfficeRuntime,
    participationId: string,
    from: { x: number; y: number },
    to: { x: number; y: number },
    attempt?: { participant: RuntimeParticipant; now: number },
  ) {
    const fromTile = pixelToTile(from);
    const toTile = pixelToTile(to);
    if (fromTile.tx === toTile.tx && fromTile.ty === toTile.ty) return true;
    const occupiedSeat = office.map.seats.find(
      (seat) =>
        seat.tile.tx === toTile.tx &&
        seat.tile.ty === toTile.ty &&
        office.seats.get(seat.seatId) !== null &&
        office.seats.get(seat.seatId) !== participationId,
    );
    if (occupiedSeat) return false;
    if (
      !canStep(
        fromTile,
        toTile,
        {
          width: office.map.geometry.widthTiles * office.map.geometry.tileSize,
          height: office.map.geometry.heightTiles * office.map.geometry.tileSize,
        },
        office.map.validated.collision,
      )
    )
      return false;
    const now = attempt?.now ?? performance.now();
    const roomId = office.roomAccess.blockedRoom(from, to, participationId, now);
    if (!roomId) return true;
    if (attempt)
      this.requestRoomEntry(
        office,
        roomId,
        attempt.participant,
        now,
        attempt.participant.inputIntent,
      );

    return false;
  }

  private requestRoomEntry(
    office: OfficeRuntime,
    roomId: string,
    participant: RuntimeParticipant,
    now: number,
    input: { dx: number; dy: number; waypoint?: Tile | undefined },
  ) {
    if (participant.blockedRoomAttempt?.roomId === roomId) return;
    const { dx, dy, waypoint } = input;
    participant.blockedRoomAttempt = { roomId, dx, dy, ...(waypoint && { waypoint }) };
    office.roomAccess.request(roomId, participant.publicState, now);
  }

  private facingFor(
    dx: number,
    dy: number,
    fallback: WorldSnapshot['participants'][number]['facing'],
  ): WorldSnapshot['participants'][number]['facing'] {
    if (dx === 0 && dy === 0) return fallback;
    if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? 'west' : 'east';
    return dy < 0 ? 'north' : 'south';
  }

  private emptySeats(map: TrustedOfficeMap) {
    return new Map(map.seats.map((seat) => [seat.seatId, null] as const));
  }

  private proximityRoomId(office: OfficeRuntime, participant: RuntimeParticipant) {
    const meeting = office.map.geometry.zones.find(
      (zone) => zone.kind === 'meeting' && this.isInMeetingZone(office, zone.zoneId, participant),
    );
    if (meeting) return meeting.zoneId;
    return enclosedWorkspaceRoomAt(
      office.map.layout,
      office.map.layoutPreset,
      participant.publicState.position,
    );
  }

  private proximityCandidates(office: OfficeRuntime): ProximityCandidate[] {
    return [...office.participants.entries()].map(([participationId, participant]) => ({
      participationId,
      socketId: participant.socketId,
      displayName: participant.publicState.displayName,
      roomId: this.proximityRoomId(office, participant),
      availability:
        participant.meetingInvitationId ||
        this.hasLiveVideoCall(office, participationId) ||
        [...office.meetingGroups.values()].some((group) =>
          group.members.some((member) => member.participationId === participationId),
        )
          ? 'busy'
          : participant.publicState.availability,
      position: participant.publicState.position,
    }));
  }

  private nextMediaAuthorizationVersion() {
    invariant(Number.isSafeInteger(this.mediaAuthorizationVersion + 1), 503, 'media_unavailable');
    this.mediaAuthorizationVersion += 1;
    return this.mediaAuthorizationVersion;
  }

  private isMeetingMember(office: OfficeRuntime, participationId: string) {
    return [...office.meetingGroups.values()].some((group) =>
      group.members.some((member) => member.participationId === participationId),
    );
  }

  private hasLiveVideoCall(office: OfficeRuntime, participationId: string) {
    return [...office.videoCalls.values()].some(
      (call) =>
        (call.state === 'ringing' || call.state === 'active') &&
        (call.callerParticipationId === participationId ||
          call.targetParticipationId === participationId),
    );
  }

  private queueVideoCallNotice(
    office: OfficeRuntime,
    call: VideoCallState,
    state: VideoCallUpdate['state'],
  ) {
    const caller = office.participants.get(call.callerParticipationId);
    const target = office.participants.get(call.targetParticipationId);
    const socketIds = [caller?.socketId, target?.socketId].filter((socketId): socketId is string =>
      Boolean(socketId),
    );
    if (!socketIds.length) return;
    office.videoCallNotices.push({
      socketIds,
      update: videoCallUpdateSchema.parse({
        officeEpoch: office.officeEpoch,
        callId: call.callId,
        callerParticipationId: call.callerParticipationId,
        callerDisplayName: call.callerDisplayName,
        targetParticipationId: call.targetParticipationId,
        targetDisplayName: call.targetDisplayName,
        state,
        version: call.updateVersion,
      }),
    });
  }

  private videoCallConversationNotice(
    office: OfficeRuntime,
    call: VideoCallState,
    state: 'joining' | 'active' | 'ended',
  ): PrivateConversationNotice {
    return {
      socketIds: call.members.map((member) => member.socketId),
      update: conversationUpdateSchema.parse({
        officeEpoch: office.officeEpoch,
        conversationId: call.callId,
        kind: 'video-call',
        state,
        version: call.conversationVersion,
        generation: call.generation,
        mediaReady: state === 'active',
        participants:
          state === 'ended'
            ? []
            : call.members.map(({ participationId, displayName }) => ({
                participationId,
                displayName,
              })),
      }),
    };
  }

  private finishVideoCall(
    office: OfficeRuntime,
    call: VideoCallState,
    state: 'declined' | 'ended' | 'expired',
  ) {
    if (call.state !== 'ringing' && call.state !== 'active') return;
    const wasActive = call.state === 'active';
    call.state = state;
    call.updateVersion += 1;
    call.mediaReady = false;
    call.pendingMemberIds.clear();
    call.deadlineMonotonic = performance.now() + OFFICE_LIMITS.replayWindowMs;
    if (wasActive && call.generation) {
      call.conversationVersion += 1;
      office.meetingNotices.push(this.videoCallConversationNotice(office, call, 'ended'));
    }
    this.queueVideoCallNotice(office, call, state);
  }

  private pruneTakeoverReferences() {
    const now = performance.now();
    for (const [key, reference] of this.takeoverReferences) {
      if (reference.expiresAt <= now) this.takeoverReferences.delete(key);
    }
  }

  private invalidateTakeoverReferences(participationId: string) {
    for (const [key, reference] of this.takeoverReferences) {
      if (reference.participationId === participationId) this.takeoverReferences.delete(key);
    }
  }

  private change(
    office: OfficeRuntime,
    participants: WorldSnapshot['participants'],
    seats: WorldSnapshot['seats'] = [],
  ) {
    const baseVersion = office.stateVersion;
    office.stateVersion += 1;
    return {
      roomId: this.roomId(office.workspaceId, office.officeId),
      delta: worldDeltaSchema.parse({
        officeEpoch: office.officeEpoch,
        baseVersion,
        stateVersion: office.stateVersion,
        serverTime: Date.now(),
        participants,
        removedParticipationIds: [],
        seats,
      }),
    };
  }

  private snapshot(
    office: OfficeRuntime,
    joining: WorldSnapshot['participants'][number],
    stateVersion: number,
  ): WorldSnapshot {
    return this.toSnapshot(
      office,
      [...office.participants.values()].map((p) => p.publicState).concat(joining),
      stateVersion,
    );
  }

  private currentSnapshot(office: OfficeRuntime): WorldSnapshot {
    return this.toSnapshot(
      office,
      [...office.participants.values()].map((participant) => participant.publicState),
      office.stateVersion,
    );
  }

  private toSnapshot(
    office: OfficeRuntime,
    participants: WorldSnapshot['participants'],
    stateVersion: number,
  ): WorldSnapshot {
    return worldSnapshotSchema.parse({
      officeEpoch: office.officeEpoch,
      stateVersion,
      serverTime: Date.now(),
      participants,
      seats: [...office.seats].map(([seatId, occupantParticipationId]) => ({
        seatId,
        occupantParticipationId,
      })),
    });
  }

  private spawnFor(office: OfficeRuntime) {
    const { geometry, validated, seats } = office.map;
    const occupiedTiles = new Set(
      [...office.participants.values()].map(
        ({ publicState }) =>
          `${Math.floor(publicState.position.x / geometry.tileSize)}:${Math.floor(publicState.position.y / geometry.tileSize)}`,
      ),
    );
    const spawnTile = {
      tx: Math.floor(geometry.spawn.x / geometry.tileSize),
      ty: Math.floor(geometry.spawn.y / geometry.tileSize),
    };
    const candidates: Array<{ tx: number; ty: number }> = [];
    for (let ty = 0; ty < geometry.heightTiles; ty += 1) {
      for (let tx = 0; tx < geometry.widthTiles; tx += 1) {
        const isSeatTile = seats.some((seat) => seat.tile.tx === tx && seat.tile.ty === ty);
        const tile = { tx, ty };
        if (
          validated.isReachable(tile) &&
          !isSeatTile &&
          !office.roomAccess.blockedRoom(undefined, this.tileCenter(office, tile), undefined, 0)
        )
          candidates.push(tile);
      }
    }
    candidates.sort(
      (left, right) =>
        Math.abs(left.tx - spawnTile.tx) +
          Math.abs(left.ty - spawnTile.ty) -
          (Math.abs(right.tx - spawnTile.tx) + Math.abs(right.ty - spawnTile.ty)) ||
        left.ty - right.ty ||
        left.tx - right.tx,
    );
    const free = candidates.find((tile) => !occupiedTiles.has(`${tile.tx}:${tile.ty}`));
    invariant(free, 409, 'room_full');
    return {
      x: free.tx * geometry.tileSize + geometry.tileSize / 2,
      y: free.ty * geometry.tileSize + geometry.tileSize / 2,
    };
  }

  private roomId(workspaceId: string, officeId: string) {
    return `office:${workspaceId}:${officeId}`;
  }
}
