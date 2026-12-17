// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import { mergeMethodKey, useMergeMethodStore } from "@/git/merge-method-store";
import { useSessionStore } from "@/stores/session-store";
import {
  listGitControlActions,
  type GitControl,
  type GitControlAction,
  type GitControlActionId,
} from "./control";
import { useGitActionRunner, useGitActions } from "./use-actions";

const queries = vi.hoisted(() => ({
  checkoutStatus: null as unknown,
  prStatus: null as unknown,
}));
const confirmDialog = vi.hoisted(() => vi.fn(async () => false));
const harness = vi.hoisted(() => ({
  activeSelection: null as { workspaceId: string } | null,
  openExternalUrl: vi.fn(async () => undefined),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));
vi.mock("@/git/use-status-query", () => ({
  useCheckoutStatusQuery: () => ({
    status: queries.checkoutStatus,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: () => ({
    status: queries.prStatus,
    githubFeaturesEnabled: true,
    forge: "github",
    hasData: true,
    isLoading: false,
    isFetching: false,
    isError: false,
    payloadError: null,
  }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => harness.activeSelection,
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: harness.openExternalUrl }));

const serverId = "server-1";
const cwd = "/repo/worktrees/feature";

function toastApi(): ToastApi {
  return { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
}

function withToasts(api: ToastApi) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <ToastApiProvider api={api}>{children}</ToastApiProvider>;
  };
}

function action(overrides: Partial<GitControlAction> = {}): GitControlAction {
  return {
    id: "pull",
    label: "Pull",
    pendingLabel: "Pulling...",
    successLabel: "Pulled",
    status: "idle",
    disabled: false,
    handler: vi.fn(),
    ...overrides,
  };
}

/** A managed worktree whose PR is merged and which is clean and in sync with its remote copy. */
function seedDeliveredWorkspace() {
  queries.checkoutStatus = {
    cwd,
    requestId: "status",
    isGit: true,
    error: null,
    isDirty: false,
    baseRef: "main",
    currentBranch: "feature",
    aheadBehind: { ahead: 0, behind: 0 },
    aheadOfOrigin: 0,
    behindOfOrigin: 0,
    hasRemote: true,
    isPaseoOwnedWorktree: true,
    upstreamRef: "refs/remotes/origin/feature",
    branchStatus: {
      headSha: "abc123",
      hasConflicts: false,
      remoteRef: "refs/remotes/origin/feature",
      aheadBehind: { ahead: 0, behind: 0 },
    },
  };
  queries.prStatus = {
    url: "https://github.com/acme/repo/pull/7",
    number: 7,
    state: "merged",
    isMerged: true,
    isDraft: false,
    mergeable: "UNKNOWN",
    headSha: "abc123",
    headRefName: "feature",
  };
  const workspace = {
    id: "workspace-1",
    projectId: "project-1",
    workspaceDirectory: cwd,
    initialBranch: "feature",
  };
  useSessionStore.setState((state) => ({
    ...state,
    sessions: {
      [serverId]: {
        workspaces: new Map([[workspace.id, workspace]]),
        agents: new Map(),
        hasHydratedAgents: true,
        serverInfo: { features: {} },
      } as unknown as (typeof state.sessions)[string],
    },
  }));
}

function resetAction(api: ToastApi): GitControlAction {
  const { result } = renderHook(() => useGitActions({ serverId, cwd }), {
    wrapper: withToasts(api),
  });
  const reset = listGitControlActions(result.current.gitControl).find(
    (candidate) => candidate.id === "reset-workspace",
  );
  if (!reset) throw new Error("reset-workspace is not in the panel");
  return reset;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  confirmDialog.mockReset();
  confirmDialog.mockResolvedValue(false);
  harness.activeSelection = null;
  harness.openExternalUrl.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  queries.checkoutStatus = null;
  queries.prStatus = null;
  useMergeMethodStore.setState({ methods: {} });
});

describe("useGitActionRunner", () => {
  it("does nothing for a disabled action", () => {
    const api = toastApi();
    const disabled = action({ disabled: true, unavailableReason: "Already up to date" });
    const { result } = renderHook(() => useGitActionRunner(), { wrapper: withToasts(api) });

    result.current(disabled);

    expect(disabled.handler).not.toHaveBeenCalled();
    expect(api.show).not.toHaveBeenCalled();
  });

  it("shows the reason of an unavailable action instead of running it", () => {
    const api = toastApi();
    const unavailable = action({ unavailableReason: "Already up to date" });
    const { result } = renderHook(() => useGitActionRunner(), { wrapper: withToasts(api) });

    result.current(unavailable);

    expect(unavailable.handler).not.toHaveBeenCalled();
    expect(api.show).toHaveBeenCalledWith("Already up to date", expect.any(Object));
  });

  it("runs an available action", () => {
    const api = toastApi();
    const available = action();
    const { result } = renderHook(() => useGitActionRunner(), { wrapper: withToasts(api) });

    result.current(available);

    expect(available.handler).toHaveBeenCalledOnce();
    expect(api.show).not.toHaveBeenCalled();
  });
});

describe("useGitActions reset confirmation", () => {
  it("asks the short question for a delivered workspace", () => {
    seedDeliveredWorkspace();

    resetAction(toastApi()).handler();

    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Your work is merged. Reset this workspace to the latest main?",
        destructive: true,
      }),
    );
  });

  it("keeps the full warning when the workspace is not delivered", () => {
    seedDeliveredWorkspace();
    queries.checkoutStatus = { ...(queries.checkoutStatus as object), isDirty: true };

    resetAction(toastApi()).handler();

    expect(confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("restore branch feature"),
        destructive: true,
      }),
    );
  });

  it("names the recorded base the reset fetches", () => {
    seedDeliveredWorkspace();
    queries.checkoutStatus = {
      ...(queries.checkoutStatus as object),
      isDirty: true,
      baseRef: "develop",
    };

    resetAction(toastApi()).handler();

    expect(confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("Fetch the latest develop from origin"),
      }),
    );
  });
});

