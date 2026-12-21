import { describe, expect, it } from "vitest";
import { resolveScheduleWorkspaceLink } from "./schedule-workspace-link";

const open = new Map([
  ["host:ws-schedule", "Schedule home"],
  ["host:ws-agent", "Agent home"],
]);
const agents = new Map([["host:agent-1", {}]]);
const agentWorkspaces = new Map([["host:agent-1", "ws-agent"]]);
const agentTarget = { type: "agent" as const, agentId: "agent-1" };
const newAgentTarget = { type: "new-agent" as const, config: { provider: "codex" } };

describe("resolveScheduleWorkspaceLink", () => {
  it("prefers the schedule's own open workspace", () => {
    expect(
      resolveScheduleWorkspaceLink(
        { serverId: "host", workspaceId: "ws-schedule", target: agentTarget },
        agents,
        agentWorkspaces,
        open,
      ),
    ).toEqual({ workspaceId: "ws-schedule", targetAgentId: "agent-1" });
  });

  it("falls back to the target session's workspace", () => {
    expect(
      resolveScheduleWorkspaceLink(
        { serverId: "host", workspaceId: "ws-archived", target: agentTarget },
        agents,
        agentWorkspaces,
        open,
      ),
    ).toEqual({ workspaceId: "ws-agent", targetAgentId: "agent-1" });
  });

  it("finds nothing for a schedule that only kept a directory", () => {
    expect(
      resolveScheduleWorkspaceLink(
        { serverId: "host", workspaceId: null, target: newAgentTarget },
        agents,
        agentWorkspaces,
        open,
      ),
    ).toEqual({ workspaceId: null, targetAgentId: null });
  });

  it("drops a target session that no longer exists", () => {
    expect(
      resolveScheduleWorkspaceLink(
        { serverId: "host", workspaceId: "ws-schedule", target: agentTarget },
        new Map(),
        new Map(),
        open,
      ),
    ).toEqual({ workspaceId: "ws-schedule", targetAgentId: null });
  });
});
