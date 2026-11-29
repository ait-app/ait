/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { checkoutStatusQueryKey } from "@/git/query-keys";
import { useBranchSwitcher } from "./use-branch-switcher";

const mocks = vi.hoisted(() => ({ confirmDialog: vi.fn() }));

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const SERVER_ID = "server-a";
const WORKSPACE_ID = "ws-1";
const CWD = "/repo";
const STASH_KEY = ["stashList", SERVER_ID, WORKSPACE_ID];
const STATUS_KEY = checkoutStatusQueryKey(SERVER_ID, CWD);

const client = {
  getBranchSuggestions: vi.fn(),
  stashList: vi.fn(),
  stashSave: vi.fn(),
  stashPop: vi.fn(),
  checkoutSwitchBranch: vi.fn(),
};

const toast = { show: vi.fn(), copied: vi.fn(), error: vi.fn() } satisfies ToastApi;

interface Options {
  hasClient?: boolean;
  workspaceDirectory?: string | null;
  currentBranchName?: string | null;
  isGitCheckout?: boolean;
  isConnected?: boolean;
}

function mount(options: Options = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  queryClient.setQueryData(STASH_KEY, []);
  queryClient.setQueryData(STATUS_KEY, { clean: true });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = renderHook(
    (props: Options) =>
      useBranchSwitcher({
        client: props.hasClient === false ? null : (client as unknown as DaemonClient),
        normalizedServerId: SERVER_ID,
        normalizedWorkspaceId: WORKSPACE_ID,
        workspaceDirectory: props.workspaceDirectory === undefined ? CWD : props.workspaceDirectory,
        currentBranchName: props.currentBranchName === undefined ? "main" : props.currentBranchName,
        isGitCheckout: props.isGitCheckout ?? true,
        isConnected: props.isConnected ?? true,
        toast,
        queryClient,
      }),
    { wrapper, initialProps: options },
  );
  const isInvalidated = (key: readonly unknown[]) =>
    queryClient.getQueryState(key)?.isInvalidated === true;
  return { view, queryClient, isInvalidated };
}

beforeEach(() => {
  for (const mock of Object.values(client)) mock.mockReset();
  for (const mock of Object.values(toast)) mock.mockReset();
  mocks.confirmDialog.mockReset();
  client.checkoutSwitchBranch.mockResolvedValue({ error: null });
  client.stashList.mockResolvedValue({ entries: [] });
  client.stashSave.mockResolvedValue({ error: null });
  client.stashPop.mockResolvedValue({ error: null });
  client.getBranchSuggestions.mockResolvedValue({ branches: ["main", "feature/a"], error: null });
});

afterEach(cleanup);

describe("useBranchSwitcher suggestions", () => {
  it("loads branches for the workspace directory once the picker opens", async () => {
    const { view } = mount();
    expect(view.result.current.isOpen).toBe(false);
    expect(view.result.current.branchOptions).toEqual([]);
    expect(client.getBranchSuggestions).not.toHaveBeenCalled();

    act(() => view.result.current.setIsOpen(true));

    await waitFor(() =>
      expect(view.result.current.branchOptions).toEqual([
        { id: "main", label: "main" },
        { id: "feature/a", label: "feature/a" },
      ]),
    );
    expect(client.getBranchSuggestions).toHaveBeenCalledWith({ cwd: CWD, limit: 200 });
  });

  it.each([
    ["outside a git checkout", { isGitCheckout: false }],
    ["while disconnected", { isConnected: false }],
    ["without a client", { hasClient: false }],
    ["without a workspace directory", { workspaceDirectory: null }],
  ])("does not ask for branches %s", (_label, options) => {
    const { view } = mount(options);

    act(() => view.result.current.setIsOpen(true));

    expect(client.getBranchSuggestions).not.toHaveBeenCalled();
    expect(view.result.current.branchOptions).toEqual([]);
  });

  it("offers no branches when the host cannot list them", async () => {
    client.getBranchSuggestions.mockResolvedValue({ branches: [], error: "not a repository" });
    const { view, queryClient } = mount();

    act(() => view.result.current.setIsOpen(true));

    const key = ["branchSuggestions", SERVER_ID, WORKSPACE_ID];
    await waitFor(() => expect(queryClient.getQueryState(key)?.status).toBe("error"));
    expect(queryClient.getQueryState(key)?.error).toEqual(new Error("not a repository"));
    expect(view.result.current.branchOptions).toEqual([]);
  });
});

