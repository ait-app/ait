import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { queryClient as appQueryClient } from "@/data/query-client";
import { useSessionStore } from "@/stores/session-store";
import {
  __resetCheckoutGitActionsStoreForTests,
  useCheckoutGitActionsStore,
} from "@/git/actions-store";
import { checkoutPrStatusQueryKey, checkoutStatusQueryKey } from "@/git/query-keys";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("checkout-git-actions-store", () => {
  const serverId = "server-1";
  const cwd = "/tmp/repo/worktrees/feature";

  beforeEach(() => {
    vi.useFakeTimers();
    __resetCheckoutGitActionsStoreForTests();
    appQueryClient.clear();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetCheckoutGitActionsStoreForTests();
    appQueryClient.clear();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it("shares pending state per checkout and de-dupes in-flight calls", async () => {
    const deferred = createDeferred<unknown>();
    const client = {
      checkoutCommit: vi.fn(() => deferred.promise),
    };

    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    const store = useCheckoutGitActionsStore.getState();

    const first = store.commit({ serverId, cwd });
    const second = store.commit({ serverId, cwd });

    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("pending");

    deferred.resolve({});
    await Promise.all([first, second]);

    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("success");

    vi.advanceTimersByTime(1000);
    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("idle");
  });

  it("deduplicates PR changes, refreshes status and clears pending on refusal", async () => {
    const response = createDeferred<unknown>();
    const checkoutPrUpdate = vi.fn(() => response.promise);
    useSessionStore.setState((state) => ({
      sessions: {
        [serverId]: { client: { checkoutPrUpdate } } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();
    const key = checkoutPrStatusQueryKey(serverId, cwd);
    appQueryClient.setQueryData(key, {});
    const expectedUrl = "https://github.com/acme/repo/pull/7";
    const ready = { serverId, cwd, expectedUrl, action: "ready" as const };
    const pending = [store.updatePr(ready), store.updatePr(ready)];
    expect(store.getStatus({ serverId, cwd, actionId: "ready-pr" })).toBe("pending");
    expect(checkoutPrUpdate).toHaveBeenCalledTimes(1);
    expect(checkoutPrUpdate).toHaveBeenCalledWith(cwd, { expectedUrl, action: "ready" });
    response.resolve({ success: true, error: null });
    await Promise.all(pending);
    expect(appQueryClient.getQueryState(key)?.isInvalidated).toBe(true);

    checkoutPrUpdate.mockResolvedValueOnce({ success: false, error: { message: "PR changed" } });
    await expect(store.updatePr({ ...ready, action: "close" })).rejects.toThrow("PR changed");
    expect(store.getStatus({ serverId, cwd, actionId: "close-pr" })).toBe("idle");
  });

  it("uses the ordinary push request for an open PR", async () => {
    const client = { checkoutPush: vi.fn(async () => ({ error: null })) };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore.getState().push({ serverId, cwd });

    expect(client.checkoutPush).toHaveBeenCalledWith(cwd);
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "push" }),
    ).toBe("success");
  });

  it("reports failed PR pushes without leaving push marked successful", async () => {
    const client = { checkoutPush: vi.fn(async () => ({ error: { message: "push rejected" } })) };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(useCheckoutGitActionsStore.getState().push({ serverId, cwd })).rejects.toThrow(
      "push rejected",
    );
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "push" }),
    ).toBe("idle");
  });

  it("rebase calls checkoutRebase once and refreshes Git queries", async () => {
    const client = { checkoutRebase: vi.fn(async () => ({ success: true, error: null })) };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));
    const invalidate = vi.spyOn(appQueryClient, "invalidateQueries");

    await useCheckoutGitActionsStore.getState().rebase({ serverId, cwd });

    expect(client.checkoutRebase).toHaveBeenCalledTimes(1);
    expect(client.checkoutRebase).toHaveBeenCalledWith(cwd);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: checkoutStatusQueryKey(serverId, cwd),
    });
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "rebase" }),
    ).toBe("success");
    invalidate.mockRestore();
  });

  it("setBase records the chosen branch and refreshes Git queries", async () => {
    const client = { checkoutSetBase: vi.fn(async () => ({ success: true, error: null })) };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));
    const invalidate = vi.spyOn(appQueryClient, "invalidateQueries");

    await useCheckoutGitActionsStore
      .getState()
      .setBase({ serverId, cwd, baseRef: "develop", workspaceId: "workspace-1" });

    expect(client.checkoutSetBase).toHaveBeenCalledTimes(1);
    expect(client.checkoutSetBase).toHaveBeenCalledWith(cwd, "develop", "workspace-1");
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: checkoutStatusQueryKey(serverId, cwd),
    });
    invalidate.mockRestore();
  });

  it("rejects a refused base branch with the host's message", async () => {
    const message = "Base branch not found locally or on origin: absent";
    const client = {
      checkoutSetBase: vi.fn(async () => ({ success: false, error: { message } })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(
      useCheckoutGitActionsStore
        .getState()
        .setBase({ serverId, cwd, baseRef: "absent", workspaceId: null }),
    ).rejects.toThrow(message);
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "set-base" }),
    ).toBe("idle");
  });

  it("a second rebase while one is pending does not send a second request", async () => {
    const deferred = createDeferred<unknown>();
    const client = { checkoutRebase: vi.fn(() => deferred.promise) };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();

    const first = store.rebase({ serverId, cwd });
    const second = store.rebase({ serverId, cwd });
    expect(store.getStatus({ serverId, cwd, actionId: "rebase" })).toBe("pending");

    deferred.resolve({ success: true, error: null });
    await Promise.all([first, second]);

    expect(client.checkoutRebase).toHaveBeenCalledTimes(1);
  });

  it("rejects a refused rebase with the host's message and returns to idle", async () => {
    const message = "Commit or stash your changes before rebasing";
    const client = { checkoutRebase: vi.fn(async () => ({ success: false, error: { message } })) };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(useCheckoutGitActionsStore.getState().rebase({ serverId, cwd })).rejects.toThrow(
      message,
    );
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "rebase" }),
    ).toBe("idle");
  });

  it("refreshes git and GitHub state and reports success", async () => {
    const client = {
      checkoutRefresh: vi.fn(async () => ({ success: true, error: null })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore.getState().refresh({ serverId, cwd });

    expect(client.checkoutRefresh).toHaveBeenCalledWith(cwd);
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "refresh" }),
    ).toBe("success");
  });

  it("surfaces a refresh error and returns to idle", async () => {
    const client = {
      checkoutRefresh: vi.fn(async () => ({ error: { message: "not a git repository" } })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(useCheckoutGitActionsStore.getState().refresh({ serverId, cwd })).rejects.toThrow(
      "not a git repository",
    );
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "refresh" }),
    ).toBe("idle");
  });

  it("discards selected paths through the shared checkout action workflow", async () => {
    const checkoutDiscardChanges = vi.fn(async () => ({ success: true, error: null }));
    const client = { checkoutDiscardChanges };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore
      .getState()
      .discardChanges({ serverId, cwd, paths: ["renamed.ts", "original.ts"] });

    expect(checkoutDiscardChanges).toHaveBeenCalledWith(cwd, {
      paths: ["renamed.ts", "original.ts"],
    });
    expect(
      useCheckoutGitActionsStore
        .getState()
        .getStatus({ serverId, cwd, actionId: "discard-changes" }),
    ).toBe("success");
  });

  it("does not merge concurrent discards of different paths into one request", async () => {
    const first = createDeferred<{ success: boolean; error: null }>();
    const checkoutDiscardChanges = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => ({ success: true, error: null }));
    const client = { checkoutDiscardChanges };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();

    const discardA = store.discardChanges({ serverId, cwd, paths: ["a.ts"] });
    const discardADuplicate = store.discardChanges({ serverId, cwd, paths: ["a.ts"] });
    const discardB = store.discardChanges({ serverId, cwd, paths: ["b.ts"] });
    await discardB;
    first.resolve({ success: true, error: null });
    await Promise.all([discardA, discardADuplicate]);

    expect(checkoutDiscardChanges.mock.calls).toEqual([
      [cwd, { paths: ["a.ts"] }],
      [cwd, { paths: ["b.ts"] }],
    ]);
  });

  it("keeps discard pending until every concurrent discard of different paths settles", async () => {
    const discardA = createDeferred<{ success: boolean; error: null }>();
    const discardB = createDeferred<{ success: boolean; error: null }>();
    const checkoutDiscardChanges = vi
      .fn()
      .mockImplementationOnce(() => discardA.promise)
      .mockImplementationOnce(() => discardB.promise);
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: {
          client: { checkoutDiscardChanges },
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();
    const status = () => store.getStatus({ serverId, cwd, actionId: "discard-changes" });

    const first = store.discardChanges({ serverId, cwd, paths: ["a.ts"] });
    const second = store.discardChanges({ serverId, cwd, paths: ["b.ts"] });
    expect(status()).toBe("pending");

    discardA.resolve({ success: true, error: null });
    await first;
    expect(status()).toBe("pending");

    // The success display of the first discard expires while the second is still running.
    vi.advanceTimersByTime(1000);
    expect(status()).toBe("pending");

    discardB.resolve({ success: true, error: null });
    await second;
    expect(status()).toBe("success");

    vi.advanceTimersByTime(1000);
    expect(status()).toBe("idle");
  });

  it("drops a failed discard from the shared status without hiding a running one", async () => {
    const discardA = createDeferred<{ success: boolean; error: null }>();
    const checkoutDiscardChanges = vi
      .fn()
      .mockImplementationOnce(() => discardA.promise)
      .mockImplementationOnce(async () => ({ success: false, error: { message: "locked" } }));
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: {
          client: { checkoutDiscardChanges },
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();
    const status = () => store.getStatus({ serverId, cwd, actionId: "discard-changes" });

    const first = store.discardChanges({ serverId, cwd, paths: ["a.ts"] });
    await expect(store.discardChanges({ serverId, cwd, paths: ["b.ts"] })).rejects.toThrow(
      "locked",
    );
    expect(status()).toBe("pending");

    discardA.resolve({ success: true, error: null });
    await first;
    expect(status()).toBe("success");
  });

  for (const rpc of [
    {
      label: "forge",
      method: "checkoutForgeSetAutoMerge",
      feature: "checkoutForgeSetAutoMerge",
    },
    {
      label: "legacy GitHub",
      method: "checkoutGithubSetAutoMerge",
      feature: "checkoutGithubSetAutoMerge",
    },
  ] as const) {
    it(`enables PR auto-merge through the ${rpc.label} RPC`, async () => {
      const setAutoMerge = vi.fn(async () => ({
        enabled: true,
        success: true,
        error: null,
      }));
      const client = { [rpc.method]: setAutoMerge };
      useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: null,
        features: { [rpc.feature]: true },
      });

      await useCheckoutGitActionsStore
        .getState()
        .enablePrAutoMerge({ serverId, cwd, method: "squash" });

      expect(setAutoMerge).toHaveBeenCalledWith(cwd, {
        enabled: true,
        method: "squash",
      });
      expect(
        useCheckoutGitActionsStore
          .getState()
          .getStatus({ serverId, cwd, actionId: "enable-pr-auto-merge-squash" }),
      ).toBe("success");
    });

    it(`disables PR auto-merge through the ${rpc.label} RPC`, async () => {
      const setAutoMerge = vi.fn(async () => ({
        enabled: false,
        success: true,
        error: null,
      }));
      const client = { [rpc.method]: setAutoMerge };
      useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: null,
        features: { [rpc.feature]: true },
      });

      await useCheckoutGitActionsStore.getState().disablePrAutoMerge({ serverId, cwd });

      expect(setAutoMerge).toHaveBeenCalledWith(cwd, { enabled: false });
      expect(
        useCheckoutGitActionsStore
          .getState()
          .getStatus({ serverId, cwd, actionId: "disable-pr-auto-merge" }),
      ).toBe("success");
    });
  }

  it("does not call PR auto-merge RPCs when the daemon lacks the feature flag", async () => {
    const client = {
      checkoutForgeSetAutoMerge: vi.fn(async () => ({
        enabled: true,
        success: true,
        error: null,
      })),
    };
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
    useSessionStore.getState().updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: null,
      features: {},
    });

    await expect(
      useCheckoutGitActionsStore.getState().enablePrAutoMerge({ serverId, cwd, method: "merge" }),
    ).rejects.toThrow("Update the host to use auto-merge actions.");

    expect(client.checkoutForgeSetAutoMerge).not.toHaveBeenCalled();
    expect(
      useCheckoutGitActionsStore
        .getState()
        .getStatus({ serverId, cwd, actionId: "enable-pr-auto-merge-merge" }),
    ).toBe("idle");
  });

  it("fails without a request when the host has no connected client", async () => {
    await expect(useCheckoutGitActionsStore.getState().pull({ serverId, cwd })).rejects.toThrow(
      "Daemon client unavailable",
    );
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "pull" }),
    ).toBe("idle");
  });
});
