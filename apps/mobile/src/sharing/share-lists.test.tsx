// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { HubAccountSnapshot, HubShare } from "@ait/client/internal/hub";
import type { ShareSetting } from "@ait/protocol/messages";
import { queryClient } from "@/data/query-client";
import { useHubServices } from "@/runtime/hub-service-store";
import { openableShare, useViewerShare } from "./use-viewer-share";
import { coversAgent } from "./share-scope";
import {
  useAgentShares,
  useWorkspaceShares,
  refreshOutgoingShares,
  selectIncomingShares,
  useHasAnyShares,
} from "./share-lists";

type ShareListing = Awaited<ReturnType<DaemonClient["listShares"]>>;

const state = vi.hoisted(() => ({
  hosts: [
    { serverId: "owned", label: "Workstation", connections: [{ type: "directTcp" }] },
    {
      serverId: "shared:grant",
      label: "Someone else's Host",
      connections: [{ type: "accountRelay", shareId: "grant" }],
    },
  ],
  clients: new Map<string, Pick<DaemonClient, "listShares">>(),
  offline: new Set<string>(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  useHostRuntimeIsConnected: (id: string) => !state.offline.has(id),
  isSharedResourceHost: (host: { connections: { shareId?: string }[] }) =>
    host.connections.some((connection) => connection.shareId !== undefined),
  useHostRuntimeConnectionStatuses: (serverIds: readonly string[]) =>
    new Map(
      serverIds.map((serverId) => [serverId, state.offline.has(serverId) ? "offline" : "online"]),
    ),
  getHostRuntimeStore: () => ({ getClient: (serverId: string) => state.clients.get(serverId) }),
}));

function setting(shareState: ShareSetting["state"] = "accepted"): ShareSetting {
  return {
    resourceKind: "project",
    resourceKey: "project-1",
    groupId: "group-1",
    permission: "operate",
    audience: "group",
    recipients: [],
    settingId: "setting-1",
    state: shareState,
    missingRecipients: [],
  };
}

function listing(shares: ShareSetting[]): ShareListing {
  return {
    requestId: "list-shares",
    groups: [{ groupId: "group-1", name: "Team", status: "active", myRole: "member" }],
    shares,
  };
}

function ownedHostLists(shares: ShareSetting[]) {
  const listShares = vi.fn<DaemonClient["listShares"]>().mockResolvedValue(listing(shares));
  state.clients.set("owned", { listShares });
  return listShares;
}

function incoming(shares: HubShare[]) {
  useHubServices.setState({
    snapshot: {
      state: "online",
      linkId: "link",
      centerUrl: "https://center.test/api",
      methods: [],
      shares,
    },
  });
}

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  queryClient.clear();
  useHubServices.setState({ snapshot: null });
  state.clients.clear();
  state.offline.clear();
});
afterEach(cleanup);

describe("selectIncomingShares", () => {
  it("keeps an empty fallback reference stable for Zustand selectors", () => {
    expect(selectIncomingShares(null)).toBe(selectIncomingShares(null));
    expect(selectIncomingShares({ shares: null })).toBe(selectIncomingShares({}));
  });

  it("returns the Hub share snapshot unchanged", () => {
    const shares = [{ shareId: "share-1" }] as HubShare[];
    const snapshot = { shares } as Pick<HubAccountSnapshot, "shares">;
    expect(selectIncomingShares(snapshot)).toBe(shares);
  });
});

