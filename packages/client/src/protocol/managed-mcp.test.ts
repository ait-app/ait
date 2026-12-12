import { expect, it } from "vitest";
import { ServerInfoStatusPayloadSchema } from "@ait/protocol/messages";
import { METHODS } from "./methods.js";
import { serverInfo } from "./messages.js";

it("negotiates managed MCP only for capable owner connections", () => {
  const method = "agent.mcp.manage.request";
  expect(METHODS[method]).toMatchObject({
    method,
    channel: 4,
    kind: "request",
    response: "agent.mcp.manage.response",
    retryAdmission: false,
  });
  const info = { server_id: "host" };
  const enabled = (methods: string[], scope?: "workspace" | "project" | "node") =>
    ServerInfoStatusPayloadSchema.parse(serverInfo(info, new Set(methods), scope).payload).features
      ?.managedMcpServers;
  expect(enabled([])).toBe(false);
  expect(enabled([method])).toBe(true);
  for (const scope of ["workspace", "project", "node"] as const)
    expect(enabled([method], scope)).toBe(false);
});
