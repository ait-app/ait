// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { ToggleSidebarWorkspacePin } from "@/hooks/use-sidebar-workspace-pin";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  useSidebarWorkspaceRowActions,
  type SidebarWorkspaceRowActions,
} from "./sidebar-workspace-row-actions";

const { toastError, readState, row } = vi.hoisted(() => ({
  toastError: vi.fn(),
  row: {
    archive: vi.fn(),
    copyPath: vi.fn(),
    copyBranchName: vi.fn(),
    redirect: vi.fn(),
    shareClose: null as null | (() => void),
    archiveOptions: null as null | {
      onArchiveStarted: () => void;
      onSetHiding: (hiding: boolean) => void;
    },
    keyboard: null as null | { enabled: boolean; handle: () => boolean },
  },
  readState: {
    clearAttention: vi.fn<() => Promise<void>>(),
    markUnread: vi.fn<() => Promise<void>>(),
  },
}));

vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: toastError }) }));
vi.mock("@/workspace/use-workspace-archive", () => ({
  useWorkspaceArchive: (options: NonNullable<typeof row.archiveOptions>) => {
    row.archiveOptions = options;
    return { archive: row.archive };
  },
}));
vi.mock("@/workspace/sidebar-workspace-archive-redirect", () => ({
  redirectIfArchivingActiveWorkspace: row.redirect,
}));
vi.mock("@/hooks/use-workspace-clipboard-actions", () => ({
  useWorkspaceClipboardActions: () => ({
    copyPath: row.copyPath,
    copyBranchName: row.copyBranchName,
  }),
}));
vi.mock("@/hooks/use-workspace-read-state", () => ({
  useWorkspaceReadState: () => ({
    hasClearableAttention: true,
    canMarkUnread: true,
    clearAttention: readState.clearAttention,
    markUnread: readState.markUnread,
  }),
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: (options: NonNullable<typeof row.keyboard>) => {
    row.keyboard = options;
  },
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/components/workspace-rename-modal", () => ({
  WorkspaceRenameModal: ({ visible, onClose }: { visible: boolean; onClose: () => void }) =>
    visible ? (
      <button type="button" data-testid="rename-modal" onClick={onClose}>
        rename
      </button>
    ) : null,
}));
vi.mock("@/components/sharing/share-manager-sheet", () => ({
  ShareManagerSheet: ({
    visible,
    target,
    onClose,
  }: {
    visible: boolean;
    target: { resourceKind: string; resourceKey: string } | null;
    onClose: () => void;
  }) => {
    row.shareClose = onClose;
    return visible && target ? (
      <div data-testid="share-sheet">{`${target.resourceKind}:${target.resourceKey}`}</div>
    ) : null;
  },
}));
vi.mock("@/components/sidebar/sidebar-workspace-menu", () => ({
  SidebarWorkspaceMenu: () => null,
}));
vi.mock("@/components/sidebar/sidebar-workspace-row-content", () => ({}));
vi.mock("@/components/sidebar/workspace-trailing", () => ({}));

const workspace: SidebarWorkspaceEntry = {
  workspaceKey: "host:workspace",
  serverId: "host",
  workspaceId: "workspace",
  projectViewKey: "project",
  projectName: "project",
  projectRootPath: "/project",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "workspace",
  workspaceDirectory: "/project/workspace",
  workspaceDirectoryLabel: "workspace",
  title: null,
  currentBranch: null,
  statusBucket: "done",
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: null,
  prHint: null,
  archiveHasUncommittedChanges: null,
  archiveUnpushedCommitCount: null,
  scripts: [],
  hasRunningScripts: false,
};

let latestActions: SidebarWorkspaceRowActions | null = null;

function Row() {
  const { actions, shareSheet } = useSidebarWorkspaceRowActions({
    workspace,
    selected: false,
    canCopyBranchName: true,
    canPin: true,
    onToggleWorkspacePin: () => {},
  });
  latestActions = actions;
  return shareSheet;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  latestActions = null;
});

afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en");
});

