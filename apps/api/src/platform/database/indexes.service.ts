import { Injectable, Inject } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Model } from 'mongoose';
import { DatabaseService } from './database.service.js';
import { IdentityModels } from '../../modules/identity/identity.models.js';
import {
  OPERATION_RETRY_WINDOW_SECONDS,
  TenancyModels,
} from '../../modules/tenancy/tenancy.models.js';
import { AuditService } from '../../modules/audit/audit.service.js';
import { OutboxService } from '../../modules/identity/delivery/outbox.service.js';
import { OfficeJoinTicketModels } from '../../modules/office/join-ticket.models.js';
import { ConversationModels } from '../../modules/conversations/conversation.models.js';
import {
  MEDIA_WEBHOOK_RETENTION_SECONDS,
  MediaWebhookModels,
} from '../../modules/media/media-webhook.models.js';
import type { ApiEnvironment } from '../config/environment.js';

@Injectable()
export class IndexesService implements OnApplicationBootstrap {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ConfigService) private readonly config: ConfigService<ApiEnvironment, true>,
    @Inject(IdentityModels) private readonly identity: IdentityModels,
    @Inject(TenancyModels) private readonly tenancy: TenancyModels,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(OfficeJoinTicketModels) private readonly officeTickets: OfficeJoinTicketModels,
    @Inject(ConversationModels) private readonly conversations: ConversationModels,
    @Inject(MediaWebhookModels) private readonly mediaWebhooks: MediaWebhookModels,
  ) {}
  async create() {
    await this.identity.createIndexes();
    await this.tenancy.createIndexes();
    await this.audit.model.createIndexes();
    await this.audit.mirrorOutbox.createIndexes();
    await this.outbox.model.createIndexes();
    await this.officeTickets.createIndexes();
    await this.conversations.createIndexes();
    await this.mediaWebhooks.createIndexes();
  }
  async onApplicationBootstrap() {
    const hello = await this.db.connection.db!.admin().command({ hello: 1 });
    if (!hello['setName'] && hello['msg'] !== 'isdbgrid')
      throw new Error('Authentication requires a transaction-capable MongoDB replica set');
    if (this.config.get('DB_AUTO_INDEX', { infer: true }) === 'true') await this.create();
    // Refuse to serve without the uniqueness constraints used by account/tenant operations.
    const required = [
      { model: this.identity.users, key: 'normalizedEmail' },
      { model: this.identity.credentials, key: 'userId' },
      { model: this.identity.sessions, key: 'tokenDigest' },
      { model: this.identity.tokens, key: 'tokenDigest' },
      { model: this.tenancy.workspaces, key: 'slug' },
      { model: this.tenancy.invitations, key: 'tokenDigest' },
      { model: this.tenancy.inviteLinks, key: 'tokenDigest' },
      { model: this.tenancy.offices, key: 'workspaceId' },
      { model: this.tenancy.deletions, key: 'workspaceId' },
    ];
    for (const { model, key } of required) {
      const indexes = await model.collection.indexes();
      if (
        !indexes.some(
          (index) =>
            index.unique &&
            !index.sparse &&
            !index.partialFilterExpression &&
            Object.keys(index.key).length === 1 &&
            index.key[key] === 1,
        )
      )
        throw new Error(
          `Missing required unique index: ${model.collection.name}/${key}. Run db:indexes.`,
        );
    }
    const memberships = await this.tenancy.memberships.collection.indexes();
    if (
      !memberships.some(
        (index) =>
          index.unique &&
          !index.sparse &&
          !index.partialFilterExpression &&
          Object.keys(index.key).length === 2 &&
          index.key['workspaceId'] === 1 &&
          index.key['userId'] === 1,
      )
    )
      throw new Error('Missing unique membership index. Run db:indexes.');

    const deskIndexes = await this.tenancy.deskClaims.collection.indexes().catch(() => []);
    for (const field of ['seatId', 'userId']) {
      if (
        !deskIndexes.some(
          ({ key, unique, sparse, partialFilterExpression, collation }) =>
            unique === true &&
            !sparse &&
            !partialFilterExpression &&
            (!collation || collation.locale === 'simple') &&
            Object.keys(key).length === 3 &&
            key['workspaceId'] === 1 &&
            key['officeId'] === 1 &&
            key[field] === 1,
        )
      )
        throw new Error(`Missing unique desk claim index for ${field}. Run db:indexes.`);
    }

    await this.requireExactTtlIndex(
      this.tenancy.operations,
      'createdAt',
      'idempotency operation',
      OPERATION_RETRY_WINDOW_SECONDS,
    );

    await this.requireExactTtlIndex(
      this.tenancy.deletions,
      'completedAt',
      'workspace deletion receipt',
      OPERATION_RETRY_WINDOW_SECONDS,
    );

    const ticketIndexes = await this.officeTickets.tickets.collection.indexes();
    const exactSimpleIndex = (index: (typeof ticketIndexes)[number], field: string) =>
      index.unique === true &&
      !index.sparse &&
      !index.partialFilterExpression &&
      (!index.collation || index.collation.locale === 'simple') &&
      Object.keys(index.key).length === 1 &&
      index.key[field] === 1;
    if (!ticketIndexes.some((index) => exactSimpleIndex(index, 'ticketDigest')))
      throw new Error('Missing exact unique office ticket digest index. Run db:indexes.');
    if (
      !ticketIndexes.some(
        (index) =>
          index.expireAfterSeconds === 0 &&
          !index.sparse &&
          !index.partialFilterExpression &&
          (!index.collation || index.collation.locale === 'simple') &&
          Object.keys(index.key).length === 1 &&
          index.key['expiresAt'] === 1,
      )
    )
      throw new Error('Missing exact office ticket TTL index. Run db:indexes.');

    const messageIndexes = await this.conversations.messages.collection.indexes();
    const exactIndex = (
      key: Record<string, 1 | -1>,
      predicate: (index: (typeof messageIndexes)[number]) => boolean = () => true,
    ) =>
      messageIndexes.some(
        (index) =>
          Object.keys(index.key).length === Object.keys(key).length &&
          Object.entries(key).every(([field, direction]) => index.key[field] === direction) &&
          !index.sparse &&
          !index.partialFilterExpression &&
          (!index.collation || index.collation.locale === 'simple') &&
          predicate(index),
      );
    if (
      !exactIndex(
        { workspaceId: 1, officeId: 1, senderId: 1, clientMessageId: 1 },
        (index) => index.unique === true,
      )
    )
      throw new Error('Missing exact unique office message idempotency index. Run db:indexes.');
    if (!exactIndex({ workspaceId: 1, officeId: 1, createdAt: -1, _id: -1 }))
      throw new Error('Missing exact office message history index. Run db:indexes.');
    if (!exactIndex({ expiresAt: 1 }, (index) => index.expireAfterSeconds === 0))
      throw new Error('Missing exact office message TTL index. Run db:indexes.');

    const scopedIndexes = await this.conversations.scopedMessages.collection.indexes().catch(() => {
      throw new Error('Missing space message indexes. Run db:indexes.');
    });
    const exactScopedIndex = (
      key: Record<string, 1 | -1>,
      predicate: (index: (typeof scopedIndexes)[number]) => boolean = () => true,
    ) =>
      scopedIndexes.some(
        (index) =>
          Object.keys(index.key).length === Object.keys(key).length &&
          Object.entries(key).every(([field, direction]) => index.key[field] === direction) &&
          !index.sparse &&
          !index.partialFilterExpression &&
          (!index.collation || index.collation.locale === 'simple') &&
          predicate(index),
      );
    if (
      !exactScopedIndex(
        { workspaceId: 1, officeId: 1, conversationKey: 1, senderId: 1, clientMessageId: 1 },
        (index) => index.unique === true,
      )
    )
      throw new Error('Missing exact unique space message idempotency index. Run db:indexes.');
    if (
      !exactScopedIndex({ workspaceId: 1, officeId: 1, conversationKey: 1, createdAt: -1, _id: -1 })
    )
      throw new Error('Missing exact space message history index. Run db:indexes.');
    if (!exactScopedIndex({ expiresAt: 1 }, (index) => index.expireAfterSeconds === 0))
      throw new Error('Missing exact space message TTL index. Run db:indexes.');

    await this.requireExactTtlIndex(this.mediaWebhooks.events, 'expiresAt', 'media webhook dedupe');
    await this.requireExactTtlIndex(
      this.mediaWebhooks.roomCursors,
      'updatedAt',
      'media webhook room cursor',
      MEDIA_WEBHOOK_RETENTION_SECONDS,
    );
    await this.requireExactTtlIndex(this.audit.mirrorOutbox, 'expiresAt', 'audit mirror receipt');
  }

  private async requireExactTtlIndex<T>(
    model: Model<T>,
    field: string,
    label: string,
    expireAfterSeconds = 0,
  ) {
    const indexes = await model.collection.indexes();
    if (
      !indexes.some(
        (index) =>
          index.expireAfterSeconds === expireAfterSeconds &&
          !index.sparse &&
          !index.partialFilterExpression &&
          (!index.collation || index.collation.locale === 'simple') &&
          Object.keys(index.key).length === 1 &&
          index.key[field] === 1,
      )
    )
      throw new Error(`Missing exact ${label} TTL index. Run db:indexes.`);
  }
}
