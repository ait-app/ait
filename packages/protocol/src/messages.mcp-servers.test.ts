import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

const snapshot = {
  requestId: "r",
  providers: [
    {
      id: "claude",
      status: "ready",
      configPath: "/c.json",
      transports: ["stdio"],
      supportsCwd: false,
    },
  ],
  servers: [
    {
      name: "docs",
      type: "unknown",
      endpoint: "docs",
      secretKeys: ["TOKEN"],
      differs: false,
      cells: [{ provider: "claude", state: "unsupported" }],
    },
  ],
};

function outbound(type: string, payload: unknown) {
  return validateWSOutboundMessage({ type: "session", message: { type, payload } });
}

describe("agent.mcp requests", () => {
  const save = {
    type: "agent.mcp.save.request",
    requestId: "r",
    name: "docs",
    mode: "update",
    source: "codex",
    providers: ["claude"],
  };

  it.each([
    { type: "agent.mcp.list.request", requestId: "r" },
    { type: "agent.mcp.get.request", requestId: "r", name: "docs" },
    {
      type: "agent.mcp.set_enabled.request",
      requestId: "r",
      name: "docs",
      provider: "a-new-cli",
      enabled: false,
    },
    { ...save, config: { type: "stdio", command: "npx", env: { TOKEN: null, A: "b" } } },
    { ...save, config: { type: "http", url: "https://a", headers: { Authorization: null } } },
    { ...save, config: { type: "sse", url: "https://a" } },
    { type: "agent.mcp.remove.request", requestId: "r", name: "docs" },
  ])("accepts $type", (message) => {
    expect(SessionInboundMessageSchema.parse(message)).toEqual(message);
  });

  it.each([
    { type: "agent.mcp.list.request", requestId: "r", scope: "project" },
    { ...save, config: { type: "stdio", command: "npx", url: "https://a" } },
    { ...save, config: { type: "websocket", url: "wss://a" } },
    { ...save, mode: "replace", config: { type: "sse", url: "https://a" } },
  ])("rejects unknown keys and values in $type", (message) => {
    expect(SessionInboundMessageSchema.safeParse(message).success).toBe(false);
  });
});

describe("agent.mcp responses", () => {
  it.each(["list", "set_enabled", "save", "remove"])(
    "strips unknown keys from the %s snapshot",
    (operation) => {
      const type = `agent.mcp.${operation}.response`;
      const payload = {
        ...snapshot,
        later: true,
        providers: [{ ...snapshot.providers[0], later: true }],
        servers: [
          {
            ...snapshot.servers[0],
            env: { TOKEN: "secret" },
            cells: [{ ...snapshot.servers[0]!.cells[0], later: true }],
          },
        ],
      };

      expect(SessionOutboundMessageSchema.parse({ type, payload }).payload).toEqual(snapshot);
      const validated = outbound(type, payload);
      expect(validated).toEqual({
        success: true,
        data: { type: "session", message: { type, payload: snapshot } },
      });
    },
  );

  it.each([
    { type: "stdio", command: "npx", args: ["a"], cwd: "/w", env: { TOKEN: null } },
    { type: "http", url: "https://a", headers: { Authorization: null } },
    { type: "sse", url: "https://a" },
  ])("reads a $type definition without added keys", (config) => {
    const payload = { requestId: "r", name: "docs", provider: "claude", config };
    const validated = outbound("agent.mcp.get.response", {
      ...payload,
      config: { ...config, later: true },
    });

    expect(validated).toEqual({
      success: true,
      data: { type: "session", message: { type: "agent.mcp.get.response", payload } },
    });
  });

  it("rejects a snapshot missing a required field", () => {
    expect(outbound("agent.mcp.list.response", { requestId: "r", servers: [] }).success).toBe(
      false,
    );
  });
});
