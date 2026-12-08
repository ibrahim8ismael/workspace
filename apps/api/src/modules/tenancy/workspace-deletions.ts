import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { idSchema } from '@gather/contracts';
import { DatabaseService } from '../../platform/database/database.service.js';
import { TenancyModels } from './tenancy.models.js';
import { IdentityModels } from '../identity/identity.models.js';

const ACCESS_DRAIN_MS = 10_000;
const RETRY_DELAY_MS = 30_000;

@Injectable()
export class WorkspaceDeletionCleanup implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkspaceDeletionCleanup.name);
  private timer?: ReturnType<typeof setInterval>;
  private pending: Promise<void> | undefined;
  private inviteExpiryTimer?: ReturnType<typeof setInterval>;
  private inviteExpiryPending: Promise<void> | undefined;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(TenancyModels) private readonly tenancy: TenancyModels,
    @Inject(IdentityModels) private readonly identity: IdentityModels,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      if (this.pending) return;
      this.pending = this.cleanNextWorkspace()
        .catch(() => this.logger.error('Workspace deletion cleanup failed and will be retried.'))
        .finally(() => {
          this.pending = undefined;
        });
    }, 5000).unref();
    this.inviteExpiryTimer = setInterval(() => {
      if (this.inviteExpiryPending) return;
      this.inviteExpiryPending = this.tenancy.inviteLinks
        .updateMany(
          { expiresAt: { $lte: new Date() }, sealedToken: { $exists: true } },
          { $unset: { sealedToken: 1 } },
        )
        .exec()
        .then(() => undefined)
        .catch(() =>
          this.logger.error('Expired workspace invitation cleanup failed and will be retried.'),
        )
        .finally(() => {
          this.inviteExpiryPending = undefined;
        });
    }, 60_000).unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    clearInterval(this.inviteExpiryTimer);
    await Promise.all([this.pending, this.inviteExpiryPending]);
  }

  private async cleanNextWorkspace() {
    const now = new Date();
    const job = await this.tenancy.deletions
      .findOneAndUpdate(
        {
          status: 'pending',
          requestedAt: { $lte: new Date(now.getTime() - ACCESS_DRAIN_MS) },
          $or: [
            { lastAttemptAt: { $exists: false } },
            { lastAttemptAt: { $lte: new Date(now.getTime() - RETRY_DELAY_MS) } },
          ],
        },
        { $set: { lastAttemptAt: now } },
        { sort: { requestedAt: 1 } },
      )
      .lean();
    if (!job) return;

    const workspaceId = idSchema.parse(job.workspaceId);
    const { ownerId } = job;
    const scope = { _id: workspaceId, ownerId, status: 'deleting' } as const;
    if (!(await this.tenancy.workspaces.exists(scope))) {
      throw new Error('Workspace is outside the deletion scope.');
    }

    const { connection } = this.database;
    const invitations = await this.tenancy.invitations.find({ workspaceId }).select('_id').lean();
    if (invitations.length) {
      await connection.collection('outbox').updateMany(
        {
          subjectId: { $in: invitations.map(({ _id }) => _id) },
          kind: 'invitation',
          state: { $in: ['pending', 'queued'] },
        },
        { $set: { state: 'expired', payload: null } },
      );
    }

    for (const collectionName of [
      this.tenancy.deskClaims.collection.name,
      'office_join_tickets',
      'office_messages',
      'space_messages',
      'invitations',
      'memberships',
      'offices',
    ]) {
      await connection.collection(collectionName).deleteMany({ workspaceId });
    }
    await this.tenancy.inviteLinks.deleteOne({ _id: workspaceId });
    await this.tenancy.operations.deleteMany({
      $or: [{ workspaceId }, { 'result.workspace.id': workspaceId }],
    });

    await this.database.transaction(async (session) => {
      const deleted = await this.tenancy.workspaces.deleteOne(scope, { session });
      if (!deleted.deletedCount) throw new Error('Workspace deletion scope changed.');
      await this.identity.users.updateOne(
        { _id: ownerId, ownedWorkspaceCount: { $gt: 0 } },
        { $inc: { ownedWorkspaceCount: -1 } },
        { session },
      );
      await this.tenancy.deletions.updateOne(
        { _id: job._id, status: 'pending' },
        { $set: { status: 'complete', completedAt: new Date() } },
        { session },
      );
    });
  }
}
