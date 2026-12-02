import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  idSchema,
  seatIdSchema,
  deskMapScopeSchema,
  deskClaimSchema,
  deskReleaseSchema,
  officeDesksSchema,
  joinTicketRequestSchema,
  joinTicketResponseSchema,
  officeBootstrapResponseSchema,
  publishWorkspaceLayoutSchema,
  saveWorkspaceLayoutSchema,
  workspaceLayoutSnapshotSchema,
  takeoverReferenceRequestSchema,
  takeoverReferenceResponseSchema,
  takeoverTicketRequestSchema,
  updateWorkspaceRoomCountSchema,
} from '@gather/contracts';
import type { AuthRequest } from '../identity/security/guards.js';
import { actor } from '../identity/sessions/session.service.js';
import { ValidationPipe } from '../../platform/http/validation.pipe.js';
import { invariant } from '../../platform/http/errors.js';
import { TenancyService } from '../tenancy/tenancy.service.js';
import { trustedOfficeBootstrap } from './office-map-registry.js';
import { OfficeEpochRegistry } from './office-epoch.registry.js';
import { OfficeAdmissionService } from './office-admission.service.js';
import { OfficeRuntimeService } from './runtime/office-runtime.service.js';
import type {
  JoinTicketRequest,
  PublishWorkspaceLayoutInput,
  SaveWorkspaceLayoutInput,
  TakeoverReferenceRequest,
  TakeoverTicketRequest,
} from '@gather/contracts';

function idempotencyKey(request: AuthRequest) {
  const key = request.get('idempotency-key');
  invariant(key && /^[A-Za-z0-9_-]{16,100}$/.test(key), 400, 'idempotency_key_required');
  return key;
}

function isOfficeInUse(error: unknown) {
  if (!(error instanceof HttpException)) return false;
  const response = error.getResponse();
  return (
    typeof response === 'object' &&
    response !== null &&
    'code' in response &&
    response.code === 'office_in_use'
  );
}

@Controller('workspaces/:workspaceId/offices/:officeId')
export class OfficeController {
  constructor(
    @Inject(TenancyService) private readonly tenancy: TenancyService,
    @Inject(OfficeAdmissionService) private readonly admission: OfficeAdmissionService,
    @Inject(OfficeRuntimeService) private readonly runtime: OfficeRuntimeService,
    @Inject(OfficeEpochRegistry) private readonly epochs: OfficeEpochRegistry,
  ) {}

  @Patch('rooms')
  async updateRooms(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Body(new ValidationPipe(updateWorkspaceRoomCountSchema))
    body: {
      roomCount: number;
      expectedRevision: number;
    },
    @Req() request: AuthRequest,
  ) {
    const key = idempotencyKey(request);
    const context = actor(request.authContext);
    await this.tenancy.assertOwnerOffice(context, workspaceId, officeId);
    return this.runtime.withOfficeReconfiguration(officeId, () =>
      this.tenancy.updateRoomCount(context, workspaceId, officeId, body, key),
    );
  }

  @Get('layout')
  async getLayout(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Req() request: AuthRequest,
  ) {
    const result = await this.tenancy.getWorkspaceLayout(
      actor(request.authContext),
      workspaceId,
      officeId,
    );
    return workspaceLayoutSnapshotSchema.parse(result);
  }

  @Patch('layout')
  async saveLayout(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Body(new ValidationPipe(saveWorkspaceLayoutSchema)) body: SaveWorkspaceLayoutInput,
    @Req() request: AuthRequest,
  ) {
    const result = await this.tenancy.saveWorkspaceLayout(
      actor(request.authContext),
      workspaceId,
      officeId,
      body,
      idempotencyKey(request),
    );
    return workspaceLayoutSnapshotSchema.parse(result);
  }

  @Post('layout/publish')
  @HttpCode(200)
  async publishLayout(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Body(new ValidationPipe(publishWorkspaceLayoutSchema)) body: PublishWorkspaceLayoutInput,
    @Req() request: AuthRequest,
  ) {
    const key = idempotencyKey(request);
    const context = actor(request.authContext);
    await this.tenancy.assertOwnerOffice(context, workspaceId, officeId);
    try {
      return await this.runtime.withOfficeReconfiguration(officeId, async () => {
        const { snapshot, mapChanged } = await this.tenancy.publishWorkspaceLayout(
          context,
          workspaceId,
          officeId,
          body,
          key,
        );
        if (mapChanged) this.epochs.rotate(officeId);
        return workspaceLayoutSnapshotSchema.parse(snapshot);
      });
    } catch (error) {
      if (isOfficeInUse(error)) {
        const replay = await this.tenancy.replayPublishedWorkspaceLayout(
          context,
          workspaceId,
          officeId,
          body,
          key,
        );
        if (replay) return workspaceLayoutSnapshotSchema.parse(replay);
      }
      throw error;
    }
  }

