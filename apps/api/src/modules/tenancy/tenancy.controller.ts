import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  Inject,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import {
  createWorkspaceSchema,
  createInvitationSchema,
  acceptInvitationSchema,
  transferOwnershipSchema,
  idSchema,
  emptyBodySchema,
  renameWorkspaceSchema,
  updateWorkspaceMemberRoleSchema,
  workspaceListAfterSchema,
} from '@gather/contracts';
import type { CreateWorkspaceInput } from '@gather/contracts';
import type { AuthRequest } from '../identity/security/guards.js';
import { actor } from '../identity/sessions/session.service.js';
import { AbuseService } from '../identity/security/abuse.service.js';
import { ValidationPipe } from '../../platform/http/validation.pipe.js';
import { invariant } from '../../platform/http/errors.js';
import { TenancyService } from './tenancy.service.js';
import { WorkspaceGuard, OwnerOnly, WorkspaceRoles } from './policies/workspace.guard.js';

function key(request: AuthRequest) {
  const value = request.get('idempotency-key');
  invariant(value && /^[A-Za-z0-9_-]{16,100}$/.test(value), 400, 'idempotency_key_required');
  return value;
}
@Controller('workspaces')
export class WorkspacesController {
  constructor(
    @Inject(TenancyService) private readonly tenancy: TenancyService,
    @Inject(AbuseService) private readonly abuse: AbuseService,
  ) {}
  @Post()
  async create(
    @Body(new ValidationPipe(createWorkspaceSchema))
    body: CreateWorkspaceInput,
    @Req() request: AuthRequest,
  ) {
    const context = actor(request.authContext);
    await this.abuse.consume('workspace-create', context.user._id, 10, 15 * 60_000);
    return this.tenancy.create(context, body, key(request));
  }
  @Get() list(
    @Query('after', new ValidationPipe(workspaceListAfterSchema)) after: string | undefined,
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.list(actor(request.authContext), after);
  }
  @Get('owned') owned(@Req() request: AuthRequest) {
    return this.tenancy.ownedWorkspaces(actor(request.authContext));
  }
  @Delete(':workspaceId')
  @HttpCode(202)
  deleteWorkspace(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Req() request: AuthRequest,
  ) {
    key(request);
    return this.tenancy.requestWorkspaceDeletion(actor(request.authContext), id);
  }
  @Get('deletions/:deletionId')
  deletionStatus(
    @Param('deletionId', new ValidationPipe(idSchema)) id: string,
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.workspaceDeletionStatus(actor(request.authContext), id);
  }
  @Get('deletions')
  deletions(@Req() request: AuthRequest) {
    return this.tenancy.workspaceDeletions(actor(request.authContext));
  }
}
@Controller('workspaces/:workspaceId')
@UseGuards(WorkspaceGuard)
export class WorkspaceController {
  constructor(
    @Inject(TenancyService) private readonly tenancy: TenancyService,
    @Inject(AbuseService) private readonly abuse: AbuseService,
  ) {}
  @Get() get(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.get(actor(request.authContext), id);
  }
  @OwnerOnly()
  @Patch()
  rename(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Body(new ValidationPipe(renameWorkspaceSchema))
    body: { name: string; expectedRevision: number },
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.rename(actor(request.authContext), id, body, key(request));
  }
  @Get('members') members(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.members(actor(request.authContext), id);
  }
  @WorkspaceRoles('owner', 'admin')
  @Get('invitations')
  invitations(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.invitations(actor(request.authContext), id);
  }
  @WorkspaceRoles('owner', 'admin')
  @Post('invitations')
  async invite(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Body(new ValidationPipe(createInvitationSchema)) body: { email: string },
    @Req() request: AuthRequest,
  ) {
    const context = actor(request.authContext);
    await this.abuse.consume('invitation-create', id, 30, 3600_000);
    return this.tenancy.invite(context, id, body.email, key(request));
  }
  @WorkspaceRoles('owner', 'admin')
  @Delete('invitations/:invitationId')
  revokeInvitation(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Param('invitationId', new ValidationPipe(idSchema)) invitationId: string,
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.revokeInvitation(
      actor(request.authContext),
      id,
      invitationId,
      key(request),
    );
  }
  @WorkspaceRoles('owner', 'admin')
  @Delete('members/:userId')
  remove(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Param('userId', new ValidationPipe(idSchema)) userId: string,
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.remove(actor(request.authContext), id, userId, key(request));
  }
  @OwnerOnly()
  @Patch('members/:userId/role')
  updateMemberRole(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Param('userId', new ValidationPipe(idSchema)) userId: string,
    @Body(new ValidationPipe(updateWorkspaceMemberRoleSchema)) body: { role: 'admin' | 'member' },
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.updateMemberRole(
      actor(request.authContext),
      id,
      userId,
      body.role,
      key(request),
    );
  }
  @Post('leave')
  @HttpCode(200)
  leave(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Body(new ValidationPipe(emptyBodySchema)) _body: Record<string, never>,
    @Req() request: AuthRequest,
  ) {
    const context = actor(request.authContext);
    return this.tenancy.remove(context, id, context.user._id, key(request), true);
  }
  @OwnerOnly()
  @Post('transfer-ownership')
  @HttpCode(200)
  transfer(
    @Param('workspaceId', new ValidationPipe(idSchema)) id: string,
    @Body(new ValidationPipe(transferOwnershipSchema)) body: { userId: string },
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.transfer(actor(request.authContext), id, body.userId, key(request));
  }
}
@Controller('invitations')
export class InvitationAcceptanceController {
  constructor(@Inject(TenancyService) private readonly tenancy: TenancyService) {}
  @Post('accept')
  @HttpCode(200)
  accept(
    @Body(new ValidationPipe(acceptInvitationSchema)) body: { token: string },
    @Req() request: AuthRequest,
  ) {
    return this.tenancy.accept(actor(request.authContext), body.token, key(request));
  }
}
