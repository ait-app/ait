/** @vitest-environment jsdom */
import type { ToolCallDetail } from "@ait/protocol/agent-types";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { selectTargetAgentTitle, useTargetAgentTitle } from "./use-target-agent-title";

type SessionStoreSnapshot = ReturnType<typeof useSessionStore.getState>;

/** Sessions by host, each with the titles of its agents by id. */
function sessions(hosts: Record<string, Record<string, string>>): SessionStoreSnapshot {
  const entries = Object.entries(hosts).map(([serverId, titles]) => [
    serverId,
    {
      agents: new Map(Object.entries(titles).map(([id, title]) => [id, { id, title }])),
      agentDetails: new Map(),
    },
  ]);
  return { sessions: Object.fromEntries(entries) } as unknown as SessionStoreSnapshot;
}

function call(input: Record<string, unknown>): ToolCallDetail {
  return { type: "unknown", input, output: null };
}

describe("selectTargetAgentTitle", () => {
  // The same agent id on two hosts names two different agents.
  const state = sessions({ caller: { "agt-1": "Local" }, other: { "agt-1": "Remote" } });
  const title = (input: Record<string, unknown>) =>
    selectTargetAgentTitle(state, {
      serverId: "caller",
      toolName: "mcp__ait__agent_get",
      detail: call(input),
    });

  it("looks the target up on the caller's host when the call names no host", () => {
    expect(title({ agentId: "agt-1" })).toBe("Local");
  });

  it("looks the target up on the host the call names with hostId", () => {
    expect(title({ agentId: "agt-1", hostId: "other" })).toBe("Remote");
  });

  it("shows no title for a host it has no session for, never the caller's agent", () => {
    expect(title({ agentId: "agt-1", hostId: "absent" })).toBeUndefined();
  });
});

describe("useTargetAgentTitle", () => {
  const SERVER_ID = "target-title-host";

  function setTitle(title: string) {
    useSessionStore
      .getState()
      .setAgents(SERVER_ID, new Map([["agt-1", { id: "agt-1", title } as Agent]]));
  }

  afterEach(() => {
    useSessionStore.getState().clearSession(SERVER_ID);
  });

  it.each(["shell", "mcp__ait__agent_get"])(
    "does not reparse %s input on unrelated session updates",
    (toolName) => {
      useSessionStore.getState().initializeSession(SERVER_ID, null);
      let reads = 0;
      const detail: ToolCallDetail = {
        type: "unknown",
        get input() {
          reads += 1;
          return { agentId: "agt-1" };
        },
        output: null,
      };
      const { unmount } = renderHook(() =>
        useTargetAgentTitle({ serverId: SERVER_ID, toolName, detail }),
      );
      reads = 0;
      act(() => useSessionStore.getState().setPendingPermissions(SERVER_ID, new Map()));
      expect(reads).toBe(0);
      unmount();
    },
  );

  it("follows the target agent's title as the session learns it", () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null as unknown as DaemonClient);
    const { result } = renderHook(() =>
      useTargetAgentTitle({
        serverId: SERVER_ID,
        toolName: "mcp__ait__agent_get",
        detail: call({ agentId: "agt-1" }),
      }),
    );
    expect(result.current).toBeUndefined();

    act(() => setTitle("Write the tests"));
    expect(result.current).toBe("Write the tests");

    act(() => setTitle("Renamed"));
    expect(result.current).toBe("Renamed");
  });

  it("starts and releases observation as a row gains and loses an agent target", () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    setTitle("Known title");
    const detail = call({ agentId: "agt-1" });
    const { result, rerender, unmount } = renderHook(
      ({ toolName }) => useTargetAgentTitle({ serverId: SERVER_ID, toolName, detail }),
      { initialProps: { toolName: "shell" } },
    );
    expect(result.current).toBeUndefined();
    rerender({ toolName: "mcp__ait__agent_get" });
    expect(result.current).toBe("Known title");
    act(() => setTitle("Updated title"));
    expect(result.current).toBe("Updated title");
    rerender({ toolName: "shell" });
    expect(result.current).toBeUndefined();
    unmount();
  });
});
