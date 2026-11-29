/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSidebarWorkspacePinController } from "./use-sidebar-workspace-pin";
import { useWorkspaceClipboardActions } from "./use-workspace-clipboard-actions";
import { useWorkspaceReadState } from "./use-workspace-read-state";

const env = vi.hoisted(() => ({
  hasClient: true,
  status: "done" as string | null,
  supportsMarkUnread: true,
  toast: { show: vi.fn(), copied: vi.fn(), error: vi.fn() },
  setWorkspacePinned: vi.fn(),
  clearWorkspaceAttention: vi.fn(),
  markWorkspaceUnread: vi.fn(),
  setStringAsync: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => env.toast }));
vi.mock("expo-clipboard", () => ({ setStringAsync: env.setStringAsync }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () =>
      env.hasClient
        ? {
            setWorkspacePinned: env.setWorkspacePinned,
            clearWorkspaceAttention: env.clearWorkspaceAttention,
          }
        : null,
  }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "workspaceMarkUnread" && env.supportsMarkUnread,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: (
    _serverId: string,
    _workspaceId: string,
    select: (workspace: { status: string }) => unknown,
  ) => (env.status === null ? null : select({ status: env.status })),
}));
vi.mock("@/workspace/mark-unread", () => ({ markWorkspaceUnread: env.markWorkspaceUnread }));

