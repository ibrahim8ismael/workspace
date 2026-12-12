import { Injectable, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type {
  CreateWorkspaceInput,
  PublishWorkspaceLayoutInput,
  SaveWorkspaceLayoutInput,
  WorkspaceDto,
  OfficeDesk,
  WorkspaceMemberRole,
  WorkspaceRole,
  WorkspaceLayoutSnapshot,
  WorkspaceInviteLink,
} from '@gather/contracts';
import {
  idSchema,
  officeWorkspaceDetailResponseSchema,
  WORKSPACE_LIST_PAGE_SIZE,
  workspaceLayoutSnapshotSchema,
  workspaceInviteLinkPath,
} from '@gather/contracts';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  generateWorkspaceLayoutPreset,
  validateWorkspaceLayout,
} from '@gather/world';
import { TenancyModels } from './tenancy.models.js';
import type {
  OfficeRecord,
  WorkspaceRecord,
  MembershipRecord,
  WorkspaceInviteLinkRecord,
} from './tenancy.models.js';
import { IdentityModels } from '../identity/identity.models.js';
import { SessionService } from '../identity/sessions/session.service.js';
import type { ActorContext } from '../identity/sessions/session.service.js';
import { OutboxService } from '../identity/delivery/outbox.service.js';
import { DatabaseService } from '../../platform/database/database.service.js';
import { AuditService } from '../audit/audit.service.js';
import { digest, newInvitationCode, newSecret } from '../identity/security/secrets.js';
import type { ApiEnvironment } from '../../platform/config/environment.js';
import { inviteLinkKey, openInviteLink, sealInviteLink } from './invite-link-secret.js';
import { invariant } from '../../platform/http/errors.js';
import {
  claimableDesks,
  trustedOfficeMap,
  workspaceOfficeMapVersion,
  workspaceLayoutOfficeMap,
} from '../office/office-map-registry.js';

const starterLayout = [...DEFAULT_WORKSPACE_LAYOUT];
const starterMapVersion = workspaceLayoutOfficeMap(starterLayout).manifest.mapVersion;
const workspaceListPositionSchema = z.tuple([z.iso.datetime({ precision: 3 }), idSchema]);
const workspaceMemberLimit = 30;
const invitationLifetimeMs = 7 * 86400_000;
const removedMembersPageSize = 30;

function workspaceListPosition(after: string | undefined) {
  if (after === undefined || after === 'first') return {};
  const bytes = Buffer.from(after, 'base64url');
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    invariant(false, 400, 'validation_failed');
  }
  const position = workspaceListPositionSchema.safeParse(value);
  invariant(position.success && bytes.toString('base64url') === after, 400, 'validation_failed');
  const [timestamp, id] = position.data;
  const createdAt = new Date(timestamp);
  return {
    $or: [
      { 'workspace.createdAt': { $gt: createdAt } },
      { 'workspace.createdAt': createdAt, 'workspace._id': { $gt: id } },
    ],
  };
}

function dto(workspace: WorkspaceRecord, role: MembershipRecord['role']): WorkspaceDto {
  return {
    id: workspace._id,
    name: workspace.name,
    slug: workspace.slug,
    role,
    memberCount: workspace.memberCount,
  };
}
function layoutSnapshot(office: OfficeRecord): WorkspaceLayoutSnapshot {
  const placements = office.draftLayout ?? office.publishedLayout ?? DEFAULT_WORKSPACE_LAYOUT;
  return workspaceLayoutSnapshotSchema.parse({
    placements,
    revision: office.layoutRevision ?? 0,
    preset: office.draftPreset ?? office.publishedPreset,
    publishedMapVersion: office.mapVersion,
    hasUnpublishedChanges:
      (office.draftPreset ?? office.publishedPreset) !== office.publishedPreset ||
      !isDeepStrictEqual(placements, office.publishedLayout) ||
      // A legacy Gather floor can have the same placement count but different bounds.
      (office.publishedPreset === 'gather-hello-world' &&
        office.publishedLayout !== undefined &&
        workspaceLayoutOfficeMap(office.publishedLayout, office.publishedPreset).manifest
          .mapVersion !== office.mapVersion),
  });
}

export async function retryInvitationTokenCollision<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      const collision =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 11000 &&
        'keyPattern' in error &&
        typeof error.keyPattern === 'object' &&
        error.keyPattern !== null &&
        'tokenDigest' in error.keyPattern;
      if (!collision || attempt === 3) throw error;
    }
  }
  invariant(false, 503, 'service_unavailable');
}
@Injectable()
export class TenancyService {
  private readonly linkKey: Buffer;
  private readonly appOrigin: string;