describe("useGitActions base branch", () => {
  function seedSetBase(
    checkoutSetBase: (cwd: string, baseRef: string, workspaceId: string | null) => Promise<unknown>,
  ) {
    seedDeliveredWorkspace();
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: {
          ...state.sessions[serverId],
          client: { checkoutSetBase },
          serverInfo: { features: { checkoutSetBase: true } },
        } as unknown as (typeof state.sessions)[string],
      },
    }));
  }

  it("offers no base choice on a host that cannot record one", () => {
    seedDeliveredWorkspace();
    const { result } = renderHook(() => useGitActions({ serverId, cwd }), {
      wrapper: withToasts(toastApi()),
    });

    expect(result.current.baseBranch).toBeNull();
  });

  it("offers no base choice outside a Git checkout", () => {
    seedSetBase(async () => ({ success: true, error: null }));
    queries.checkoutStatus = { isGit: false, error: null };
    const { result } = renderHook(() => useGitActions({ serverId, cwd }), {
      wrapper: withToasts(toastApi()),
    });

    expect(result.current.baseBranch).toBeNull();
  });

  it("has nothing selected while the host reports no base", () => {
    seedSetBase(async () => ({ success: true, error: null }));
    queries.checkoutStatus = { ...(queries.checkoutStatus as object), baseRef: undefined };
    const { result } = renderHook(() => useGitActions({ serverId, cwd }), {
      wrapper: withToasts(toastApi()),
    });

    expect(result.current.baseBranch).toMatchObject({ selected: null, pending: false });
  });

  it("records the picked branch on the host and reports it", async () => {
    const checkoutSetBase = vi.fn(async () => ({ success: true, error: null }));
    seedSetBase(checkoutSetBase);
    const api = toastApi();
    const { result } = renderHook(() => useGitActions({ serverId, cwd }), {
      wrapper: withToasts(api),
    });
    const base = result.current.baseBranch;
    expect(base).toMatchObject({ selected: "main", pending: false });

    act(() => base?.onSelect("develop"));

    // Until the host answers, another choice has to wait.
    expect(result.current.baseBranch?.pending).toBe(true);

    await vi.waitFor(() =>
      expect(api.show).toHaveBeenCalledWith("Base branch set to develop", { variant: "success" }),
    );
    expect(checkoutSetBase).toHaveBeenCalledWith(cwd, "develop", "workspace-1");
  });

  it("shows the host's reason when it refuses the branch", async () => {
    const message = "Base branch not found locally or on origin: absent";
    seedSetBase(async () => ({ success: false, error: { message } }));
    const api = toastApi();
    const { result } = renderHook(() => useGitActions({ serverId, cwd }), {
      wrapper: withToasts(api),
    });

    result.current.baseBranch?.onSelect("absent");

    await vi.waitFor(() => expect(api.error).toHaveBeenCalledWith(message));
  });
});

