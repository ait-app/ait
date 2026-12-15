// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { i18n } from "@/i18n/i18next";
import type { WorkspaceLabelTarget } from "@/workspace-labels/picker";
import { SidebarWorkspaceContextMenu, SidebarWorkspaceMenu } from "./sidebar-workspace-menu";

const seen = vi.hoisted(() => ({
  navigate: vi.fn(),
  labelTargets: [] as (WorkspaceLabelTarget | null)[],
  titleSource: "branch" as string,
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: seen.navigate,
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
// The shared icon stub does not carry these two.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Share2: () => null,
  Tag: () => null,
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { workspaceTitleSource: seen.titleSource } }),
}));
vi.mock("@/workspace-labels/picker", () => ({
  WORKSPACE_LABEL_PAGE_ID: "workspaceLabels",
  useWorkspaceLabelMenuPages: (target: WorkspaceLabelTarget | null) => {
    seen.labelTargets.push(target);
    return target ? [{ id: "workspaceLabels", title: "Labels", content: null }] : [];
  },
}));
vi.mock("@/workspace/open-in-file-manager/menu-item", () => ({
  OpenInFileManagerMenuItem: ({ path, testID }: { path?: string | null; testID: string }) =>
    path ? <div data-testid={testID}>{path}</div> : null,
}));
vi.mock("@/workspace/open-in-new-window/menu-item", () => ({
  OpenWorkspaceInNewWindowMenuItem: ({
    serverId,
    workspaceId,
    testID,
  }: {
    serverId?: string;
    workspaceId?: string;
    testID: string;
  }) =>
    serverId && workspaceId ? <div data-testid={testID}>{`${serverId}/${workspaceId}`}</div> : null,
}));

const workspace: SidebarWorkspaceEntry = {
  workspaceKey: "host:ws",
  serverId: "host",
  workspaceId: "ws",
  projectViewKey: "project",
  projectName: "ait",
  projectRootPath: "/ait",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "fix-login",
  workspaceDirectory: "/ait/fix-login",
  workspaceDirectoryLabel: "fix-login",
  title: null,
  currentBranch: "fix-login",
  statusBucket: "done",
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: null,
  prHint: null,
  archiveHasUncommittedChanges: null,
  archiveUnpushedCommitCount: null,
  scripts: [],
  hasRunningScripts: false,
  labels: ["urgent"],
};

function item(name: string): HTMLElement | null {
  return screen.queryByTestId(`sidebar-workspace-menu-${name}-host:ws`);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  seen.titleSource = "branch";
  seen.navigate.mockClear();
});
afterEach(() => {
  cleanup();
  seen.labelTargets.length = 0;
});

