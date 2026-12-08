import { z } from 'zod';
import { idSchema } from './http/auth.js';

/** Existing HTTP error codes; office/media codes belong to their own protocol. */
export const httpErrorCodeSchema = z.enum([
  'already_member',
  'conflict',
  'credentials_changed',
  'csrf_rejected',
  'forbidden',
  'idempotency_conflict',
  'idempotency_key_required',
  'invalid_credentials',
  'invalid_invitation',
  'invalid_invite_link',
  'invalid_json',
  'invalid_office_layout',
  'invalid_target',
  'invalid_token',
  'invalid_workspace_id',
  'invitation_quota',
  'invite_link_changed',
  'json_required',
  'membership_conflict',
  'membership_required',
  'not_found',
  'origin_rejected',
  'owner_transfer_required',
  'password_work_limited',
  'payload_too_large',
  'rate_limited',
  'reauthentication_required',
  'request_failed',
  'role_management_forbidden',
  'role_unchanged',
  'revision_conflict',
  'ownership_conflict',
  'service_unavailable',
  'target_unavailable_or_quota',
  'unauthorized',
  'unsupported_media_type',
  'validation_failed',
  'verified_member_required',
  'weak_password',
  'workspace_full_or_unavailable',
  'workspace_full',
  'workspace_membership_revoked',
  'workspace_quota',
  'workspace_unavailable',
]);

export const officeErrorCodeSchema = z.enum([
  'office_not_ready',
  'office_in_use',
  'office_layout_managed',
  'office_layout_confirmation_required',
  'map_version_mismatch',
  'protocol_mismatch',
  'stale_epoch',
  'stale_version',
  'room_full',
  'participation_conflict',
  'seat_unavailable',
  'desk_unavailable',
  'desk_claimed',
  'desk_already_claimed',
  'seat_exit_blocked',
  'zone_unavailable',
  'meeting_locked',
  'media_unavailable',
]);
export const apiErrorCodeSchema = z.enum([
  ...httpErrorCodeSchema.options,
  ...officeErrorCodeSchema.options,
]);

export const apiErrorResponseSchema = z
  .object({
    error: z
      .object({ code: apiErrorCodeSchema, message: apiErrorCodeSchema, requestId: idSchema })
      .strict()
      .refine((value) => value.code === value.message, 'Public messages must match safe codes'),
  })
  .strict();

export type HttpErrorCode = z.infer<typeof httpErrorCodeSchema>;
