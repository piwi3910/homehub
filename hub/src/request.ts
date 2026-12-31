import { z } from 'zod';

/** App to hub. */
export const ClientRequest = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('change'),
    deviceId: z.string(),
    point: z.string(),
    set: z.strictObject({
      on: z.boolean().optional(),
      level: z.number().optional(),
      target: z.number().optional(),
      locked: z.boolean().optional(),
    }),
  }),
  z.object({ type: z.literal('undo'), id: z.string() }),
  z.object({ type: z.literal('answer'), id: z.string(), yes: z.boolean() }),
  z.object({ type: z.literal('ask'), text: z.string().trim().min(1).max(500) }),
  z.object({ type: z.literal('pause'), on: z.boolean() }),
  z.object({ type: z.literal('scenario'), id: z.string() }),
]);
export type ClientRequest = z.infer<typeof ClientRequest>;