describe("workspace kebab menu", () => {
  async function open(props: Partial<Parameters<typeof SidebarWorkspaceMenu>[0]> = {}) {
    const onArchive = vi.fn();
    render(<SidebarWorkspaceMenu workspaceKey="host:ws" onArchive={onArchive} {...props} />);
    fireEvent.click(screen.getByTestId("sidebar-workspace-kebab-host:ws"));
    await screen.findByTestId("sidebar-workspace-menu-archive-host:ws");
    return { onArchive };
  }

  it("offers only archive for a workspace with nothing else to act on", async () => {
    const { onArchive } = await open();
    for (const name of [
      "copy-path",
      "copy-branch-name",
      "rename",
      "mark-as-read",
      "mark-as-unread",
      "pin",
      "share",
      "open-settings",
      "labels",
      "open-new-window",
      "open-folder",
    ]) {
      expect(item(name), name).toBeNull();
    }
    // Without a host and workspace id there is nothing to label.
    expect(seen.labelTargets.every((target) => target === null)).toBe(true);

    fireEvent.click(item("archive") as HTMLElement);
    expect(onArchive).toHaveBeenCalledTimes(1);
  });

  it("runs the action behind each entry it was given", async () => {
    const actions = {
      onCopyPath: vi.fn(),
      onCopyBranchName: vi.fn(),
      onRename: vi.fn(),
      onMarkAsRead: vi.fn(),
      onMarkAsUnread: vi.fn(),
      onTogglePin: vi.fn(),
      onShare: vi.fn(),
    };
    const entries: [string, keyof typeof actions, string][] = [
      ["copy-path", "onCopyPath", "Copy path"],
      ["copy-branch-name", "onCopyBranchName", "Copy branch name"],
      ["rename", "onRename", "Rename"],
      ["mark-as-read", "onMarkAsRead", "Mark as read"],
      ["mark-as-unread", "onMarkAsUnread", "Mark as unread"],
      ["pin", "onTogglePin", "Pin"],
      ["share", "onShare", "Share…"],
    ];
    for (const [name, action, label] of entries) {
      await open(actions);
      expect(item(name)?.textContent, name).toContain(label);
      fireEvent.click(item(name) as HTMLElement);
      expect(actions[action], name).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it("opens the selected row's settings from its kebab menu", async () => {
    await open({ serverId: "host", workspaceId: "ws" });
    fireEvent.click(item("open-settings") as HTMLElement);
    expect(seen.navigate).toHaveBeenCalledWith({
      serverId: "host",
      workspaceId: "ws",
      target: { kind: "settings" },
    });
  });

  it("offers to unpin a pinned workspace", async () => {
    await open({ isPinned: true, onTogglePin: vi.fn() });
    expect(item("pin")?.textContent).toContain("Unpin");
  });

  it("carries the workspace's identity to the labels page, new window and file manager", async () => {
    await open({
      serverId: "host",
      workspaceId: "ws",
      workspaceLabels: ["urgent"],
      openInFileManagerPath: "/ait/fix-login",
    });
    expect(item("labels")?.textContent).toContain("Labels");
    expect(seen.labelTargets.at(-1)).toEqual({
      serverId: "host",
      workspaceId: "ws",
      labels: ["urgent"],
    });
    expect(item("open-new-window")?.textContent).toBe("host/ws");
    expect(item("open-folder")?.textContent).toBe("/ait/fix-login");
  });

  it("shows the archive shortcut and that an archive is under way", async () => {
    await open({ archiveShortcutKeys: [["mod", "shift", "A"]], archiveStatus: "pending" });
    expect(item("archive")?.textContent).toContain("Archiving");
  });
});

describe("workspace row context menu", () => {
  function mount(
    props: Partial<Parameters<typeof SidebarWorkspaceContextMenu>[0]> = {},
    entry: SidebarWorkspaceEntry = workspace,
  ) {
    const onArchive = vi.fn();
    const onContextMenuOpenChange = vi.fn();
    const view = (open: boolean) => (
      <SidebarWorkspaceContextMenu
        contextMenuOpen={open}
        highlightStyle={undefined}
        onArchive={onArchive}
        onContextMenuOpenChange={onContextMenuOpenChange}
        testID="row"
        workspace={entry}
        workspaceKey="host:ws"
        {...props}
      >
        <Text>fix-login</Text>
      </SidebarWorkspaceContextMenu>
    );
    const rendered = render(view(false));
    return { onArchive, onContextMenuOpenChange, show: () => rendered.rerender(view(true)) };
  }

  it("asks to open on a secondary click and shows the same entries as the kebab", async () => {
    const onRename = vi.fn();
    const { onArchive, onContextMenuOpenChange, show } = mount({
      onRename,
      openInFileManagerPath: "/ait/fix-login",
    });
    expect(screen.queryByTestId("sidebar-workspace-context-menu-host:ws")).toBeNull();

    fireEvent.contextMenu(screen.getByTestId("row"));
    expect(onContextMenuOpenChange).toHaveBeenCalledWith(true);
    show();
    await screen.findByTestId("sidebar-workspace-context-menu-host:ws");

    // The row's own entry supplies the identity the label page needs.
    expect(seen.labelTargets.at(-1)).toEqual({
      serverId: "host",
      workspaceId: "ws",
      labels: ["urgent"],
    });
    expect(item("labels")).toBeTruthy();
    expect(item("open-new-window")?.textContent).toBe("host/ws");
    expect(item("open-folder")?.textContent).toBe("/ait/fix-login");

    fireEvent.click(item("open-settings") as HTMLElement);
    expect(seen.navigate).toHaveBeenCalledWith({
      serverId: "host",
      workspaceId: "ws",
      target: { kind: "settings" },
    });
    fireEvent.click(item("rename") as HTMLElement);
    expect(onRename).toHaveBeenCalledTimes(1);
    fireEvent.click(item("archive") as HTMLElement);
    expect(onArchive).toHaveBeenCalledTimes(1);
  });

  it("describes the row to assistive technology, with its project, host and pull request", () => {
    mount(
      { leadingProjectName: "ait", hostBadgeLabel: "Laptop" },
      {
        ...workspace,
        labels: undefined,
        prHint: { number: 42, forge: "github" } as SidebarWorkspaceEntry["prHint"],
      },
    );
    const label = screen.getByTestId("row").getAttribute("aria-label") ?? "";
    expect(label).toBe("ait, fix-login, Laptop, Pull request #42");
    expect(seen.labelTargets.at(-1)?.labels).toEqual([]);
  });

  it("uses the label its caller supplies instead", () => {
    mount({ accessibilityLabel: "Custom row" });
    expect(screen.getByTestId("row").getAttribute("aria-label")).toBe("Custom row");
  });
});
