import { z } from 'zod';

export const livenessResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('api'),
  releaseSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  deployEnv: z.enum(['test', 'production']).optional(),
});

export type LivenessResponse = z.infer<typeof livenessResponseSchema>;
