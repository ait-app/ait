/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkoutStatusQueryKey } from "@/git/query-keys";
import { useCheckoutStatusQuery } from "./use-status-query";

const h = vi.hoisted(() => {
  const getCheckoutStatus = vi.fn(async (_cwd: string): Promise<unknown> => null);
  return {
    getCheckoutStatus,
    // The runtime hands out one client per host; a new object per render would look like a
    // new connection.
    client: { getCheckoutStatus },
    connected: { current: true },
  };
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => h.client,
  useHostRuntimeIsConnected: () => h.connected.current,
}));

const serverId = "server-1";
const repoKey = checkoutStatusQueryKey(serverId, "/repo");

function status(cwd: string, overrides: Record<string, unknown> = {}) {
  return { cwd, isGit: true, isDirty: false, error: null, ...overrides };
}

function failedStatus(cwd: string) {
  return status(cwd, { isGit: false, error: { code: "UNKNOWN", message: "git timed out" } });
}

function wrapperFor(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function setup(input: { cwd: string; refreshOnWatch?: boolean; cached?: Record<string, unknown> }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const [cwd, cachedStatus] of Object.entries(input.cached ?? {})) {
    queryClient.setQueryData(checkoutStatusQueryKey(serverId, cwd), cachedStatus);
  }
  const hook = renderHook(
    ({ cwd }: { cwd: string }) =>
      useCheckoutStatusQuery({ serverId, cwd, refreshOnWatch: input.refreshOnWatch }),
    { initialProps: { cwd: input.cwd }, wrapper: wrapperFor(queryClient) },
  );
  return { hook, queryClient };
}

/** The next read stays pending until the test settles it. */
function pendingRead() {
  let finish: (value: unknown) => void = () => {};
  let fail: (error: Error) => void = () => {};
  h.getCheckoutStatus.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        finish = resolve;
        fail = reject;
      }),
  );
  return { finish: (value: unknown) => finish(value), fail: (error: Error) => fail(error) };
}

beforeEach(() => {
  h.connected.current = true;
  h.getCheckoutStatus.mockReset();
  h.getCheckoutStatus.mockImplementation(async (cwd) => status(cwd));
});

afterEach(() => {
  cleanup();
});