  constructor(
    @Inject(TenancyModels) readonly models: TenancyModels,
    @Inject(IdentityModels) private readonly identities: IdentityModels,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) config: ConfigService<ApiEnvironment, true>,
  ) {
    this.linkKey = inviteLinkKey(config.get('OUTBOX_ENCRYPTION_KEY', { infer: true }));
    this.appOrigin = config.get('APP_ORIGIN', { infer: true });
  }
  async access(
    context: ActorContext,
    workspaceId: string,
    roles: readonly WorkspaceRole[] = ['owner', 'admin', 'member'],
  ) {
    const member = await this.models.memberships
      .findOne({
        workspaceId,
        userId: context.user._id,
        status: 'active',
        role: { $in: roles },
      })
      .read('primary')
      .readConcern('linearizable')
      .maxTimeMS(2000)
      .lean();
    invariant(member, 403, 'membership_required');
    const workspace = await this.models.workspaces
      .findOne({
        _id: workspaceId,
        status: 'active',
        ...(roles.length === 1 && roles[0] === 'owner' ? { ownerId: context.user._id } : {}),
      })
      .read('primary')
      .readConcern('linearizable')
      .maxTimeMS(2000)
      .lean();
    invariant(workspace, 403, 'workspace_unavailable');
    invariant(
      (member.role === 'owner') === (workspace.ownerId === context.user._id),
      403,
      'workspace_unavailable',
    );
    return { workspace, member };
  }
  async lockAccess(
    context: ActorContext,
    id: string,
    tx: ClientSession,
    roles: readonly WorkspaceRole[] = ['owner', 'admin', 'member'],
  ) {
    await this.sessions.lockActor(context, tx);
    const member = await this.models.memberships
      .findOneAndUpdate(
        {
          workspaceId: id,
          userId: context.user._id,
          status: 'active',
          role: { $in: roles },
        },
        { $inc: { policyVersion: 1 } },
        { session: tx, returnDocument: 'after' },
      )
      .lean();
    invariant(member, 403, 'membership_required');
    const workspace = await this.models.workspaces
      .findOneAndUpdate(
        {
          _id: id,
          status: 'active',
          ...(roles.length === 1 && roles[0] === 'owner' ? { ownerId: context.user._id } : {}),
        },
        { $inc: { policyVersion: 1 } },
        { session: tx, returnDocument: 'after' },
      )
      .lean();
    invariant(workspace, 403, 'workspace_unavailable');
    invariant(
      (member.role === 'owner') === (workspace.ownerId === context.user._id),
      403,
      'workspace_unavailable',
    );
    return { workspace, member };
  }
  private async operation<T>(
    context: ActorContext,
    scope: string | [action: string, workspaceId: string, ...parts: string[]],
    key: string,
    input: unknown,
    tx: ClientSession,
    work: () => Promise<T>,
    authorizeReplay?: (result: T) => Promise<void>,
  ): Promise<T> {
    const scopeName = typeof scope === 'string' ? scope : scope.join(':');
    const workspaceId = typeof scope === 'string' ? undefined : scope[1];
    const id = digest(`${context.user._id}:${scopeName}:${key}`);
    const fingerprint = digest(JSON.stringify(input));
    const existing = await this.models.operations.findById(id).session(tx).lean();
    if (existing) {
      invariant(existing.fingerprint === fingerprint, 409, 'idempotency_conflict');
      if (workspaceId && !existing.workspaceId) {
        await this.models.operations.updateOne(
          { _id: id },
          { $set: { workspaceId } },
          { session: tx },
        );
      }
      const result = existing.result as T;
      await authorizeReplay?.(result);
      return result;
    }
    const result = await work();
    await this.models.operations.create(
      [
        {
          _id: id,
          fingerprint,
          result,
          ...(workspaceId && { workspaceId }),
          createdAt: new Date(),
        },
      ],
      { session: tx },
    );
    return result;
  }
  async create(context: ActorContext, input: CreateWorkspaceInput, key: string) {
    return this.db.transaction(async (tx) => {
      await this.sessions.lockActor(context, tx);
      return this.operation(context, 'workspace.create', key, input, tx, async () => {
        const quota = await this.identities.users.updateOne(
          { _id: context.user._id, ownedWorkspaceCount: { $lt: 3 } },
          { $inc: { ownedWorkspaceCount: 1 } },
          { session: tx },
        );
        invariant(quota.modifiedCount === 1, 409, 'workspace_quota');
        const workspace: WorkspaceRecord = {
          _id: randomUUID(),
          name: input.name,
          slug: input.slug,
          ownerId: context.user._id,
          status: 'active',
          policyVersion: 0,
          memberCount: 1,
          createdAt: new Date(),
        };
        await this.models.workspaces.create([workspace], { session: tx });
        await this.models.memberships.create(
          [
            {
              _id: randomUUID(),
              workspaceId: workspace._id,
              userId: context.user._id,
              role: 'owner',
              status: 'active',
              policyVersion: 0,
              membershipGrantId: randomUUID(),
              joinedAt: new Date(),
            },
          ],
          { session: tx },
        );
        let initialMap: Pick<OfficeRecord, 'mapVersion' | 'publishedLayout' | 'publishedPreset'>;
        if (input.officeTemplate === 'svg') {
          initialMap = { mapVersion: starterMapVersion, publishedLayout: starterLayout };
        } else if (input.roomCount !== undefined) {
          initialMap = { mapVersion: workspaceOfficeMapVersion(input.roomCount) };
        } else {
          const preset = input.officeTemplate ?? 'gather-hello-world';
          const layout = generateWorkspaceLayoutPreset(
            preset,
            preset === 'gather-hello-world' ? input.deskCount : input.privateOfficeCount,
          );
          initialMap = {
            mapVersion: workspaceLayoutOfficeMap(layout, preset).manifest.mapVersion,
            publishedLayout: layout,
            publishedPreset: preset,
          };
        }
        await this.models.offices.create(
          [{ _id: randomUUID(), workspaceId: workspace._id, ...initialMap, createdAt: new Date() }],
          { session: tx },
        );
        await this.audit.record(
          context.user._id,
          'workspace.created',
          workspace._id,
          tx,
          workspace._id,
        );
        return { workspace: dto(workspace, 'owner') };
      });
    });
  }
  async list(context: ActorContext, after?: string) {
    const position = workspaceListPosition(after);
    const records = await this.models.memberships.aggregate<{
      workspace: WorkspaceRecord;
      role: WorkspaceRole;
    }>([
      { $match: { userId: context.user._id, status: 'active' } },
      {
        $lookup: {
          from: this.models.workspaces.collection.name,
          localField: 'workspaceId',
          foreignField: '_id',
          as: 'workspace',
        },
      },
      { $unwind: '$workspace' },
      { $match: { 'workspace.status': 'active', ...position } },
      { $sort: { 'workspace.createdAt': 1, 'workspace._id': 1 } },
      { $limit: after === undefined ? WORKSPACE_LIST_PAGE_SIZE : WORKSPACE_LIST_PAGE_SIZE + 1 },
      { $project: { _id: 0, workspace: 1, role: 1 } },
    ]);
    const page = records.slice(0, WORKSPACE_LIST_PAGE_SIZE);
    const last = page.at(-1)?.workspace;
    return {
      workspaces: page.map(({ workspace, role }) => dto(workspace, role)),
      ...(last && records.length > WORKSPACE_LIST_PAGE_SIZE
        ? {
            nextCursor: Buffer.from(
              JSON.stringify([last.createdAt.toISOString(), last._id]),
            ).toString('base64url'),
          }
        : {}),
    };
  }
  async ownedWorkspaces(context: ActorContext) {
    const records = await this.models.memberships.aggregate<{ workspace: WorkspaceRecord }>([
      { $match: { userId: context.user._id, role: 'owner', status: 'active' } },
      {
        $lookup: {
          from: this.models.workspaces.collection.name,
          localField: 'workspaceId',
          foreignField: '_id',
          as: 'workspace',
        },
      },
      { $unwind: '$workspace' },
      { $match: { 'workspace.status': 'active', 'workspace.ownerId': context.user._id } },
      { $sort: { 'workspace.createdAt': 1, 'workspace._id': 1 } },
      { $project: { _id: 0, workspace: 1 } },
    ]);
    return { workspaces: records.map(({ workspace }) => dto(workspace, 'owner')) };
  }
  async requestWorkspaceDeletion(context: ActorContext, id: string) {
    return this.db.transaction(async (tx) => {
      const existing = await this.models.deletions
        .findOne({ ownerId: context.user._id, workspaceId: id })
        .session(tx)
        .lean();
      if (existing) {
        await this.sessions.lockActor(context, tx);
        return { deletionId: existing._id, status: existing.status };
      }
      await this.lockAccess(context, id, tx, ['owner']);
      const now = new Date();
      const updated = await this.models.workspaces
        .findOneAndUpdate(
          { _id: id, ownerId: context.user._id, status: 'active' },
          { $set: { status: 'deleting' }, $inc: { policyVersion: 1 } },
          { session: tx, returnDocument: 'after' },
        )
        .lean();
      invariant(updated, 403, 'workspace_unavailable');
      const deletionId = randomUUID();
      await this.models.memberships.updateMany(
        { workspaceId: id, status: 'active' },
        { $set: { status: 'revoked' }, $inc: { policyVersion: 1 } },
        { session: tx },
      );
      await this.models.inviteLinks.deleteOne({ _id: id }, { session: tx });
      const invitations = await this.models.invitations
        .find({ workspaceId: id, revokedAt: null })
        .session(tx)
        .lean();
      for (const invitation of invitations) {
        await this.models.invitations.updateOne(
          { _id: invitation._id, revokedAt: null },
          { $set: { revokedAt: now } },
          { session: tx },
        );
        await this.outbox.expire(invitation._id, 'invitation', tx);
      }
      await this.models.deletions.create(
        [
          {
            _id: deletionId,
            workspaceId: id,
            ownerId: context.user._id,
            status: 'pending',
            requestedAt: now,
            completedAt: null,
          },
        ],
        { session: tx },
      );
      await this.audit.record(context.user._id, 'workspace.deletion_requested', id, tx, id);
      return { deletionId, status: 'pending' as const };
    });
  }
  async workspaceDeletionStatus(context: ActorContext, deletionId: string) {
    const deletion = await this.models.deletions
      .findOne({
        _id: deletionId,
        ownerId: context.user._id,
      })
      .lean();
    invariant(deletion, 404, 'not_found');
    return { deletionId: deletion._id, workspaceId: deletion.workspaceId, status: deletion.status };
  }
  async workspaceDeletions(context: ActorContext) {
    const deletions = await this.models.deletions
      .find({ ownerId: context.user._id, status: 'pending' })
      .sort({ requestedAt: -1 })
      .limit(20)
      .lean();
    return {
      deletions: deletions.map(({ _id, workspaceId, status }) => ({
        deletionId: _id,
        workspaceId,
        status,
      })),
    };
  }
  async get(context: ActorContext, id: string) {
    return this.db.transaction(async (tx) => {
      const { workspace, member } = await this.lockAccess(context, id, tx);
      const office = await this.models.offices.findOne({ workspaceId: id }).session(tx).lean();
      invariant(office, 404, 'not_found');
      const map = trustedOfficeMap(
        office.mapVersion,
        office.publishedLayout,
        office.publishedPreset,
      );
      invariant(map, 409, 'office_not_ready');
      return officeWorkspaceDetailResponseSchema.parse({
        workspace: {
          ...dto(workspace, member.role),
          officeId: office._id,
          revision: workspace.revision ?? 0,
          ...(office.publishedLayout && { usesMapEditor: true }),
          roomCount:
            map.manifest.roomCount ??
            map.geometry.zones.filter((zone) => zone.kind === 'meeting').length,
        },
      });
    });
  }

  async rename(
    context: ActorContext,
    id: string,
    input: { name: string; expectedRevision: number },
    key: string,
  ) {
    return this.db.transaction(async (tx) => {
      const { workspace } = await this.lockAccess(context, id, tx, ['owner']);
      return this.operation(context, ['workspace.rename', id], key, input, tx, async () => {
        const revision = workspace.revision ?? 0;
        invariant(revision === input.expectedRevision, 409, 'revision_conflict');
        const updated = await this.models.workspaces
          .findOneAndUpdate(
            {
              _id: id,
              ownerId: context.user._id,
              status: 'active',
              policyVersion: workspace.policyVersion,
            },
            { $set: { name: input.name, revision: revision + 1 } },
            { session: tx, returnDocument: 'after' },
          )
          .lean();
        invariant(updated, 409, 'revision_conflict');
        await this.audit.record(context.user._id, 'workspace.renamed', id, tx, id);
        return { message: 'Space name updated.', revision: revision + 1, name: input.name };
      });
    });
  }

  async updateRoomCount(
    context: ActorContext,
    id: string,
    officeId: string,
    input: { roomCount: number; expectedRevision: number },
    key: string,
  ) {
    return this.db.transaction(async (tx) => {
      const { workspace } = await this.lockAccess(context, id, tx, ['owner']);
      return this.operation(context, ['workspace.rooms', id], key, input, tx, async () => {
        const revision = workspace.revision ?? 0;
        invariant(revision === input.expectedRevision, 409, 'revision_conflict');
        const office = await this.models.offices
          .findOne({ _id: officeId, workspaceId: id })
          .session(tx)
          .lean();
        invariant(office, 404, 'not_found');
        invariant(!office.publishedLayout, 409, 'office_layout_managed');
        const mapVersion = workspaceOfficeMapVersion(input.roomCount);
        const updatedWorkspace = await this.models.workspaces.updateOne(
          {
            _id: id,
            ownerId: context.user._id,
            status: 'active',
            policyVersion: workspace.policyVersion,
          },
          { $set: { revision: revision + 1 } },
          { session: tx },
        );
        invariant(updatedWorkspace.modifiedCount === 1, 409, 'revision_conflict');
        if (office.mapVersion !== mapVersion) {
          const updatedOffice = await this.models.offices.updateOne(
            { _id: officeId, workspaceId: id, mapVersion: office.mapVersion },
            { $set: { mapVersion } },
            { session: tx },
          );
          invariant(updatedOffice.modifiedCount === 1, 409, 'revision_conflict');
          const nextMap = trustedOfficeMap(mapVersion);
          invariant(nextMap, 409, 'office_not_ready');
          await this.removeRetiredDeskClaims(id, officeId, claimableDesks(nextMap), tx);
        }
        await this.audit.record(context.user._id, 'workspace.rooms_changed', id, tx, id);
        return {
          message: 'Office room count updated.',
          revision: revision + 1,
          roomCount: input.roomCount,
        };
      });
    });
  }
  async getWorkspaceLayout(context: ActorContext, workspaceId: string, officeId: string) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, workspaceId, tx, ['owner']);
      return layoutSnapshot(await this.findOfficeForLayout(workspaceId, officeId, tx));
    });
  }

  async saveWorkspaceLayout(
    context: ActorContext,
    workspaceId: string,
    officeId: string,
    input: SaveWorkspaceLayoutInput,
    key: string,
  ) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, workspaceId, tx, ['owner']);
      return this.operation(
        context,
        ['workspace.layout.save', workspaceId, officeId],
        key,
        input,
        tx,
        async () => {
          const office = await this.findOfficeForLayout(workspaceId, officeId, tx);
          const revision = office.layoutRevision ?? 0;
          invariant(revision === input.expectedRevision, 409, 'revision_conflict');
          const current = layoutSnapshot(office);
          const preset = input.preset ?? current.preset;
          invariant(
            !validateWorkspaceLayout(input.placements, preset),
            400,
            'invalid_office_layout',
          );
          const replacesModules =
            current.preset !== preset ||
            current.placements.some(
              (room) =>
                !input.placements.some(
                  (next) => next.id === room.id && next.templateId === room.templateId,
                ),
            );
          invariant(
            !replacesModules || input.confirmReplacement === true,
            409,
            'office_layout_confirmation_required',
          );
          if (current.preset === preset && isDeepStrictEqual(input.placements, current.placements))
            return current;
          const updated = await this.models.offices
            .findOneAndUpdate(
              { _id: officeId, workspaceId },
              {
                $set: {
                  draftLayout: input.placements,
                  ...(preset && { draftPreset: preset }),
                  layoutRevision: revision + 1,
                },
              },
              { session: tx, returnDocument: 'after' },
            )
            .lean();
          invariant(updated, 409, 'revision_conflict');
          await this.audit.record(
            context.user._id,
            'workspace.layout_saved',
            officeId,
            tx,
            workspaceId,
          );
          return layoutSnapshot(updated);
        },
      );
    });
  }

  async publishWorkspaceLayout(
    context: ActorContext,
    workspaceId: string,
    officeId: string,
    input: PublishWorkspaceLayoutInput,
    key: string,
  ) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, workspaceId, tx, ['owner']);
      let mapChanged = false;
      const snapshot = await this.operation(
        context,
        ['workspace.layout.publish', workspaceId, officeId],
        key,
        input,
        tx,
        async () => {
          const office = await this.findOfficeForLayout(workspaceId, officeId, tx);
          const current = layoutSnapshot(office);
          invariant(current.revision === input.expectedRevision, 409, 'revision_conflict');
          if (!current.hasUnpublishedChanges) return current;
          const nextMap = workspaceLayoutOfficeMap(current.placements, current.preset);
          const updated = await this.models.offices
            .findOneAndUpdate(
              { _id: officeId, workspaceId },
              {
                $set: {
                  publishedLayout: current.placements,
                  ...(current.preset && { publishedPreset: current.preset }),
                  mapVersion: nextMap.manifest.mapVersion,
                  layoutRevision: current.revision + 1,
                },
                $unset: { draftLayout: '', draftPreset: '' },
              },
              { session: tx, returnDocument: 'after' },
            )
            .lean();
          invariant(updated, 409, 'revision_conflict');
          await this.removeRetiredDeskClaims(workspaceId, officeId, claimableDesks(nextMap), tx);
          await this.audit.record(
            context.user._id,
            'workspace.layout_published',
            officeId,
            tx,
            workspaceId,
          );
          mapChanged = true;
          return layoutSnapshot(updated);
        },
      );
      return { snapshot, mapChanged };
    });
  }

  async replayPublishedWorkspaceLayout(
    context: ActorContext,
    workspaceId: string,
    officeId: string,
    input: PublishWorkspaceLayoutInput,
    key: string,
  ): Promise<WorkspaceLayoutSnapshot | null> {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, workspaceId, tx, ['owner']);
      await this.findOfficeForLayout(workspaceId, officeId, tx);
      const scope = `workspace.layout.publish:${workspaceId}:${officeId}`;
      const id = digest(`${context.user._id}:${scope}:${key}`);
      const existing = await this.models.operations.findById(id).session(tx).lean();
      if (!existing) return null;
      invariant(
        existing.fingerprint === digest(JSON.stringify(input)),
        409,
        'idempotency_conflict',
      );
      if (!existing.workspaceId) {
        await this.models.operations.updateOne(
          { _id: id },
          { $set: { workspaceId } },
          { session: tx },
        );
      }
      return workspaceLayoutSnapshotSchema.parse(existing.result);
    });
  }

  private async findOfficeForLayout(workspaceId: string, officeId: string, tx: ClientSession) {
    const office = await this.models.offices
      .findOne({ _id: officeId, workspaceId })
      .session(tx)
      .lean();
    invariant(office, 404, 'not_found');
    return office;
  }

  private async removeRetiredDeskClaims(
    workspaceId: string,
    officeId: string,
    desks: readonly { seatId: string }[],
    tx: ClientSession,
  ) {
    await this.models.deskClaims.deleteMany(
      { workspaceId, officeId, seatId: { $nin: desks.map(({ seatId }) => seatId) } },
      { session: tx },
    );
  }

  private async officeDesksForVersion(
    workspaceId: string,
    officeId: string,
    mapVersion: string,
    tx: ClientSession,
  ) {
    const office = await this.findOfficeForLayout(workspaceId, officeId, tx);
    invariant(office.mapVersion === mapVersion, 409, 'map_version_mismatch');
    const map = trustedOfficeMap(mapVersion, office.publishedLayout, office.publishedPreset);
    invariant(map, 409, 'office_not_ready');
    return claimableDesks(map);
  }

  async officeDeskOwners(workspaceId: string, officeId: string) {
    const claims = await this.models.deskClaims
      .find({ workspaceId, officeId })
      .select('seatId userId')
      .lean();
    return new Map(claims.map(({ seatId, userId }) => [seatId, userId]));
  }

  async listOfficeDesks(
    context: ActorContext,
    workspaceId: string,
    officeId: string,
    mapVersion: string,
  ) {
    await this.access(context, workspaceId);
    return this.db.transaction(async (tx) => {
      const seats = await this.officeDesksForVersion(workspaceId, officeId, mapVersion, tx);
      const claims = await this.models.deskClaims
        .find({ workspaceId, officeId })
        .session(tx)
        .lean();
      const bySeat = new Map(claims.map((claim) => [claim.seatId, claim]));
      const desks = seats.map(({ seatId, tile, label, claimArea }): OfficeDesk => {
        const claim = bySeat.get(seatId);
        const desk = { seatId, tile, label, claimArea };
        if (!claim) return { ...desk, status: 'available' };
        if (claim.userId === context.user._id)
          return { ...desk, status: 'yours', claimId: claim._id };
        return { ...desk, status: 'claimed' };
      });
      return { workspaceId, officeId, mapVersion, desks };
    });
  }

  async claimOfficeDesk(
    context: ActorContext,
    workspaceId: string,
    officeId: string,
    mapVersion: string,
    seatId: string,
    key: string,
    assertInside: (area: OfficeDesk['claimArea']) => void,
  ) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, workspaceId, tx);
      const seats = await this.officeDesksForVersion(workspaceId, officeId, mapVersion, tx);
      const desk = seats.find((seat) => seat.seatId === seatId);
      invariant(desk, 409, 'desk_unavailable');
      return this.operation(
        context,
        ['desk.claim', workspaceId, officeId],
        key,
        { seatId, mapVersion },
        tx,
        async () => {
          const userId = context.user._id;
          const scope = { workspaceId, officeId };
          const current = await this.models.deskClaims
            .findOne({ ...scope, userId })
            .session(tx)
            .lean();
          assertInside(desk.claimArea);
          if (current?.seatId === seatId) return { seatId, claimId: current._id };
          invariant(!current, 409, 'desk_already_claimed');
          const taken = await this.models.deskClaims.exists({ ...scope, seatId }).session(tx);
          assertInside(desk.claimArea);
          invariant(!taken, 409, 'desk_claimed');
          const claimId = randomUUID();
          await this.models.deskClaims.create([{ ...scope, _id: claimId, seatId, userId }], {
            session: tx,
          });
          return { seatId, claimId };
        },
      );
    });
  }

  async releaseOfficeDesk(
    context: ActorContext,
    workspaceId: string,
    officeId: string,
    mapVersion: string,
    seatId: string,
    claimId: string,
    key: string,
  ) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, workspaceId, tx);
      const seats = await this.officeDesksForVersion(workspaceId, officeId, mapVersion, tx);
      invariant(
        seats.some((seat) => seat.seatId === seatId),
        409,
        'desk_unavailable',
      );
      return this.operation(
        context,
        ['desk.release', workspaceId, officeId],
        key,
        { seatId, claimId, mapVersion },
        tx,
        async () => {
          const result = await this.models.deskClaims.deleteOne(
            {
              _id: claimId,
              workspaceId,
              officeId,
              seatId,
              userId: context.user._id,
            },
            { session: tx },
          );
          return { released: result.deletedCount === 1 };
        },
      );
    });
  }

  async getOffice(context: ActorContext, workspaceId: string, officeId: string) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, workspaceId, tx);
      const office = await this.models.offices
        .findOne({ _id: officeId, workspaceId })
        .session(tx)
        .lean();
      invariant(office, 404, 'not_found');
      return office;
    });
  }
  async assertOwnerOffice(context: ActorContext, workspaceId: string, officeId: string) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, workspaceId, tx, ['owner']);
      const office = await this.models.offices
        .findOne({ _id: officeId, workspaceId })
        .session(tx)
        .lean();
      invariant(office, 404, 'not_found');
    });
  }
  async members(context: ActorContext, id: string) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, id, tx);
      const memberships = await this.models.memberships
        .find({ workspaceId: id, status: 'active' })
        .session(tx)
        .sort({ joinedAt: 1 })
        .limit(workspaceMemberLimit)
        .lean();
      const users = await this.identities.users
        .find({ _id: { $in: memberships.map((m) => m.userId) } })
        .session(tx)
        .lean();
      return {
        members: memberships.map((m) => ({
          userId: m.userId,
          displayName: users.find((u) => u._id === m.userId)?.displayName ?? 'Unavailable',
          role: m.role,
          joinedAt: m.joinedAt.toISOString(),
        })),
      };
    });
  }
  private inviteLinkDto(record: WorkspaceInviteLinkRecord | null): WorkspaceInviteLink {
    if (!record) return { status: 'inactive', generation: null };
    const { generation, expiresAt } = record;
    if (record.disabledAt) return { status: 'disabled', generation };
    if (expiresAt.getTime() <= Date.now()) return { status: 'expired', generation };
    invariant(record.sealedToken, 503, 'service_unavailable');
    const token = openInviteLink(record.sealedToken, this.linkKey, `${record._id}:${generation}`);
    const url = new URL(workspaceInviteLinkPath, this.appOrigin);
    url.hash = `token=${token}`;
    return { status: 'active', generation, url: url.href, expiresAt: expiresAt.toISOString() };
  }

  async workspaceInviteLink(context: ActorContext, id: string) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, id, tx, ['owner', 'admin']);
      return this.inviteLinkDto(
        await this.models.inviteLinks.findById(id).select('+sealedToken').session(tx).lean(),
      );
    });
  }

  async changeWorkspaceInviteLink(
    context: ActorContext,
    id: string,
    expectedGeneration: string | null,
    action: 'issue' | 'disable',
    key: string,
  ) {
    return retryInvitationTokenCollision(() =>
      this.db.transaction(async (tx) => {
        await this.lockAccess(context, id, tx, ['owner', 'admin']);
        const receipt = await this.operation(
          context,
          [`invite_link.${action}`, id],
          key,
          { expectedGeneration },
          tx,
          async () => {
            const current = await this.models.inviteLinks.findById(id).session(tx).lean();
            invariant(
              (current?.generation ?? null) === expectedGeneration,
              409,
              'invite_link_changed',
            );
            const now = new Date();
            if (action === 'disable') {
              if (current && !current.disabledAt) {
                await this.models.inviteLinks.updateOne(
                  { _id: id },
                  {
                    $set: { disabledAt: now },
                    $unset: { sealedToken: 1 },
                  },
                  { session: tx },
                );
                await this.audit.record(
                  context.user._id,
                  'invite_link.disabled',
                  current.generation,
                  tx,
                  id,
                );
              }
              return { generation: expectedGeneration };
            }

            const token = newSecret();
            const generation = randomUUID();
            await this.models.inviteLinks.updateOne(
              { _id: id },
              {
                $set: {
                  generation,
                  tokenDigest: digest(token),
                  sealedToken: sealInviteLink(token, this.linkKey, `${id}:${generation}`),
                  createdBy: context.user._id,
                  createdAt: now,
                  expiresAt: new Date(now.getTime() + invitationLifetimeMs),
                  disabledAt: null,
                },
              },
              { upsert: true, session: tx },
            );
            await this.audit.record(
              context.user._id,
              current ? 'invite_link.replaced' : 'invite_link.created',
              generation,
              tx,
              id,
            );
            return { generation };
          },
        );
        const record = await this.models.inviteLinks
          .findById(id)
          .select('+sealedToken')
          .session(tx)
          .lean();
        invariant((record?.generation ?? null) === receipt.generation, 409, 'invite_link_changed');
        return this.inviteLinkDto(record);
      }),
    );
  }

  private async activeInviteLink(tokenDigest: string, tx: ClientSession) {
    const record = await this.models.inviteLinks
      .findOne({
        tokenDigest,
        disabledAt: null,
        expiresAt: { $gt: new Date() },
      })
      .session(tx)
      .lean();
    invariant(record, 400, 'invalid_invite_link');
    return record;
  }

  async previewWorkspaceInviteLink(context: ActorContext, token: string) {
    return this.db.transaction(async (tx) => {
      await this.sessions.lockActor(context, tx);
      const record = await this.activeInviteLink(digest(token), tx);
      const workspace = await this.models.workspaces
        .findOne({ _id: record._id, status: 'active' })
        .session(tx)
        .lean();
      invariant(workspace, 400, 'invalid_invite_link');
      return { workspaceName: workspace.name };
    });
  }

  private async grantMember(workspaceId: string, userId: string, tx: ClientSession) {
    await this.models.memberships.updateOne(
      { workspaceId, userId },
      {
        $set: {
          role: 'member',
          status: 'active',
          joinedAt: new Date(),
          membershipGrantId: randomUUID(),
        },
        $inc: { policyVersion: 1 },
        $setOnInsert: { _id: randomUUID() },
      },
      { session: tx, upsert: true },
    );
  }

  private async reserveMemberSlot(id: string, tx: ClientSession) {
    const updated = await this.models.workspaces.updateOne(
      { _id: id, status: 'active', memberCount: { $lt: workspaceMemberLimit } },
      { $inc: { memberCount: 1, policyVersion: 1 } },
      { session: tx },
    );
    invariant(updated.modifiedCount === 1, 409, 'workspace_full');
  }

  async acceptWorkspaceInviteLink(context: ActorContext, token: string, key: string) {
    return this.db.transaction(async (tx) => {
      await this.sessions.lockActor(context, tx);
      const userId = context.user._id;
      const tokenDigest = digest(token);
      const receipt = await this.operation(
        context,
        'invite_link.accept',
        key,
        { tokenDigest },
        tx,
        async () => {
          const link = await this.activeInviteLink(tokenDigest, tx);
          const locked = await this.models.workspaces.updateOne(
            { _id: link._id, status: 'active' },
            { $inc: { policyVersion: 1 } },
            { session: tx },
          );
          invariant(
            locked.matchedCount === 1 && link.expiresAt.getTime() > Date.now(),
            400,
            'invalid_invite_link',
          );
          const member = await this.models.memberships
            .findOne({ workspaceId: link._id, userId })
            .session(tx)
            .lean();
          invariant(member?.status !== 'revoked', 403, 'workspace_membership_revoked');
          if (!member) {
            await this.reserveMemberSlot(link._id, tx);
            await this.grantMember(link._id, userId, tx);
            await this.audit.record(userId, 'invite_link.accepted', link.generation, tx, link._id);
          }
          return { workspace: { id: link._id } };
        },
      );
      const { id } = receipt.workspace;
      const member = await this.models.memberships
        .findOne({ workspaceId: id, userId, status: 'active' })
        .session(tx)
        .lean();
      const workspace = await this.models.workspaces
        .findOne({ _id: id, status: 'active' })
        .session(tx)
        .lean();
      invariant(member && workspace, 400, 'invalid_invite_link');
      return { workspace: dto(workspace, member.role) };
    });
  }

  async removedMembers(context: ActorContext, id: string, after?: string) {
    return this.db.transaction(async (tx) => {
      const { member } = await this.lockAccess(context, id, tx, ['owner', 'admin']);
      const rows = await this.models.memberships
        .find({
          workspaceId: id,
          status: 'revoked',
          ...(member.role === 'admin' && { role: 'member' }),
          ...(after && { userId: { $gt: after } }),
        })
        .sort({ userId: 1 })
        .limit(removedMembersPageSize + 1)
        .session(tx)
        .lean();
      const page = rows.slice(0, removedMembersPageSize);
      const users = await this.identities.users
        .find({
          _id: { $in: page.map(({ userId }) => userId) },
          status: 'active',
          verifiedAt: { $ne: null },
        })
        .select('displayName')
        .session(tx)
        .lean();
      const names = new Map(users.map((user) => [user._id, user.displayName]));
      return {
        members: page.flatMap(({ userId }) => {
          const displayName = names.get(userId);
          return displayName ? [{ userId, displayName }] : [];
        }),
        ...(rows.length > removedMembersPageSize && { next: page.at(-1)!.userId }),
      };
    });
  }

  async restoreMember(context: ActorContext, id: string, userId: string, key: string) {
    return this.db.transaction(async (tx) => {
      const { member: actorMember } = await this.lockAccess(context, id, tx, ['owner', 'admin']);
      return this.operation(context, ['membership.restore', id], key, { userId }, tx, async () => {
        const revoked = await this.models.memberships
          .findOne({ workspaceId: id, userId, status: 'revoked' })
          .session(tx)
          .lean();
        invariant(revoked, 404, 'not_found');
        invariant(
          actorMember.role === 'owner' || revoked.role === 'member',
          403,
          'role_management_forbidden',
        );
        const user = await this.identities.users
          .exists({ _id: userId, status: 'active', verifiedAt: { $ne: null } })
          .session(tx);
        invariant(user, 404, 'not_found');
        await this.reserveMemberSlot(id, tx);
        await this.grantMember(id, userId, tx);
        await this.audit.record(context.user._id, 'membership.restored', userId, tx, id);
        return { message: 'Workspace access restored.' };
      });
    });
  }
  async invite(context: ActorContext, id: string, email: string, key: string) {
    return retryInvitationTokenCollision(() => this.inviteOnce(context, id, email, key));
  }
  private async inviteOnce(context: ActorContext, id: string, email: string, key: string) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, id, tx, ['owner', 'admin']);
      return this.operation(context, ['invitation.create', id], key, { email }, tx, async () => {
        const user = await this.identities.users
          .findOne({ normalizedEmail: email })
          .session(tx)
          .lean();
        invariant(
          !user ||
            !(await this.models.memberships
              .exists({ workspaceId: id, userId: user._id, status: 'active' })
              .session(tx)),
          409,
          'already_member',
        );
        const pending = await this.models.invitations
          .find({
            workspaceId: id,
            consumedAt: null,
            revokedAt: null,
            expiresAt: { $gt: new Date() },
          })
          .session(tx)
          .lean();
        invariant(pending.length < 50, 429, 'invitation_quota');
        for (const old of pending.filter((invite) => invite.email === email)) {
          await this.models.invitations.updateOne(
            { _id: old._id },
            { $set: { revokedAt: new Date() } },
            { session: tx },
          );
          await this.outbox.expire(old._id, 'invitation', tx);
        }
        const workspace = await this.models.workspaces.findById(id).session(tx).lean();
        invariant(workspace, 403, 'workspace_unavailable');
        let raw = newInvitationCode();
        let tokenDigest = digest(`${email}:${raw}`);
        for (
          let attempt = 0;
          await this.models.invitations.exists({ tokenDigest, email }).session(tx);
          attempt += 1
        ) {
          invariant(attempt < 8, 503, 'service_unavailable');
          raw = newInvitationCode();
          tokenDigest = digest(`${email}:${raw}`);
        }
        const expiresAt = new Date(Date.now() + invitationLifetimeMs);
        const invitationId = randomUUID();
        await this.models.invitations.create(
          [
            {
              _id: invitationId,
              workspaceId: id,
              email,
              tokenDigest,
              createdBy: context.user._id,
              expiresAt,
              consumedAt: null,
              acceptedBy: null,
              revokedAt: null,
              createdAt: new Date(),
            },
          ],
          { session: tx },
        );
        await this.outbox.create(
          invitationId,
          { recipient: email, kind: 'invitation', token: raw, companyName: workspace.name },
          expiresAt,
          tx,
        );
        await this.audit.record(context.user._id, 'invitation.created', invitationId, tx, id);
        return { invitation: { id: invitationId, email, expiresAt: expiresAt.toISOString() } };
      });
    });
  }
  async invitations(context: ActorContext, id: string) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, id, tx, ['owner', 'admin']);
      const rows = await this.models.invitations
        .find({ workspaceId: id })
        .session(tx)
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();
      return {
        invitations: rows.map((row) => ({
          id: row._id,
          email: row.email,
          expiresAt: row.expiresAt.toISOString(),
          status: row.revokedAt
            ? 'revoked'
            : row.consumedAt
              ? 'accepted'
              : row.expiresAt.getTime() <= Date.now()
                ? 'expired'
                : 'pending',
        })),
      };
    });
  }
  async revokeInvitation(context: ActorContext, id: string, invitationId: string, key: string) {
    return this.db.transaction(async (tx) => {
      await this.lockAccess(context, id, tx, ['owner', 'admin']);
      return this.operation(
        context,
        ['invitation.revoke', id],
        key,
        { invitationId },
        tx,
        async () => {
          const scope = { _id: invitationId, workspaceId: id, consumedAt: null };
          const result = await this.models.invitations.updateOne(
            { ...scope, revokedAt: null },
            { $set: { revokedAt: new Date() } },
            { session: tx },
          );
          if (result.matchedCount) {
            await this.outbox.expire(invitationId, 'invitation', tx);
            await this.audit.record(context.user._id, 'invitation.revoked', invitationId, tx, id);
          } else {
            const revoked = await this.models.invitations
              .exists({ ...scope, revokedAt: { $ne: null } })
              .session(tx);
            invariant(revoked, 404, 'not_found');
          }
          return { message: 'Invitation revoked.' };
        },
      );
    });
  }
  async accept(context: ActorContext, token: string, key: string) {
    return this.db.transaction(async (tx) => {
      await this.sessions.lockActor(context, tx);
      return this.operation(
        context,
        'invitation.accept',
        key,
        { tokenDigest: digest(token) },
        tx,
        async () => {
          const invitation = await this.models.invitations
            .findOne({
              $or: [
                { tokenDigest: digest(`${context.user.normalizedEmail}:${token}`) },
                { tokenDigest: digest(token) },
              ],
              email: context.user.normalizedEmail,
              revokedAt: null,
              expiresAt: { $gt: new Date() },
            })
            .session(tx)
            .lean();
          invariant(invitation, 400, 'invalid_invitation');
          const existing = await this.models.memberships
            .findOne({ workspaceId: invitation.workspaceId, userId: context.user._id })
            .session(tx)
            .lean();
          if (invitation.consumedAt) {
            invariant(
              invitation.acceptedBy === context.user._id && existing?.status === 'active',
              400,
              'invalid_invitation',
            );
            const workspace = await this.models.workspaces
              .findOne({ _id: invitation.workspaceId, status: 'active' })
              .session(tx)
              .lean();
            invariant(workspace, 403, 'workspace_unavailable');
            return { workspace: dto(workspace, existing.role) };
          }
          const workspace = await this.models.workspaces
            .findOneAndUpdate(
              {
                _id: invitation.workspaceId,
                status: 'active',
                ...(!existing || existing.status !== 'active'
                  ? { memberCount: { $lt: workspaceMemberLimit } }
                  : {}),
              },
              {
                $inc: {
                  policyVersion: 1,
                  ...(!existing || existing.status !== 'active' ? { memberCount: 1 } : {}),
                },
              },
              { session: tx, returnDocument: 'after' },
            )
            .lean();
          invariant(workspace, 409, 'workspace_full_or_unavailable');
          if (!existing || existing.status !== 'active')
            await this.grantMember(workspace._id, context.user._id, tx);
          const consumed = await this.models.invitations.updateOne(
            {
              _id: invitation._id,
              consumedAt: null,
              revokedAt: null,
              expiresAt: { $gt: new Date() },
            },
            { $set: { consumedAt: new Date(), acceptedBy: context.user._id } },
            { session: tx },
          );
          invariant(consumed.modifiedCount === 1, 400, 'invalid_invitation');
          await this.outbox.expire(invitation._id, 'invitation', tx);
          await this.audit.record(
            context.user._id,
            'invitation.accepted',
            invitation._id,
            tx,
            workspace._id,
          );
          return {
            workspace: dto(workspace, existing?.status === 'active' ? existing.role : 'member'),
          };
        },
        async ({ workspace }) => {
          const available = await this.models.workspaces
            .exists({ _id: workspace.id, status: 'active' })
            .session(tx);
          const currentMembership = await this.models.memberships
            .exists({ workspaceId: workspace.id, userId: context.user._id, status: 'active' })
            .session(tx);
          invariant(available && currentMembership, 400, 'invalid_invitation');
        },
      );
    });
  }
  async remove(context: ActorContext, id: string, userId: string, key: string, leave = false) {
    return this.db.transaction(async (tx) => {
      const { member: actorMember } = await this.lockAccess(
        context,
        id,
        tx,
        leave ? ['owner', 'admin', 'member'] : ['owner', 'admin'],
      );
      return this.operation(
        context,
        ['membership.remove', id],
        key,
        { userId, leave },
        tx,
        async () => {
          if (leave) invariant(userId === context.user._id, 403, 'forbidden');
          const member = await this.models.memberships
            .findOne({ workspaceId: id, userId, status: 'active' })
            .session(tx)
            .lean();
          invariant(member, 404, 'not_found');
          invariant(member.role !== 'owner', 409, 'owner_transfer_required');
          invariant(
            leave || actorMember.role === 'owner' || member.role === 'member',
            403,
            'role_management_forbidden',
          );
          await this.models.memberships.updateOne(
            { _id: member._id, status: 'active' },
            { $set: { status: 'revoked' }, $inc: { policyVersion: 1 } },
            { session: tx },
          );
          await this.models.deskClaims.deleteMany({ workspaceId: id, userId }, { session: tx });
          const quota = await this.models.workspaces.updateOne(
            { _id: id, memberCount: { $gt: 1 } },
            { $inc: { memberCount: -1 } },
            { session: tx },
          );
          invariant(quota.modifiedCount === 1, 409, 'membership_conflict');
          const user = await this.identities.users.findById(userId).session(tx).lean();
          if (user) {
            const invites = await this.models.invitations
              .find({
                workspaceId: id,
                email: user.normalizedEmail,
                consumedAt: null,
                revokedAt: null,
              })
              .session(tx)
              .lean();
            for (const invite of invites) {
              await this.models.invitations.updateOne(
                { _id: invite._id },
                { $set: { revokedAt: new Date() } },
                { session: tx },
              );
              await this.outbox.expire(invite._id, 'invitation', tx);
            }
          }
          await this.audit.record(context.user._id, 'membership.revoked', userId, tx, id);
          return { message: 'Membership removed.' };
        },
      );
    });
  }
  async transfer(context: ActorContext, id: string, userId: string, key: string) {
    this.sessions.recent(context);
    invariant(userId !== context.user._id, 400, 'invalid_target');
    return this.db.transaction(async (tx) => {
      this.sessions.recent(context);
      await this.lockAccess(context, id, tx, ['owner']);
      return this.operation(context, ['ownership.transfer', id], key, { userId }, tx, async () => {
        const member = await this.models.memberships
          .findOne({
            workspaceId: id,
            userId,
            status: 'active',
            role: { $in: ['admin', 'member'] },
          })
          .session(tx)
          .lean();
        invariant(member, 400, 'verified_member_required');
        const target = await this.identities.users
          .findOneAndUpdate(
            {
              _id: userId,
              status: 'active',
              verifiedAt: { $ne: null },
              ownedWorkspaceCount: { $lt: 3 },
            },
            { $inc: { ownedWorkspaceCount: 1, policyVersion: 1 } },
            { session: tx, returnDocument: 'after' },
          )
          .lean();
        invariant(target, 409, 'target_unavailable_or_quota');
        const currentOwner = await this.models.memberships.updateOne(
          { workspaceId: id, userId: context.user._id, role: 'owner', status: 'active' },
          { $set: { role: 'member', membershipGrantId: randomUUID() }, $inc: { policyVersion: 1 } },
          { session: tx },
        );
        invariant(currentOwner.modifiedCount === 1, 409, 'ownership_conflict');
        const nextOwner = await this.models.memberships.updateOne(
          { _id: member._id, role: member.role, status: 'active' },
          { $set: { role: 'owner', membershipGrantId: randomUUID() }, $inc: { policyVersion: 1 } },
          { session: tx },
        );
        invariant(nextOwner.modifiedCount === 1, 409, 'ownership_conflict');
        const updatedWorkspace = await this.models.workspaces.updateOne(
          { _id: id, ownerId: context.user._id },
          { $set: { ownerId: userId }, $inc: { policyVersion: 1 } },
          { session: tx },
        );
        invariant(updatedWorkspace.modifiedCount === 1, 409, 'ownership_conflict');
        await this.identities.users.updateOne(
          { _id: context.user._id, ownedWorkspaceCount: { $gt: 0 } },
          { $inc: { ownedWorkspaceCount: -1 } },
          { session: tx },
        );
        await this.audit.record(context.user._id, 'ownership.transferred', userId, tx, id);
        return { message: 'Ownership transferred.' };
      });
    });
  }

  async updateMemberRole(
    context: ActorContext,
    id: string,
    userId: string,
    role: WorkspaceMemberRole,
    key: string,
  ) {
    invariant(userId !== context.user._id, 400, 'invalid_target');
    if (role === 'admin') this.sessions.recent(context);
    return this.db.transaction(async (tx) => {
      if (role === 'admin') this.sessions.recent(context);
      await this.lockAccess(context, id, tx, ['owner']);
      return this.operation(
        context,
        ['membership.role', id],
        key,
        { userId, role },
        tx,
        async () => {
          const target = await this.models.memberships
            .findOne({ workspaceId: id, userId, status: 'active' })
            .session(tx)
            .lean();
          invariant(target, 404, 'not_found');
          invariant(target.role !== 'owner', 409, 'owner_transfer_required');
          invariant(target.role !== role, 409, 'role_unchanged');
          const previousRole = target.role;
          const updated = await this.models.memberships
            .findOneAndUpdate(
              {
                _id: target._id,
                workspaceId: id,
                status: 'active',
                role: previousRole,
              },
              {
                $set: { role, membershipGrantId: randomUUID() },
                $inc: { policyVersion: 1 },
              },
              { session: tx, returnDocument: 'after' },
            )
            .lean();
          invariant(updated, 409, 'membership_conflict');
          await this.audit.record(
            context.user._id,
            `membership.role_changed.${previousRole}_to_${role}`,
            userId,
            tx,
            id,
          );
          return { member: { userId, role: updated.role } };
        },
      );
    });
  }
}
