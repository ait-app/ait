import { z } from "zod";

const sessionId = z.string().min(1).max(128);
const sdp = z
  .string()
  .min(1)
  .max(128 * 1024);
const requestId = z.string();
const iceServer = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
});

export const DesktopConfigRequest = z.object({
  type: z.literal("desktop.config.request"),
  requestId,
});
export const DesktopOfferRequest = z.object({
  type: z.literal("desktop.offer.request"),
  requestId,
  offer: sdp,
  sessionId: sessionId.optional(),
  control: z.boolean(),
});
export const DesktopCloseRequest = z.object({
  type: z.literal("desktop.close.request"),
  requestId,
  sessionId,
});

export const DesktopConfigResponse = z.object({
  type: z.literal("desktop.config.response"),
  payload: z.object({
    requestId,
    available: z.boolean(),
    control: z.boolean(),
    iceServers: z.array(iceServer),
  }),
});
export const DesktopOfferResponse = z.object({
  type: z.literal("desktop.offer.response"),
  payload: z.object({ requestId, sessionId, answer: sdp }),
});
export const DesktopCloseResponse = z.object({
  type: z.literal("desktop.close.response"),
  payload: z.object({ requestId, sessionId }),
});