describe("sidebar workspace row actions", () => {
  it("give every row Share and the workspace folder, whichever list renders it", () => {
    render(<Row />);
    expect(latestActions?.openInFileManagerPath).toBe("/project/workspace");
    expect(latestActions?.onShare).toBeTypeOf("function");

    act(() => latestActions?.onShare?.());
    expect(screen.getByTestId("share-sheet").textContent).toBe("workspace:workspace");
  });

  it("translates the fallback toasts when marking read or unread fails", async () => {
    await i18n.changeLanguage("zh-CN");
    readState.clearAttention.mockRejectedValue("offline");
    readState.markUnread.mockRejectedValue("offline");
    render(<Row />);

    act(() => latestActions?.onMarkAsRead?.());
    await waitFor(() =>
      expect(toastError).toHaveBeenLastCalledWith(
        i18n.t("sidebar.workspace.toasts.markAsReadFailed", { lng: "zh-CN" }),
      ),
    );
    act(() => latestActions?.onMarkAsUnread?.());
    await waitFor(() =>
      expect(toastError).toHaveBeenLastCalledWith(
        i18n.t("sidebar.workspace.toasts.markAsUnreadFailed", { lng: "zh-CN" }),
      ),
    );
  });

  it("keeps a thrown error's own message", async () => {
    readState.clearAttention.mockRejectedValue(new Error("Host is not connected"));
    render(<Row />);
    act(() => latestActions?.onMarkAsRead?.());
    await waitFor(() => expect(toastError).toHaveBeenLastCalledWith("Host is not connected"));
  });
});

describe("sidebar workspace row commands", () => {
  function SelectedRow({
    selected = true,
    onToggleWorkspacePin = () => {},
  }: {
    selected?: boolean;
    onToggleWorkspacePin?: ToggleSidebarWorkspacePin;
  }) {
    const { actions, renameModal, shareSheet, isArchiving } = useSidebarWorkspaceRowActions({
      workspace,
      selected,
      canCopyBranchName: false,
      canPin: true,
      onToggleWorkspacePin,
    });
    latestActions = actions;
    return (
      <>
        <span data-testid="archiving">{String(isArchiving)}</span>
        {renameModal}
        {shareSheet}
      </>
    );
  }

  it("archives from the menu or the keyboard, once, and leaves the workspace if it is open", () => {
    render(<SelectedRow />);
    expect(row.keyboard?.enabled).toBe(true);

    act(() => latestActions?.onArchive());
    expect(row.keyboard?.handle()).toBe(true);
    expect(row.archive).toHaveBeenCalledTimes(2);

    act(() => row.archiveOptions?.onArchiveStarted());
    expect(row.redirect).toHaveBeenCalledWith({
      serverId: "host",
      workspaceId: "workspace",
      activeWorkspaceSelection: { serverId: "host", workspaceId: "workspace" },
    });

    act(() => row.archiveOptions?.onSetHiding(true));
    expect(screen.getByTestId("archiving").textContent).toBe("true");
    expect(latestActions?.archiveStatus).toBe("pending");
    expect(row.keyboard?.enabled).toBe(false);
    act(() => latestActions?.onArchive());
    expect(row.archive).toHaveBeenCalledTimes(2);
  });

  it("does not redirect away from a workspace that is not open", () => {
    render(<SelectedRow selected={false} />);

    act(() => row.archiveOptions?.onArchiveStarted());

    expect(row.redirect).toHaveBeenCalledWith(
      expect.objectContaining({ activeWorkspaceSelection: null }),
    );
  });

  it("copies the path, pins, and opens and closes the rename dialog", () => {
    const onToggleWorkspacePin = vi.fn();
    render(<SelectedRow onToggleWorkspacePin={onToggleWorkspacePin} />);
    expect(latestActions?.onCopyBranchName).toBeUndefined();

    act(() => latestActions?.onCopyPath());
    act(() => latestActions?.onTogglePin?.());
    act(() => latestActions?.onRename());

    expect(row.copyPath).toHaveBeenCalledExactlyOnceWith(workspace);
    expect(onToggleWorkspacePin).toHaveBeenCalledExactlyOnceWith(workspace);
    act(() => screen.getByTestId("rename-modal").click());
    expect(screen.queryByTestId("rename-modal")).toBeNull();
  });

  it("copies the branch name when the row may", () => {
    render(<Row />);

    act(() => latestActions?.onCopyBranchName?.());

    expect(row.copyBranchName).toHaveBeenCalledExactlyOnceWith(workspace);
  });

  it("closes the share sheet", () => {
    render(<SelectedRow />);
    act(() => latestActions?.onShare?.());
    expect(screen.getByTestId("share-sheet")).toBeTruthy();

    act(() => row.shareClose?.());

    expect(screen.queryByTestId("share-sheet")).toBeNull();
  });
});
