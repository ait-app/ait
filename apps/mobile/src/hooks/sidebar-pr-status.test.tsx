// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CheckoutPrStatusPayload } from "@/git/pr-status";
import { usePrPaneData } from "@/git/pull-request-panel/use-data";
import { checkoutPrStatusQueryKey } from "@/git/query-keys";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { seedSessionWorkspaces } from "@/test/seed-session";
import { createSidebarWorkspaceEntry } from "./sidebar-workspaces-view-model";
import { useSidebarWorkspaceEntries } from "./use-sidebar-workspace-entries";

vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false });
});
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: vi.fn(), removeItem: vi.fn() },
}));

const serverId = "host";
const cwd = "/repo/feature";
const pr = {
  url: "https://github.com/acme/repo/pull/42",
  number: 42,
  title: "Feature",
  state: "open",
  baseRefName: "main",
  headRefName: "feature",
  isMerged: false,
};
const workspace: WorkspaceDescriptor = {
  id: "workspace",
  projectId: "project",
  projectDisplayName: "Repo",
  projectRootPath: "/repo",
  workspaceDirectory: cwd,
  projectKind: "git",
  workspaceKind: "worktree",
  name: "feature",
  status: "done",
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: null,
  scripts: [],
  gitRuntime: { currentBranch: "feature" },
  githubRuntime: { pullRequest: pr },
};
const placement = createSidebarWorkspaceEntry({ serverId, workspace });
const placements = [placement];
const queryClient = new QueryClient();
const key = checkoutPrStatusQueryKey(serverId, cwd);
const merged = { ...pr, state: "merged", isMerged: true };

function payload(
  change: Partial<NonNullable<CheckoutPrStatusPayload["status"]>> | null,
): CheckoutPrStatusPayload {
  return {
    cwd,
    status: change && {
      ...pr,
      forge: "github",
      isDraft: false,
      mergeable: "UNKNOWN",
      checks: [],
      ...change,
    },
    forge: "github",
    githubFeaturesEnabled: true,
    authState: "authenticated",
    error: null,
    requestId: "refresh",
  };
}