function withQueryClient({ children }: { children: ReactNode }) {
  const [client] = React.useState(() => new QueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function workspace(key: string, pinnedAt: string | null = null) {
  return { serverId: "server-a", workspaceId: key, workspaceKey: `server-a:${key}`, pinnedAt };
}

beforeEach(() => {
  env.hasClient = true;
  env.status = "done";
  env.supportsMarkUnread = true;
  for (const mock of Object.values(env.toast)) mock.mockReset();
  env.setWorkspacePinned.mockReset();
  env.setWorkspacePinned.mockResolvedValue(undefined);
  env.clearWorkspaceAttention.mockReset();
  env.clearWorkspaceAttention.mockResolvedValue(undefined);
  env.markWorkspaceUnread.mockReset();
  env.markWorkspaceUnread.mockResolvedValue(undefined);
  env.setStringAsync.mockReset();
  env.setStringAsync.mockResolvedValue(true);
});

afterEach(cleanup);

describe("useSidebarWorkspacePinController", () => {
  it("pins an unpinned workspace and unpins a pinned one", async () => {
    const { result } = renderHook(() => useSidebarWorkspacePinController(), {
      wrapper: withQueryClient,
    });

    act(() => result.current(workspace("ws-1")));
    await vi.waitFor(() => expect(env.setWorkspacePinned).toHaveBeenCalledWith("ws-1", true));

    act(() => result.current(workspace("ws-2", "2026-04-01T00:00:00.000Z")));
    await vi.waitFor(() => expect(env.setWorkspacePinned).toHaveBeenCalledWith("ws-2", false));
    expect(env.toast.error).not.toHaveBeenCalled();
  });

  it("ignores a second toggle for a workspace until the first has settled", async () => {
    const settled = Promise.withResolvers<void>();
    env.setWorkspacePinned.mockReturnValueOnce(settled.promise);
    const first = renderHook(() => useSidebarWorkspacePinController(), {
      wrapper: withQueryClient,
    });
    // The keyboard shortcut and a row menu each hold their own controller.
    const second = renderHook(() => useSidebarWorkspacePinController(), {
      wrapper: withQueryClient,
    });

    act(() => first.result.current(workspace("ws-3")));
    act(() => second.result.current(workspace("ws-3")));
    await vi.waitFor(() => expect(env.setWorkspacePinned).toHaveBeenCalledOnce());

    await act(async () => {
      settled.resolve();
      await settled.promise;
    });
    await vi.waitFor(() => {
      act(() => second.result.current(workspace("ws-3", "2026-04-01T00:00:00.000Z")));
      expect(env.setWorkspacePinned).toHaveBeenCalledTimes(2);
    });
    expect(env.setWorkspacePinned).toHaveBeenLastCalledWith("ws-3", false);
  });

  it("reports the host's refusal and allows another attempt", async () => {
    env.setWorkspacePinned.mockRejectedValueOnce(new Error("workspace archived"));
    const { result } = renderHook(() => useSidebarWorkspacePinController(), {
      wrapper: withQueryClient,
    });

    act(() => result.current(workspace("ws-4")));
    await vi.waitFor(() => expect(env.toast.error).toHaveBeenCalledWith("workspace archived"));

    await vi.waitFor(() => {
      act(() => result.current(workspace("ws-4")));
      expect(env.setWorkspacePinned).toHaveBeenCalledTimes(2);
    });
  });

  it("says the host is disconnected when there is no client", async () => {
    env.hasClient = false;
    const { result } = renderHook(() => useSidebarWorkspacePinController(), {
      wrapper: withQueryClient,
    });

    act(() => result.current(workspace("ws-5")));

    await vi.waitFor(() =>
      expect(env.toast.error).toHaveBeenCalledWith("sidebar.workspace.toasts.hostDisconnected"),
    );
    expect(env.setWorkspacePinned).not.toHaveBeenCalled();
  });

  it("uses the generic message for a failure that is not an Error", async () => {
    env.setWorkspacePinned.mockRejectedValueOnce("nope");
    const { result } = renderHook(() => useSidebarWorkspacePinController(), {
      wrapper: withQueryClient,
    });

    act(() => result.current(workspace("ws-6")));

    await vi.waitFor(() =>
      expect(env.toast.error).toHaveBeenCalledWith("sidebar.workspace.toasts.hostDisconnected"),
    );
  });
});

describe("useWorkspaceClipboardActions", () => {
  const base = { workspaceId: "ws-1", workspaceDirectory: " /repo/app ", currentBranch: "main" };

  it("copies the workspace path and confirms it", () => {
    const { result } = renderHook(() => useWorkspaceClipboardActions());

    result.current.copyPath(base);

    expect(env.setStringAsync).toHaveBeenCalledExactlyOnceWith("/repo/app");
    expect(env.toast.copied).toHaveBeenCalledExactlyOnceWith("sidebar.workspace.toasts.pathCopied");
  });

  it("explains why a workspace without a directory cannot be copied", () => {
    const { result } = renderHook(() => useWorkspaceClipboardActions());

    result.current.copyPath({ ...base, workspaceDirectory: null });

    expect(env.setStringAsync).not.toHaveBeenCalled();
    expect(env.toast.error).toHaveBeenCalledExactlyOnceWith(
      "Workspace directory is missing for workspace ws-1",
    );
    expect(env.toast.copied).not.toHaveBeenCalled();
  });

  it("copies the branch name, and does nothing without one", () => {
    const { result } = renderHook(() => useWorkspaceClipboardActions());

    result.current.copyBranchName({ ...base, currentBranch: null });
    expect(env.setStringAsync).not.toHaveBeenCalled();

    result.current.copyBranchName(base);
    expect(env.setStringAsync).toHaveBeenCalledExactlyOnceWith("main");
    expect(env.toast.copied).toHaveBeenCalledExactlyOnceWith(
      "sidebar.workspace.toasts.branchNameCopied",
    );
  });
});

describe("useWorkspaceReadState", () => {
  function mount() {
    return renderHook(() => useWorkspaceReadState({ serverId: "server-a", workspaceId: "ws-1" }));
  }

  it.each(["attention", "failed"])(
    "clears attention for a workspace that is %s",
    async (status) => {
      env.status = status;
      const { result } = mount();
      expect(result.current).toMatchObject({ hasClearableAttention: true, canMarkUnread: false });

      await result.current.clearAttention();
      await result.current.markUnread();

      expect(env.clearWorkspaceAttention).toHaveBeenCalledExactlyOnceWith("ws-1");
      expect(env.markWorkspaceUnread).not.toHaveBeenCalled();
    },
  );

  it("marks a finished workspace unread on a host that supports it", async () => {
    const { result } = mount();
    expect(result.current).toMatchObject({ hasClearableAttention: false, canMarkUnread: true });

    await result.current.markUnread();
    await result.current.clearAttention();

    expect(env.markWorkspaceUnread).toHaveBeenCalledExactlyOnceWith("server-a", "ws-1");
    expect(env.clearWorkspaceAttention).not.toHaveBeenCalled();
  });

  it("offers neither action for a running workspace, an old host, or a missing workspace", async () => {
    env.status = "running";
    expect(mount().result.current).toMatchObject({
      hasClearableAttention: false,
      canMarkUnread: false,
    });

    env.status = "done";
    env.supportsMarkUnread = false;
    const oldHost = mount();
    expect(oldHost.result.current.canMarkUnread).toBe(false);
    await oldHost.result.current.markUnread();
    expect(env.markWorkspaceUnread).not.toHaveBeenCalled();

    env.status = null;
    expect(mount().result.current).toMatchObject({
      hasClearableAttention: false,
      canMarkUnread: false,
    });
  });

  it("fails to clear attention while the host is disconnected", async () => {
    env.status = "attention";
    env.hasClient = false;
    const { result } = mount();

    await expect(result.current.clearAttention()).rejects.toThrow(
      "workspace.terminal.hostDisconnected",
    );
  });
});
