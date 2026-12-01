// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import type { StatusBucket } from "@/hooks/sidebar-status-view-model";
import { i18n } from "@/i18n/i18next";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import type { SidebarWorkspaceGroup } from "./sidebar-labels";
import { SidebarStatusWorkspaceList } from "./sidebar-status-list";

const nav = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
// Named stand-ins, so a header shows which glyph it drew.
vi.mock("lucide-react-native", async (importOriginal) => {
  const icon = (name: string) => () => <i data-icon={name} />;
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    ChevronDown: icon("chevron-down"),
    ChevronRight: icon("chevron-right"),
    CircleAlert: icon("circle-alert"),
    CircleCheck: icon("circle-check"),
    CircleDot: icon("circle-dot"),
    CircleX: icon("circle-x"),
  };
});
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: nav.navigate,
  useActiveWorkspaceSelection: () => null,
}));
vi.mock("@/components/sidebar/display-preferences/menu", () => ({
  SidebarDisplayPreferencesTrigger: () => null,
  SidebarDisplayPreferencesFallbackRow: () => <div data-testid="display-fallback" />,
}));
vi.mock("@/components/sidebar/empty-states", () => ({
  SidebarFilterEmptyState: () => <div data-testid="filter-empty" />,
}));
// A row's menu, hover card and trailing content have their own tests; here a row is its title
// and a press target.
vi.mock("@/components/sidebar/sidebar-workspace-row-actions", () => ({
  useSidebarWorkspaceRowActions: () => ({
    isArchiving: false,
    actions: {},
    renameModal: null,
    shareSheet: null,
  }),
  SidebarWorkspaceActionSlot: () => null,
}));
vi.mock("@/components/sidebar/sidebar-workspace-menu", () => ({
  SidebarWorkspaceContextMenu: ({
    onPress,
    testID,
    children,
  }: {
    onPress: () => void;
    testID: string;
    children: ReactNode;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/sidebar/sidebar-workspace-row-content", () => ({
  SidebarWorkspaceRowFrame: ({
    children,
  }: {
    children: (state: Record<string, unknown>) => ReactNode;
  }) =>
    children({
      isHovered: false,
      contextMenuOpen: false,
      onContextMenuOpenChange: () => {},
      hoverHandlers: {},
    }),
  SidebarWorkspaceRowContent: ({
    workspace,
    shortcutNumber,
    showShortcutBadge,
  }: {
    workspace: SidebarWorkspaceEntry;
    shortcutNumber: number | null;
    showShortcutBadge: boolean;
  }) => (
    <span>
      {workspace.name}
      {showShortcutBadge && shortcutNumber !== null ? ` #${shortcutNumber}` : ""}
    </span>
  ),
  resolveTrailingActionVisibility: () => ({
    trailingPresentation: "absent",
    showKebab: false,
    showScrim: false,
    reserveSlotWidth: false,
  }),
  sidebarWorkspaceRowStyles: { rowIndented: {} },
}));
vi.mock("@/components/sidebar/workspace-trailing", () => ({
  useSidebarWorkspaceTrailing: () => "none",
}));
vi.mock("@/components/sidebar/workspace-meta-row", () => ({
  selectWorkspaceServiceSummary: () => null,
}));

function entry(name: string, statusBucket: StatusBucket, serverId = "host"): SidebarWorkspaceEntry {
  return {
    workspaceKey: `${serverId}:${name}`,
    serverId,
    workspaceId: name,
    projectViewKey: "project",
    projectName: "project",
    projectKind: "git",
    workspaceKind: "worktree",
    name,
    workspaceDirectory: `/project/${name}`,
    workspaceDirectoryLabel: name,
    title: null,
    currentBranch: null,
    statusBucket,
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
  };
}

function group(bucket: StatusBucket, rows: SidebarWorkspaceEntry[]): SidebarWorkspaceGroup {
  return { key: bucket, label: `Group ${bucket}`, rows, leading: { kind: "status", bucket } };
}

function headerIcon(bucket: StatusBucket): string | null | undefined {
  return screen
    .getByTestId(`sidebar-status-group-${bucket}`)
    .querySelector("[data-icon]")
    ?.getAttribute("data-icon");
}

const BUCKETS: StatusBucket[] = ["needs_input", "failed", "attention", "running", "done"];

function List(props: Partial<React.ComponentProps<typeof SidebarStatusWorkspaceList>>) {
  return (
    <SidebarStatusWorkspaceList
      groups={BUCKETS.map((bucket) => group(bucket, [entry(`ws-${bucket}`, bucket)]))}
      pinnedWorkspaces={[]}
      projectIconByProjectViewKey={new Map()}
      shortcutIndexByWorkspaceKey={new Map([["host:ws-failed", 2]])}
      showShortcutBadges
      hostBadgeByServerId={new Map()}
      supportsPinningByServerId={new Map([["host", true]])}
      onToggleWorkspacePin={() => {}}
      {...props}
    />
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  useSidebarCollapsedSectionsStore.setState({
    collapsedWorkspaceGroupKeys: new Set(),
    collapsedPinned: false,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("SidebarStatusWorkspaceList", () => {
  it("lists every status group with its rows and shortcut numbers", () => {
    render(<List />);

    for (const bucket of BUCKETS) {
      expect(screen.getByTestId(`sidebar-status-group-${bucket}`).textContent).toContain(
        `Group ${bucket}`,
      );
      expect(screen.getByTestId(`sidebar-status-group-rows-${bucket}`).textContent).toContain(
        `ws-${bucket}`,
      );
    }
    expect(screen.getByText("ws-failed #2")).toBeTruthy();
    expect(screen.queryByTestId("display-fallback")).toBeNull();
  });

  it("collapses and expands a group from its header", () => {
    render(<List />);

    fireEvent.click(screen.getByTestId("sidebar-status-group-failed"));
    expect(screen.queryByTestId("sidebar-status-group-rows-failed")).toBeNull();

    fireEvent.click(screen.getByTestId("sidebar-status-group-failed"));
    expect(screen.getByTestId("sidebar-status-group-rows-failed")).toBeTruthy();
  });

  it("marks each group with its status icon", () => {
    render(<List />);

    expect(BUCKETS.map((bucket) => headerIcon(bucket))).toEqual([
      "circle-alert",
      "circle-x",
      "circle-check",
      "circle-dot",
      "circle-check",
    ]);
  });

  it("shows a chevron in place of the status icon while the header is hovered", () => {
    render(<List />);
    const header = screen.getByTestId("sidebar-status-group-running");

    const hover = new Event("pointerover", { bubbles: true });
    Object.defineProperty(hover, "pointerType", { value: "mouse" });
    act(() => {
      fireEvent(header, hover);
    });
    expect(headerIcon("running")).toBe("chevron-down");

    fireEvent.click(header);
    expect(headerIcon("running")).toBe("chevron-right");
    expect(screen.queryByTestId("sidebar-status-group-rows-running")).toBeNull();
  });

  it("opens a workspace when its row is pressed", () => {
    const onWorkspacePress = vi.fn();
    render(<List onWorkspacePress={onWorkspacePress} />);

    fireEvent.click(screen.getByTestId("sidebar-workspace-row-host:ws-done"));

    expect(onWorkspacePress).toHaveBeenCalledOnce();
    expect(nav.navigate).toHaveBeenCalledExactlyOnceWith({
      serverId: "host",
      workspaceId: "ws-done",
    });
  });

  it("ignores a press on a row without a host", () => {
    render(<List groups={[group("done", [entry("orphan", "done", "")])]} />);

    fireEvent.click(screen.getByTestId("sidebar-workspace-row-:orphan"));

    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it("lists pinned workspaces above the groups, and folds them away", () => {
    render(<List pinnedWorkspaces={[entry("pinned", "done")]} showShortcutBadges={false} />);
    expect(screen.getByTestId("sidebar-pinned-list").textContent).toBe("pinned");

    fireEvent.click(screen.getByText(i18n.t("sidebar.pinned.title")));

    expect(screen.queryByTestId("sidebar-pinned-list")).toBeNull();
  });

  it("keeps the display menu reachable when there are no groups or the filter emptied them", () => {
    const { rerender } = render(<List groups={[]} />);
    expect(screen.getByTestId("display-fallback")).toBeTruthy();

    rerender(<List sidebarFilterEmpty />);
    expect(screen.getByTestId("display-fallback")).toBeTruthy();
    expect(screen.getByTestId("filter-empty")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-status-group-done")).toBeNull();
  });
});
