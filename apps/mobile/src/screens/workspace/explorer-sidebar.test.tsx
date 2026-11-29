/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDesktopTabsRowProps } from "@/screens/workspace/workspace-desktop-tabs-row";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import type { SplitPane } from "@/stores/workspace-layout-store";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { ExplorerSidebarDock } from "./explorer-sidebar";

const h = vi.hoisted(() => ({
  row: null as unknown,
  host: null as unknown,
}));

vi.mock("@/screens/workspace/workspace-desktop-tabs-row", () => ({
  WorkspaceDesktopTabsRow: (props: unknown) => {
    h.row = props;
    return <div data-testid="tabs-row" />;
  },
}));

vi.mock("@/screens/workspace/workspace-panel-host", () => ({
  WorkspacePanelHost: (props: unknown) => {
    h.host = props;
    return <div data-testid="panel-host" />;
  },
}));

vi.mock("@/components/retained-panel", () => ({
  RetainedPanel: ({ active, children }: { active: boolean; children: ReactNode }) => (
    <div data-testid="retained-panel" data-active={String(active)}>
      {children}
    </div>
  ),
}));

vi.mock("@/components/desktop/titlebar-drag-region", () => ({
  TitlebarDragRegion: () => <div data-testid="titlebar-drag-region" />,
}));

