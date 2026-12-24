import type { z } from "zod";
import { WSOutboundMessageSchema } from "../generated/validation/ws-outbound.aot.js";
import { AGENT_MCP_RESPONSE_SCHEMAS } from "../mcp-servers.js";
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
  if (!parsed.success || parsed.data.type !== "session") return parsed;
  // The generated validator keeps unknown keys. MCP definitions can carry secrets, so a field a
  // newer daemon adds to them must not reach a client.
  const schema = AGENT_MCP_RESPONSE_SCHEMAS.get(parsed.data.message.type);
  if (!schema) return parsed;
  const message = schema.safeParse(parsed.data.message);
  if (!message.success) return { success: false, error: message.error };
  return {
    success: true,
    data: { ...parsed.data, message: message.data } as WSOutboundMessage,
  };
}
