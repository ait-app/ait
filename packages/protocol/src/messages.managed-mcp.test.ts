import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages";
import { validateWSOutboundMessage } from "./validation/ws-outbound";

const scope = { mode: "only", projectIds: ["project"] };
const summary = {
  name: "docs",
  type: "http",
  endpoint: "docs.test",
  source: "codex",
  secretKeys: ["Authorization"],
  providers: ["codex", "claude"],
};

describe("managed MCP protocol", () => {
  it.each([
    { action: "list" },
    { action: "scan" },
    { action: "import", keys: ["key"], scope },
    { action: "save", scope, name: "docs", config: { type: "http", url: "https://docs.test/mcp" } },
    { action: "save", scope, name: "docs", id: "id" },
    { action: "test", id: "id" },
    { action: "remove", id: "id" },
  ])("supports $action", (operation) => {
    const message = { type: "agent.mcp.manage.request", requestId: "request", operation };
    expect(SessionInboundMessageSchema.parse(message)).toEqual(message);
  });

  it("accepts summaries and rejects leaking a transport in a response", () => {
    const message = {
      type: "agent.mcp.manage.response",
      payload: {
        requestId: "request",
        servers: [{ ...summary, id: "id", scope }],
        candidates: [{ ...summary, key: "key", conflict: true }],
        issues: [],
      },
    };
    const envelope = { type: "session", message };
    expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
    expect(validateWSOutboundMessage(envelope)).toEqual({ success: true, data: envelope });
    Object.assign(message.payload.servers[0], { headers: { Authorization: "unexpected" } });
    expect(SessionOutboundMessageSchema.safeParse(message).success).toBe(false);
    expect(validateWSOutboundMessage(envelope).success).toBe(false);
  });
});