describe("useGitActions labels", () => {
  function render() {
    return renderHook(() => useGitActions({ serverId, cwd }), {
      wrapper: withToasts(toastApi()),
    }).result.current;
  }

  it("names a directory that is not a repository", () => {
    queries.checkoutStatus = { isGit: false, error: null };
    const result = render();
    expect(result.isGit).toBe(false);
    expect(result.branchLabel).toBe("Not a git repository");
    expect(result.baseRefLabel).toBe("base");
  });

  it("falls back to an unknown branch for a detached head and strips remote prefixes", () => {
    seedDeliveredWorkspace();
    queries.checkoutStatus = {
      ...(queries.checkoutStatus as object),
      currentBranch: "HEAD",
      baseRef: "refs/remotes/origin/release",
    };
    const result = render();
    expect(result.branchLabel).toBe("Unknown");
    expect(result.baseRefLabel).toBe("release");
  });
});

describe("useGitActions handlers", () => {
  function seedClient() {
    seedDeliveredWorkspace();
    const ok = async () => ({ success: true, error: null });
    const client = {
      checkoutCommit: vi.fn(ok),
      checkoutPull: vi.fn(ok),
      checkoutPush: vi.fn(ok),
      checkoutRebase: vi.fn(ok),
      checkoutPrCreate: vi.fn(ok),
      checkoutPrMerge: vi.fn(ok),
      checkoutForgeSetAutoMerge: vi.fn(ok),
      checkoutMerge: vi.fn(ok),
      checkoutResetWorkspace: vi.fn(ok),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: {
          ...state.sessions[serverId],
          client,
          serverInfo: { features: { checkoutForgeSetAutoMerge: true, checkoutRebase: true } },
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    return client;
  }

  function setCheckout(overrides: Record<string, unknown>) {
    queries.checkoutStatus = { ...(queries.checkoutStatus as object), ...overrides };
  }

  /** Commits the branch has that its remote copy lacks (ahead), and the reverse (behind). */
  function setRemoteCounts(ahead: number, behind: number) {
    const { branchStatus } = queries.checkoutStatus as { branchStatus: object };
    setCheckout({
      aheadOfOrigin: ahead,
      behindOfOrigin: behind,
      branchStatus: { ...branchStatus, aheadBehind: { ahead, behind } },
    });
  }

  /** An open GitHub PR for a branch one commit ahead of its base, pushed in full. */
  function openPullRequest(github: Record<string, unknown>) {
    setCheckout({ aheadBehind: { ahead: 1, behind: 0 } });
    queries.prStatus = {
      ...(queries.prStatus as object),
      state: "open",
      isMerged: false,
      mergeable: "MERGEABLE",
      forgeSpecific: {
        forge: "github",
        repository: {
          autoMergeAllowed: true,
          mergeCommitAllowed: true,
          squashMergeAllowed: true,
          rebaseMergeAllowed: true,
        },
        ...github,
      },
    };
  }

  function renderPanel(api: ToastApi) {
    return renderHook(() => useGitActions({ serverId, cwd }), { wrapper: withToasts(api) });
  }

  /** The panel row for `id`, which must be offered and runnable in the seeded state. */
  function offered(control: GitControl, id: GitControlActionId): GitControlAction {
    const found = listGitControlActions(control).find((candidate) => candidate.id === id);
    if (!found) throw new Error(`${id} is not in the panel`);
    expect(found.unavailableReason).toBeUndefined();
    expect(found.disabled).toBe(false);
    return found;
  }

  function listed(control: GitControl, id: GitControlActionId): GitControlAction {
    const found = listGitControlActions(control).find((candidate) => candidate.id === id);
    if (!found) throw new Error(`${id} is not in the panel`);
    return found;
  }

  async function runAndSettle(api: ToastApi, action: GitControlAction) {
    const before = vi.mocked(api.show).mock.calls.length + vi.mocked(api.error).mock.calls.length;
    action.handler();
    await vi.waitFor(() =>
      expect(
        vi.mocked(api.show).mock.calls.length + vi.mocked(api.error).mock.calls.length,
      ).toBeGreaterThan(before),
    );
  }

  it("commits a dirty tree", async () => {
    const client = seedClient();
    setCheckout({ isDirty: true });
    const api = toastApi();

    await runAndSettle(api, offered(renderPanel(api).result.current.gitControl, "commit"));

    expect(client.checkoutCommit).toHaveBeenCalledWith(cwd, { addAll: true });
    expect(api.show).toHaveBeenCalledWith("Committed", { variant: "success" });
    expect(api.error).not.toHaveBeenCalled();
  });

  it("pulls and rebases a branch that is behind its remote copy", async () => {
    const client = seedClient();
    setRemoteCounts(0, 2);
    const api = toastApi();
    const control = renderPanel(api).result.current.gitControl;

    await runAndSettle(api, offered(control, "pull"));
    await runAndSettle(api, offered(control, "rebase"));

    expect(client.checkoutPull).toHaveBeenCalledWith(cwd);
    expect(client.checkoutRebase).toHaveBeenCalledWith(cwd);
    expect(api.error).not.toHaveBeenCalled();
  });

  it("pushes unpushed work, merges it into the base and opens a PR for it", async () => {
    const client = seedClient();
    queries.prStatus = null;
    setCheckout({ aheadBehind: { ahead: 1, behind: 0 } });
    setRemoteCounts(1, 0);
    const api = toastApi();
    const control = renderPanel(api).result.current.gitControl;

    await runAndSettle(api, offered(control, "push"));
    await runAndSettle(api, offered(control, "merge-branch"));
    await runAndSettle(api, offered(control, "pr"));

    expect(client.checkoutPush).toHaveBeenCalledWith(cwd);
    expect(client.checkoutMerge).toHaveBeenCalledWith(cwd, {
      baseRef: "main",
      strategy: "merge",
      requireCleanTarget: true,
    });
    expect(client.checkoutPrCreate).toHaveBeenCalledWith(cwd, {});
    expect(api.error).not.toHaveBeenCalled();
  });

  it("offers a synced mergeable PR behind main on a host without merge facts", () => {
    seedClient();
    setCheckout({ aheadBehind: { ahead: 1, behind: 3 } });
    queries.prStatus = {
      ...(queries.prStatus as object),
      state: "open",
      isMerged: false,
      mergeable: "MERGEABLE",
    };

    const { gitControl } = renderPanel(toastApi()).result.current;
    offered(gitControl, "merge-pr");
    expect(gitControl.primary).toMatchObject({ action: { id: "merge-pr" } });
  });

  it.each([
    {
      policy: "known",
      repository: { mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: true },
      methods: ["squash", "rebase"],
    },
    { policy: "unknown", repository: undefined, methods: ["squash", "merge", "rebase"] },
  ])(
    "offers a clean GitHub PR behind main with a $policy repository policy",
    ({ repository, methods }) => {
      seedClient();
      openPullRequest({ mergeStateStatus: "CLEAN", repository });
      setCheckout({ aheadBehind: { ahead: 1, behind: 3 } });

      const { gitControl } = renderPanel(toastApi()).result.current;
      offered(gitControl, "merge-pr");
      expect(gitControl.primary).toMatchObject({ action: { id: "merge-pr" } });
      expect(gitControl.mergeMethod?.options.map((option) => option.method)).toEqual(methods);
    },
  );

  it("respects a GitHub policy that explicitly disables all merge methods", () => {
    seedClient();
    openPullRequest({
      mergeStateStatus: "CLEAN",
      repository: {
        mergeCommitAllowed: false,
        squashMergeAllowed: false,
        rebaseMergeAllowed: false,
      },
    });
    const { gitControl } = renderPanel(toastApi()).result.current;
    expect(listed(gitControl, "merge-pr").unavailableReason).toBe("PR isn't ready to merge");
    expect(gitControl.mergeMethod).toBeNull();
  });

  it.each(["BEHIND", "BLOCKED", "UNKNOWN"])(
    "honors GitHub's %s state even without a repository policy",
    (mergeStateStatus) => {
      seedClient();
      openPullRequest({ mergeStateStatus, repository: undefined });
      const { gitControl } = renderPanel(toastApi()).result.current;
      expect(listed(gitControl, "merge-pr").unavailableReason).toBe("PR isn't ready to merge");
      expect(gitControl.primary).toMatchObject({ action: { id: "pr" } });
    },
  );

  it("merges an open PR with the method picked for it and links to the PR", async () => {
    const client = seedClient();
    openPullRequest({ mergeStateStatus: "CLEAN" });
    const api = toastApi();
    const { result } = renderPanel(api);

    for (const method of ["squash", "merge", "rebase"] as const) {
      act(() => {
        result.current.gitControl.mergeMethod?.onSelect(method);
      });
      await runAndSettle(api, offered(result.current.gitControl, "merge-pr"));
    }
    offered(result.current.gitControl, "pr").handler();

    const expectedUrl = "https://github.com/acme/repo/pull/7";
    expect(client.checkoutPrMerge.mock.calls).toEqual([
      [cwd, { method: "squash", expectedUrl }],
      [cwd, { method: "merge", expectedUrl }],
      [cwd, { method: "rebase", expectedUrl }],
    ]);
    expect(api.show).toHaveBeenCalledWith("PR merged", { variant: "success" });
    expect(harness.openExternalUrl).toHaveBeenCalledWith("https://github.com/acme/repo/pull/7");
    expect(client.checkoutPrCreate).not.toHaveBeenCalled();
  });

  it("enables auto-merge with the picked method on a PR that cannot merge yet", async () => {
    const client = seedClient();
    openPullRequest({ mergeStateStatus: "BLOCKED", viewerCanEnableAutoMerge: true });
    const api = toastApi();
    const { result } = renderPanel(api);

    for (const method of ["squash", "merge", "rebase"] as const) {
      act(() => {
        result.current.gitControl.mergeMethod?.onSelect(method);
      });
      await runAndSettle(api, offered(result.current.gitControl, "enable-pr-auto-merge"));
    }

    expect(client.checkoutForgeSetAutoMerge.mock.calls).toEqual([
      [cwd, { enabled: true, method: "squash" }],
      [cwd, { enabled: true, method: "merge" }],
      [cwd, { enabled: true, method: "rebase" }],
    ]);
    expect(api.show).toHaveBeenCalledWith("Auto-merge enabled", { variant: "success" });
  });

  it("disables auto-merge that is already on", async () => {
    const client = seedClient();
    openPullRequest({
      mergeStateStatus: "BLOCKED",
      autoMergeRequest: { enabledAt: "2026-11-30T12:00:00Z", mergeMethod: "SQUASH" },
      viewerCanDisableAutoMerge: true,
    });
    const api = toastApi();

    await runAndSettle(
      api,
      offered(renderPanel(api).result.current.gitControl, "disable-pr-auto-merge"),
    );

    expect(client.checkoutForgeSetAutoMerge).toHaveBeenCalledWith(cwd, { enabled: false });
    expect(api.show).toHaveBeenCalledWith("Auto-merge disabled", { variant: "success" });
  });

  it("shows the host error, or the action's fallback when the failure has no message", async () => {
    const client = seedClient();
    client.checkoutCommit.mockRejectedValueOnce(new Error("nothing to commit"));
    client.checkoutPrMerge.mockRejectedValueOnce("socket closed");
    const api = toastApi();

    setCheckout({ isDirty: true });
    await runAndSettle(api, offered(renderPanel(api).result.current.gitControl, "commit"));
    setCheckout({ isDirty: false });
    openPullRequest({ mergeStateStatus: "CLEAN" });
    await runAndSettle(api, offered(renderPanel(api).result.current.gitControl, "merge-pr"));

    expect(api.error).toHaveBeenNthCalledWith(1, "nothing to commit");
    expect(api.error).toHaveBeenNthCalledWith(2, "Failed to merge PR");
    expect(api.show).not.toHaveBeenCalled();
  });

  it("marks the base merge unavailable, and refuses it, when the base is unknown", () => {
    const client = seedClient();
    setCheckout({ baseRef: undefined, aheadBehind: { ahead: 1, behind: 0 } });
    const api = toastApi();

    const merge = listed(renderPanel(api).result.current.gitControl, "merge-branch");
    expect(merge.unavailableReason).toBe("Base branch is unknown");
    merge.handler();

    expect(api.error).toHaveBeenCalledWith("Base ref unavailable");
    expect(client.checkoutMerge).not.toHaveBeenCalled();
  });

  it("resets the workspace after confirmation and reports the outcome", async () => {
    const client = seedClient();
    confirmDialog.mockResolvedValue(true);
    const api = toastApi();

    await runAndSettle(api, resetAction(api));
    expect(client.checkoutResetWorkspace).toHaveBeenCalledWith(cwd, "workspace-1", "feature");
    expect(api.show).toHaveBeenCalledWith("Workspace reset", { variant: "success" });

    client.checkoutResetWorkspace.mockRejectedValueOnce("offline");
    await runAndSettle(api, resetAction(api));
    expect(api.error).toHaveBeenCalledWith("Failed to reset workspace");
  });

  it("cannot reset a workspace whose initial branch is unknown", () => {
    seedClient();
    harness.activeSelection = { workspaceId: "missing" };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: {
          ...state.sessions[serverId],
          workspaces: new Map([
            ["other", { id: "other", projectId: "p", workspaceDirectory: "/elsewhere" }],
          ]),
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    const api = toastApi();

    const reset = resetAction(api);
    expect(reset.unavailableReason).toBe("Initial branch is unknown");
    reset.handler();

    expect(api.error).toHaveBeenCalledWith("Initial branch is unknown");
    expect(confirmDialog).not.toHaveBeenCalled();
  });

  it("resolves the reset target from the active workspace selection", async () => {
    const client = seedClient();
    harness.activeSelection = { workspaceId: "workspace-1" };
    confirmDialog.mockResolvedValue(true);
    const api = toastApi();

    await runAndSettle(api, resetAction(api));

    expect(client.checkoutResetWorkspace).toHaveBeenCalledWith(cwd, "workspace-1", "feature");
  });
});

describe("useGitActions merge method", () => {
  it("remembers the merge method picked for the workspace's project", () => {
    seedDeliveredWorkspace();
    queries.prStatus = { ...(queries.prStatus as object), state: "open", isMerged: false };
    const { result, rerender } = renderHook(() => useGitActions({ serverId, cwd }), {
      wrapper: withToasts(toastApi()),
    });

    act(() => {
      result.current.gitControl.mergeMethod?.onSelect("rebase");
    });
    rerender();

    expect(useMergeMethodStore.getState().methods[mergeMethodKey(serverId, "project-1")]).toBe(
      "rebase",
    );
    expect(result.current.gitControl.mergeMethod?.selected).toBe("rebase");
  });
});
