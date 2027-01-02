/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { useAggregatedAgents } from "./use-aggregated-agents";

const runtime = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    hosts: [] as Array<{ serverId: string; label: string }>,
    directoryStatus: new Map<string, string>(),
    version: 0,
    demand: [] as string[],
    refreshed: [] as string[],
    listeners,
    store: {
      acquireDirectoryDemand(serverId: string) {
        state.demand.push(serverId);
        return () => {
          state.demand.splice(state.demand.indexOf(serverId), 1);
        };
      },
      async refreshDirectories(serverId: string) {
        state.refreshed.push(serverId);
      },
      subscribeAll(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getVersion: () => state.version,
      getSnapshot: (serverId: string) => {
        const agentDirectoryStatus = state.directoryStatus.get(serverId);
        return agentDirectoryStatus ? { agentDirectoryStatus } : null;
      },
    },
  };
  return state;
});

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => runtime.hosts,
  getHostRuntimeStore: () => runtime.store,
}));

function setDirectoryStatus(serverId: string, status: string): void {
  runtime.directoryStatus.set(serverId, status);
  runtime.version += 1;
  for (const listener of runtime.listeners) listener();
}

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  const at = new Date("2026-04-01T03:00:00.000Z");
  return {
    serverId: "local",
    id,
    provider: "codex",
    status: "idle",
    createdAt: at,
    updatedAt: at,
    lastUserMessageAt: null,
    lastActivityAt: at,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: `Agent ${id}`,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    ...overrides,
    turn: overrides.turn ?? { phase: "idle", cancellationRequestId: null },
  };
}

function seedAgents(serverId: string, agents: Agent[]): void {
  useSessionStore.getState().setAgents(serverId, new Map(agents.map((entry) => [entry.id, entry])));
}

const HOSTS = [
  { serverId: "local", label: "Local" },
  { serverId: "laptop", label: "Laptop" },
];

beforeEach(() => {
  runtime.hosts = HOSTS;
  runtime.directoryStatus.clear();
  runtime.version = 0;
  runtime.demand.length = 0;
  runtime.refreshed.length = 0;
  runtime.listeners.clear();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  for (const host of HOSTS) useSessionStore.getState().initializeSession(host.serverId, null);
  setDirectoryStatus("local", "ready");
  setDirectoryStatus("laptop", "ready");
});

afterEach(() => {
  cleanup();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useAggregatedAgents", () => {
  it("lists agents from every host, running first and then most recently active", () => {
    seedAgents("local", [
      agent("old", { lastActivityAt: new Date("2026-04-01T01:00:00.000Z") }),
      agent("busy", {
        lastActivityAt: new Date("2026-04-01T00:00:00.000Z"),
        turn: {
          phase: "open",
          turnId: "turn-1",
          startedAt: new Date("2026-04-01T00:00:00.000Z"),
          cancellationRequestId: null,
        },
        pendingPermissions: [{ id: "perm-1" }] as unknown as Agent["pendingPermissions"],
      }),
    ]);
    seedAgents("laptop", [
      agent("recent", { lastActivityAt: new Date("2026-04-01T02:00:00.000Z") }),
    ]);

    const { result } = renderHook(() => useAggregatedAgents());

    expect(result.current.agents.map((entry) => `${entry.serverLabel}:${entry.id}`)).toEqual([
      "Local:busy",
      "Laptop:recent",
      "Local:old",
    ]);
    expect(result.current.agents[0]).toMatchObject({
      serverId: "local",
      title: "Agent busy",
      pendingPermissionCount: 1,
    });
    expect(result.current.isInitialLoad).toBe(false);
  });

  it("hides archived agents unless asked for them", () => {
    seedAgents("local", [
      agent("live"),
      agent("gone", { archivedAt: new Date("2026-04-01T04:00:00.000Z") }),
    ]);

    const hidden = renderHook(() => useAggregatedAgents());
    expect(hidden.result.current.agents.map((entry) => entry.id)).toEqual(["live"]);

    const shown = renderHook(() => useAggregatedAgents({ includeArchived: true }));
    expect(shown.result.current.agents.map((entry) => entry.id).toSorted()).toEqual([
      "gone",
      "live",
    ]);
  });

  it("is an initial load only while a directory is loading and nothing is cached", () => {
    setDirectoryStatus("laptop", "initial_loading");
    const { result } = renderHook(() => useAggregatedAgents());
    expect(result.current.isInitialLoad).toBe(true);

    act(() => seedAgents("local", [agent("live")]));
    expect(result.current.isInitialLoad).toBe(false);

    act(() => setDirectoryStatus("laptop", "ready"));
    expect(result.current.isInitialLoad).toBe(false);
  });

  it("treats a host with no directory snapshot yet as still loading", () => {
    runtime.directoryStatus.delete("laptop");

    const { result } = renderHook(() => useAggregatedAgents());

    expect(result.current.isInitialLoad).toBe(true);
  });

  it("keeps the same list and rows when a runtime tick changes nothing", () => {
    seedAgents("local", [agent("a"), agent("b")]);
    const { result } = renderHook(() => useAggregatedAgents());
    const before = result.current.agents;

    act(() => setDirectoryStatus("local", "ready"));
    expect(result.current.agents).toBe(before);

    // One agent changes: only its row is replaced.
    act(() => seedAgents("local", [agent("a"), agent("b", { title: "Renamed" })]));
    const untouched = before.find((entry) => entry.id === "a");
    expect(result.current.agents).not.toBe(before);
    expect(result.current.agents.find((entry) => entry.id === "a")).toBe(untouched);
    expect(result.current.agents.find((entry) => entry.id === "b")?.title).toBe("Renamed");
  });

  it("does no directory work while closed and reads the latest rows on reopen", () => {
    const { result, rerender } = renderHook(
      (enabled: boolean) => useAggregatedAgents({ enabled }),
      { initialProps: false },
    );
    expect(runtime.listeners.size).toBe(0);
    act(() => seedAgents("local", [agent("late")]));
    expect(result.current.agents).toEqual([]);
    expect(runtime.demand).toEqual([]);
    rerender(true);
    expect(result.current.agents.map((entry) => entry.id)).toEqual(["late"]);
    rerender(false);
    expect(result.current.agents).toEqual([]);
    expect(runtime.listeners.size).toBe(0);
    expect(runtime.demand).toEqual([]);
  });

  it("holds directory demand on every host while mounted and refreshes them on request", () => {
    const view = renderHook(() => useAggregatedAgents());
    expect(runtime.demand.toSorted()).toEqual(["laptop", "local"]);

    view.result.current.refreshAll();
    expect(runtime.refreshed.toSorted()).toEqual(["laptop", "local"]);

    view.unmount();
    expect(runtime.demand).toEqual([]);
  });

  it("reads what is cached without asking hosts for anything when demand is off", () => {
    seedAgents("local", [agent("live")]);

    const { result } = renderHook(() => useAggregatedAgents({ demand: false }));
    result.current.refreshAll();

    expect(result.current.agents.map((entry) => entry.id)).toEqual(["live"]);
    expect(runtime.demand).toEqual([]);
    expect(runtime.refreshed).toEqual([]);
  });

  it("labels agents of a host that is no longer configured by its id", () => {
    runtime.hosts = [HOSTS[0]!];
    seedAgents("laptop", [agent("orphan", { title: undefined as unknown as string })]);

    const { result } = renderHook(() => useAggregatedAgents());

    expect(result.current.agents).toHaveLength(1);
    expect(result.current.agents[0]).toMatchObject({ serverLabel: "laptop", title: null });
  });
});
