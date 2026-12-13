import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages";
import { validateWSOutboundMessage } from "./validation/ws-outbound";

const scope = { mode: "only", projectIds: ["project"] };
const install = {
  action: "save",
  name: "docs",
  scope,
  pluginId: "docs-v2",
  config: { type: "http", url: "https://docs.test/mcp" },
};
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
    install,
    { action: "save", scope, name: "docs", id: "id" },
    { ...install, id: "existing" },
    { action: "test", id: "id" },
    { action: "remove", id: "id" },
  ])("supports $action", (operation) => {
    const message = { type: "agent.mcp.manage.request", requestId: "request", operation };
    expect(SessionInboundMessageSchema.parse(message)).toEqual(message);
  });

  it.each([
    { ...install, config: undefined },
    { ...install, id: "existing", config: undefined },
    ...["", "-id", "id-", "a--b", "Bad", "a_b", "文", "a".repeat(65), null].map((pluginId) => ({
      ...install,
      pluginId,
    })),
  ])("rejects invalid plugin associations %o", (operation) => {
    const message = { type: "agent.mcp.manage.request", requestId: "request", operation };
    expect(SessionInboundMessageSchema.safeParse(message).success).toBe(false);
  });

  it("accepts summaries and strips unknown fields from a response", () => {
    const message = {
      type: "agent.mcp.manage.response",
      payload: {
        requestId: "request",
        servers: [
          { ...summary, id: "id", scope },
          { ...summary, id: "installed", scope, pluginId: install.pluginId },
        ],
        candidates: [{ ...summary, key: "key", conflict: true }],
        issues: [],
      },
    };
    const envelope = { type: "session", message };
    expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
    expect(validateWSOutboundMessage(envelope)).toEqual({ success: true, data: envelope });

    const leaking = structuredClone(message);
    Object.assign(leaking.payload.servers[0]!, {
      headers: { Authorization: "unexpected" },
      lastTestedAt: 1,
    });
    Object.assign(leaking.payload.servers[0]!.scope, { future: true });
    const result = validateWSOutboundMessage({ type: "session", message: leaking });
    expect(result).toEqual({ success: true, data: envelope });
    expect(JSON.stringify(result)).not.toContain("unexpected");
    expect(SessionOutboundMessageSchema.parse(leaking)).toEqual(message);
  });

  it("rejects a response missing a required field", () => {
    const message = {
      type: "agent.mcp.manage.response",
      payload: { requestId: "request", servers: [{ ...summary, id: "id" }] },
    };
    expect(SessionOutboundMessageSchema.safeParse(message).success).toBe(false);
    expect(validateWSOutboundMessage({ type: "session", message }).success).toBe(false);
  });
});
