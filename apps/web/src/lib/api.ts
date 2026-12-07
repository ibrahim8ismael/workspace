import {
  acceptInvitationSchema,
  changeWorkspaceInviteLinkSchema,
  workspaceInviteLinkSchema,
  workspaceInvitePreviewSchema,
  workspaceInviteTokenBodySchema,
  removedWorkspaceMembersSchema,
  accountResponseSchema,
  apiErrorResponseSchema,
  authenticatedResponseSchema,
  changePasswordSchema,
  createWorkspaceSchema,
  renameWorkspaceSchema,
  updateWorkspaceRoomCountSchema,
  workspaceLayoutSnapshotSchema,
  saveWorkspaceLayoutSchema,
  publishWorkspaceLayoutSchema,
  updateWorkspaceMemberRoleSchema,
  createInvitationSchema,
  csrfResponseSchema,
  emptyBodySchema,
  deskMapScopeSchema,
  deskClaimSchema,
  deskReleaseSchema,
  officeDesksSchema,
  seatIdSchema,
  emailRequestSchema,
  extendSessionResponseSchema,
  idSchema,
  invitationResponseSchema,
  invitationsResponseSchema,
  loginSchema,
  messageResponseSchema,
  membersResponseSchema,
  officeMessageResponseSchema,
  officeMessagesResponseSchema,
  spaceMessagesResponseSchema,
  spaceMessageResponseSchema,
  spaceChannelIdSchema,
  type SpaceConversation,
  type SpaceMessage,
  type SpaceMessagesPage,
  registerSchema,
  reauthenticateSchema,
  renameWorkspaceResponseSchema,
  updateWorkspaceRoomCountResponseSchema,
  updateWorkspaceMemberRoleResponseSchema,
  updateProfileNameSchema,
  resetPasswordSchema,
  sendOfficeMessageSchema,
  sessionDtoSchema,
  sessionsResponseSchema,
  verifyEmailSchema,
  officeWorkspaceDetailResponseSchema,
  officeBootstrapResponseSchema,
  joinTicketRequestSchema,
  joinTicketResponseSchema,
  mediaTokenRequestSchema,
  mediaTokenResponseSchema,
  workspaceResponseSchema,
  workspacesResponseSchema,
  workspaceDeletionResponseSchema,
  workspaceDeletionStatusResponseSchema,
  workspaceDeletionsResponseSchema,
  type WorkspacesPage,
} from '@gather/contracts';
import type { AccountDto } from '@gather/contracts';
import type {
  MediaTokenRequest,
  MediaTokenResponse,
  OfficeMessage,
  SendOfficeMessage,
} from '@gather/contracts';
import { z } from 'zod';

export type SessionDto = z.infer<typeof sessionDtoSchema>;
export type WorkspaceInvitationDto = z.infer<
  typeof invitationsResponseSchema
>['invitations'][number];
export type OfficeWorkspaceDetail = z.infer<
  typeof officeWorkspaceDetailResponseSchema
>['workspace'];

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null,
    readonly outcomeUnknown = false,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

type Fetcher = typeof fetch;

export class ApiClient {
  private csrfToken: string | null = null;
  private generation = 0;
  private csrfFlight: { generation: number; promise: Promise<string> } | null = null;
  private readonly fetcher: Fetcher;

  constructor(fetcher: Fetcher = globalThis.fetch) {
    this.fetcher = fetcher.bind(globalThis);
  }

  clearSessionMemory() {
    this.clearCsrf();
  }

  private clearCsrf() {
    this.csrfToken = null;
    this.generation += 1;
    this.csrfFlight = null;
  }

  /** Apply login/reauthentication tokens only while their originating session generation is current. */
  private rotateSession(response: { csrfToken: string }, expectedGeneration: number) {
    if (expectedGeneration !== this.generation) throw new ApiError('stale_response', null, true);
    this.generation += 1;
    this.csrfFlight = null;
    this.csrfToken = response.csrfToken;
  }