describe("useHasAnyShares", () => {
  it("is false when nothing is shared with the user or by the user", async () => {
    const listShares = ownedHostLists([]);
    const { result } = renderHook(useHasAnyShares, { wrapper });

    await waitFor(() => expect(listShares).toHaveBeenCalledOnce());
    expect(result.current).toBe(false);
    // A Host reached through someone else's share cannot list shares of its own.
    expect(state.clients.has("shared:grant")).toBe(false);
  });

  it("is true when only the shared-with-me list has an entry", () => {
    ownedHostLists([]);
    incoming([{ shareId: "grant", hostId: "host" } as HubShare]);
    const { result } = renderHook(useHasAnyShares, { wrapper });

    expect(result.current).toBe(true);
  });

  it("is true when only the shared-by-me list has an entry", async () => {
    ownedHostLists([setting()]);
    const { result } = renderHook(useHasAnyShares, { wrapper });

    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("does not count revoked shares, daemons without sharing, or failed requests", async () => {
    const listShares = ownedHostLists([setting("revoked")]);
    const { result, rerender } = renderHook(useHasAnyShares, { wrapper });
    await waitFor(() => expect(listShares).toHaveBeenCalledOnce());
    expect(result.current).toBe(false);

    for (const error of [
      Object.assign(new Error("not implemented"), { code: "not_implemented" }),
      new Error("Timed out"),
    ]) {
      listShares.mockClear().mockRejectedValue(error);
      act(() => refreshOutgoingShares("owned"));
      await waitFor(() => expect(listShares).toHaveBeenCalledOnce());
      rerender();
      expect(result.current).toBe(false);
    }
  });

  it("follows the Host connection and later changes to the Host's shares", async () => {
    const listShares = ownedHostLists([setting()]);
    const { result, rerender } = renderHook(useHasAnyShares, { wrapper });
    await waitFor(() => expect(result.current).toBe(true));

    state.offline.add("owned");
    rerender();
    expect(result.current).toBe(false);

    state.offline.clear();
    rerender();
    await waitFor(() => expect(result.current).toBe(true));

    listShares.mockResolvedValue(listing([]));
    act(() => refreshOutgoingShares("owned"));
    await waitFor(() => expect(result.current).toBe(false));
  });
});

it("ignores presence permission until the Host enables a viewer, inbox or session", () => {
  const share = { shareId: "grant", resourceKind: "workspace", permission: "operate" } as HubShare;
  incoming([share]);
  const session = { ...share, resourceKind: "agent" as const };
  const connection = state.hosts[1]!.connections[0]!;
  const { result, rerender } = renderHook(() => useViewerShare("shared:grant"));
  expect(result.current).toBeUndefined();
  expect(openableShare(share)).toBeUndefined();
  expect(openableShare(session)).toBeUndefined();
  state.hosts = state.hosts.map((host) =>
    host.serverId === "shared:grant"
      ? { ...host, connections: [{ ...connection, sharePermission: "viewer" }] }
      : host,
  );
  rerender();
  expect(result.current).toMatchObject({ shareId: "grant", permission: "viewer" });
  expect(openableShare(share, "submitter")?.permission).toBe("submitter");
  expect(openableShare(share, "operate")).toBeUndefined();
  expect(openableShare(session, "viewer")?.permission).toBe("viewer");
  expect(openableShare(session, "collaborator")?.permission).toBe("collaborator");
  state.hosts[1]!.connections[0] = connection;
});

describe("session sharing sources", () => {
  const context = {
    workspaceId: "w1",
    projectId: "p1",
    creatorShareId: "s1",
    creatorUserId: "alex",
  };
  const workspace: ShareSetting = {
    ...setting(),
    resourceKind: "workspace",
    resourceKey: "w1",
    shareId: "s1",
    permission: "collaborator",
  };
  const direct: ShareSetting = {
    ...workspace,
    resourceKind: "agent",
    resourceKey: "a1",
    shareId: "s2",
  };
  function custom(agents: "disabled" | "own" | "all"): ShareSetting {
    return {
      ...workspace,
      permission: {
        custom: {
          agents,
          files: "view",
          terminal: "disabled",
          git: "view",
          download: false,
          control: "disabled",
          create: false,
          approve: false,
        },
      },
    };
  }
  it("matches accepted grants by scope and excludes task-only and disabled sessions", () => {
    for (const [resourceKind, resourceKey, expected] of [
      ["agent", "a1", true],
      ["agent", "other", false],
      ["workspace", "w1", true],
      ["workspace", "w2", false],
      ["project", "p1", true],
      ["project", "p2", false],
      ["node", "", true],
    ] as const) {
      expect(
        coversAgent(
          { ...workspace, resourceKind, resourceKey, permission: "viewer" },
          "a1",
          context,
        ),
      ).toBe(expected);
    }
    for (const state of ["revoked", "rejected", "pending"] as const)
      expect(coversAgent({ ...workspace, state }, "a1", context)).toBe(false);
    expect(coversAgent({ ...workspace, permission: "submitter" }, "a1", context)).toBe(false);
    expect(coversAgent(custom("disabled"), "a1", context)).toBe(false);
    expect(coversAgent(custom("all"), "a1", { workspaceId: "w1" })).toBe(true);
  });
  it("limits own sessions to the creating share and an eligible creator", () => {
    const own = custom("own");
    expect(coversAgent(own, "a1", context)).toBe(true);
    expect(coversAgent(own, "a1", { workspaceId: "w1" })).toBe(false);
    expect(coversAgent(own, "a1", { ...context, creatorShareId: "s2" })).toBe(false);
    expect(coversAgent(own, "a1", { ...context, creatorUserId: undefined })).toBe(false);
    expect(coversAgent({ ...own, audience: "members", recipients: ["mia"] }, "a1", context)).toBe(
      false,
    );
    expect(coversAgent({ ...own, audience: "members", recipients: ["alex"] }, "a1", context)).toBe(
      true,
    );
  });
  it("refreshes external changes on an open owner tab without polling once per consumer", async () => {
    vi.useFakeTimers();
    try {
      const list = ownedHostLists([workspace, direct]);
      const hook = renderHook(
        () => ({
          sources: useAgentShares("owned", "a1", context),
          banner: useAgentShares("owned", "a1"),
        }),
        { wrapper },
      );
      const advance = async (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      await advance(10);
      expect(hook.result.current.sources).toHaveLength(2);
      expect(hook.result.current.banner).toHaveLength(1);
      list.mockResolvedValue(listing([]));
      await advance(15_010);
      expect(list).toHaveBeenCalledTimes(2);
      expect(hook.result.current.sources).toHaveLength(0);
      expect(hook.result.current.banner).toHaveLength(0);
      list.mockResolvedValue(listing([workspace]));
      await advance(15_010);
      expect(hook.result.current.sources).toHaveLength(1);
      state.offline.add("owned");
      hook.rerender();
      await advance(30_010);
      expect(hook.result.current.sources).toHaveLength(0);
      expect(list).toHaveBeenCalledTimes(3);
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps single-session write warnings and visits separate from parent grants", async () => {
    const list = ownedHostLists([]);
    list.mockResolvedValue({
      ...listing([workspace, direct]),
      timelineVisits: ["s1", "s2"].map((shareId) => ({
        shareId,
        userId: "alex",
        openedAt: "2026-11-13T10:00:00Z",
      })),
    });
    const hook = renderHook(
      () => ({
        sources: useAgentShares("owned", "a1", context),
        direct: useAgentShares("owned", "a1"),
      }),
      { wrapper },
    );
    await waitFor(() => expect(hook.result.current.sources).toHaveLength(2));
    expect(hook.result.current.sources.map((row) => row.visits.length)).toEqual([0, 1]);
    expect(hook.result.current.direct.map((row) => row.setting.resourceKind)).toEqual(["agent"]);
    list.mockResolvedValue(listing([workspace]));
    await act(async () => {
      await refreshOutgoingShares("owned");
    });
    await waitFor(() => expect(hook.result.current.direct).toHaveLength(0));
    expect(hook.result.current.sources).toHaveLength(1);
  });

  it("counts every accepted grant over a workspace, and only the session in view", async () => {
    ownedHostLists([
      { ...workspace, settingId: "workspace" },
      { ...workspace, settingId: "task-only", permission: "submitter" },
      { ...workspace, settingId: "sessions-off", permission: custom("disabled").permission },
      { ...workspace, settingId: "project", resourceKind: "project", resourceKey: "p1" },
      { ...workspace, settingId: "node", resourceKind: "node", resourceKey: "" },
      { ...workspace, settingId: "pending", state: "pending" },
      { ...workspace, settingId: "rejected", state: "rejected" },
      { ...workspace, settingId: "other-workspace", resourceKey: "w2" },
      { ...direct, settingId: "session" },
      { ...direct, settingId: "other-session", resourceKey: "a2" },
    ]);
    const target = { id: "w1", projectId: "p1" };
    const hook = renderHook(
      () => ({
        inView: useWorkspaceShares("owned", target, "a1"),
        noSession: useWorkspaceShares("owned", target),
      }),
      { wrapper },
    );
    const covering = ["workspace", "task-only", "sessions-off", "project", "node"];
    const ids = (rows: { setting: ShareSetting }[]) => rows.map((row) => row.setting.settingId);
    await waitFor(() => expect(ids(hook.result.current.inView)).toEqual([...covering, "session"]));
    expect(ids(hook.result.current.noSession)).toEqual(covering);
    state.offline.add("owned");
    hook.rerender();
    expect(hook.result.current.inView).toEqual([]);
  });
});
