/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type ProjectDescriptor } from "@/stores/session-store";
import { useProjects } from "./use-projects";

interface FakeSnapshot {
  connectionStatus: string;
  agentDirectoryStatus: string;
  agentDirectoryError: string | null;
  hasEverLoadedAgentDirectory: boolean;
}

const runtime = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    hosts: [] as Array<{ serverId: string; label: string }>,
    snapshots: new Map<string, unknown>(),
    version: 0,
    demand: [] as string[],
    listeners,
    store: {
      acquireDirectoryDemand(serverId: string) {
        runtime.demand.push(serverId);
        return () => {
          runtime.demand.splice(runtime.demand.indexOf(serverId), 1);
        };
      },
      subscribeAll(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getVersion: () => runtime.version,
      getSnapshot: (serverId: string) => runtime.snapshots.get(serverId) ?? null,
    },
  };
});

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => runtime.hosts,
  getHostRuntimeStore: () => runtime.store,
  isHostRuntimeDirectoryLoading: (snapshot: FakeSnapshot | null) =>
    !snapshot || snapshot.agentDirectoryStatus === "initial_loading",
}));

function setSnapshot(serverId: string, snapshot: Partial<FakeSnapshot>): void {
  runtime.snapshots.set(serverId, {
    connectionStatus: "online",
    agentDirectoryStatus: "ready",
    agentDirectoryError: null,
    hasEverLoadedAgentDirectory: true,
    ...snapshot,
  });
  runtime.version += 1;
  for (const listener of runtime.listeners) listener();
}

function project(id: string, name: string, root: string): ProjectDescriptor {
  return {
    projectId: id,
    projectKey: `remote:github.com/${name}`,
    projectDisplayName: name,
    projectCustomName: null,
    projectRootPath: root,
    projectKind: "git",
  };
}

const HOSTS = [
  { serverId: "local", label: "Local" },
  { serverId: "laptop", label: "Laptop" },
];

beforeEach(() => {
  runtime.hosts = HOSTS;
  runtime.snapshots.clear();
  runtime.version = 0;
  runtime.demand.length = 0;
  runtime.listeners.clear();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  for (const host of HOSTS) useSessionStore.getState().initializeSession(host.serverId, null);
  setSnapshot("local", {});
  setSnapshot("laptop", {});
});

afterEach(() => {
  cleanup();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useProjects", () => {
  it("lists every host's projects and asks each host for its directory", () => {
    useSessionStore
      .getState()
      .setProjects("local", [project("prj_a", "acme/alpha", "/repo/alpha")]);
    useSessionStore.getState().setProjects("laptop", [project("prj_b", "acme/beta", "/work/beta")]);

    const view = renderHook(() => useProjects());

    expect(view.result.current.projects.map((entry) => entry.projectName).toSorted()).toEqual([
      "acme/alpha",
      "acme/beta",
    ]);
    expect(view.result.current.isLoading).toBe(false);
    expect(view.result.current.hostErrors).toEqual([]);
    expect(runtime.demand.toSorted()).toEqual(["laptop", "local"]);

    view.unmount();
    expect(runtime.demand).toEqual([]);
    expect(runtime.listeners.size).toBe(0);
  });

  it("picks up projects that arrive later", () => {
    const view = renderHook(() => useProjects());
    expect(view.result.current.projects).toEqual([]);

    act(() => {
      useSessionStore
        .getState()
        .setProjects("local", [project("prj_a", "acme/alpha", "/repo/alpha")]);
    });

    expect(view.result.current.projects.map((entry) => entry.projectName)).toEqual(["acme/alpha"]);
  });

  it("follows each host's loading state and directory errors", () => {
    const view = renderHook(() => useProjects());

    act(() => setSnapshot("laptop", { agentDirectoryStatus: "initial_loading" }));
    expect(view.result.current.isLoading).toBe(true);

    act(() =>
      setSnapshot("laptop", {
        connectionStatus: "offline",
        agentDirectoryError: "host unreachable",
      }),
    );
    expect(view.result.current.isLoading).toBe(false);
    expect(view.result.current.hostErrors).toEqual([
      { serverId: "laptop", serverName: "Laptop", message: "host unreachable" },
    ]);
  });

  it("keeps the same result when a runtime tick changes nothing it reads", () => {
    const view = renderHook(() => useProjects());
    const before = view.result.current;

    act(() => setSnapshot("local", {}));

    expect(view.result.current).toBe(before);
  });

  it("stays idle while disabled", () => {
    useSessionStore
      .getState()
      .setProjects("local", [project("prj_a", "acme/alpha", "/repo/alpha")]);

    const view = renderHook(() => useProjects({ enabled: false }));

    expect(view.result.current.projects).toEqual([]);
    expect(view.result.current.isLoading).toBe(false);
    expect(runtime.demand).toEqual([]);
    expect(runtime.listeners.size).toBe(0);
  });
});
