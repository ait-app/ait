// @vitest-environment jsdom
import "@/test/window-local-storage";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { useScheduleWorkspaces } from "./use-schedule-workspaces";

const h = vi.hoisted(() => ({
  hosts: { current: [] as { serverId: string; label: string }[] },
  demands: [] as string[],
  released: [] as string[],
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
  },
}));
vi.mock("@/runtime/host-runtime", () => {
  const runtime = {
    acquireDirectoryDemand: (serverId: string) => {
      h.demands.push(serverId);
      return () => {
        h.released.push(serverId);
      };
    },
  };
  return { useHosts: () => h.hosts.current, getHostRuntimeStore: () => runtime };
});

interface WorkspaceSeed {
  id: string;
  projectId: string;
  name: string;
  title?: string | null;
  workspaceDirectory?: string;
  archivingAt?: string | null;
}

function seed(sessions: Record<string, WorkspaceSeed[]>) {
  act(() => {
    useSessionStore.setState({
      sessions: Object.fromEntries(
        Object.entries(sessions).map(([serverId, workspaces]) => [
          serverId,
          { workspaces: new Map(workspaces.map((workspace) => [workspace.id, workspace])) },
        ]),
      ),
    } as unknown as Partial<ReturnType<typeof useSessionStore.getState>>);
  });
}

const initialSessions = useSessionStore.getState().sessions;
const local = { serverId: "local", label: "Studio Mac" };
const remote = { serverId: "remote", label: "Build box" };

beforeEach(() => {
  h.hosts.current = [local, remote];
  h.demands.length = 0;
  h.released.length = 0;
});

afterEach(() => {
  cleanup();
  act(() => {
    useSessionStore.setState({ sessions: initialSessions });
  });
});

describe("useScheduleWorkspaces", () => {
  it("lists every host's schedulable workspaces under the host's name", () => {
    seed({
      local: [
        {
          id: "w1",
          projectId: "p1",
          name: "main",
          title: "  Release prep ",
          workspaceDirectory: "/repo",
        },
        {
          id: "w2",
          projectId: "p1",
          name: "feature",
          title: "  ",
          workspaceDirectory: "/repo-feature",
        },
      ],
      remote: [{ id: "w3", projectId: "p2", name: "api", workspaceDirectory: "/srv/api" }],
    });
    const { result } = renderHook(() => useScheduleWorkspaces());

    expect(result.current).toEqual([
      {
        id: "w1",
        serverId: "local",
        serverName: "Studio Mac",
        projectId: "p1",
        name: "Release prep",
        cwd: "/repo",
      },
      {
        id: "w2",
        serverId: "local",
        serverName: "Studio Mac",
        projectId: "p1",
        name: "feature",
        cwd: "/repo-feature",
      },
      {
        id: "w3",
        serverId: "remote",
        serverName: "Build box",
        projectId: "p2",
        name: "api",
        cwd: "/srv/api",
      },
    ]);
  });

  it("leaves out workspaces being archived, ones without a directory, and unknown hosts", () => {
    seed({
      local: [
        { id: "w1", projectId: "p1", name: "going", workspaceDirectory: "/a", archivingAt: "now" },
        { id: "w2", projectId: "p1", name: "nowhere", workspaceDirectory: "" },
        { id: "w3", projectId: "p1", name: "kept", workspaceDirectory: "/c" },
      ],
      forgotten: [{ id: "w4", projectId: "p9", name: "ghost", workspaceDirectory: "/d" }],
    });
    const { result } = renderHook(() => useScheduleWorkspaces());

    expect(result.current.map((workspace) => workspace.id)).toEqual(["w3"]);
  });

  it("keeps the same list while unrelated session state changes, and follows new workspaces", () => {
    seed({ local: [{ id: "w1", projectId: "p1", name: "main", workspaceDirectory: "/repo" }] });
    const { result } = renderHook(() => useScheduleWorkspaces());
    const first = result.current;

    seed({ local: [{ id: "w1", projectId: "p1", name: "main", workspaceDirectory: "/repo" }] });
    expect(result.current).toBe(first);

    seed({
      local: [
        { id: "w1", projectId: "p1", name: "main", workspaceDirectory: "/repo" },
        { id: "w2", projectId: "p1", name: "next", workspaceDirectory: "/repo-next" },
      ],
    });
    expect(result.current.map((workspace) => workspace.id)).toEqual(["w1", "w2"]);
  });

  it("holds a directory demand per host for as long as it is mounted", () => {
    const view = renderHook(() => useScheduleWorkspaces());
    expect(h.demands).toEqual(["local", "remote"]);
    expect(h.released).toEqual([]);

    h.hosts.current = [local];
    view.rerender();
    expect(h.released).toEqual(["local", "remote"]);
    expect(h.demands).toEqual(["local", "remote", "local"]);

    view.unmount();
    expect(h.released).toEqual(["local", "remote", "local"]);
  });
});
