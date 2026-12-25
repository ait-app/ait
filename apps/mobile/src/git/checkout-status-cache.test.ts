// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckoutStatusUpdate } from "@ait/protocol/messages";
import {
  checkoutCommitsQueryKey,
  checkoutPrStatusQueryKey,
  checkoutStatusQueryKey,
} from "@/git/query-keys";
import {
  prPanePipelineQueryKey,
  prPaneTimelineQueryKey,
} from "@/git/pull-request-panel/query-keys";
import {
  resetWorkingDiffComparisons,
  resolveWorkingDiffComparison,
  selectWorkingDiffComparison,
} from "@/git/working-diff-comparison";
import { normalizeWorkspacePath } from "@/utils/workspace-identity";
import {
  applyCheckoutStatusUpdateFromEvent,
  ensureCheckoutStatus,
  type CheckoutPrStatusPayload,
  type CheckoutStatusPayload,
  fetchCheckoutStatus,
  refreshCheckoutStatus,
} from "./checkout-status-cache";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

const serverId = "server-1";
const cwd = "/repo";

function checkoutStatus(overrides: Partial<CheckoutStatusPayload> = {}): CheckoutStatusPayload {
  return {
    cwd,
    error: null,
    requestId: "checkout-status-1",
    isGit: true,
    isPaseoOwnedWorktree: false,
    repoRoot: cwd,
    currentBranch: "main",
    isDirty: false,
    baseRef: "origin/main",
    aheadBehind: { ahead: 0, behind: 0 },
    aheadOfOrigin: 0,
    behindOfOrigin: 0,
    hasRemote: true,
    remoteUrl: "git@github.com:getpaseo/paseo.git",
    ...overrides,
  } as CheckoutStatusPayload;
}

function prStatus(overrides: Partial<CheckoutPrStatusPayload> = {}): CheckoutPrStatusPayload {
  return {
    cwd,
    status: {
      forge: "github",
      url: "https://github.com/getpaseo/paseo/pull/42",
      title: "My PR",
      state: "open",
      baseRefName: "main",
      headRefName: "feature",
      isMerged: false,
      isDraft: false,
      mergeable: "MERGEABLE",
      checks: [],
      checksStatus: "success",
      reviewDecision: null,
    },
    githubFeaturesEnabled: true,
    authState: "authenticated",
    forge: "github",
    error: null,
    requestId: "pr-status-1",
    ...overrides,
  };
}

function checkoutStatusUpdate(
  payload: CheckoutStatusPayload,
  extraPrStatus?: NonNullable<CheckoutStatusUpdate["payload"]["prStatus"]>,
): CheckoutStatusUpdate {
  return {
    type: "checkout.status.update",
    payload: extraPrStatus ? { ...payload, prStatus: extraPrStatus } : payload,
  };
}

function selectBaseComparison(isDirtyAtSelection: boolean): void {
  selectWorkingDiffComparison({
    serverId,
    cwd,
    comparison: "base",
    isDirty: isDirtyAtSelection,
  });
}

function resolveComparison(isDirty: boolean) {
  return resolveWorkingDiffComparison({ serverId, cwd, isDirty, allSupported: true });
}

function createQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

beforeEach(() => {
  resetWorkingDiffComparisons();
});

describe("fetchCheckoutStatus", () => {
  it("fetches from the client and returns the payload", async () => {
    const fetched = checkoutStatus({ requestId: "fetch-1" });
    const client = { getCheckoutStatus: vi.fn(async () => fetched) };

    const result = await fetchCheckoutStatus({ client, serverId, cwd });

    expect(result).toEqual(fetched);
    expect(client.getCheckoutStatus).toHaveBeenCalledExactlyOnceWith(cwd);
  });

  it("expires a manual working-diff comparison when the fetched dirty state flipped", async () => {
    selectBaseComparison(true);
    const client = { getCheckoutStatus: vi.fn(async () => checkoutStatus({ isDirty: false })) };

    await fetchCheckoutStatus({ client, serverId, cwd });

    expect(resolveComparison(false)).toBe("base");
    expect(resolveComparison(true)).toBe("uncommitted");
  });
});

