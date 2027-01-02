// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { useTaskBoard, useTaskBoardModel } from "./use-task-board";

const state = vi.hoisted(() => ({
  hosts: [{ serverId: "local", label: "Local" }],
  version: 0,
  listeners: new Set<() => void>(),
  snapshot: {
    connectionStatus: "online" as const,
    agentDirectoryStatus: "ready" as "ready" | "revalidating",
    agentDirectoryError: null,
    workspaceDirectoryError: null as string | null,
  },
  refreshDirectories: vi.fn(),
  retryConnection: vi.fn(),
}));

const runtime = {
  getSnapshot: () => state.snapshot,
  getVersion: () => state.version,
  subscribeAll: (listener: () => void) => {
    state.listeners.add(listener);
    return () => {
      state.listeners.delete(listener);
    };
  },
  acquireDirectoryDemand: () => () => {},
  refreshDirectories: state.refreshDirectories,
  retryConnection: state.retryConnection,
};

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  useHostRuntimeConnectionStatuses: () => new Map([["local", state.snapshot.connectionStatus]]),
  getHostRuntimeStore: () => runtime,
  isSharedResourceHost: () => false,
}));

afterEach(cleanup);

it("shares one task tree across the sidebar and status bar until a directory changes", () => {
  const sidebar = renderHook(useTaskBoardModel);
  const status = renderHook(useTaskBoardModel);
  const first = sidebar.result.current.roots;
  expect(status.result.current.roots).toBe(first);
  act(() => useSessionStore.getState().initializeSession("local", null));
  expect(sidebar.result.current.roots).not.toBe(first);
  expect(status.result.current.roots).toBe(sidebar.result.current.roots);
  act(() => useSessionStore.getState().clearSession("local"));
});

it("reports and retries workspace-directory failures while the agent directory stays online", () => {
  const { result } = renderHook(useTaskBoard);
  expect(result.current.unavailableHosts).toEqual([]);
  const roots = result.current.roots;

  act(() => {
    state.snapshot = { ...state.snapshot, workspaceDirectoryError: "Workspace directory failed" };
    state.version += 1;
    state.listeners.forEach((listener) => listener());
  });
  expect(result.current.unavailableHosts).toEqual(state.hosts);
  expect(result.current.allUnavailable).toBe(true);
  expect(result.current.isInitialLoad).toBe(false);
  expect(result.current.roots).toBe(roots);

  act(() => result.current.refresh());
  expect(state.refreshDirectories).toHaveBeenCalledExactlyOnceWith("local");
  expect(state.retryConnection).not.toHaveBeenCalled();

  act(() => {
    state.snapshot = { ...state.snapshot, workspaceDirectoryError: null };
    state.version += 1;
    state.listeners.forEach((listener) => listener());
  });
  expect(result.current.unavailableHosts).toEqual([]);
  expect(result.current.allUnavailable).toBe(false);
});

it("keeps the empty board while revalidating agents of an archiving workspace", () => {
  const store = useSessionStore.getState();
  const ready = state.snapshot;
  state.snapshot = { ...ready, agentDirectoryStatus: "revalidating" };
  const { result } = renderHook(useTaskBoard);
  expect(result.current.isInitialLoad).toBe(true);

  act(() => {
    store.initializeSession("local", null);
    const agent = {
      id: "agent",
      workspaceId: "ws",
      archivedAt: null,
      status: "idle",
      turn: { phase: "idle", cancellationRequestId: null },
      pendingPermissions: [],
    } as unknown as Agent;
    store.setAgents("local", new Map([[agent.id, agent]]));
    const workspace = { id: "ws", archivingAt: "2027-01-01T00:00:00Z" } as WorkspaceDescriptor;
    store.setWorkspaces("local", new Map([[workspace.id, workspace]]));
  });
  expect(result.current.roots).toEqual([]);
  expect(result.current.isInitialLoad).toBe(false);

  act(() => store.clearSession("local"));
  state.snapshot = ready;
});
