/**
 * @vitest-environment jsdom
 */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkoutStatusQueryKey } from "@/git/query-keys";
import { useWorkspaceCheckoutStatus } from "./use-workspace-checkout-status";

const h = vi.hoisted(() => ({
  fetchCheckoutStatus: vi.fn(async (_input: Record<string, unknown>): Promise<unknown> => null),
}));

vi.mock("@/git/checkout-status-cache", () => ({
  fetchCheckoutStatus: (input: Record<string, unknown>) => h.fetchCheckoutStatus(input),
}));

vi.mock("@/runtime/host-runtime", () => ({}));

type HookInput = Parameters<typeof useWorkspaceCheckoutStatus>[0];

const client = { getCheckoutStatus: vi.fn() } as unknown as DaemonClient;

function setup(
  overrides: Partial<HookInput> = {},
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const hook = renderHook(
    () =>
      useWorkspaceCheckoutStatus({
        client,
        isConnected: true,
        isRouteFocused: true,
        normalizedServerId: "server-1",
        normalizedWorkspaceId: "ws-1",
        workspaceDirectory: "/repo/app",
        ...overrides,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
  return { hook, queryClient };
}

beforeEach(() => {
  h.fetchCheckoutStatus.mockReset();
  h.fetchCheckoutStatus.mockResolvedValue({ isGit: true, currentBranch: "main" });
});

afterEach(() => {
  cleanup();
});

describe("useWorkspaceCheckoutStatus", () => {
  it("loads the checkout status of the focused, connected workspace", async () => {
    const { hook, queryClient } = setup();
    expect(hook.result.current.isCheckoutStatusLoading).toBe(true);

    await waitFor(() => {
      expect(hook.result.current.checkoutQuery.data).toEqual({
        isGit: true,
        currentBranch: "main",
      });
    });

    expect(h.fetchCheckoutStatus).toHaveBeenCalledWith({
      client,
      serverId: "server-1",
      cwd: "/repo/app",
    });
    expect(hook.result.current.isCheckoutStatusLoading).toBe(false);
    expect(queryClient.getQueryData(checkoutStatusQueryKey("server-1", "/repo/app"))).toEqual({
      isGit: true,
      currentBranch: "main",
    });
  });

  it("stops loading once the status request has failed", async () => {
    h.fetchCheckoutStatus.mockRejectedValue(new Error("not a repository"));
    const { hook } = setup();

    await waitFor(() => {
      expect(hook.result.current.checkoutQuery.isError).toBe(true);
    });

    expect(hook.result.current.isCheckoutStatusLoading).toBe(false);
    expect(hook.result.current.checkoutQuery.error?.message).toBe("not a repository");
  });

  it("reads a restored checkout even when the archived path had a cached error", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(checkoutStatusQueryKey("server-1", "/repo/app"), {
      isGit: false,
      error: { code: "UNKNOWN", message: "No such file or directory" },
    });
    const { hook } = setup({}, queryClient);
    await waitFor(() => expect(hook.result.current.checkoutQuery.data?.isGit).toBe(true));
    expect(h.fetchCheckoutStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "a background route", overrides: { isRouteFocused: false } },
    { name: "a disconnected host", overrides: { isConnected: false } },
    { name: "a missing client", overrides: { client: null } },
    { name: "a workspace without a directory", overrides: { workspaceDirectory: null } },
  ])("does not ask for the status of $name", ({ overrides }) => {
    const { hook } = setup(overrides);

    expect(hook.result.current.isCheckoutStatusLoading).toBe(false);
    expect(hook.result.current.checkoutQuery.data).toBeUndefined();
    expect(h.fetchCheckoutStatus).not.toHaveBeenCalled();
  });

  it("keeps a directory-less workspace from sharing another workspace's cached status", () => {
    const { hook, queryClient } = setup({ workspaceDirectory: null });
    queryClient.setQueryData(checkoutStatusQueryKey("server-1", "/repo/app"), { isGit: true });

    expect(hook.result.current.checkoutQuery.data).toBeUndefined();
    expect(
      queryClient
        .getQueryCache()
        .find({ queryKey: checkoutStatusQueryKey("server-1", "missing-workspace-directory:ws-1") }),
    ).toBeDefined();
  });
});