beforeEach(() => {
  useSessionStore.getState().initializeSession(serverId, null);
  seedSessionWorkspaces(serverId, new Map([[workspace.id, workspace]]));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useCreateFlowStore.getState().clearAll();
  useSessionStore.getState().clearSession(serverId);
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function renderSides() {
  return renderHook(
    () => ({
      badge: useSidebarWorkspaceEntries(placements).get(placement.workspaceKey)?.prHint,
      pane: usePrPaneData({ serverId, cwd }).data,
    }),
    { wrapper },
  );
}

function renderSidebar() {
  return renderHook(
    (enabled: boolean) =>
      useSidebarWorkspaceEntries(placements, enabled).get(placement.workspaceKey),
    { initialProps: true, wrapper },
  );
}

it.each(["merged", "closed"])(
  "keeps both sides at %s when a directory update still carries the open PR",
  async (state) => {
    const { result } = renderSides();
    expect(result.current.badge?.state).toBe("open");
    act(() => {
      queryClient.setQueryData(key, payload({ state, isMerged: state === "merged" }));
    });
    await waitFor(() => expect(result.current.pane?.state).toBe(state));
    expect(result.current.badge?.state).toBe(result.current.pane?.state);
    act(() => {
      useSessionStore.getState().mergeWorkspaces(serverId, [{ ...workspace, name: "Renamed" }]);
    });
    expect(result.current.badge?.state).toBe(state);
  },
);

it("keeps the same PR visible on both sides throughout a refresh", async () => {
  queryClient.setQueryData(key, payload(merged));
  const { result } = renderSides();
  const refresh = Promise.withResolvers<CheckoutPrStatusPayload>();
  let request: Promise<CheckoutPrStatusPayload>;
  act(() => {
    void queryClient.invalidateQueries({ queryKey: key, refetchType: "none" });
    request = queryClient.fetchQuery({ queryKey: key, queryFn: () => refresh.promise });
  });
  expect(result.current.pane?.state).toBe("merged");
  expect(result.current.badge?.state).toBe("merged");
  await act(async () => {
    refresh.resolve(payload(null));
    await request;
  });
  await waitFor(() => expect(result.current.pane).toBeNull());
  expect(result.current.badge).toBeNull();
});

it("updates a reused row on a directory change before opening the checkout", () => {
  const { result } = renderSidebar();
  act(() => {
    useSessionStore
      .getState()
      .mergeWorkspaces(serverId, [{ ...workspace, githubRuntime: { pullRequest: merged } }]);
  });
  expect(result.current?.prHint?.state).toBe("merged");
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
});

it("shows a draft consistently until the checkout reports it ready for review", async () => {
  const draft = { ...pr, isDraft: true };
  useSessionStore
    .getState()
    .mergeWorkspaces(serverId, [{ ...workspace, githubRuntime: { pullRequest: draft } }]);
  queryClient.setQueryData(key, payload(draft));
  const { result } = renderSides();
  expect(result.current.pane?.state).toBe("draft");
  expect(result.current.badge?.state).toBe(result.current.pane?.state);
  act(() => {
    queryClient.setQueryData(key, payload({ isDraft: false }));
  });
  await waitFor(() => expect(result.current.pane?.state).toBe("open"));
  expect(result.current.badge?.state).toBe("open");
});

it("observes existing checkout data without opening queries or crossing hosts and directories", () => {
  const { result, rerender } = renderSidebar();
  const first = result.current;
  act(() => {
    queryClient.setQueryData(checkoutPrStatusQueryKey("other", cwd), payload(merged));
    queryClient.setQueryData(checkoutPrStatusQueryKey(serverId, "/other"), payload(merged));
  });
  expect(result.current).toBe(first);
  act(() => {
    queryClient.setQueryData(
      key,
      payload({ checks: [{ name: "build", status: "pending", url: null }] }),
    );
  });
  expect(result.current?.prHint?.checks?.[0]?.status).toBe("pending");
  expect(queryClient.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(0);
  rerender(false);
  act(() => {
    queryClient.setQueryData(key, payload(null));
  });
  expect(result.current?.prHint?.number).toBe(42);
  rerender(true);
  expect(result.current?.prHint).toBeNull();
  act(() => queryClient.removeQueries({ queryKey: key }));
  expect(result.current?.prHint?.number).toBe(42);
});

it("keeps the directory summary after a failed checkout read", () => {
  queryClient.setQueryData(key, {
    ...payload(null),
    error: { code: "UNKNOWN", message: "offline" },
  });
  const { result } = renderSidebar();
  expect(result.current?.prHint?.state).toBe("open");
});

it.each(["next", null])("ignores the previous branch's PR on checkout of %s", (currentBranch) => {
  queryClient.setQueryData(key, payload(merged));
  const { result } = renderSidebar();
  expect(result.current?.prHint?.state).toBe("merged");
  act(() => {
    useSessionStore
      .getState()
      .mergeWorkspaces(serverId, [
        { ...workspace, gitRuntime: { currentBranch }, githubRuntime: null },
      ]);
  });
  expect(result.current?.prHint).toBeNull();
});

it("keeps the snapshot stable during a pending agent creation", () => {
  useCreateFlowStore.getState().setPending({
    draftId: "draft",
    serverId,
    workspaceId: workspace.id,
    agentId: null,
    clientMessageId: "message",
    text: "Hello",
    timestamp: 100,
  });
  const { result, rerender } = renderSidebar();
  const first = result.current;
  const reads = vi.spyOn(queryClient, "getQueryState");
  rerender(true);
  expect(result.current).toBe(first);
  expect(reads).not.toHaveBeenCalled();
  reads.mockRestore();
});