vi.mock("@/desktop/desktop-window", () => ({
  WindowChromeRegion: ({ corners, children }: { corners: string; children: ReactNode }) => (
    <div data-testid="window-chrome-region" data-corners={corners}>
      {children}
    </div>
  ),
  WindowChromeSafeArea: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const uiTabs: WorkspaceTab[] = [
  { tabId: "tab-files", target: { kind: "files" }, createdAt: 1 },
  { tabId: "tab-changes", target: { kind: "changes_tree" }, createdAt: 2 },
  { tabId: "tab-agent", target: { kind: "agent", agentId: "agent-1" }, createdAt: 3 },
];

const pane = {
  id: "pane-explorer",
  tabIds: ["tab-files", "tab-changes"],
  focusedTabId: "tab-changes",
} as SplitPane;

function makeHandlers() {
  return {
    setHoveredCloseTabKey: vi.fn(),
    onCopyResumeCommand: vi.fn(),
    onCopyAgentId: vi.fn(),
    onCopyTerminalId: vi.fn(),
    onCopyFilePath: vi.fn(),
    onReloadAgent: vi.fn(),
    onRenameTab: vi.fn(),
    onCreateNewTab: vi.fn(),
    onExitFocusMode: vi.fn(),
    onCloseTabsToLeft: vi.fn(),
    onCloseTabsToRight: vi.fn(),
    onCloseOtherTabs: vi.fn(),
    onSelectTab: vi.fn(),
    onCloseTab: vi.fn(),
    onReorderTabsInPane: vi.fn(),
    buildPaneContentModel: vi.fn(),
  };
}

type DockOverrides = Partial<React.ComponentProps<typeof ExplorerSidebarDock>>;

function renderDock(overrides: DockOverrides = {}) {
  const handlers = makeHandlers();
  render(
    <ExplorerSidebarDock
      pane={pane}
      uiTabs={uiTabs}
      normalizedServerId="server-1"
      normalizedWorkspaceId="ws-1"
      isWorkspaceFocused
      hoveredCloseTabKey={null}
      closingTabIds={new Set()}
      activeDragTabId={null}
      tabDropPreview={null}
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
}

function row(): WorkspaceDesktopTabsRowProps {
  return h.row as WorkspaceDesktopTabsRowProps;
}

function host(): {
  paneId: string;
  tabs: WorkspaceTabDescriptor[];
  activeTabId: string | null;
  isPaneFocused: boolean;
  isWorkspaceFocused: boolean;
  buildPaneContentModel: unknown;
} {
  return h.host as ReturnType<typeof host>;
}

beforeEach(() => {
  h.row = null;
  h.host = null;
});

afterEach(() => {
  cleanup();
});

describe("ExplorerSidebarDock", () => {
  it("shows the explorer pane's own tabs as a supporting, always-mounted dock", () => {
    const handlers = renderDock({
      hoveredCloseTabKey: "tab-files",
      closingTabIds: new Set(["tab-changes"]),
    });

    expect(screen.getByTestId("retained-panel").getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("window-chrome-region").getAttribute("data-corners")).toBe(
      "top-right",
    );
    expect(screen.getByTestId("workspace-explorer-sidebar")).toBeTruthy();
    expect(row()).toMatchObject({
      host: "explorer",
      launchPurpose: "supporting",
      paneId: "pane-explorer",
      isFocused: true,
      ownsKeyboardShortcuts: false,
      externalDndContext: true,
      focusModeEnabled: false,
      normalizedServerId: "server-1",
      normalizedWorkspaceId: "ws-1",
      tabDropPreviewIndex: null,
    });
    expect(
      row().tabs.map((item) => [
        item.tab.tabId,
        item.tab.kind,
        item.isActive,
        item.isCloseHovered,
        item.isClosingTab,
      ]),
    ).toEqual([
      ["tab-files", "files", false, true, false],
      ["tab-changes", "changes_tree", true, false, true],
    ]);
    expect(host()).toMatchObject({
      paneId: "pane-explorer",
      activeTabId: "tab-changes",
      isPaneFocused: true,
      isWorkspaceFocused: true,
      buildPaneContentModel: handlers.buildPaneContentModel,
    });
    expect(host().tabs.map((tab) => tab.tabId)).toEqual(["tab-files", "tab-changes"]);
  });

  it("scopes tab selection, reordering and bulk closes to the explorer pane", () => {
    const handlers = renderDock();
    const paneTabs = host().tabs;

    row().onNavigateTab("tab-files");
    expect(handlers.onSelectTab).toHaveBeenCalledWith("pane-explorer", "tab-files");

    row().onReorderTabs([paneTabs[1], paneTabs[0]]);
    expect(handlers.onReorderTabsInPane).toHaveBeenCalledWith("pane-explorer", [
      "tab-changes",
      "tab-files",
    ]);

    void row().onCloseTabsToLeft("tab-changes");
    expect(handlers.onCloseTabsToLeft).toHaveBeenCalledWith("tab-changes", paneTabs);
    void row().onCloseTabsToRight("tab-files");
    expect(handlers.onCloseTabsToRight).toHaveBeenCalledWith("tab-files", paneTabs);
    void row().onCloseOtherTabs("tab-files");
    expect(handlers.onCloseOtherTabs).toHaveBeenCalledWith("tab-files", paneTabs);

    void row().onCloseTab("tab-files");
    expect(handlers.onCloseTab).toHaveBeenCalledWith("tab-files");
    expect(row().onCreateNewTab).toBe(handlers.onCreateNewTab);
  });

  it("shows a drop indicator only for previews that target the explorer pane", () => {
    renderDock({
      activeDragTabId: "tab-agent",
      tabDropPreview: {
        paneId: "pane-explorer",
        indicatorIndex: 1,
      } as DockOverrides["tabDropPreview"],
    });
    expect(row()).toMatchObject({ activeDragTabId: "tab-agent", tabDropPreviewIndex: 1 });

    cleanup();
    renderDock({
      activeDragTabId: "tab-agent",
      tabDropPreview: { paneId: "pane-main", indicatorIndex: 1 } as DockOverrides["tabDropPreview"],
    });
    expect(row().tabDropPreviewIndex).toBeNull();
  });

  it("puts the header action beside the tab row when one is given", () => {
    renderDock({ headerAction: <button type="button" data-testid="sidebar-action" /> });
    expect(screen.getByTestId("sidebar-action")).toBeTruthy();

    cleanup();
    renderDock();
    expect(screen.queryByTestId("sidebar-action")).toBeNull();
  });
});
