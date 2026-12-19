// @vitest-environment jsdom
import "@/test/window-local-storage";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotView } from "@ait/protocol/bot/types";
import { useSessionStore } from "@/stores/session-store";
import { useBotDirectory } from "./use-bot-directory";

type Status = "idle" | "connecting" | "online" | "offline" | "error";

const h = vi.hoisted(() => ({
  hosts: { current: [] as { serverId: string; label: string; connections?: unknown[] }[] },
  availableHosts: {
    current: null as { serverId: string; label: string; connections?: unknown[] }[] | null,
  },
  useHostsOptions: [] as (undefined | { availableOnly?: boolean })[],
  statuses: {} as Record<string, string>,
  demands: [] as string[],
  request: vi.fn(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/runtime/host-runtime", () => {
  const runtime = {
    acquireDirectoryDemand: (serverId: string) => {
      h.demands.push(serverId);
      return () => {};
    },
    getClient: (serverId: string) => ({
      botRequest: (method: string, params: { workspaceId: string }) =>
        h.request(serverId, method, params.workspaceId),
    }),
  };
  return {
    useHosts: (options?: { availableOnly?: boolean }) => {
      h.useHostsOptions.push(options);
      return options?.availableOnly
        ? (h.availableHosts.current ?? h.hosts.current)
        : h.hosts.current;
    },
    getHostRuntimeStore: () => runtime,
    useHostRuntimeConnectionStatuses: (serverIds: string[]) =>
      new Map(serverIds.map((serverId) => [serverId, h.statuses[serverId] ?? "connecting"])),
  };
});

interface WorkspaceSeed {
  id: string;
  name: string;
  title?: string | null;
  projectDisplayName?: string;
  projectCustomName?: string | null;
  archivingAt?: string | null;
}

interface HostSeed {
  workspaces: WorkspaceSeed[];
  bots?: boolean;
  hydrated?: boolean;
  /** False while the host has not yet reported what it supports. */
  reported?: boolean;
}

function seed(sessions: Record<string, HostSeed>) {
  act(() => {
    useSessionStore.setState({
      sessions: Object.fromEntries(
        Object.entries(sessions).map(([serverId, host]) => [
          serverId,
          {
            workspaces: new Map(
              host.workspaces.map((workspace) => [
                workspace.id,
                { projectDisplayName: "ait", archivingAt: null, ...workspace },
              ]),
            ),
            serverInfo:
              host.reported === false ? null : { features: { workspaceBots: host.bots !== false } },
            hasHydratedWorkspaces: host.hydrated !== false,
          },
        ]),
      ),
    } as unknown as Partial<ReturnType<typeof useSessionStore.getState>>);
  });
}

function bot(workspaceId: string, state: BotView["state"] = { kind: "active" }): BotView {
  return {
    workspaceId,
    execution: { provider: "codex", model: "gpt", modeId: null, thinking: null },
    builtinChannelId: "00000000-0000-4000-8000-000000000000",
    state,
    createdAt: "2026-11-01T00:00:00Z",
  };
}

function answers(bots: Record<string, BotView | null | Error>) {
  h.request.mockImplementation(async (_serverId: string, _method: string, workspaceId: string) => {
    const answer = bots[workspaceId] ?? null;
    if (answer instanceof Error) throw answer;
    return { bot: answer };
  });
}

function online(...serverIds: string[]) {
  for (const serverId of serverIds) h.statuses[serverId] = "online" satisfies Status;
}

function mount(enabled = true, queryClient = new QueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(({ on }) => useBotDirectory(on), { wrapper, initialProps: { on: enabled } });
}

const initialSessions = useSessionStore.getState().sessions;
const local = { serverId: "local", label: "Studio Mac" };
const remote = { serverId: "remote", label: "Build box" };

beforeEach(() => {
  h.hosts.current = [local, remote];
  h.availableHosts.current = null;
  h.useHostsOptions.length = 0;
  h.statuses = {};
  h.demands.length = 0;
  h.request.mockReset();
});

afterEach(() => {
  cleanup();
  act(() => {
    useSessionStore.setState({ sessions: initialSessions });
  });
});

describe("useBotDirectory", () => {
  it("asks nothing while it is disabled", () => {
    online("local", "remote");
    seed({ local: { workspaces: [{ id: "w1", name: "main" }] } });
    answers({ w1: bot("w1") });
    const { result } = mount(false);

    expect(result.current.rows).toEqual([]);
    expect(h.request).not.toHaveBeenCalled();
    expect(h.demands).toEqual([]);
  });

  it("lists each host's workspaces that have a Bot, under the workspace title and project name", async () => {
    online("local", "remote");
    seed({
      local: {
        workspaces: [
          { id: "w1", name: "main", title: "  Release prep ", projectCustomName: "Ait server" },
          { id: "w2", name: "feature" },
        ],
      },
      remote: { workspaces: [{ id: "w3", name: "api", projectDisplayName: "backend" }] },
    });
    answers({ w1: bot("w1"), w3: bot("w3", { kind: "paused", reason: "user" }) });
    const { result } = mount();

    await waitFor(() => expect(result.current.status).toBe("loaded"));
    expect(
      result.current.rows.map(({ serverName, name, projectName, active }) => ({
        serverName,
        name,
        projectName,
        active,
      })),
    ).toEqual([
      { serverName: "Studio Mac", name: "Release prep", projectName: "Ait server", active: true },
      { serverName: "Build box", name: "api", projectName: "backend", active: false },
    ]);
    expect(h.request).toHaveBeenCalledWith("local", "bot.get.request", "w2");
    expect(result.current.failed).toBe(0);
    expect(h.demands).toEqual(["local", "remote"]);
  });

  it("skips hosts that are offline or do not support Bots", async () => {
    online("local", "old");
    h.hosts.current = [local, remote, { serverId: "old", label: "Old box" }];
    h.statuses.remote = "offline";
    seed({
      local: { workspaces: [{ id: "w1", name: "main" }] },
      remote: { workspaces: [{ id: "w2", name: "api" }] },
      old: { workspaces: [{ id: "w3", name: "legacy" }], bots: false },
    });
    answers({ w1: bot("w1"), w2: bot("w2"), w3: bot("w3") });
    const { result } = mount();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(result.current.status).toBe("loaded");
    expect(h.request.mock.calls.map(([serverId]) => serverId)).toEqual(["local"]);
    // The filter offers the hosts that can have Bots; the offline one is reported, not hidden.
    expect(result.current.hosts.map((host) => host.serverId)).toEqual(["local", "remote"]);
    expect(result.current.unreachable).toBe(1);
  });

  it("does not ask through a project or workspace share, which may not read Bots", async () => {
    const share = (serverId: string, shareResourceKind?: string) => ({
      serverId,
      label: "Shared box",
      connections: [
        {
          type: "accountRelay",
          center: "https://center.test",
          hostId: "h",
          shareId: serverId,
          shareResourceKind,
        },
      ],
    });
    h.hosts.current = [share("node", "node"), share("project", "project"), share("legacy")];
    online("node", "project", "legacy");
    seed({
      node: { workspaces: [{ id: "w1", name: "main" }] },
      project: { workspaces: [{ id: "w1", name: "main" }] },
      legacy: { workspaces: [{ id: "w2", name: "other" }] },
    });
    answers({ w1: bot("w1"), w2: bot("w2") });
    const { result } = mount();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(result.current).toMatchObject({ status: "loaded", failed: 0 });
    expect(h.request.mock.calls.map(([serverId]) => serverId)).toEqual(["node"]);
    expect(h.demands).toEqual(["node"]);
    expect(result.current.hosts.map((host) => host.serverId)).toEqual(["node"]);
  });

  it("keeps the other rows and counts the failure when one workspace cannot be read", async () => {
    online("local");
    h.hosts.current = [local];
    seed({
      local: {
        workspaces: [
          { id: "w1", name: "main" },
          { id: "w2", name: "guarded" },
        ],
      },
    });
    answers({ w1: bot("w1"), w2: new Error("Forbidden") });
    const { result } = mount();

    await waitFor(() => expect(result.current.failed).toBe(1));
    expect(result.current.rows.map((row) => row.workspaceId)).toEqual(["w1"]);
    expect(result.current.status).toBe("loaded");
    // One request per workspace: a refusal is not retried.
    expect(h.request.mock.calls.filter(([, , workspaceId]) => workspaceId === "w2")).toHaveLength(
      1,
    );
  });

  it("stays loading until an online host has listed its workspaces", () => {
    h.hosts.current = [local];
    online("local");
    seed({ local: { workspaces: [], hydrated: false } });
    const { result } = mount();
    expect(result.current.status).toBe("loading");

    seed({ local: { workspaces: [] } });
    expect(result.current).toMatchObject({ status: "loaded", rows: [], failed: 0 });
  });

  it("stays loading with nothing to list while another host is still connecting", () => {
    online("local");
    seed({ local: { workspaces: [] } });
    const { result, rerender } = mount();
    expect(result.current.status).toBe("loading");

    h.statuses.remote = "offline";
    rerender({ on: true });
    expect(result.current).toMatchObject({ status: "loaded", rows: [], failed: 0 });
  });

  it("stays loading while an online host has not yet reported what it supports", () => {
    h.hosts.current = [local];
    online("local");
    seed({ local: { workspaces: [], reported: false } });
    const { result } = mount();

    expect(result.current.status).toBe("loading");
  });

  it("keeps a host's Bots listed when the host drops offline, and reports it unreachable", async () => {
    online("local");
    h.hosts.current = [local];
    seed({ local: { workspaces: [{ id: "w1", name: "main" }] } });
    answers({ w1: bot("w1") });
    const { result, rerender } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(result.current.unreachable).toBe(0);

    for (const status of ["error", "connecting", "offline"]) {
      h.statuses.local = status;
      rerender({ on: true });
      expect(result.current).toMatchObject({ status: "loaded", failed: 0 });
      expect(result.current.rows.map((row) => row.workspaceId)).toEqual(["w1"]);
    }
    expect(result.current.unreachable).toBe(1);
    expect(h.request).toHaveBeenCalledTimes(1);
  });

  it("reports an unreachable host instead of an empty list it cannot vouch for", () => {
    h.hosts.current = [local];
    h.statuses.local = "offline";
    seed({ local: { workspaces: [{ id: "w1", name: "main" }] } });
    const { result } = mount();

    expect(result.current).toMatchObject({ status: "loaded", rows: [], failed: 0, unreachable: 1 });
    expect(h.request).not.toHaveBeenCalled();
  });

  it("drops a workspace's row once the workspace is being archived", async () => {
    online("local");
    h.hosts.current = [local];
    seed({ local: { workspaces: [{ id: "w1", name: "main" }] } });
    answers({ w1: bot("w1") });
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(1));

    seed({ local: { workspaces: [{ id: "w1", name: "main", archivingAt: "now" }] } });
    expect(result.current.rows).toEqual([]);
  });

  it("ignores unavailable saved hosts instead of reporting them unreachable", () => {
    online("local");
    h.availableHosts.current = [local];
    h.statuses.remote = "offline";
    seed({
      local: { workspaces: [] },
      remote: { workspaces: [], reported: false },
    });
    const { result } = mount();

    expect(h.useHostsOptions).toContainEqual({ availableOnly: true });
    expect(result.current).toMatchObject({ status: "loaded", rows: [], failed: 0, unreachable: 0 });
    expect(h.demands).toEqual(["local"]);
  });
});
