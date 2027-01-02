import { METHODS } from "@ait/client/internal/protocol/methods";
import { eventMessage, responseMessage, rpcError } from "@ait/client/internal/protocol/messages";
import type { SessionInboundMessage, SessionOutboundMessage } from "@ait/protocol/messages";

type Frame = string | Buffer;

function readEnvelope(frame: Frame): Record<string, unknown> | null {
  if (typeof frame !== "string" || !frame.startsWith("{")) return null;
  try {
    return JSON.parse(frame);
  } catch {
    return null;
  }
}

export function readClientRequest(frame: Frame): SessionInboundMessage | null {
  const envelope = readEnvelope(frame);
  if (
    envelope?.type !== "request" ||
    typeof envelope.method !== "string" ||
    typeof envelope.request_id !== "string"
  )
    return null;
  return {
    ...(typeof envelope.params === "object" ? envelope.params : {}),
    type: envelope.method,
    requestId: envelope.request_id,
  } as SessionInboundMessage;
}

// Responses carry only the correlation id. Use the same method table and
// payload conversions as the SDK, keeping the pending requests per connection.
export function createFrameReaders() {
  const pending = new Map<string, SessionInboundMessage>();
  return {
    client(frame: Frame) {
      const request = readClientRequest(frame);
      if (request && "requestId" in request && typeof request.requestId === "string")
        pending.set(request.requestId, request);
      return request;
    },
    server(frame: Frame): SessionOutboundMessage | null {
      const envelope = readEnvelope(frame);
      if (!envelope) return null;
      if (envelope.type === "event" && typeof envelope.method === "string")
        return eventMessage(envelope.method, envelope.params) as SessionOutboundMessage;
      const id = envelope.request_id;
      if (typeof id !== "string") return null;
      const request = pending.get(id);
      if (!request) return null;
      pending.delete(id);
      if (envelope.type === "error")
        return rpcError(
          id,
          request.type,
          String(envelope.code),
          String(envelope.message),
        ) as SessionOutboundMessage;
      const response = METHODS[request.type]?.response;
      if (!response || envelope.type !== "response") return null;
      return responseMessage(response, id, envelope.result, request) as SessionOutboundMessage;
    },
  };
}
