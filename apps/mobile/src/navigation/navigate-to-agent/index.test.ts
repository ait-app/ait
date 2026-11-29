import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigateToAgent } from "./index";

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  navigateToWorkspace: vi.fn((_input: unknown) => "/workspace-route"),
  sessions: {} as Record<string, unknown>,
}));

vi.mock("expo-router", () => ({ router: { navigate: h.navigate } }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: h.navigateToWorkspace,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: h.sessions }) },
}));

function session(input: {
  agents?: Record<string, { workspaceId?: string }>;
  agentDetails?: Record<string, { workspaceId?: string }>;
}) {
  return {
    agents: new Map(Object.entries(input.agents ?? {})),
    agentDetails: new Map(Object.entries(input.agentDetails ?? {})),
  };
}

beforeEach(() => {
  h.sessions = {};
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("navigateToAgent", () => {
  it("opens a listed agent in its workspace", () => {
    h.sessions = { local: session({ agents: { a1: { workspaceId: "ws-1" } } }) };

    expect(navigateToAgent({ serverId: "local", agentId: "a1", pin: true })).toBe(
      "/workspace-route",
    );
    expect(h.navigateToWorkspace).toHaveBeenCalledExactlyOnceWith({
      serverId: "local",
      workspaceId: "ws-1",
      target: { kind: "agent", agentId: "a1" },
      pin: true,
    });
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it("finds the workspace of an agent known only through its detail record", () => {
    h.sessions = { local: session({ agentDetails: { a2: { workspaceId: "ws-2" } } }) };

    navigateToAgent({ serverId: "local", agentId: "a2" });
    expect(h.navigateToWorkspace).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspaceId: "ws-2" }),
    );
  });

  it("uses the caller's workspace for an agent the store has not loaded yet", () => {
    navigateToAgent({ serverId: "local", agentId: "cold", workspaceId: "ws-9" });
    expect(h.navigateToWorkspace).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspaceId: "ws-9", target: { kind: "agent", agentId: "cold" } }),
    );
  });

  it.each([
    ["the host has no session", {}],
    ["the agent is unknown", { local: session({}) }],
    ["the agent has no workspace", { local: session({ agents: { a1: {} } }) }],
  ])("falls back to the host's agent route when %s", (_label, sessions) => {
    h.sessions = sessions;

    const route = navigateToAgent({ serverId: "local", agentId: "a1" });

    expect(route).toContain("local");
    expect(route).toContain("a1");
    expect(h.navigate).toHaveBeenCalledExactlyOnceWith(route);
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
  });
});