  @Get('desks')
  async desks(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Query(new ValidationPipe(deskMapScopeSchema)) query: { mapVersion: string },
    @Req() request: AuthRequest,
  ) {
    const desks = await this.tenancy.listOfficeDesks(
      actor(request.authContext),
      workspaceId,
      officeId,
      query.mapVersion,
    );
    return officeDesksSchema.parse(desks);
  }

  @Post('desks/:seatId/claim')
  @HttpCode(200)
  async claimDesk(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Param('seatId', new ValidationPipe(seatIdSchema)) seatId: string,
    @Body(new ValidationPipe(deskMapScopeSchema)) body: { mapVersion: string },
    @Req() request: AuthRequest,
  ) {
    const context = actor(request.authContext);
    const claim = await this.withDeskOwnership(workspaceId, officeId, () =>
      this.tenancy.claimOfficeDesk(
        context,
        workspaceId,
        officeId,
        body.mapVersion,
        seatId,
        idempotencyKey(request),
        (area) =>
          invariant(
            this.runtime.isActorInDeskArea(
              {
                officeId,
                workspaceId,
                mapVersion: body.mapVersion,
                officeEpoch: this.epochs.current(officeId),
              },
              { userId: context.user._id, sessionId: context.session._id },
              area,
            ),
            409,
            'outside_desk_area',
          ),
      ),
    );
    return deskClaimSchema.parse(claim);
  }

  @Delete('desks/:seatId/claims/:claimId')
  async releaseDesk(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Param('seatId', new ValidationPipe(seatIdSchema)) seatId: string,
    @Param('claimId', new ValidationPipe(idSchema)) claimId: string,
    @Body(new ValidationPipe(deskMapScopeSchema)) body: { mapVersion: string },
    @Req() request: AuthRequest,
  ) {
    const result = await this.withDeskOwnership(workspaceId, officeId, () =>
      this.tenancy.releaseOfficeDesk(
        actor(request.authContext),
        workspaceId,
        officeId,
        body.mapVersion,
        seatId,
        claimId,
        idempotencyKey(request),
      ),
    );
    return deskReleaseSchema.parse(result);
  }

  private withDeskOwnership<T>(workspaceId: string, officeId: string, action: () => Promise<T>) {
    return this.runtime.withDeskOwnership(officeId, async () => {
      const result = await action();
      const active = this.runtime.roomAccess(officeId);
      if (active?.rooms.some(({ kind }) => kind === 'private-office')) {
        const owners = await this.tenancy.officeDeskOwners(workspaceId, officeId).catch(() => null);
        this.runtime.setRoomDeskOwners(officeId, workspaceId, active.officeEpoch, owners);
      }
      return result;
    });
  }

  @Get()
  async bootstrap(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Req() request: AuthRequest,
  ) {
    const office = await this.tenancy.getOffice(actor(request.authContext), workspaceId, officeId);
    const result = trustedOfficeBootstrap(
      office._id,
      workspaceId,
      office.mapVersion,
      office.publishedLayout,
      office.publishedPreset,
    );
    invariant(result, 409, 'office_not_ready');
    return officeBootstrapResponseSchema.parse(result);
  }

  @Post('join-ticket')
  async issue(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Body(new ValidationPipe(joinTicketRequestSchema)) body: JoinTicketRequest,
    @Req() request: AuthRequest,
  ) {
    const response = await this.admission.issue(
      actor(request.authContext),
      { workspaceId, officeId },
      body,
    );
    return joinTicketResponseSchema.parse(response);
  }

  @Post('takeover-reference')
  async issueTakeoverReference(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Body(new ValidationPipe(takeoverReferenceRequestSchema)) body: TakeoverReferenceRequest,
    @Req() request: AuthRequest,
  ) {
    const response = await this.admission.issueTakeoverReference(
      actor(request.authContext),
      { workspaceId, officeId },
      body,
    );
    return takeoverReferenceResponseSchema.parse(response);
  }

  @Post('join-ticket/takeover')
  async issueTakeoverTicket(
    @Param('workspaceId', new ValidationPipe(idSchema)) workspaceId: string,
    @Param('officeId', new ValidationPipe(idSchema)) officeId: string,
    @Body(new ValidationPipe(takeoverTicketRequestSchema)) body: TakeoverTicketRequest,
    @Req() request: AuthRequest,
  ) {
    const response = await this.admission.issueTakeoverTicket(
      actor(request.authContext),
      { workspaceId, officeId },
      body,
    );
    return joinTicketResponseSchema.parse(response);
  }
}
