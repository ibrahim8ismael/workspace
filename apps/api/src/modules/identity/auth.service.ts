import { Injectable, Inject } from '@nestjs/common';
import type { ClientSession, QueryFilter } from 'mongoose';
import { randomUUID } from 'node:crypto';
import type { AccountDto } from '@gather/contracts';
import { IdentityModels } from './identity.models.js';
import type { UserRecord } from './identity.models.js';
import { PasswordService } from './security/password.service.js';
import {
  AUTHENTICATED_SESSION_IDLE_LIFETIME_MS,
  SessionService,
} from './sessions/session.service.js';
import type { ActorContext, BrowserContext } from './sessions/session.service.js';
import { DatabaseService } from '../../platform/database/database.service.js';
import { OutboxService } from './delivery/outbox.service.js';
import { AuditService } from '../audit/audit.service.js';
import { digest, newOtp, newSecret } from './security/secrets.js';
import { fail, invariant } from '../../platform/http/errors.js';

export const genericResponse = {
  message: 'If the request is eligible, instructions will be sent.',
};
export const PENDING_REGISTRATION_COOKIE = '__Host-gather_pending_registration';
export const PENDING_REGISTRATION_MS = 7 * 24 * 60 * 60_000;
export function accountDto(user: UserRecord): AccountDto {
  return {
    id: user._id,
    email: user.normalizedEmail,
    displayName: user.displayName,
    verifiedAt: user.verifiedAt?.toISOString() ?? '',
  };
}
@Injectable()
export class AuthService {
  constructor(
    @Inject(IdentityModels) readonly models: IdentityModels,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}
  private async issue(
    user: UserRecord,
    purpose: 'verify-email' | 'reset-password',
    tx: ClientSession,
  ) {
    const now = new Date();
    let raw = newOtp();
    let tokenDigest = digest(`${user._id}:${purpose}:${raw}`);
    for (
      let attempt = 0;
      await this.models.tokens.exists({ tokenDigest }).session(tx);
      attempt += 1
    ) {
      invariant(attempt < 8, 503, 'service_unavailable');
      raw = newOtp();
      tokenDigest = digest(`${user._id}:${purpose}:${raw}`);
    }
    const expiresAt = new Date(
      now.getTime() + (purpose === 'verify-email' ? 30 * 60_000 : 15 * 60_000),
    );
    await this.models.tokens.updateMany(
      { userId: user._id, purpose, consumedAt: null },
      { $set: { consumedAt: now } },
      { session: tx },
    );
    await this.outbox.expire(user._id, purpose, tx);
    await this.models.tokens.create(
      [
        {
          _id: randomUUID(),
          userId: user._id,
          purpose,
          tokenDigest,
          authVersion: user.authVersion,
          expiresAt,
          consumedAt: null,
          createdAt: now,
        },
      ],
      { session: tx },
    );
    await this.outbox.create(
      user._id,
      { recipient: user.normalizedEmail, kind: purpose, token: raw },
      expiresAt,
      tx,
    );
  }
  async register(
    input: { email: string; displayName: string; password: string },
    browser: BrowserContext,
    registrationProof?: string,
  ) {
    const hash = await this.passwords.hash(input.password);
    const proof =
      registrationProof && /^[A-Za-z0-9_-]{43}$/.test(registrationProof)
        ? registrationProof
        : newSecret();
    const expiresAt = new Date(Date.now() + PENDING_REGISTRATION_MS);
    try {
      await this.db.transaction(async (tx) => {
        await this.sessions.lockBrowser(browser, tx);
        if (await this.models.users.exists({ normalizedEmail: input.email }).session(tx)) return;
        const userId = randomUUID();
        const user: UserRecord = {
          _id: userId,
          normalizedEmail: input.email,
          displayName: input.displayName,
          status: 'pending',
          verifiedAt: null,
          authVersion: 0,
          policyVersion: 0,
          ownedWorkspaceCount: 0,
          createdAt: new Date(),
          pendingRegistrationDigest: digest(`${userId}:pending-registration:${proof}`),
          pendingRegistrationExpiresAt: expiresAt,
        };
        await this.models.users.create([user], { session: tx });
        await this.models.credentials.create(
          [
            {
              _id: randomUUID(),
              userId: user._id,
              passwordHash: hash,
              version: 0,
              accessFence: 0,
              changedAt: new Date(),
            },
          ],
          { session: tx },
        );
        await this.issue(user, 'verify-email', tx);
        await this.audit.record(user._id, 'account.registered', user._id, tx);
      });
    } catch (error) {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000))
        throw error;
    }
    return { ...genericResponse, registrationProof: proof };
  }
  async issueRequested(
    email: string,
    purpose: 'verify-email' | 'reset-password',
    browser: BrowserContext,
    registrationProof?: string,
  ) {
    await this.db.transaction(async (tx) => {
      await this.sessions.lockBrowser(browser, tx);
      const registrationUser =
        purpose === 'verify-email' &&
        registrationProof &&
        /^[A-Za-z0-9_-]{43}$/.test(registrationProof)
          ? await this.models.users
              .findOne({ normalizedEmail: email, status: 'pending' })
              .session(tx)
              .lean()
          : null;
      if (purpose === 'verify-email' && !registrationUser) return;
      const filter: QueryFilter<UserRecord> = {
        normalizedEmail: email,
        ...(purpose === 'verify-email' ? { status: 'pending' } : {}),
      };
      const user = await this.models.users
        .findOneAndUpdate(
          purpose === 'verify-email'
            ? {
                ...filter,
                _id: registrationUser!._id,
                pendingRegistrationExpiresAt: { $gt: new Date() },
                pendingRegistrationDigest: digest(
                  `${registrationUser!._id}:pending-registration:${registrationProof}`,
                ),
              }
            : filter,
          { $inc: { policyVersion: 1 } },
          { session: tx, returnDocument: 'after' },
        )
        .lean();
      if (user) {
        const latest = await this.models.tokens
          .findOne({ userId: user._id, purpose })
          .sort({ createdAt: -1 })
          .session(tx)
          .lean();
        if (!latest || Date.now() - latest.createdAt.getTime() >= 60_000)
          await this.issue(user, purpose, tx);
      }
    });
    return genericResponse;
  }
  private async credentialProof(userId: string, password: string) {
    const credential = await this.models.credentials
      .findOne({ userId })
      .select('+passwordHash')
      .lean();
    const valid = await this.passwords.verify(credential?.passwordHash, password);
    invariant(valid && credential, 401, 'invalid_credentials');
    return credential;
  }
  private async fenceCredential(id: string, version: number, hash: string, tx: ClientSession) {
    const result = await this.models.credentials.updateOne(
      { _id: id, version, passwordHash: hash },
      { $inc: { accessFence: 1 } },
      { session: tx },
    );
    invariant(result.modifiedCount === 1, 401, 'credentials_changed');
  }
  async verifyEmail(
    input: { email: string; token: string },
    browser: BrowserContext,
    registrationProof: string | undefined,
  ) {
    invariant(
      registrationProof && /^[A-Za-z0-9_-]{43}$/.test(registrationProof),
      400,
      'invalid_token',
    );
    const userByEmail = await this.models.users.findOne({ normalizedEmail: input.email }).lean();
    invariant(userByEmail, 400, 'invalid_token');
    return this.db.transaction(async (tx) => {
      await this.sessions.lockBrowser(browser, tx);
      const now = new Date();
      const current = await this.models.tokens
        .findOneAndUpdate(
          {
            userId: userByEmail._id,
            purpose: 'verify-email',
            authVersion: userByEmail.authVersion,
            consumedAt: null,
            expiresAt: { $gt: now },
            $or: [
              { tokenDigest: digest(`${userByEmail._id}:verify-email:${input.token}`) },
              ...(input.token.length === 43 ? [{ tokenDigest: digest(input.token) }] : []),
            ],
          },
          { $set: { consumedAt: now } },
          { session: tx, returnDocument: 'after' },
        )
        .lean();
      invariant(current, 400, 'invalid_token');
      const user = await this.models.users
        .findOneAndUpdate(
          {
            _id: current.userId,
            status: 'pending',
            authVersion: current.authVersion,
            pendingRegistrationDigest: digest(
              `${current.userId}:pending-registration:${registrationProof}`,
            ),
            pendingRegistrationExpiresAt: { $gt: now },
          },
          {
            $set: { status: 'active', verifiedAt: now },
            $inc: { authVersion: 1, policyVersion: 1 },
            $unset: { pendingRegistrationDigest: '', pendingRegistrationExpiresAt: '' },
          },
          { session: tx, returnDocument: 'after' },
        )
        .lean();
      invariant(user, 400, 'invalid_token');
      await this.expireTokens(user._id, tx);
      const draft = this.sessions.draft(user);
      await this.models.sessions.updateOne(
        { _id: browser.session._id },
        { $set: { revokedAt: now } },
        { session: tx },
      );
      await this.models.sessions.create([draft.record], { session: tx });
      await this.audit.record(user._id, 'account.verified', user._id, tx);
      return { ...draft, account: accountDto(user) };
    });
  }
  async login(input: { email: string; password: string }, browser: BrowserContext) {
    const user = await this.models.users.findOne({ normalizedEmail: input.email }).lean();
    const credential = user
      ? await this.models.credentials.findOne({ userId: user._id }).select('+passwordHash').lean()
      : null;
    const valid = await this.passwords.verify(credential?.passwordHash, input.password);
    invariant(
      valid && user && credential && user.status === 'active' && user.verifiedAt,
      401,
      'invalid_credentials',
    );
    return this.db.transaction(async (tx) => {
      await this.sessions.lockBrowser(browser, tx);
      await this.fenceCredential(credential._id, credential.version, credential.passwordHash, tx);
      const current = await this.models.users
        .findOneAndUpdate(
          {
            _id: user._id,
            status: 'active',
            verifiedAt: { $ne: null },
            authVersion: user.authVersion,
          },
          { $inc: { policyVersion: 1 } },
          { session: tx, returnDocument: 'after' },
        )
        .lean();
      invariant(current, 401, 'invalid_credentials');
      const draft = this.sessions.draft(current);
      await this.models.sessions.updateOne(
        { _id: browser.session._id },
        { $set: { revokedAt: new Date() } },
        { session: tx },
      );
      await this.models.sessions.create([draft.record], { session: tx });
      await this.audit.record(current._id, 'session.login', draft.record._id, tx);
      return { ...draft, account: accountDto(current) };
    });
  }
  private async expireTokens(userId: string, tx: ClientSession) {
    await this.models.tokens.updateMany(
      { userId, consumedAt: null },
      { $set: { consumedAt: new Date() } },
      { session: tx },
    );
    await this.outbox.expire(userId, 'verify-email', tx);
    await this.outbox.expire(userId, 'reset-password', tx);
  }
  async resetPassword(
    input: { email: string; token: string; newPassword: string },
    browser: BrowserContext,
  ) {
    const hash = await this.passwords.hash(input.newPassword);
    const userByEmail = await this.models.users.findOne({ normalizedEmail: input.email }).lean();
    invariant(userByEmail, 400, 'invalid_token');
    await this.db.transaction(async (tx) => {
      await this.sessions.lockBrowser(browser, tx);
      const token = await this.models.tokens
        .findOneAndUpdate(
          {
            userId: userByEmail._id,
            purpose: 'reset-password',
            consumedAt: null,
            expiresAt: { $gt: new Date() },
            $or: [
              { tokenDigest: digest(`${userByEmail._id}:reset-password:${input.token}`) },
              ...(input.token.length === 43 ? [{ tokenDigest: digest(input.token) }] : []),
            ],
          },
          { $set: { consumedAt: new Date() } },
          { session: tx, returnDocument: 'after' },
        )
        .lean();
      invariant(token, 400, 'invalid_token');
      const user = await this.models.users
        .findOne({ _id: token.userId, authVersion: token.authVersion })
        .session(tx)
        .lean();
      invariant(user, 400, 'invalid_token');
      const changed = await this.models.users.updateOne(
        { _id: user._id, authVersion: token.authVersion },
        {
          $set: {
            status: user.status === 'pending' ? 'active' : user.status,
            verifiedAt: user.verifiedAt ?? new Date(),
          },
          $inc: { authVersion: 1, policyVersion: 1 },
          ...(user.status === 'pending'
            ? { $unset: { pendingRegistrationDigest: '', pendingRegistrationExpiresAt: '' } }
            : {}),
        },
        { session: tx },
      );
      invariant(changed.modifiedCount === 1, 400, 'invalid_token');
      await this.models.credentials.updateOne(
        { userId: user._id },
        { $set: { passwordHash: hash, changedAt: new Date() }, $inc: { version: 1 } },
        { session: tx },
      );
      await this.models.sessions.updateMany(
        { userId: user._id, revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { session: tx },
      );
      await this.expireTokens(user._id, tx);
      await this.audit.record(user._id, 'password.reset', user._id, tx);
    });
    return { message: 'Password changed. Sign in again.' };
  }
  async changePassword(
    context: ActorContext,
    input: { currentPassword: string; newPassword: string },
  ) {
    this.sessions.recent(context);
    const credential = await this.credentialProof(context.user._id, input.currentPassword);
    const hash = await this.passwords.hash(input.newPassword);
    await this.db.transaction(async (tx) => {
      const user = await this.sessions.lockActor(context, tx);
      await this.fenceCredential(credential._id, credential.version, credential.passwordHash, tx);
      await this.models.credentials.updateOne(
        { _id: credential._id },
        { $set: { passwordHash: hash, changedAt: new Date() }, $inc: { version: 1 } },
        { session: tx },
      );
      await this.models.users.updateOne(
        { _id: user._id },
        { $inc: { authVersion: 1 } },
        { session: tx },
      );
      await this.models.sessions.updateMany(
        { userId: user._id, revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { session: tx },
      );
      await this.expireTokens(user._id, tx);
      await this.audit.record(user._id, 'password.changed', user._id, tx);
    });
    return { message: 'Password changed. Sign in again.' };
  }
  async updateDisplayName(context: ActorContext, displayName: string): Promise<AccountDto> {
    return this.db.transaction(async (tx) => {
      const user = await this.sessions.lockActor(context, tx);
      if (user.displayName === displayName) return accountDto(user);
      const changed = await this.models.users.updateOne(
        { _id: user._id },
        { $set: { displayName } },
        { session: tx },
      );
      invariant(changed.modifiedCount === 1, 409, 'conflict');
      const updated = await this.models.users.findOne({ _id: user._id }).session(tx).lean();
      invariant(updated, 401, 'unauthorized');
      await this.audit.record(user._id, 'account.profile_updated', user._id, tx);
      return accountDto(updated);
    });
  }
  async reauthenticate(context: ActorContext, password: string) {
    const credential = await this.credentialProof(context.user._id, password);
    return this.db.transaction(async (tx) => {
      const user = await this.sessions.lockActor(context, tx);
      await this.fenceCredential(credential._id, credential.version, credential.passwordHash, tx);
      const draft = this.sessions.draft(user);
      await this.models.sessions.updateOne(
        { _id: context.session._id },
        { $set: { revokedAt: new Date() } },
        { session: tx },
      );
      await this.models.sessions.create([draft.record], { session: tx });
      return { ...draft, account: accountDto(user) };
    });
  }
  async logout(context: ActorContext, all = false) {
    await this.db.transaction(async (tx) => {
      const user = await this.sessions.lockActor(context, tx);
      if (all) await this.expireTokens(user._id, tx);
      if (all)
        await this.models.users.updateOne(
          { _id: user._id },
          { $inc: { authVersion: 1 } },
          { session: tx },
        );
      await this.models.sessions.updateMany(
        all ? { userId: user._id, revokedAt: null } : { _id: context.session._id },
        { $set: { revokedAt: new Date() } },
        { session: tx },
      );
      await this.audit.record(
        user._id,
        all ? 'session.logout_all' : 'session.logout',
        context.session._id,
        tx,
      );
    });
    return { message: 'Signed out.' };
  }
  async listSessions(context: ActorContext) {
    const rows = await this.models.sessions
      .find({
        userId: context.user._id,
        kind: 'authenticated',
        revokedAt: null,
        absoluteExpiresAt: { $gt: new Date() },
        idleExpiresAt: { $gt: new Date() },
      })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    return {
      sessions: rows.map((row) => ({
        id: row._id,
        current: row._id === context.session._id,
        createdAt: row.createdAt.toISOString(),
        absoluteExpiresAt: row.absoluteExpiresAt.toISOString(),
        idleExpiresAt: row.idleExpiresAt.toISOString(),
      })),
    };
  }
  async revokeSession(context: ActorContext, id: string) {
    await this.db.transaction(async (tx) => {
      await this.sessions.lockActor(context, tx);
      const result = await this.models.sessions.updateOne(
        { _id: id, userId: context.user._id, kind: 'authenticated' },
        { $set: { revokedAt: new Date() } },
        { session: tx },
      );
      if (!result.matchedCount) fail(404, 'not_found');
      await this.audit.record(context.user._id, 'session.revoked', id, tx);
    });
    return { message: 'Session revoked.' };
  }
  async extend(context: ActorContext) {
    return this.db.transaction(async (tx) => {
      await this.sessions.lockActor(context, tx);
      const expiresAt = new Date(
        Math.min(
          context.session.absoluteExpiresAt.getTime(),
          Date.now() + AUTHENTICATED_SESSION_IDLE_LIFETIME_MS,
        ),
      );
      await this.models.sessions.updateOne(
        { _id: context.session._id },
        { $set: { idleExpiresAt: expiresAt } },
        { session: tx },
      );
      return { idleExpiresAt: expiresAt.toISOString() };
    });
  }
}
