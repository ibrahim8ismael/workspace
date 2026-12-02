import { z } from 'zod';
import { idSchema } from './auth.js';
import { tileRectSchema } from './office.js';
import { mapVersionSchema } from '../versions.js';
import { seatIdSchema } from '../realtime/office.js';

export const deskMapScopeSchema = z.object({ mapVersion: mapVersionSchema }).strict();
export const deskClaimSchema = z.object({ seatId: seatIdSchema, claimId: idSchema }).strict();
export const deskReleaseSchema = z.object({ released: z.boolean() }).strict();

const deskLocationSchema = z.object({
  seatId: seatIdSchema,
  label: z.string().min(1).max(100),
  claimArea: tileRectSchema,
  tile: z
    .object({ tx: z.number().int().nonnegative(), ty: z.number().int().nonnegative() })
    .strict(),
});
export const officeDeskSchema = z.discriminatedUnion('status', [
  deskLocationSchema.extend({ status: z.literal('available') }).strict(),
  deskLocationSchema.extend({ status: z.literal('yours'), claimId: idSchema }).strict(),
  deskLocationSchema.extend({ status: z.literal('claimed') }).strict(),
]);
export const officeDesksSchema = deskMapScopeSchema
  .extend({
    workspaceId: idSchema,
    officeId: idSchema,
    desks: z.array(officeDeskSchema),
  })
  .strict();

export type OfficeDesk = z.infer<typeof officeDeskSchema>;
export type OfficeDesks = z.infer<typeof officeDesksSchema>;