  private clearSessionMemoryFor(expectedGeneration: number) {
    if (expectedGeneration !== this.generation) throw new ApiError('stale_response', null, true);
    this.clearSessionMemory();
  }

  private async body<T>(
    response: Response,
    schema: z.ZodType<T>,
    mutation = false,
    expectedGeneration?: number,
  ): Promise<T> {
    const value: unknown = await response.json().catch(() => undefined);
    if (expectedGeneration !== undefined && expectedGeneration !== this.generation)
      throw new ApiError('stale_response', response.status, mutation);
    if (!response.ok) {
      if (response.status === 401) this.clearSessionMemory();
      const parsed = apiErrorResponseSchema.safeParse(value);
      if (parsed.success && parsed.data.error.code === 'csrf_rejected') this.clearCsrf();
      throw new ApiError(
        parsed.success ? parsed.data.error.code : 'request_failed',
        response.status,
        mutation && response.status >= 500,
      );
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new ApiError('invalid_response', response.status, mutation);
    return parsed.data;
  }

  private async csrf() {
    if (this.csrfToken) return this.csrfToken;
    const generation = this.generation;
    if (this.csrfFlight?.generation === generation) return this.csrfFlight.promise;
    const promise = (async () => {
      let response: Response;
      try {
        response = await this.fetcher('/api/auth/csrf', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        });
      } catch {
        throw new ApiError('network_unavailable', null);
      }
      const result = await this.body(response, csrfResponseSchema, false, generation);
      if (generation !== this.generation) throw new ApiError('stale_response', null);
      this.csrfToken = result.csrfToken;
      return result.csrfToken;
    })();
    this.csrfFlight = { generation, promise };
    try {
      return await promise;
    } finally {
      if (this.csrfFlight?.promise === promise) this.csrfFlight = null;
    }
  }

  private async get<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const generation = this.generation;
    let response: Response;
    try {
      response = await this.fetcher(`/api${path}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      });
    } catch {
      if (signal?.aborted) throw new ApiError('request_cancelled', null);
      throw new ApiError('network_unavailable', null);
    }
    return this.body(response, schema, false, generation);
  }

  private async mutate<T>(
    path: string,
    input: unknown,
    requestSchema: z.ZodType,
    responseSchema: z.ZodType<T>,
    idempotencyKey?: string,
    signal?: AbortSignal,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST',
  ): Promise<T> {
    const parsedInput = requestSchema.safeParse(input);
    if (!parsedInput.success) throw new ApiError('validation_failed', 400);
    const generation = this.generation;
    const csrfToken = await this.csrf();
    if (generation !== this.generation) throw new ApiError('stale_response', null);
    if (signal?.aborted) throw new ApiError('request_cancelled', null);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let response: Response;
    try {
      response = await this.fetcher(`/api${path}`, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        body: JSON.stringify(parsedInput.data),
        signal,
      });
    } catch {
      throw new ApiError(signal?.aborted ? 'request_cancelled' : 'network_unavailable', null, true);
    }
    const result = await this.body(response, responseSchema, true, generation);
    if (generation !== this.generation) throw new ApiError('stale_response', null, true);
    return result;
  }

  async me(signal?: AbortSignal): Promise<AccountDto> {
    return (await this.get('/auth/me', accountResponseSchema, signal)).account;
  }

  async updateProfileName(displayName: string): Promise<AccountDto> {
    return (
      await this.mutate(
        '/auth/profile',
        { displayName },
        updateProfileNameSchema,
        accountResponseSchema,
        undefined,
        undefined,
        'PATCH',
      )
    ).account;
  }

  async workspaces(signal?: AbortSignal, after = 'first'): Promise<WorkspacesPage> {
    return this.get(
      `/workspaces?${new URLSearchParams({ after })}`,
      workspacesResponseSchema,
      signal,
    );
  }
  async deleteWorkspace(id: string, signal?: AbortSignal) {
    const parsedId = idSchema.safeParse(id);
    if (!parsedId.success) throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(parsedId.data)}`,
      {},
      emptyBodySchema,
      workspaceDeletionResponseSchema,
      `workspace-delete-${parsedId.data}`,
      signal,
      'DELETE',
    );
  }
  async workspaceDeletion(deletionId: string, signal?: AbortSignal) {
    const parsedId = idSchema.safeParse(deletionId);
    if (!parsedId.success) throw new ApiError('validation_failed', 400);
    return this.get(
      `/workspaces/deletions/${encodeURIComponent(parsedId.data)}`,
      workspaceDeletionStatusResponseSchema,
      signal,
    );
  }
  async workspaceDeletions(signal?: AbortSignal) {
    return this.get('/workspaces/deletions', workspaceDeletionsResponseSchema, signal);
  }
  async ownedWorkspaces(signal?: AbortSignal) {
    return this.get('/workspaces/owned', workspacesResponseSchema, signal);
  }

