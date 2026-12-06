import { describe, expect, it } from "vitest";
import { WORKSPACE_MANAGER_AGENT_LABEL } from "@ait/protocol/agent-labels";
import type { Agent } from "@/stores/session-store";
import { isWorkspaceRootAgent } from "@/subagents/policies";
import {
  buildWorkspaceManagerCreateRequest,
  selectWorkspaceManagerAgent,
  WORKSPACE_MANAGER_AGENT_TITLE,
} from "./manager-agent";

const MANAGER_LABELS = { [WORKSPACE_MANAGER_AGENT_LABEL]: "true" };

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    workspaceId: "ws-1",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    archivedAt: null,
    parentAgentId: null,
    labels: MANAGER_LABELS,
    ...overrides,
  } as Agent;
}

function byId(...agents: Agent[]): Map<string, Agent> {
  return new Map(agents.map((entry) => [entry.id, entry]));
}

describe("selectWorkspaceManagerAgent", () => {
  it("picks the newest live manager of the workspace", () => {
    const older = agent("older");
    const newer = agent("newer", { createdAt: new Date("2026-12-02T00:00:00Z") });

    expect(selectWorkspaceManagerAgent(byId(older, newer), "ws-1")?.id).toBe("newer");
  });

  it("ignores archived managers, other workspaces and ordinary agents", () => {
    const agents = byId(
      agent("archived", { archivedAt: new Date("2026-12-03T00:00:00Z") }),
      agent("elsewhere", { workspaceId: "ws-2" }),
      agent("ordinary", { labels: {} }),
    );

    expect(selectWorkspaceManagerAgent(agents, "ws-1")).toBeNull();
  });
});

describe("buildWorkspaceManagerCreateRequest", () => {
  it("labels the agent and passes only the chosen settings", () => {
    const request = buildWorkspaceManagerCreateRequest({
      workspaceId: "ws-1",
      cwd: "/repo",
      execution: { provider: "codex", model: "gpt-5", modeId: null, thinking: "high" },
      idempotencyKey: "key-1",
    });

    expect(request).toEqual({
      idempotencyKey: "key-1",
      workspaceId: "ws-1",
      config: {
        provider: "codex",
        cwd: "/repo",
        title: WORKSPACE_MANAGER_AGENT_TITLE,
        model: "gpt-5",
        thinkingOptionId: "high",
      },
      labels: MANAGER_LABELS,
    });
  });
});

describe("isWorkspaceRootAgent", () => {
  it("never treats the manager as a root agent tab", () => {
    expect(isWorkspaceRootAgent(agent("manager"), undefined)).toBe(false);
    expect(isWorkspaceRootAgent(agent("plain", { labels: {} }), undefined)).toBe(true);
  });
});

describe("workspace manager tab target", () => {
  it("keeps only the settings view and uses its kind as the singleton tab id", async () => {
    const { buildDeterministicWorkspaceTabId, normalizeWorkspaceTabTarget } =
      await import("@/workspace-tabs/identity");

    expect(
      normalizeWorkspaceTabTarget({ kind: "workspace_manager", view: "other" } as never),
    ).toEqual({ kind: "workspace_manager" });
    expect(normalizeWorkspaceTabTarget({ kind: "workspace_manager", view: "settings" })).toEqual({
      kind: "workspace_manager",
      view: "settings",
    });
    expect(buildDeterministicWorkspaceTabId({ kind: "workspace_manager" })).toBe(
      "workspace_manager",
    );
  });
});
