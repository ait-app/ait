import type { z } from "zod";
import { WSOutboundMessageSchema } from "../generated/validation/ws-outbound.aot.js";
import { ManagedMcpResponseSchema } from "../managed-mcp.js";
import type { WSOutboundMessage } from "../messages.js";

type WSOutboundValidationResult =
  | { success: true; data: WSOutboundMessage }
  | { success: false; error: z.ZodError };

interface WSOutboundGeneratedValidator {
  safeParse(input: unknown): WSOutboundValidationResult;
}

// zod-aot emits runtime JavaScript from WSOutboundMessageSchema but not its TypeScript surface.
// Protocol regression tests cover the patched compiler cases behind this boundary.
const wsOutboundValidator = WSOutboundMessageSchema as WSOutboundGeneratedValidator;

export function validateWSOutboundMessage(input: unknown): WSOutboundValidationResult {
  const parsed = wsOutboundValidator.safeParse(input);
  // The generated validator accepts unknown keys even for strict objects. Never pass
  // transport fields through an inventory response to a client cache.
  if (
    parsed.success &&
    parsed.data.type === "session" &&
    parsed.data.message.type === "agent.mcp.manage.response"
  ) {
    const inventory = ManagedMcpResponseSchema.safeParse(parsed.data.message);
    if (!inventory.success) return inventory;
    return {
      success: true,
      data: { ...parsed.data, message: inventory.data } as WSOutboundMessage,
    };
  }
  return parsed;
}