describe("useCheckoutStatusQuery", () => {
  it("reads a directory that has no cached status", async () => {
    const { hook } = setup({ cwd: "/repo" });
    expect(hook.result.current.status).toBeNull();
    expect(hook.result.current.isLoading).toBe(true);
    await waitFor(() => {
      expect(hook.result.current.status).toEqual(status("/repo"));
    });
    expect(h.getCheckoutStatus.mock.calls).toEqual([["/repo"]]);
  });

  it("serves a cached status without reading the directory again", () => {
    const cached = status("/repo", { isGit: false });
    const { hook } = setup({ cwd: "/repo", cached: { "/repo": cached } });
    expect(hook.result.current.status).toBe(cached);
    hook.rerender({ cwd: "/repo" });
    expect(h.getCheckoutStatus).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "retries a cached checkout error once on mount (refreshOnWatch=%s)",
    async (refreshOnWatch) => {
      const { hook } = setup({
        cwd: "/repo",
        refreshOnWatch,
        cached: { "/repo": failedStatus("/repo") },
      });
      await waitFor(() => expect(hook.result.current.status).toEqual(status("/repo")));
      expect(h.getCheckoutStatus.mock.calls).toEqual([["/repo"]]);
    },
  );

  it("reads a cached directory again on request", async () => {
    const { hook } = setup({
      cwd: "/repo",
      cached: { "/repo": status("/repo", { isGit: false }) },
    });
    await act(async () => {
      await hook.result.current.refresh();
    });
    expect(h.getCheckoutStatus.mock.calls).toEqual([["/repo"]]);
    await waitFor(() => {
      expect(hook.result.current.status).toEqual(status("/repo"));
    });
  });

  it("does not read while the host is disconnected or no directory is chosen", async () => {
    h.connected.current = false;
    const disconnected = setup({
      cwd: "/repo",
      refreshOnWatch: true,
      cached: { "/repo": status("/repo") },
    });
    await act(async () => {
      await disconnected.hook.result.current.refresh();
    });
    h.connected.current = true;
    const unchosen = setup({ cwd: "", refreshOnWatch: true, cached: { "": status("") } });
    await act(async () => {
      await unchosen.hook.result.current.refresh();
    });
    expect(h.getCheckoutStatus).not.toHaveBeenCalled();
  });

  describe("with refreshOnWatch", () => {
    it("reads a cached directory again on mount and shows the cached status meanwhile", async () => {
      const cached = status("/repo", { isGit: false });
      const read = pendingRead();
      const { hook } = setup({ cwd: "/repo", refreshOnWatch: true, cached: { "/repo": cached } });
      expect(h.getCheckoutStatus.mock.calls).toEqual([["/repo"]]);
      expect(hook.result.current.status).toBe(cached);
      expect(hook.result.current.isLoading).toBe(false);

      read.finish(status("/repo"));
      await waitFor(() => {
        expect(hook.result.current.status).toEqual(status("/repo"));
      });
      // Rendering again while watching the same directory is no new read.
      hook.rerender({ cwd: "/repo" });
      expect(h.getCheckoutStatus).toHaveBeenCalledTimes(1);
    });

    it("reads a directory with no cached status once", async () => {
      const { hook } = setup({ cwd: "/repo", refreshOnWatch: true });
      await waitFor(() => {
        expect(hook.result.current.status).toEqual(status("/repo"));
      });
      expect(h.getCheckoutStatus).toHaveBeenCalledTimes(1);
    });

    it("reads every directory it switches to, including one it has read before", async () => {
      const { hook } = setup({
        cwd: "/one",
        refreshOnWatch: true,
        cached: {
          "/one": status("/one", { isGit: false }),
          "/two": status("/two", { isGit: false }),
        },
      });
      await waitFor(() => {
        expect(hook.result.current.status).toEqual(status("/one"));
      });

      hook.rerender({ cwd: "/two" });
      // The status shown always belongs to the directory being watched.
      expect(hook.result.current.status).toEqual(status("/two", { isGit: false }));
      await waitFor(() => {
        expect(hook.result.current.status).toEqual(status("/two"));
      });

      hook.rerender({ cwd: "/one" });
      await waitFor(() => {
        expect(h.getCheckoutStatus).toHaveBeenCalledTimes(3);
      });
      expect(h.getCheckoutStatus.mock.calls).toEqual([["/one"], ["/two"], ["/one"]]);
    });

    it("reads the directory again once the host is connected again", async () => {
      h.connected.current = false;
      const { hook } = setup({
        cwd: "/repo",
        refreshOnWatch: true,
        cached: { "/repo": status("/repo", { isGit: false }) },
      });
      expect(h.getCheckoutStatus).not.toHaveBeenCalled();
      h.connected.current = true;
      hook.rerender({ cwd: "/repo" });
      await waitFor(() => {
        expect(hook.result.current.status).toEqual(status("/repo"));
      });
      expect(h.getCheckoutStatus).toHaveBeenCalledTimes(1);
    });

    // Workspace screens share this cache. A read that failed must not tell them the checkout
    // stopped being a repository, put their query in an error state, or count as a refresh.
    it("leaves the shared status untouched when a re-read reports a failure", async () => {
      const cached = status("/repo", { isDirty: true });
      const read = pendingRead();
      const { hook, queryClient } = setup({
        cwd: "/repo",
        refreshOnWatch: true,
        cached: { "/repo": cached },
      });
      const before = queryClient.getQueryState(repoKey);
      h.getCheckoutStatus.mockResolvedValueOnce(failedStatus("/repo"));
      await act(async () => {
        read.finish(failedStatus("/repo"));
        // Settles after the read started on mount, which began first.
        await hook.result.current.refresh();
      });
      expect(h.getCheckoutStatus).toHaveBeenCalledTimes(2);
      expect(hook.result.current.status).toBe(cached);
      expect(hook.result.current.isError).toBe(false);
      expect(queryClient.getQueryState(repoKey)).toEqual(before);
    });

    it("leaves the shared status untouched when a re-read is rejected", async () => {
      const cached = status("/repo");
      const read = pendingRead();
      const { hook, queryClient } = setup({
        cwd: "/repo",
        refreshOnWatch: true,
        cached: { "/repo": cached },
      });
      const before = queryClient.getQueryState(repoKey);
      h.getCheckoutStatus.mockRejectedValueOnce(new Error("request timed out"));
      await act(async () => {
        read.fail(new Error("request timed out"));
        await hook.result.current.refresh();
      });
      expect(h.getCheckoutStatus).toHaveBeenCalledTimes(2);
      expect(hook.result.current.status).toBe(cached);
      expect(hook.result.current.isError).toBe(false);
      expect(queryClient.getQueryState(repoKey)).toEqual(before);
    });
  });
});