describe("refreshCheckoutStatus", () => {
  const failed = {
    ...checkoutStatus(),
    isGit: false,
    isDirty: null,
    error: { code: "UNKNOWN", message: "git timed out" },
  } as CheckoutStatusPayload;

  it("stores a read that worked and expires a comparison whose dirty state flipped", async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(checkoutStatusQueryKey(serverId, cwd), checkoutStatus());
    selectBaseComparison(true);
    const fetched = checkoutStatus({ currentBranch: "feature/current", isDirty: false });
    const client = { getCheckoutStatus: vi.fn(async () => fetched) };

    await refreshCheckoutStatus({ queryClient, client, serverId, cwd });

    expect(queryClient.getQueryData(checkoutStatusQueryKey(serverId, cwd))).toEqual(fetched);
    expect(client.getCheckoutStatus).toHaveBeenCalledExactlyOnceWith(cwd);
    expect(resolveComparison(true)).toBe("uncommitted");
  });

  it.each([
    ["reports a failure", async () => failed],
    [
      "is rejected",
      async (): Promise<CheckoutStatusPayload> => {
        throw new Error("request timed out");
      },
    ],
  ])("changes nothing when the read %s", async (_name, getCheckoutStatus) => {
    const queryClient = createQueryClient();
    const key = checkoutStatusQueryKey(serverId, cwd);
    queryClient.setQueryData(key, checkoutStatus({ isDirty: true }));
    // A reconnect marks the status for a new read by whichever screen mounts next.
    await queryClient.invalidateQueries({ queryKey: key, refetchType: "none" });
    selectBaseComparison(true);
    const before = queryClient.getQueryState(key);

    await refreshCheckoutStatus({ queryClient, client: { getCheckoutStatus }, serverId, cwd });

    expect(queryClient.getQueryState(key)).toEqual(before);
    expect(before?.isInvalidated).toBe(true);
    // The failed read reports a clean tree it never looked at.
    expect(resolveComparison(true)).toBe("base");
  });

  // Whatever reached the cache while the read was under way is newer than what it found.
  it.each([
    [
      "a push arrived",
      (queryClient: QueryClient) =>
        applyCheckoutStatusUpdateFromEvent({
          queryClient,
          serverId,
          message: checkoutStatusUpdate(checkoutStatus({ currentBranch: "pushed" })),
        }),
    ],
    [
      "the status was marked for a new read",
      (queryClient: QueryClient) =>
        queryClient.invalidateQueries({
          queryKey: checkoutStatusQueryKey(serverId, cwd),
          refetchType: "none",
        }),
    ],
  ])("drops its answer when %s during the read", async (_name, overtake) => {
    const queryClient = createQueryClient();
    const key = checkoutStatusQueryKey(serverId, cwd);
    queryClient.setQueryData(key, checkoutStatus());
    let finishRead: (status: CheckoutStatusPayload) => void = () => {};
    const client = {
      getCheckoutStatus: vi.fn(
        () =>
          new Promise<CheckoutStatusPayload>((resolve) => {
            finishRead = resolve;
          }),
      ),
    };

    const refreshed = refreshCheckoutStatus({ queryClient, client, serverId, cwd });
    await overtake(queryClient);
    const overtaken = queryClient.getQueryState(key);
    finishRead(checkoutStatus({ currentBranch: "read-earlier" }));
    await refreshed;

    expect(queryClient.getQueryState(key)).toEqual(overtaken);
  });

  it("stores a read of a status that was already marked for a new read", async () => {
    const queryClient = createQueryClient();
    const key = checkoutStatusQueryKey(serverId, cwd);
    queryClient.setQueryData(key, checkoutStatus());
    await queryClient.invalidateQueries({ queryKey: key, refetchType: "none" });
    const fetched = checkoutStatus({ currentBranch: "feature/current" });

    await refreshCheckoutStatus({
      queryClient,
      client: { getCheckoutStatus: async () => fetched },
      serverId,
      cwd,
    });

    expect(queryClient.getQueryData(key)).toEqual(fetched);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it("stores nothing for a directory whose first read fails", async () => {
    const queryClient = createQueryClient();
    const client = { getCheckoutStatus: vi.fn(async () => failed) };

    await refreshCheckoutStatus({ queryClient, client, serverId, cwd });

    expect(queryClient.getQueryData(checkoutStatusQueryKey(serverId, cwd))).toBeUndefined();
  });
});

describe("ensureCheckoutStatus", () => {
  it("awaits the canonical checkout-status query and reuses its cached result", async () => {
    const queryClient = createQueryClient();
    const fetched = checkoutStatus({ currentBranch: "feature/current" });
    const client = { getCheckoutStatus: vi.fn(async () => fetched) };

    const first = await ensureCheckoutStatus({ queryClient, client, serverId, cwd });
    const second = await ensureCheckoutStatus({ queryClient, client, serverId, cwd });

    expect(first).toEqual(fetched);
    expect(second).toEqual(fetched);
    expect(client.getCheckoutStatus).toHaveBeenCalledExactlyOnceWith(cwd);
  });

  it("awaits a refetch when the canonical cached status was invalidated", async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(
      checkoutStatusQueryKey(serverId, cwd),
      checkoutStatus({ currentBranch: "feature/stale" }),
    );
    await queryClient.invalidateQueries({
      queryKey: checkoutStatusQueryKey(serverId, cwd),
      refetchType: "none",
    });
    const fetched = checkoutStatus({ currentBranch: "feature/current" });
    const client = { getCheckoutStatus: vi.fn(async () => fetched) };

    const result = await ensureCheckoutStatus({ queryClient, client, serverId, cwd });

    expect(result.currentBranch).toBe("feature/current");
    expect(client.getCheckoutStatus).toHaveBeenCalledExactlyOnceWith(cwd);
  });
});

