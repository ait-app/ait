// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FetchAgentHistoryEntry } from "@ait/client/internal/daemon-client";
import { useAgentHistory } from "./use-agent-history";

interface HistoryPage {
  entries: FetchAgentHistoryEntry[];
  nextCursor: string | null;
  searchTruncated?: boolean;
}

const state = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
  offline: new Set<string>(),
  searchHosts: new Set<string>(),
  pages: new Map<string, HistoryPage[]>(),
  calls: [] as Array<{ serverId: string; cursor: string | null; search: string | null }>,
}));

const runtime = {
  subscribeAll: () => () => {},
  getVersion: () => 0,
  getSnapshot: (serverId: string) => ({ serverId }),
  getClient: (serverId: string) => ({
    fetchAgentHistory: async (options: { search?: string; page?: { cursor?: string } }) => {
      const cursor = options.page?.cursor ?? null;
      state.calls.push({ serverId, cursor, search: options.search ?? null });
      const pages = state.pages.get(serverId) ?? [];
      const page = (cursor ? pages[1] : pages[0]) ?? { entries: [], nextCursor: null };
      return {
        requestId: "history",
        entries: page.entries,
        pageInfo: { nextCursor: page.nextCursor, prevCursor: null, hasMore: !!page.nextCursor },
        ...(page.searchTruncated === undefined ? {} : { searchTruncated: page.searchTruncated }),
      };
    },
  }),
};

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  getHostRuntimeStore: () => runtime,
  isHostRuntimeConnected: (snapshot: { serverId: string }) => !state.offline.has(snapshot.serverId),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (value: unknown) => unknown) =>
    select({
      sessions: Object.fromEntries(
        [...state.searchHosts].map((id) => [
          id,
          { serverInfo: { features: { agentHistorySearch: true } } },
        ]),
      ),
    }),
}));

function entry(id: string, updatedAt: string): FetchAgentHistoryEntry {
  return {
    agent: {
      id,
      provider: "codex",
      status: "closed",
      createdAt: updatedAt,
      updatedAt,
      lastUserMessageAt: null,
      runtimeInfo: { provider: "codex", sessionId: null },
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
      title: id,
      cwd: "/repo",
      model: null,
      thinkingOptionId: null,
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      archivedAt: null,
      labels: {},
    },
    project: {
      projectKey: "/repo",
      projectName: "repo",
      checkout: {
        cwd: "/repo",
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    },
  } as FetchAgentHistoryEntry;
}

let queryClient: QueryClient;

function renderHistory(options: { serverId?: string | null; enabled?: boolean; search?: string }) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook((props: typeof options) => useAgentHistory(props), {
    initialProps: options,
    wrapper,
  });
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  state.hosts = [
    { serverId: "alpha", label: "Alpha laptop" },
    { serverId: "beta", label: "Beta server" },
  ];
  state.offline = new Set();
  state.searchHosts = new Set();
  state.pages = new Map();
  state.calls = [];
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

it("lists every reachable host's history with host labels and pages per host", async () => {
  state.hosts.push({ serverId: "gamma", label: "Gamma" });
  state.offline.add("gamma");
  state.pages.set("alpha", [
    { entries: [entry("a1", "2026-01-03T00:00:00.000Z")], nextCursor: "alpha-2" },
    { entries: [entry("a2", "2026-01-01T00:00:00.000Z")], nextCursor: null },
  ]);
  state.pages.set("beta", [
    { entries: [entry("b1", "2026-01-02T00:00:00.000Z")], nextCursor: null },
  ]);

  const view = renderHistory({});
  await waitFor(() => expect(view.result.current.agents).toHaveLength(2));
  expect(view.result.current.agents.map((agent) => [agent.id, agent.serverLabel])).toEqual([
    ["a1", "Alpha laptop"],
    ["b1", "Beta server"],
  ]);
  expect(state.calls.map((call) => call.serverId).sort()).toEqual(["alpha", "beta"]);
  expect(view.result.current.hasMore).toBe(true);
  expect(view.result.current.isSearchSupported).toBe(false);

  act(() => view.result.current.loadMore());
  await waitFor(() => expect(view.result.current.agents).toHaveLength(3));
  expect(state.calls.at(-1)).toEqual({ serverId: "alpha", cursor: "alpha-2", search: null });
  expect(view.result.current.hasMore).toBe(false);

  const callsBefore = state.calls.length;
  act(() => view.result.current.loadMore());
  expect(state.calls).toHaveLength(callsBefore);
});

it("refreshes on demand and does nothing while disabled", async () => {
  state.pages.set("alpha", [
    { entries: [entry("a1", "2026-01-03T00:00:00.000Z")], nextCursor: null },
  ]);
  const view = renderHistory({ serverId: " alpha " });
  await waitFor(() => expect(view.result.current.agents).toHaveLength(1));
  expect(state.calls.map((call) => call.serverId)).toEqual(["alpha"]);

  await act(() => view.result.current.refreshAll());
  expect(state.calls).toHaveLength(2);

  view.rerender({ serverId: "alpha", enabled: false });
  await act(() => view.result.current.refreshAll());
  act(() => view.result.current.loadMore());
  expect(state.calls).toHaveLength(2);
});

it("searches only when every host supports it and reports truncation", async () => {
  state.searchHosts = new Set(["alpha", "beta"]);
  state.pages.set("alpha", [
    { entries: [entry("a1", "2026-01-03T00:00:00.000Z")], nextCursor: null, searchTruncated: true },
  ]);
  const view = renderHistory({ search: "  bug  " });
  await waitFor(() => expect(view.result.current.agents).toHaveLength(1));
  expect(view.result.current.isSearchSupported).toBe(true);
  expect(view.result.current.isSearchTruncated).toBe(true);
  expect(state.calls.every((call) => call.search === "bug")).toBe(true);
});
