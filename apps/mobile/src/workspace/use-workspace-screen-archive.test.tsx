// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildHostRootRoute, buildNewWorkspaceRoute } from "@/utils/host-routes";
import { useWorkspaceScreenArchive } from "./use-workspace-screen-archive";

interface TestWorkspace {
  id: string;
  name: string;
  workspaceKind: "worktree" | "directory";
  workspaceDirectory?: string;
  projectRootPath?: string;
  projectDisplayName?: string;
  projectId?: string;
  gitRuntime?: { isDirty?: boolean; aheadOfOrigin?: number };
  diffStat?: { additions: number; deletions: number } | null;
  archivingAt?: string | null;
}

const mocks = vi.hoisted(() => ({
  workspace: { current: null as unknown },
  checkoutStatus: { current: null as unknown },
  statusQueryCwd: vi.fn(),
  activeSelection: { current: null as null | { serverId: string; workspaceId: string } },
  client: { current: null as null | { archiveWorkspace: unknown } },
  archiveOptimistically: vi.fn(),
  confirmDialog: vi.fn(),
  toastError: vi.fn(),
  purgeWorkspace: vi.fn(),
  routerReplace: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("expo-router", () => ({ router: { replace: mocks.routerReplace } }));
vi.mock("@/git/use-status-query", () => ({
  useCheckoutStatusQuery: ({ cwd }: { cwd: string }) => {
    mocks.statusQueryCwd(cwd);
    return { status: mocks.checkoutStatus.current };
  },
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => mocks.activeSelection.current,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: (
    _serverId: string,
    _workspaceId: string,
    select: (descriptor: unknown) => unknown,
  ) => (mocks.workspace.current ? select(mocks.workspace.current) : null),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: {
        host: {
          workspaces: new Map(
            mocks.workspace.current
              ? [[(mocks.workspace.current as TestWorkspace).id, mocks.workspace.current]]
              : [],
          ),
        },
      },
    }),
  },
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: { getState: () => ({ purgeWorkspace: mocks.purgeWorkspace }) },
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => mocks.client.current }),
}));
vi.mock("@/workspace/workspace-archive", () => ({
  archiveWorkspaceOptimistically: mocks.archiveOptimistically,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: mocks.toastError }),
}));

const worktree: TestWorkspace = {
  id: "ws-1",
  name: "feature-login",
  workspaceKind: "worktree",
  workspaceDirectory: "/repos/app-login",
  projectRootPath: "/repos/app",
  projectDisplayName: "App",
  projectId: "project-app",
  gitRuntime: { isDirty: false, aheadOfOrigin: 0 },
  diffStat: null,
  archivingAt: null,
};

function renderArchive() {
  return renderHook(() => useWorkspaceScreenArchive({ serverId: "host", workspaceId: "ws-1" }));
}

