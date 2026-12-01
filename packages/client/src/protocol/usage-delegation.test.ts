import { expect, it } from "vitest";
import { WSOutboundMessageSchema } from "@ait/protocol/messages";
import { validateWSOutboundMessage } from "@ait/protocol/validation/ws-outbound";
import { METHODS } from "./methods.js";
import { responseMessage } from "./messages.js";

it("routes directed quota reads through the available split connection and preserves unknown health", () => {
  const method = METHODS["provider.usage.get.request"];
  expect(method).toEqual({
    method: "provider.usage.get.request",
    kind: "request",
    channel: 4,
    response: "provider.usage.get.response",
  });
  const result = {
    provider: "antigravity",
    model: "exact-model",
    cwd: "/workspace",
    scope: "workspace",
    mapping: { status: "unknown", poolIds: [], source: null },
    health: { status: "unknown", reason: "quota_unavailable" },
    fetchedAt: null,
    freshness: { status: "unknown", ageSeconds: null, nextRefreshAt: null },
    pools: [],
    unmappedWindows: [],
  };
  const message = responseMessage(method!.response!, "quota", result, {});
  const envelope = { type: "session", message };
  expect(WSOutboundMessageSchema.parse(envelope)).toEqual(envelope);
  expect(validateWSOutboundMessage(envelope)).toEqual({ success: true, data: envelope });
  expect(message).toEqual({
    type: "provider.usage.get.response",
    payload: { ...result, requestId: "quota" },
  });
});