  async workspaceInvitations(
    workspaceId: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceInvitationDto[]> {
    const parsedWorkspaceId = idSchema.safeParse(workspaceId);
    if (!parsedWorkspaceId.success) throw new ApiError('validation_failed', 400);
    return (
      await this.get(
        `/workspaces/${encodeURIComponent(parsedWorkspaceId.data)}/invitations`,
        invitationsResponseSchema,
        signal,
      )
    ).invitations;
  }

  workspaceInviteLink(workspaceId: string, signal?: AbortSignal) {
    return this.get(
      `/workspaces/${encodeURIComponent(workspaceId)}/invite-link`,
      workspaceInviteLinkSchema,
      signal,
    );
  }

  changeWorkspaceInviteLink(
    workspaceId: string,
    expectedGeneration: string | null,
    action: 'issue' | 'disable',
    key: string,
    signal?: AbortSignal,
  ) {
    return this.mutate(
      `/workspaces/${encodeURIComponent(workspaceId)}/invite-link`,
      { expectedGeneration },
      changeWorkspaceInviteLinkSchema,
      workspaceInviteLinkSchema,
      key,
      signal,
      action === 'issue' ? 'PUT' : 'DELETE',
    );
  }

  removedWorkspaceMembers(workspaceId: string, after?: string, signal?: AbortSignal) {
    const query = after ? `?${new URLSearchParams({ after })}` : '';
    return this.get(
      `/workspaces/${encodeURIComponent(workspaceId)}/removed-members${query}`,
      removedWorkspaceMembersSchema,
      signal,
    );
  }

  restoreWorkspaceMember(workspaceId: string, userId: string, key: string, signal?: AbortSignal) {
    return this.mutate(
      `/workspaces/${encodeURIComponent(workspaceId)}/removed-members/${encodeURIComponent(userId)}/restore`,
      {},
      emptyBodySchema,
      messageResponseSchema,
      key,
      signal,
    );
  }

  previewWorkspaceInviteLink(token: string, signal?: AbortSignal) {
    return this.mutate(
      '/invite-links/preview',
      { token },
      workspaceInviteTokenBodySchema,
      workspaceInvitePreviewSchema,
      undefined,
      signal,
    );
  }

  acceptWorkspaceInviteLink(token: string, key: string, signal?: AbortSignal) {
    return this.mutate(
      '/invite-links/accept',
      { token },
      workspaceInviteTokenBodySchema,
      workspaceResponseSchema,
      key,
      signal,
    );
  }

  async createWorkspaceInvitation(
    workspaceId: string,
    input: unknown,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) {
    const parsedWorkspaceId = idSchema.safeParse(workspaceId);
    if (!parsedWorkspaceId.success) throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(parsedWorkspaceId.data)}/invitations`,
      input,
      createInvitationSchema,
      invitationResponseSchema,
      idempotencyKey,
      signal,
    );
  }

  async revokeWorkspaceInvitation(
    workspaceId: string,
    invitationId: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) {
    const parsedWorkspaceId = idSchema.safeParse(workspaceId);
    const parsedInvitationId = idSchema.safeParse(invitationId);
    if (!parsedWorkspaceId.success || !parsedInvitationId.success)
      throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(parsedWorkspaceId.data)}/invitations/${encodeURIComponent(parsedInvitationId.data)}`,
      {},
      emptyBodySchema,
      messageResponseSchema,
      idempotencyKey,
      signal,
      'DELETE',
    );
  }

  async workspaceDetail(id: string, signal?: AbortSignal): Promise<OfficeWorkspaceDetail> {
    const parsedId = idSchema.safeParse(id);
    if (!parsedId.success) throw new ApiError('validation_failed', 400);
    const workspace = (
      await this.get(
        `/workspaces/${encodeURIComponent(parsedId.data)}`,
        officeWorkspaceDetailResponseSchema,
        signal,
      )
    ).workspace;
    if (workspace.id !== parsedId.data) throw new ApiError('invalid_response', 200);
    return workspace;
  }

  async workspaceMembers(id: string, signal?: AbortSignal) {
    const parsedId = idSchema.safeParse(id);
    if (!parsedId.success) throw new ApiError('validation_failed', 400);
    return (
      await this.get(
        `/workspaces/${encodeURIComponent(parsedId.data)}/members`,
        membersResponseSchema,
        signal,
      )
    ).members;
  }

  renameWorkspace(id: string, input: unknown, idempotencyKey: string, signal?: AbortSignal) {
    const parsedId = idSchema.safeParse(id);
    if (!parsedId.success) throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(parsedId.data)}`,
      input,
      renameWorkspaceSchema,
      renameWorkspaceResponseSchema,
      idempotencyKey,
      signal,
      'PATCH',
    );
  }

  updateWorkspaceRoomCount(
    workspaceId: string,
    officeId: string,
    input: unknown,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) {
    const workspace = idSchema.safeParse(workspaceId);
    const office = idSchema.safeParse(officeId);
    if (!workspace.success || !office.success) throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(workspace.data)}/offices/${encodeURIComponent(office.data)}/rooms`,
      input,
      updateWorkspaceRoomCountSchema,
      updateWorkspaceRoomCountResponseSchema,
      idempotencyKey,
      signal,
      'PATCH',
    );
  }

  workspaceLayout(workspaceId: string, officeId: string, signal?: AbortSignal) {
    return this.get(
      this.workspaceLayoutPath(workspaceId, officeId),
      workspaceLayoutSnapshotSchema,
      signal,
    );
  }

  saveWorkspaceLayout(workspaceId: string, officeId: string, input: unknown, key: string) {
    return this.mutate(
      this.workspaceLayoutPath(workspaceId, officeId),
      input,
      saveWorkspaceLayoutSchema,
      workspaceLayoutSnapshotSchema,
      key,
      undefined,
      'PATCH',
    );
  }

  publishWorkspaceLayout(workspaceId: string, officeId: string, input: unknown, key: string) {
    return this.mutate(
      `${this.workspaceLayoutPath(workspaceId, officeId)}/publish`,
      input,
      publishWorkspaceLayoutSchema,
      workspaceLayoutSnapshotSchema,
      key,
    );
  }

  private workspaceLayoutPath(workspaceId: string, officeId: string) {
    const workspace = idSchema.safeParse(workspaceId);
    const office = idSchema.safeParse(officeId);
    if (!workspace.success || !office.success) throw new ApiError('validation_failed', 400);
    return `/workspaces/${encodeURIComponent(workspace.data)}/offices/${encodeURIComponent(office.data)}/layout`;
  }

  removeWorkspaceMember(workspaceId: string, userId: string, key: string, signal?: AbortSignal) {
    const workspace = idSchema.safeParse(workspaceId);
    const user = idSchema.safeParse(userId);
    if (!workspace.success || !user.success) throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(workspace.data)}/members/${encodeURIComponent(user.data)}`,
      {},
      emptyBodySchema,
      messageResponseSchema,
      key,
      signal,
      'DELETE',
    );
  }

  updateWorkspaceMemberRole(
    workspaceId: string,
    userId: string,
    input: unknown,
    key: string,
    signal?: AbortSignal,
  ) {
    const workspace = idSchema.safeParse(workspaceId);
    const user = idSchema.safeParse(userId);
    if (!workspace.success || !user.success) throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(workspace.data)}/members/${encodeURIComponent(user.data)}/role`,
      input,
      updateWorkspaceMemberRoleSchema,
      updateWorkspaceMemberRoleResponseSchema,
      key,
      signal,
      'PATCH',
    );
  }

  leaveWorkspace(workspaceId: string, key: string, signal?: AbortSignal) {
    const workspace = idSchema.safeParse(workspaceId);
    if (!workspace.success) throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(workspace.data)}/leave`,
      {},
      emptyBodySchema,
      messageResponseSchema,
      key,
      signal,
    );
  }

  transferWorkspaceOwnership(
    workspaceId: string,
    userId: string,
    key: string,
    signal?: AbortSignal,
  ) {
    const workspace = idSchema.safeParse(workspaceId);
    const user = idSchema.safeParse(userId);
    if (!workspace.success || !user.success) throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(workspace.data)}/transfer-ownership`,
      { userId: user.data },
      z.object({ userId: idSchema }).strict(),
      messageResponseSchema,
      key,
      signal,
    );
  }

  async officeMessages(workspaceId: string, officeId: string, signal?: AbortSignal) {
    return (
      await this.get(
        this.officeMessagesPath(workspaceId, officeId),
        officeMessagesResponseSchema,
        signal,
      )
    ).messages;
  }

  async sendOfficeMessage(
    workspaceId: string,
    officeId: string,
    input: SendOfficeMessage,
    signal?: AbortSignal,
  ): Promise<OfficeMessage> {
    return (
      await this.mutate(
        this.officeMessagesPath(workspaceId, officeId),
        input,
        sendOfficeMessageSchema,
        officeMessageResponseSchema,
        undefined,
        signal,
      )
    ).message;
  }

  async spaceMessages(
    workspaceId: string,
    officeId: string,
    conversation: SpaceConversation,
    signal?: AbortSignal,
    before = 'latest',
  ): Promise<SpaceMessagesPage> {
    const query = new URLSearchParams({ before });
    return this.get(
      `${this.spaceMessagesPath(workspaceId, officeId, conversation)}?${query}`,
      spaceMessagesResponseSchema,
      signal,
    );
  }

  async sendSpaceMessage(
    workspaceId: string,
    officeId: string,
    conversation: SpaceConversation,
    input: SendOfficeMessage,
    signal?: AbortSignal,
  ): Promise<SpaceMessage> {
    return (
      await this.mutate(
        this.spaceMessagesPath(workspaceId, officeId, conversation),
        input,
        sendOfficeMessageSchema,
        spaceMessageResponseSchema,
        undefined,
        signal,
      )
    ).message;
  }

  private spaceMessagesPath(
    workspaceId: string,
    officeId: string,
    conversation: SpaceConversation,
  ) {
    // Validate both route scopes before constructing the URL.
    const base = this.officeMessagesPath(workspaceId, officeId).replace(/\/messages$/, '');
    return conversation.kind === 'channel'
      ? `${base}/channels/${spaceChannelIdSchema.parse(conversation.id)}/messages`
      : `${base}/direct-messages/${encodeURIComponent(idSchema.parse(conversation.userId))}/messages`;
  }

  private officeMessagesPath(workspaceId: string, officeId: string) {
    const parsedWorkspaceId = idSchema.safeParse(workspaceId);
    const parsedOfficeId = idSchema.safeParse(officeId);
    if (!parsedWorkspaceId.success || !parsedOfficeId.success)
      throw new ApiError('validation_failed', 400);
    return `/workspaces/${encodeURIComponent(parsedWorkspaceId.data)}/offices/${encodeURIComponent(parsedOfficeId.data)}/messages`;
  }

  async officeDesks(
    workspaceId: string,
    officeId: string,
    mapVersion: string,
    signal?: AbortSignal,
  ) {
    const query = new URLSearchParams(deskMapScopeSchema.parse({ mapVersion }));
    return this.get(
      `${this.officeDesksPath(workspaceId, officeId)}?${query}`,
      officeDesksSchema,
      signal,
    );
  }

  claimOfficeDesk(
    workspaceId: string,
    officeId: string,
    mapVersion: string,
    seatId: string,
    key: string,
    signal?: AbortSignal,
  ) {
    const path = `${this.officeDesksPath(workspaceId, officeId)}/${encodeURIComponent(seatIdSchema.parse(seatId))}/claim`;
    return this.mutate(path, { mapVersion }, deskMapScopeSchema, deskClaimSchema, key, signal);
  }

  releaseOfficeDesk(
    workspaceId: string,
    officeId: string,
    mapVersion: string,
    seatId: string,
    claimId: string,
    key: string,
    signal?: AbortSignal,
  ) {
    const path = `${this.officeDesksPath(workspaceId, officeId)}/${encodeURIComponent(seatIdSchema.parse(seatId))}/claims/${idSchema.parse(claimId)}`;
    return this.mutate(
      path,
      { mapVersion },
      deskMapScopeSchema,
      deskReleaseSchema,
      key,
      signal,
      'DELETE',
    );
  }

  private officeDesksPath(workspaceId: string, officeId: string) {
    return `/workspaces/${idSchema.parse(workspaceId)}/offices/${idSchema.parse(officeId)}/desks`;
  }

  async officeBootstrap(workspaceId: string, officeId: string, signal?: AbortSignal) {
    const parsedWorkspaceId = idSchema.safeParse(workspaceId);
    const parsedOfficeId = idSchema.safeParse(officeId);
    if (!parsedWorkspaceId.success || !parsedOfficeId.success)
      throw new ApiError('validation_failed', 400);
    return this.get(
      `/workspaces/${encodeURIComponent(parsedWorkspaceId.data)}/offices/${encodeURIComponent(parsedOfficeId.data)}`,
      officeBootstrapResponseSchema,
      signal,
    );
  }

  async officeJoinTicket(
    workspaceId: string,
    officeId: string,
    input: unknown,
    signal?: AbortSignal,
  ) {
    const parsedWorkspaceId = idSchema.safeParse(workspaceId);
    const parsedOfficeId = idSchema.safeParse(officeId);
    const parsedInput = joinTicketRequestSchema.safeParse(input);
    if (!parsedWorkspaceId.success || !parsedOfficeId.success || !parsedInput.success)
      throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/workspaces/${encodeURIComponent(parsedWorkspaceId.data)}/offices/${encodeURIComponent(parsedOfficeId.data)}/join-ticket`,
      parsedInput.data,
      joinTicketRequestSchema,
      joinTicketResponseSchema,
      undefined,
      signal,
    );
  }

  async proximityMediaToken(
    conversationId: string,
    input: MediaTokenRequest,
    signal?: AbortSignal,
  ): Promise<MediaTokenResponse> {
    const parsedConversationId = idSchema.safeParse(conversationId);
    const parsedInput = mediaTokenRequestSchema.safeParse(input);
    if (!parsedConversationId.success || !parsedInput.success)
      throw new ApiError('validation_failed', 400);
    return this.mutate(
      `/conversations/${encodeURIComponent(parsedConversationId.data)}/media-token`,
      parsedInput.data,
      mediaTokenRequestSchema,
      mediaTokenResponseSchema,
      undefined,
      signal,
    );
  }

  async sessions(signal?: AbortSignal): Promise<SessionDto[]> {
    return (await this.get('/auth/sessions', sessionsResponseSchema, signal)).sessions;
  }

  async login(input: unknown, signal?: AbortSignal): Promise<AccountDto> {
    const generation = this.generation;
    const response = await this.mutate(
      '/auth/login',
      input,
      loginSchema,
      authenticatedResponseSchema,
      undefined,
      signal,
    );
    if (generation !== this.generation) throw new ApiError('stale_response', null, true);
    this.rotateSession(response, generation);
    return response.account;
  }

  async reauthenticate(input: unknown, signal?: AbortSignal): Promise<AccountDto> {
    const generation = this.generation;
    const response = await this.mutate(
      '/auth/reauthenticate',
      input,
      reauthenticateSchema,
      authenticatedResponseSchema,
      undefined,
      signal,
    );
    this.rotateSession(response, generation);
    return response.account;
  }

  register(input: unknown, signal?: AbortSignal) {
    return this.mutate(
      '/auth/register',
      input,
      registerSchema,
      messageResponseSchema,
      undefined,
      signal,
    );
  }

  verify(input: unknown, signal?: AbortSignal) {
    const generation = this.generation;
    return this.mutate(
      '/auth/verify-email',
      input,
      verifyEmailSchema,
      authenticatedResponseSchema,
      undefined,
      signal,
    ).then((response) => {
      this.rotateSession(response, generation);
      return response.account;
    });
  }

  resendVerification(input: unknown, signal?: AbortSignal) {
    return this.mutate(
      '/auth/resend-verification',
      input,
      emailRequestSchema,
      messageResponseSchema,
      undefined,
      signal,
    );
  }

  forgotPassword(input: unknown, signal?: AbortSignal) {
    return this.mutate(
      '/auth/forgot-password',
      input,
      emailRequestSchema,
      messageResponseSchema,
      undefined,
      signal,
    );
  }

  resetPassword(input: unknown, signal?: AbortSignal) {
    return this.mutate(
      '/auth/reset-password',
      input,
      resetPasswordSchema,
      messageResponseSchema,
      undefined,
      signal,
    );
  }

  createWorkspace(input: unknown, idempotencyKey: string, signal?: AbortSignal) {
    return this.mutate(
      '/workspaces',
      input,
      createWorkspaceSchema,
      workspaceResponseSchema,
      idempotencyKey,
      signal,
    );
  }

  acceptInvitation(input: unknown, idempotencyKey: string, signal?: AbortSignal) {
    return this.mutate(
      '/invitations/accept',
      input,
      acceptInvitationSchema,
      workspaceResponseSchema,
      idempotencyKey,
      signal,
    );
  }

  async logout(signal?: AbortSignal) {
    const generation = this.generation;
    await this.mutate(
      '/auth/logout',
      {},
      emptyBodySchema,
      messageResponseSchema,
      undefined,
      signal,
    );
    this.clearSessionMemoryFor(generation);
  }

  /** Pass a SessionDto returned by sessions(); its `current` flag controls local cookie-bound state cleanup. */
  async revokeSession(session: SessionDto, signal?: AbortSignal): Promise<void> {
    const parsedSession = sessionDtoSchema.safeParse(session);
    if (!parsedSession.success) throw new ApiError('validation_failed', 400);
    const generation = this.generation;
    await this.mutate(
      `/auth/sessions/${encodeURIComponent(parsedSession.data.id)}`,
      {},
      emptyBodySchema,
      messageResponseSchema,
      undefined,
      signal,
      'DELETE',
    );
    if (generation !== this.generation) throw new ApiError('stale_response', null, true);
    if (parsedSession.data.current) this.clearSessionMemoryFor(generation);
  }

  async logoutAll(signal?: AbortSignal): Promise<void> {
    const generation = this.generation;
    await this.mutate(
      '/auth/logout-all',
      {},
      emptyBodySchema,
      messageResponseSchema,
      undefined,
      signal,
    );
    this.clearSessionMemoryFor(generation);
  }

  async changePassword(input: unknown, signal?: AbortSignal): Promise<void> {
    const generation = this.generation;
    await this.mutate(
      '/auth/change-password',
      input,
      changePasswordSchema,
      messageResponseSchema,
      undefined,
      signal,
    );
    this.clearSessionMemoryFor(generation);
  }

  async extendSession(signal?: AbortSignal): Promise<string> {
    return (
      await this.mutate(
        '/auth/session/extend',
        {},
        emptyBodySchema,
        extendSessionResponseSchema,
        undefined,
        signal,
      )
    ).idleExpiresAt;
  }
}