beforeEach(() => {
  mocks.workspace.current = worktree;
  mocks.checkoutStatus.current = null;
  mocks.activeSelection.current = null;
  mocks.client.current = { archiveWorkspace: vi.fn() };
  mocks.archiveOptimistically.mockReset().mockResolvedValue(undefined);
  mocks.confirmDialog.mockReset().mockResolvedValue(true);
  mocks.toastError.mockReset();
  mocks.purgeWorkspace.mockReset();
  mocks.routerReplace.mockReset();
  mocks.statusQueryCwd.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("useWorkspaceScreenArchive", () => {
  it("archives a clean worktree without asking, purges its layout and leaves it when on screen", async () => {
    mocks.activeSelection.current = { serverId: "host", workspaceId: "ws-1" };
    const { result } = renderArchive();
    expect(result.current).toMatchObject({ canArchive: true, isArchiving: false });
    expect(mocks.statusQueryCwd).toHaveBeenLastCalledWith("/repos/app-login");

    act(() => {
      result.current.archive();
    });

    await waitFor(() => expect(mocks.purgeWorkspace).toHaveBeenCalledWith("host:ws-1"));
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
    expect(mocks.archiveOptimistically).toHaveBeenCalledWith({
      client: mocks.client.current,
      workspace: { serverId: "host", workspaceId: "ws-1" },
    });
    expect(mocks.routerReplace).toHaveBeenCalledWith(
      buildNewWorkspaceRoute({
        serverId: "host",
        sourceDirectory: "/repos/app",
        displayName: "App",
        projectId: "project-app",
      }),
    );
    await waitFor(() => expect(result.current.isArchiving).toBe(false));
  });

  it("stays on the current screen when another workspace is the active one", async () => {
    mocks.activeSelection.current = { serverId: "host", workspaceId: "ws-other" };
    const { result } = renderArchive();

    act(() => {
      result.current.archive();
    });

    await waitFor(() => expect(mocks.purgeWorkspace).toHaveBeenCalled());
    expect(mocks.routerReplace).not.toHaveBeenCalled();
  });

  it("goes to the host root when the archived workspace has no directory to start from", async () => {
    mocks.workspace.current = { id: "ws-1", name: "scratch", workspaceKind: "directory" };
    mocks.activeSelection.current = { serverId: "host", workspaceId: "ws-1" };
    const { result } = renderArchive();
    expect(mocks.statusQueryCwd).toHaveBeenLastCalledWith("");
    expect(result.current.canArchive).toBe(true);

    act(() => {
      result.current.archive();
    });

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith(buildHostRootRoute("host")),
    );
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
  });

  it("warns with the live checkout status rather than the cached summary", async () => {
    mocks.workspace.current = { ...worktree, diffStat: { additions: 1, deletions: 3 } };
    mocks.checkoutStatus.current = { isGit: true, isDirty: true, aheadOfOrigin: 2 };
    mocks.confirmDialog.mockResolvedValue(false);
    const { result } = renderArchive();

    act(() => {
      result.current.archive();
    });

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledTimes(1));
    const prefix = "workspace.git.actions.archiveWarning";
    const diffStat = `${prefix}.addedLine {"count":1}, ${prefix}.deletedLines {"count":3}`;
    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: `${prefix}.title {"workspaceName":"feature-login"}`,
      message: [
        `${prefix}.uncommittedChangesWithDiff ${JSON.stringify({ diffStat })}`,
        `${prefix}.unpushedCommits {"count":2}`,
      ].join("\n"),
      confirmLabel: `${prefix}.confirm`,
      cancelLabel: `${prefix}.cancel`,
      destructive: true,
    });
    expect(mocks.archiveOptimistically).not.toHaveBeenCalled();
    expect(mocks.routerReplace).not.toHaveBeenCalled();
  });

  it("uses singular and plural line labels and archives once the warning is confirmed", async () => {
    mocks.workspace.current = {
      ...worktree,
      gitRuntime: { isDirty: true, aheadOfOrigin: 1 },
      diffStat: { additions: 4, deletions: 1 },
    };
    // A non-git status carries no risk information; the cached summary decides.
    mocks.checkoutStatus.current = { isGit: false };
    const { result } = renderArchive();

    act(() => {
      result.current.archive();
    });

    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(1));
    expect(mocks.archiveOptimistically).toHaveBeenCalledWith({
      client: mocks.client.current,
      workspace: { serverId: "host", workspaceId: "ws-1" },
      confirmedWarnings: [{ kind: "uncommittedChanges" }],
    });
    const prefix = "workspace.git.actions.archiveWarning";
    const diffStat = `${prefix}.addedLines {"count":4}, ${prefix}.deletedLine {"count":1}`;
    expect(mocks.confirmDialog.mock.calls[0]?.[0].message).toBe(
      [
        `${prefix}.uncommittedChangesWithDiff ${JSON.stringify({ diffStat })}`,
        `${prefix}.unpushedCommit {"count":1}`,
      ].join("\n"),
    );
  });

  it("requires fresh confirmation for new daemon risks and stops on cancel", async () => {
    const warnings = [
      { kind: "runningAgents", workspaceId: "ws-1", count: 2 },
      { kind: "unreachableCommits", count: 3 },
      { kind: "runningSetup", workspaceId: "ws-1" },
    ];
    mocks.archiveOptimistically
      .mockResolvedValueOnce(warnings)
      .mockResolvedValueOnce([
        ...warnings,
        { kind: "runningTerminals", workspaceId: "ws-1", count: 1 },
      ]);
    mocks.confirmDialog.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { result } = renderArchive();
    act(() => result.current.archive());
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledTimes(2));
    expect(mocks.confirmDialog.mock.calls[0]?.[0].message).toContain('runningAgents {"count":2}');
    expect(mocks.confirmDialog.mock.calls[0]?.[0].message).toContain(
      'unreachableCommits {"count":3}',
    );
    expect(mocks.confirmDialog.mock.calls[0]?.[0].message).toContain("runningSetup");
    expect(mocks.confirmDialog.mock.calls[1]?.[0].message).toContain("runningTerminals");
    expect(mocks.archiveOptimistically.mock.calls[1]?.[0]).toMatchObject({
      confirmedWarnings: warnings,
    });
    expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(2);
    expect(mocks.purgeWorkspace).not.toHaveBeenCalled();
  });

  it("does not force the archive when only unpushed commits are at risk", async () => {
    mocks.workspace.current = {
      ...worktree,
      gitRuntime: { isDirty: false, aheadOfOrigin: 2 },
      diffStat: null,
    };
    const { result } = renderArchive();

    act(() => {
      result.current.archive();
    });

    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(1));
    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
    expect(mocks.archiveOptimistically).toHaveBeenCalledWith({
      client: mocks.client.current,
      workspace: { serverId: "host", workspaceId: "ws-1" },
    });
  });

  it("cannot archive a worktree until its archive risk is known", () => {
    mocks.workspace.current = { ...worktree, gitRuntime: undefined };
    expect(renderArchive().result.current.canArchive).toBe(false);
    cleanup();

    mocks.checkoutStatus.current = { isGit: true, isDirty: false, aheadOfOrigin: 0 };
    expect(renderArchive().result.current.canArchive).toBe(true);
    cleanup();

    mocks.workspace.current = null;
    expect(renderArchive().result.current).toMatchObject({ canArchive: false, isArchiving: false });
  });

  it("reports an archive that is already under way", () => {
    mocks.workspace.current = { ...worktree, archivingAt: "2026-11-29T00:00:00Z" };

    expect(renderArchive().result.current.isArchiving).toBe(true);
  });

  it("shows as archiving while the request runs, then reports the failure and keeps the layout", async () => {
    let failArchive: (error: unknown) => void = () => undefined;
    mocks.archiveOptimistically.mockReturnValue(
      new Promise((_resolve, reject) => {
        failArchive = reject;
      }),
    );
    const { result } = renderArchive();

    act(() => {
      result.current.archive();
    });
    await waitFor(() => expect(result.current.isArchiving).toBe(true));

    await act(async () => {
      failArchive(new Error("worktree is locked"));
    });

    await waitFor(() => expect(result.current.isArchiving).toBe(false));
    expect(mocks.toastError).toHaveBeenCalledWith("worktree is locked");
    expect(mocks.purgeWorkspace).not.toHaveBeenCalled();
  });

  it("uses a generic failure message for a non-error rejection", async () => {
    mocks.archiveOptimistically.mockRejectedValue("nope");
    const { result } = renderArchive();

    act(() => {
      result.current.archive();
    });

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("sidebar.workspace.toasts.archiveFailed"),
    );
  });

  it("tells the user the host is disconnected instead of archiving", async () => {
    mocks.client.current = null;
    mocks.activeSelection.current = { serverId: "host", workspaceId: "ws-1" };
    const { result } = renderArchive();

    act(() => {
      result.current.archive();
    });

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("sidebar.workspace.toasts.hostDisconnected"),
    );
    expect(mocks.archiveOptimistically).not.toHaveBeenCalled();
    expect(mocks.routerReplace).not.toHaveBeenCalled();
    expect(result.current.isArchiving).toBe(false);
  });
});
