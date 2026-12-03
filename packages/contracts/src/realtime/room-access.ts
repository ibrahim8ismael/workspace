import { z } from 'zod';
import { idSchema } from '../http/auth.js';
import { OFFICE_LIMITS } from '../limits.js';
import { mapVersionSchema } from '../versions.js';
import {
  officeCommandSchema,
  publicParticipantSchema,
  seatIdSchema,
  stateVersionSchema,
  staticIdSchema,
} from './office.js';

export const roomLockSetEventSchema = officeCommandSchema(
  z
    .object({ roomId: staticIdSchema, locked: z.boolean(), expectedVersion: stateVersionSchema })
    .strict(),
);

export const roomEntryResponseEventSchema = officeCommandSchema(
  z.object({ requestId: idSchema, decision: z.enum(['approve', 'decline', 'cancel']) }).strict(),
);

export const roomAccessSchema = z
  .object({
    officeEpoch: idSchema,
    mapVersion: mapVersionSchema,
    rooms: z
      .array(
        z
          .object({
            roomId: staticIdSchema,
            label: z.string().min(1).max(80),
            kind: z.enum(['private-office', 'team-studio', 'meeting']),
            locked: z.boolean(),
            version: stateVersionSchema,
            managerParticipationId: idSchema.nullable(),
          })
          .strict(),
      )
      .max(OFFICE_LIMITS.maxWorkspaceRooms * 2),
  })
  .strict();

export const roomEntryRequestSchema = z
  .object({
    officeEpoch: idSchema,
    requestId: idSchema,
    roomId: staticIdSchema,
    roomLabel: z.string().min(1).max(80),
    requesterName: z.string().min(2).max(80),
    audience: z.enum(['requester', 'manager']),
    status: z.enum([
      'pending',
      'approved',
      'declined',
      'expired',
      'cancelled',
      'unlocked',
      'entered',
    ]),
  })
  .strict();

export const roomItemsChangeEventSchema = officeCommandSchema(
  z
    .object({
      roomId: staticIdSchema,
      action: z.enum(['place', 'clean']),
      expectedVersion: stateVersionSchema,
    })
    .strict(),
);

export const temporaryRoomItemsSchema = z
  .object({
    officeEpoch: idSchema,
    mapVersion: mapVersionSchema,
    rooms: z
      .array(
        z
          .object({
            roomId: staticIdSchema,
            seatId: seatIdSchema,
            version: stateVersionSchema,
            items: z
              .array(publicParticipantSchema.shape.position)
              .max(OFFICE_LIMITS.maxTemporaryItemsPerRoom),
          })
          .strict(),
      )
      .max(OFFICE_LIMITS.maxWorkspaceLayoutPlacements),
  })
  .strict();

export type RoomItemsChange = z.infer<typeof roomItemsChangeEventSchema>['payload'];
export type TemporaryRoomItems = z.infer<typeof temporaryRoomItemsSchema>;

export type RoomAccess = z.infer<typeof roomAccessSchema>;
export type RoomEntryRequest = z.infer<typeof roomEntryRequestSchema>;