describe("applyCheckoutStatusUpdateFromEvent", () => {
  it("writes the checkout status to the cache using the cwd from the payload", () => {
    const queryClient = createQueryClient();
    const pushed = checkoutStatus({ requestId: "push-1", isDirty: true });

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(pushed),
    });

    expect(queryClient.getQueryData(checkoutStatusQueryKey(serverId, cwd))).toEqual(pushed);
  });

  it("invalidates recent commits when checkout status is pushed", () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(checkoutCommitsQueryKey(serverId, cwd), { commits: [] });
    queryClient.setQueryData(checkoutCommitsQueryKey(serverId, "/repo2"), { commits: [] });

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus()),
    });

    expect(queryClient.getQueryState(checkoutCommitsQueryKey(serverId, cwd))?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(checkoutCommitsQueryKey(serverId, "/repo2"))?.isInvalidated,
    ).toBe(false);
  });

  it("writes the PR status cache when prStatus is present, and skips it otherwise", () => {
    const queryClient = createQueryClient();
    const pushedPr = prStatus({ requestId: "pr-1" });

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus(), pushedPr),
    });
    expect(queryClient.getQueryData(checkoutPrStatusQueryKey(serverId, cwd))).toEqual(pushedPr);

    const otherCwd = "/repo2";
    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus({ cwd: otherCwd, repoRoot: otherCwd })),
    });
    expect(queryClient.getQueryData(checkoutPrStatusQueryKey(serverId, otherCwd))).toBeUndefined();
  });

  // The host addresses a push by the directory it recorded for the workspace. A worktree
  // created from a project root was recorded with a trailing separator, and a Windows host
  // records backslashes; the session store hands screens the directory without either.
  it.each([
    ["a trailing separator", "/Users/me/worktrees/big-termite/"],
    ["Windows separators", "C:\\Users\\me\\repo"],
  ])(
    "delivers a push to the queries a workspace screen watches when the host recorded the directory with %s",
    (_spelling, recorded) => {
      const queryClient = createQueryClient();
      const workspaceDirectory = normalizeWorkspacePath(recorded) ?? "";
      const statusKey = checkoutStatusQueryKey(serverId, workspaceDirectory);
      const prKey = checkoutPrStatusQueryKey(serverId, workspaceDirectory);
      const commitsKey = checkoutCommitsQueryKey(serverId, workspaceDirectory);
      const timelineKey = prPaneTimelineQueryKey({
        serverId,
        cwd: workspaceDirectory,
        prNumber: 42,
      });
      const pipelineKey = prPanePipelineQueryKey({
        serverId,
        cwd: workspaceDirectory,
        pipelineId: 9001,
        changeRequestNumber: 42,
      });
      // What the screen read for itself before the pull request existed.
      queryClient.setQueryData(statusKey, checkoutStatus({ cwd: workspaceDirectory }));
      queryClient.setQueryData(prKey, prStatus({ cwd: workspaceDirectory, status: null }));
      queryClient.setQueryData(commitsKey, { commits: [] });
      queryClient.setQueryData(timelineKey, { items: [] });
      queryClient.setQueryData(pipelineKey, { stages: [] });
      // A comparison chosen on that screen while the checkout was clean.
      const comparison = { serverId, cwd: workspaceDirectory };
      selectWorkingDiffComparison({ ...comparison, comparison: "all", isDirty: false });

      const pushedStatus = checkoutStatus({ cwd: recorded, isDirty: true });
      const pushedPr = prStatus({ cwd: recorded });
      applyCheckoutStatusUpdateFromEvent({
        queryClient,
        serverId,
        message: checkoutStatusUpdate(pushedStatus, pushedPr),
      });

      expect(queryClient.getQueryData(prKey)).toEqual(pushedPr);
      expect(queryClient.getQueryData(statusKey)).toEqual({ ...pushedStatus, prStatus: pushedPr });
      expect(queryClient.getQueryState(commitsKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(pipelineKey)?.isInvalidated).toBe(true);
      // The push expired it: it does not return when the checkout is clean again.
      expect(
        resolveWorkingDiffComparison({ ...comparison, isDirty: false, allSupported: true }),
      ).toBe("base");
    },
  );

  it("keeps a pushed merge when an earlier PR refresh finishes late", async () => {
    const queryClient = createQueryClient();
    const queryKey = checkoutPrStatusQueryKey(serverId, cwd);
    const open = prStatus();
    const merged = prStatus({ status: { ...open.status!, state: "merged", isMerged: true } });
    const refresh = Promise.withResolvers<CheckoutPrStatusPayload>();
    const pending = queryClient.fetchQuery({ queryKey, queryFn: () => refresh.promise });

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus(), merged),
    });
    refresh.resolve(open);
    await Promise.allSettled([pending]);
    expect(queryClient.getQueryData(queryKey)).toEqual(merged);
  });

  it("normalizes legacy PR auth state at the pushed-cache boundary", () => {
    const queryClient = createQueryClient();
    const { authState: _authState, ...legacyPrStatus } = prStatus({
      githubFeaturesEnabled: false,
    });

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus(), legacyPrStatus),
    });

    expect(
      queryClient.getQueryData<CheckoutPrStatusPayload>(checkoutPrStatusQueryKey(serverId, cwd))
        ?.authState,
    ).toBe("unauthenticated");
    expect(
      queryClient.getQueryData<CheckoutStatusUpdate["payload"]>(
        checkoutStatusQueryKey(serverId, cwd),
      )?.prStatus?.authState,
    ).toBe("unauthenticated");
  });

  it("expires a manual working-diff comparison when the pushed dirty state flipped", () => {
    const queryClient = createQueryClient();
    selectBaseComparison(false);

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus({ isDirty: true })),
    });

    expect(resolveComparison(true)).toBe("uncommitted");
  });

  it("keeps a manual working-diff comparison while the pushed dirty state still matches", () => {
    const queryClient = createQueryClient();
    selectBaseComparison(true);

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus({ isDirty: true })),
    });

    expect(resolveComparison(true)).toBe("base");
  });

  it("invalidates PR detail queries when the prStatus changes, ignoring the volatile requestId", () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(
      checkoutPrStatusQueryKey(serverId, cwd),
      prStatus({ requestId: "pr-v1" }),
    );
    const timelineKey = prPaneTimelineQueryKey({ serverId, cwd, prNumber: 42 });
    const pipelineKey = prPanePipelineQueryKey({
      serverId,
      cwd,
      pipelineId: 9001,
      changeRequestNumber: 1,
    });
    queryClient.setQueryData(timelineKey, { items: [] });
    queryClient.setQueryData(pipelineKey, { stages: [] });

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus(), prStatus({ requestId: "pr-v2" })),
    });
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(pipelineKey)?.isInvalidated).toBe(false);

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(
        checkoutStatus(),
        prStatus({
          requestId: "pr-v3",
          status: { ...prStatus().status!, state: "closed" },
        }),
      ),
    });
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(pipelineKey)?.isInvalidated).toBe(true);
  });

  it("invalidates PR detail queries on the first prStatus emission, scoped to its cwd", () => {
    const queryClient = createQueryClient();
    const timelineKey = prPaneTimelineQueryKey({ serverId, cwd, prNumber: 42 });
    const otherTimelineKey = prPaneTimelineQueryKey({ serverId, cwd: "/repo2", prNumber: 42 });
    const pipelineKey = prPanePipelineQueryKey({
      serverId,
      cwd,
      pipelineId: 9001,
      changeRequestNumber: 1,
    });
    const otherPipelineKey = prPanePipelineQueryKey({
      serverId,
      cwd: "/repo2",
      pipelineId: 9001,
      changeRequestNumber: 1,
    });
    queryClient.setQueryData(timelineKey, { items: [] });
    queryClient.setQueryData(otherTimelineKey, { items: [] });
    queryClient.setQueryData(pipelineKey, { stages: [] });
    queryClient.setQueryData(otherPipelineKey, { stages: [] });

    applyCheckoutStatusUpdateFromEvent({
      queryClient,
      serverId,
      message: checkoutStatusUpdate(checkoutStatus(), prStatus()),
    });

    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherTimelineKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(pipelineKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherPipelineKey)?.isInvalidated).toBe(false);
  });
});