describe("useBranchSwitcher switching", () => {
  it("ignores the branch that is already checked out", () => {
    const { view } = mount();

    act(() => view.result.current.handleBranchSelect("main"));

    expect(client.checkoutSwitchBranch).not.toHaveBeenCalled();
  });

  it("does nothing without a client", () => {
    const { view } = mount({ hasClient: false });

    act(() => view.result.current.handleBranchSelect("feature/a"));

    expect(client.checkoutSwitchBranch).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("switches and refreshes the checkout and stash queries", async () => {
    const { view, isInvalidated } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(client.stashList).toHaveBeenCalledWith(CWD, { paseoOnly: true }));
    expect(client.checkoutSwitchBranch).toHaveBeenCalledWith(CWD, "feature/a");
    expect(isInvalidated(STASH_KEY)).toBe(true);
    expect(isInvalidated(STATUS_KEY)).toBe(true);
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("offers to restore a stash saved for the target branch", async () => {
    client.stashList.mockResolvedValue({
      entries: [
        { index: 0, branch: "other" },
        { index: 3, branch: "feature/a" },
      ],
    });
    mocks.confirmDialog.mockResolvedValue(true);
    const { view } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(toast.show).toHaveBeenCalledWith("branchSwitcher.stashRestored"));
    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: "branchSwitcher.restoreStashTitle",
      message: "branchSwitcher.restoreStashMessage",
      confirmLabel: "branchSwitcher.restore",
      cancelLabel: "branchSwitcher.later",
    });
    expect(client.stashPop).toHaveBeenCalledWith(CWD, 3);
  });

  it("keeps the stash when the user postpones restoring it", async () => {
    client.stashList.mockResolvedValue({ entries: [{ index: 3, branch: "feature/a" }] });
    mocks.confirmDialog.mockResolvedValue(false);
    const { view } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
    expect(client.stashPop).not.toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("reports a stash that could not be restored", async () => {
    client.stashList.mockResolvedValue({ entries: [{ index: 1, branch: "feature/a" }] });
    client.stashPop.mockResolvedValue({ error: { message: "conflict in app.ts" } });
    mocks.confirmDialog.mockResolvedValue(true);
    const { view } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("conflict in app.ts"));
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("treats a failed stash lookup as nothing to restore", async () => {
    client.stashList.mockRejectedValue(new Error("stash list failed"));
    const { view } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(client.stashList).toHaveBeenCalledOnce());
    expect(toast.error).not.toHaveBeenCalled();
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
  });

  it("reports why the switch was refused", async () => {
    client.checkoutSwitchBranch.mockResolvedValue({ error: { message: "branch is locked" } });
    const { view, isInvalidated } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("branch is locked"));
    expect(isInvalidated(STATUS_KEY)).toBe(false);
    expect(client.stashList).not.toHaveBeenCalled();
  });

  it("reports a switch request that failed outright", async () => {
    const { view } = mount();

    client.checkoutSwitchBranch.mockRejectedValueOnce(new Error("timed out"));
    act(() => view.result.current.handleBranchSelect("feature/a"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("timed out"));

    client.checkoutSwitchBranch.mockRejectedValueOnce("boom");
    act(() => view.result.current.handleBranchSelect("feature/a"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("branchSwitcher.failedToSwitch"));
  });
});

describe("useBranchSwitcher with uncommitted changes", () => {
  const dirty = { error: { message: "You have Uncommitted changes" } };

  it("stashes under the current branch and retries the switch", async () => {
    client.checkoutSwitchBranch.mockResolvedValueOnce(dirty).mockResolvedValueOnce({ error: null });
    mocks.confirmDialog.mockResolvedValue(true);
    const { view, isInvalidated } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(client.checkoutSwitchBranch).toHaveBeenCalledTimes(2));
    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: "branchSwitcher.uncommittedTitle",
      message: "branchSwitcher.uncommittedMessage",
      confirmLabel: "branchSwitcher.stashAndSwitch",
      cancelLabel: "common.actions.cancel",
    });
    expect(client.stashSave).toHaveBeenCalledWith(CWD, { branch: "main" });
    await waitFor(() => expect(isInvalidated(STATUS_KEY)).toBe(true));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("saves an unlabelled stash on a detached head", async () => {
    client.checkoutSwitchBranch.mockResolvedValueOnce(dirty).mockResolvedValueOnce({ error: null });
    mocks.confirmDialog.mockResolvedValue(true);
    const { view } = mount({ currentBranchName: null });

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(client.checkoutSwitchBranch).toHaveBeenCalledTimes(2));
    expect(client.stashSave).toHaveBeenCalledWith(CWD, { branch: undefined });
  });

  it("stays on the branch when the user cancels", async () => {
    client.checkoutSwitchBranch.mockResolvedValue(dirty);
    mocks.confirmDialog.mockResolvedValue(false);
    const { view } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
    expect(client.stashSave).not.toHaveBeenCalled();
    expect(client.checkoutSwitchBranch).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does not switch when the stash cannot be saved", async () => {
    client.checkoutSwitchBranch.mockResolvedValue(dirty);
    client.stashSave.mockResolvedValue({ error: { message: "nothing to stash" } });
    mocks.confirmDialog.mockResolvedValue(true);
    const { view } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("nothing to stash"));
    expect(client.checkoutSwitchBranch).toHaveBeenCalledOnce();
  });

  it("reports a switch that still fails after stashing", async () => {
    client.checkoutSwitchBranch
      .mockResolvedValueOnce(dirty)
      .mockResolvedValueOnce({ error: { message: "branch deleted" } });
    mocks.confirmDialog.mockResolvedValue(true);
    const { view, isInvalidated } = mount();

    act(() => view.result.current.handleBranchSelect("feature/a"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("branch deleted"));
    // The stash itself changed the working tree, so the queries were refreshed once.
    expect(isInvalidated(STASH_KEY)).toBe(true);
  });

  it("reports a stash request that failed outright", async () => {
    client.checkoutSwitchBranch.mockResolvedValue(dirty);
    mocks.confirmDialog.mockResolvedValue(true);
    const { view } = mount();

    client.stashSave.mockRejectedValueOnce(new Error("socket closed"));
    act(() => view.result.current.handleBranchSelect("feature/a"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("socket closed"));

    client.stashSave.mockRejectedValueOnce(undefined);
    act(() => view.result.current.handleBranchSelect("feature/a"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("branchSwitcher.failedToStash"));
  });
});

describe("useBranchSwitcher invalidateStashAndCheckout", () => {
  it("refreshes stash and checkout data for the workspace", async () => {
    const { view, isInvalidated } = mount();

    await act(async () => {
      await view.result.current.invalidateStashAndCheckout();
    });

    expect(isInvalidated(STASH_KEY)).toBe(true);
    expect(isInvalidated(STATUS_KEY)).toBe(true);
  });

  it("has nothing to refresh without a workspace directory", async () => {
    const { view, isInvalidated } = mount({ workspaceDirectory: null });

    await act(async () => {
      await view.result.current.invalidateStashAndCheckout();
    });

    expect(isInvalidated(STASH_KEY)).toBe(false);
  });
});
