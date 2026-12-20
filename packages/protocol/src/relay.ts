import { z } from "zod";

export const RelayStatusSchema = z.object({
  serverId: z.string(),
  instanceId: z.string(),
  platform: z.string(),
  management: z
    .object({
      mode: z.enum(["external", "managed"]),
      autonomous: z.boolean().optional(),
      phase: z.string().optional(),
      binding: z
        .object({
          node_id: z.string().uuid(),
          host_id: z.string().uuid(),
          server_id: z.string().uuid(),
          grant_id: z.string().uuid(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
  status: z.object({
    online: z.boolean(),
    connecting: z.boolean(),
    epoch: z.string().nullable(),
    error: z.string().nullable(),
  }),
});
export type RelayStatus = z.infer<typeof RelayStatusSchema>;

export const RelayStatusRequestSchema = z.object({
  type: z.literal("relay.status.request"),
  requestId: z.string(),
});
const payload = RelayStatusSchema.extend({ requestId: z.string() });
export const RelayStatusResponseSchema = z.object({
  type: z.literal("relay.status.response"),
  payload,
});
