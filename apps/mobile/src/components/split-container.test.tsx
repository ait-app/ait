/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DndContextProps, DragEndEvent, DragMoveEvent, DragStartEvent } from "@dnd-kit/core";
import type { LayoutChangeEvent } from "react-native";
import type { ResizeHandleProps } from "@/components/resize-handle";
import { useFloatingBoundaryRef } from "@/components/ui/floating-boundary";
import type { SplitDropZoneHover } from "@/components/split-drop-zone-geometry";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  useWorkspaceLayoutStore,
  type SplitNode,
  type SplitPane,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { ContentStatusBarSlot, StatusBarPlacementProvider } from "@/status-bar/placement";
import { SplitContainer } from "./split-container";

interface TabsRowProps {
  paneId: string;
  isFocused: boolean;
  tabs: { tab: WorkspaceTabDescriptor; isActive: boolean; isCloseHovered: boolean }[];
  activeDragTabId: string | null;
  tabDropPreviewIndex: number | null;
  showPaneSplitActions: boolean;
  showPaneMaximizeAction: boolean;
  paneMaximized: boolean;
  focusModeEnabled: boolean;
  onTogglePaneMaximized: () => void;
  onCloseTabsToLeft: (tabId: string) => void;
  onCloseTabsToRight: (tabId: string) => void;
  onCloseOtherTabs: (tabId: string) => void;
  onReorderTabs: (tabs: WorkspaceTabDescriptor[]) => void;
  onSplitRight: () => void;
  onSplitDown: () => void;
  onNativeTabDragStart: (paneId: string, tabId: string, x: number, y: number) => void;
  onNativeTabDragMove: (paneId: string, tabId: string, x: number, y: number) => void;
  onNativeTabDragEnd: (paneId: string, tabId: string, x: number, y: number) => void;
  onNativeTabDragCancel: (paneId: string, tabId: string) => void;
}

interface PanelHostProps {
  paneId: string;
  tabs: WorkspaceTabDescriptor[];
  activeTabId: string | null;
  isPaneFocused: boolean;
}

interface DropZoneProps {
  paneId: string;
  active: boolean;
  preview: SplitDropZoneHover | null;
}

interface ExplorerDockProps {
  pane: SplitPane;
  activeDragTabId: string | null;
  headerAction: React.ReactNode;
  onSelectTab: (paneId: string, tabId: string) => void;
}

const h = vi.hoisted(() => ({
  dnd: null as DndContextProps | null,
  tabRows: new Map<string, TabsRowProps>(),
  hosts: new Map<string, PanelHostProps>(),
  dropZones: new Map<string, DropZoneProps>(),
  resizeHandles: new Map<string, ResizeHandleProps>(),
  explorer: null as ExplorerDockProps | null,
  layoutListeners: new Set<(event: LayoutChangeEvent) => void>(),
  titleState: "ready" as "ready" | "loading",
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
// jsdom has no layout engine, so every view that asks for its layout is told the size the test
// reports through `reportLayout`.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  const { useEffect, useRef } = await import("react");
  return {
    ...actual,
    View: ({ onLayout, ...props }: React.ComponentProps<typeof actual.View>) => {
      const latest = useRef(onLayout);
      latest.current = onLayout;
      const wantsLayout = Boolean(onLayout);
      useEffect(() => {
        if (!wantsLayout) return undefined;
        const listener = (event: LayoutChangeEvent) => latest.current?.(event);
        h.layoutListeners.add(listener);
        return () => {
          h.layoutListeners.delete(listener);
        };
      }, [wantsLayout]);
      return <actual.View {...props} />;
    },
  };
});
// A shared value that re-renders its reader, standing in for the UI-thread animated style.
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  const { View } = await import("react-native");
  const { useMemo, useRef, useState } = await import("react");
  return {
    ...actual,
    default: { ...actual.default, View },
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: <T,>(initial: T) => {
      const current = useRef(initial);
      const [, setVersion] = useState(0);
      return useMemo(
        () => ({
          get value() {
            return current.current;
          },
          set value(next: T) {
            if (current.current === next) return;
            current.current = next;
            setVersion((version) => version + 1);
          },
        }),
        [],
      );
    },
  };
});
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...actual,
    DndContext: (props: DndContextProps) => {
      h.dnd = props;
      return <>{props.children}</>;
    },
    DragOverlay: ({ children }: { children?: React.ReactNode }) => (
      <div data-testid="drag-overlay">{children}</div>
    ),
  };
});
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/components/resize-handle", () => ({
  ResizeHandle: (props: ResizeHandleProps) => {
    h.resizeHandles.set(`${props.groupId}:${props.index}`, props);
    return <div data-testid={props.testID} data-group={props.groupId} />;
  },
}));
vi.mock("@/components/split-drop-zone", () => ({
  SplitDropZone: (props: DropZoneProps) => {
    h.dropZones.set(props.paneId, props);
    return null;
  },
}));
vi.mock("@/screens/workspace/explorer-sidebar", () => ({
  ExplorerSidebarDock: (props: ExplorerDockProps) => {
    h.explorer = props;
    return <div data-testid="explorer-dock">{props.headerAction}</div>;
  },
}));
vi.mock("@/screens/workspace/workspace-desktop-tabs-row", () => ({
  WorkspaceDesktopTabsRow: (props: TabsRowProps) => {
    h.tabRows.set(props.paneId, props);
    return (
      <div data-testid={`tabs-${props.paneId}`}>
        {props.tabs.map((item) => `${item.tab.tabId}${item.isActive ? "*" : ""}`).join(",")}
      </div>
    );
  },
}));
vi.mock("@/screens/workspace/workspace-panel-host", () => ({
  WorkspacePanelHost: (props: PanelHostProps) => {
    h.hosts.set(props.paneId, props);
    return (
      <div data-testid={`host-${props.paneId}`}>
        <p data-testid={`content-${props.paneId}`}>content</p>
        <button data-testid={`action-${props.paneId}`} type="button">
          action
        </button>
      </div>
    );
  },
}));
vi.mock("@/screens/workspace/workspace-tab-presentation", () => ({
  WorkspaceTabPresentationResolver: ({
    tab,
    children,
  }: {
    tab: WorkspaceTabDescriptor;
    children: (presentation: { label: string; titleState: string }) => React.ReactNode;
  }) => <>{children({ label: `Title of ${tab.tabId}`, titleState: h.titleState })}</>,
}));
vi.mock("@/screens/workspace/workspace-tab-icon", () => ({ WorkspaceTabIcon: () => null }));
vi.mock("@/status-bar/status-bar", () => ({
  StatusBar: () => <footer data-testid="status-bar" />,
}));

const WORKSPACE_KEY = "host-1:workspace-1";

function agentTab(tabId: string): WorkspaceTab {
  return { tabId, target: { kind: "agent", agentId: `agent-${tabId}` }, createdAt: 1 };
}

const TABS: WorkspaceTab[] = [
  agentTab("t1"),
  agentTab("t2"),
  agentTab("t3"),
  agentTab("t4"),
  { tabId: "files", target: { kind: "files" }, createdAt: 1 },
  { tabId: "browser", target: { kind: "browser", browserId: "b1" }, createdAt: 1 },
];

function pane(id: string, tabIds: string[], extra: Partial<SplitPane> = {}): SplitNode {
  return { kind: "pane", pane: { id, tabIds, focusedTabId: tabIds[0] ?? null, ...extra } };
}

function group(
  id: string,
  direction: "horizontal" | "vertical",
  children: SplitNode[],
  sizes?: number[],
): SplitNode {
  return {
    kind: "group",
    group: { id, direction, children, sizes: sizes ?? children.map(() => 1 / children.length) },
  };
}

function twoPaneLayout(): WorkspaceLayout {
  return {
    root: group("g1", "horizontal", [pane("a", ["t1", "t2", "t3"]), pane("b", ["t4"])]),
    focusedPaneId: "a",
  };
}

function withExplorer(): WorkspaceLayout {
  return {
    root: group("g0", "horizontal", [
      group("g1", "horizontal", [pane("a", ["t1", "t2", "t3"]), pane("b", ["t4"])]),
      pane("explorer", ["files"]),
    ]),
    focusedPaneId: "a",
  };
}

function createHandlers() {
  return {
    setHoveredCloseTabKey: vi.fn(),
    onNavigateTab: vi.fn(),
    onCloseTab: vi.fn(),
    onCopyResumeCommand: vi.fn(),
    onCopyAgentId: vi.fn(),
    onCopyTerminalId: vi.fn(),
    onCopyFilePath: vi.fn(),
    onReloadAgent: vi.fn(),
    onRenameTab: vi.fn(),
    onCloseTabsToLeft: vi.fn(),
    onCloseTabsToRight: vi.fn(),
    onCloseOtherTabs: vi.fn(),
    onCreateNewTab: vi.fn(),
    buildPaneContentModel: vi.fn(),
    onFocusPane: vi.fn(),
    onSplitPane: vi.fn(),
    onSplitPaneEmpty: vi.fn(),
    onMoveTabToPane: vi.fn(),
    onSelectTabInPane: vi.fn(),
    onResizeSplit: vi.fn(),
    onReorderTabsInPane: vi.fn(),
    onExitFocusMode: vi.fn(),
  };
}

type Extra = Partial<React.ComponentProps<typeof SplitContainer>>;

/** The app shell around the workspace: it holds the status bar unless the workspace claims it. */
function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <StatusBarPlacementProvider enabled>
      {children}
      <ContentStatusBarSlot>
        <footer data-testid="content-status-bar" />
      </ContentStatusBarSlot>
    </StatusBarPlacementProvider>
  );
}

function mount(
  layout: WorkspaceLayout,
  extra: Extra = {},
  wrapper?: React.ComponentType<{ children: React.ReactNode }>,
) {
  const handlers = createHandlers();
  const element = (nextLayout: WorkspaceLayout, nextExtra: Extra) => (
    <SplitContainer
      layout={nextLayout}
      workspaceKey={WORKSPACE_KEY}
      normalizedServerId="host-1"
      normalizedWorkspaceId="workspace-1"
      isWorkspaceFocused
      uiTabs={TABS}
      hoveredCloseTabKey={null}
      closingTabIds={new Set()}
      {...handlers}
      {...nextExtra}
    />
  );
  const view = render(element(layout, extra), { wrapper });
  return {
    handlers,
    rerender: (nextLayout: WorkspaceLayout, nextExtra: Extra = extra) =>
      view.rerender(element(nextLayout, nextExtra)),
  };
}

function reportLayout(width: number, height: number) {
  act(() => {
    for (const listener of h.layoutListeners) {
      listener({ nativeEvent: { layout: { x: 0, y: 0, width, height } } } as LayoutChangeEvent);
    }
  });
}

function tabData(paneId: string, tabId: string) {
  return { kind: "workspace-tab", paneId, tabId };
}

function paneDropData(paneId: string) {
  return { kind: "split-pane-drop", paneId };
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function dragEvent(input: {
  active: unknown;
  activeRect?: Rect | null;
  over?: unknown;
  overRect?: Rect;
}) {
  return {
    active: {
      id: "active",
      data: { current: input.active },
      rect: { current: { initial: null, translated: input.activeRect ?? null } },
    },
    over:
      input.over === undefined
        ? null
        : { id: "over", data: { current: input.over }, rect: input.overRect },
  };
}

function startDrag(data: unknown) {
  act(() => h.dnd?.onDragStart?.(dragEvent({ active: data }) as unknown as DragStartEvent));
}

function moveDrag(input: Parameters<typeof dragEvent>[0]) {
  act(() => h.dnd?.onDragMove?.(dragEvent(input) as unknown as DragMoveEvent));
}

function endDrag(input: Parameters<typeof dragEvent>[0]) {
  act(() => h.dnd?.onDragEnd?.(dragEvent(input) as unknown as DragEndEvent));
}

const PANE_RECT: Rect = { left: 0, top: 0, width: 400, height: 300 };
const CHIP = { width: 20, height: 20 };

function flexGrow(element: Element): string {
  return (element as HTMLElement).style.flexGrow;
}

beforeEach(() => {
  h.dnd = null;
  h.tabRows.clear();
  h.hosts.clear();
  h.dropZones.clear();
  h.resizeHandles.clear();
  h.explorer = null;
  h.layoutListeners.clear();
  h.titleState = "ready";
  useWorkspaceLayoutStore.setState({
    splitSizesByWorkspace: {},
    explorerSidebarWidthByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
  });
});

afterEach(cleanup);

describe("split container layout", () => {
  it("renders one tab strip and panel host per pane with the pane's own tabs", () => {
    mount(twoPaneLayout());
    expect(screen.getByTestId("tabs-a").textContent).toBe("t1*,t2,t3");
    expect(screen.getByTestId("tabs-b").textContent).toBe("t4*");
    expect(h.hosts.get("a")).toMatchObject({ activeTabId: "t1", isPaneFocused: true });
    expect(h.hosts.get("b")).toMatchObject({ activeTabId: "t4", isPaneFocused: false });
    expect(h.tabRows.get("a")?.isFocused).toBe(true);
    expect(h.tabRows.get("b")?.isFocused).toBe(false);
    expect(screen.getAllByTestId("workspace-split-resize-handle")).toHaveLength(1);
  });

  it("does not mark a pane's tab strip focused while the workspace is in the background", () => {
    mount(twoPaneLayout(), { isWorkspaceFocused: false });
    expect(h.tabRows.get("a")?.isFocused).toBe(false);
    expect(h.hosts.get("a")?.isPaneFocused).toBe(true);
  });

  it("renders the main header above a single pane and offers nothing to maximize over", () => {
    mount(
      { root: pane("solo", ["t1"]), focusedPaneId: "solo" },
      { renderMainHeader: () => <h1>Workspace header</h1> },
    );
    expect(screen.getByText("Workspace header")).toBeTruthy();
    expect(screen.getByTestId("workspace-pane-solo")).toBeTruthy();
    expect(screen.queryByTestId("workspace-split-resize-handle")).toBeNull();
    expect(h.tabRows.get("solo")).toMatchObject({
      showPaneMaximizeAction: false,
      showPaneSplitActions: true,
      focusModeEnabled: false,
    });
  });

  it("gives a hidden pane's space to its sibling and drops the handle between them", () => {
    mount({
      root: group("g1", "horizontal", [pane("a", ["t1"]), pane("b", ["t4"], { hidden: true })]),
      focusedPaneId: "a",
    });
    expect(flexGrow(screen.getByTestId("split-group-child"))).toBe("1");
    expect(flexGrow(screen.getByTestId("split-group-child-hidden"))).toBe("0");
    expect(screen.queryByTestId("workspace-split-resize-handle")).toBeNull();
    expect(h.tabRows.get("a")?.showPaneMaximizeAction).toBe(false);
  });

  it("collapses a group whose panes are all hidden", () => {
    mount({
      root: group("g0", "vertical", [
        pane("a", ["t1"]),
        group("g1", "horizontal", [
          pane("b", ["t2"], { hidden: true }),
          pane("c", ["t3"], { hidden: true }),
        ]),
      ]),
      focusedPaneId: "a",
    });
    expect(screen.getAllByTestId("split-group-child")).toHaveLength(1);
    expect(screen.getAllByTestId("split-group-child-hidden")).toHaveLength(3);
    expect(screen.queryByTestId("workspace-split-resize-handle")).toBeNull();
  });

  it("uses stored split sizes over the layout's and previews a resize before it commits", () => {
    useWorkspaceLayoutStore.setState({
      splitSizesByWorkspace: { [WORKSPACE_KEY]: { g1: [0.25, 0.75] } },
    });
    const { handlers } = mount(twoPaneLayout());
    const children = () => screen.getAllByTestId("split-group-child").map(flexGrow);
    expect(children()).toEqual(["0.25", "0.75"]);

    reportLayout(1000, 600);
    const handle = h.resizeHandles.get("g1:0");
    expect(handle).toMatchObject({ direction: "horizontal", containerSize: 1000 });
    expect(handle?.sizes).toEqual([0.25, 0.75]);

    act(() => handle?.onPreviewResizeSplit("g1", [0.6, 0.4]));
    expect(children()).toEqual(["0.6", "0.4"]);
    expect(handlers.onResizeSplit).not.toHaveBeenCalled();

    act(() => h.resizeHandles.get("g1:0")?.onResizeSplit("g1", [0.6, 0.4]));
    expect(handlers.onResizeSplit).toHaveBeenCalledWith("g1", [0.6, 0.4]);
  });

  it("measures a vertical group by its height", () => {
    mount({
      root: group("g1", "vertical", [pane("a", ["t1"]), pane("b", ["t4"])]),
      focusedPaneId: "a",
    });
    reportLayout(1000, 600);
    expect(h.resizeHandles.get("g1:0")).toMatchObject({
      direction: "vertical",
      containerSize: 600,
    });
  });

  it("forwards pane-scoped tab actions with the pane's tabs", () => {
    const { handlers } = mount(twoPaneLayout());
    const row = h.tabRows.get("a")!;
    const paneTabIds = (call: unknown[]) =>
      (call[1] as WorkspaceTabDescriptor[]).map((tab) => tab.tabId);

    row.onCloseTabsToLeft("t2");
    row.onCloseTabsToRight("t2");
    row.onCloseOtherTabs("t2");
    for (const handler of [
      handlers.onCloseTabsToLeft,
      handlers.onCloseTabsToRight,
      handlers.onCloseOtherTabs,
    ]) {
      expect(handler.mock.calls[0]?.[0]).toBe("t2");
      expect(paneTabIds(handler.mock.calls[0]!)).toEqual(["t1", "t2", "t3"]);
    }

    row.onReorderTabs([...row.tabs].toReversed().map((item) => item.tab));
    expect(handlers.onReorderTabsInPane).toHaveBeenCalledWith("a", ["t3", "t2", "t1"]);

    row.onSplitRight();
    h.tabRows.get("b")?.onSplitDown();
    expect(handlers.onSplitPaneEmpty.mock.calls).toEqual([
      [{ targetPaneId: "a", position: "right" }],
      [{ targetPaneId: "b", position: "bottom" }],
    ]);
  });

  it("focuses a pane on pointer down or focus in its content but not on its controls", () => {
    const { handlers } = mount(twoPaneLayout());
    fireEvent.pointerDown(screen.getByTestId("action-b"));
    fireEvent.focusIn(screen.getByTestId("action-b"));
    expect(handlers.onFocusPane).not.toHaveBeenCalled();

    fireEvent.pointerDown(screen.getByTestId("content-b"));
    expect(handlers.onFocusPane.mock.calls).toEqual([["b"]]);
    fireEvent.focusIn(screen.getByTestId("content-a"));
    expect(handlers.onFocusPane.mock.calls).toEqual([["b"], ["a"]]);
  });
});

describe("split container maximize and focus mode", () => {
  it("maximizes one pane over its siblings and restores them on the second toggle", () => {
    mount(twoPaneLayout());
    expect(h.tabRows.get("a")).toMatchObject({
      showPaneMaximizeAction: true,
      paneMaximized: false,
    });

    act(() => h.tabRows.get("b")?.onTogglePaneMaximized());
    expect(h.tabRows.get("b")?.paneMaximized).toBe(true);
    expect(h.tabRows.get("a")?.paneMaximized).toBe(false);
    expect(flexGrow(screen.getByTestId("split-group-child"))).toBe("1");
    expect(screen.getAllByTestId("split-group-child-hidden")).toHaveLength(1);
    expect(screen.queryByTestId("workspace-split-resize-handle")).toBeNull();
    // The covered pane stays mounted.
    expect(screen.getByTestId("host-a")).toBeTruthy();

    act(() => h.tabRows.get("b")?.onTogglePaneMaximized());
    expect(h.tabRows.get("b")?.paneMaximized).toBe(false);
    expect(screen.getAllByTestId("split-group-child")).toHaveLength(2);
    expect(screen.getAllByTestId("workspace-split-resize-handle")).toHaveLength(1);
  });

  it("drops the maximized state when its pane leaves the layout", () => {
    const view = mount(twoPaneLayout());
    act(() => h.tabRows.get("b")?.onTogglePaneMaximized());
    expect(h.tabRows.get("b")?.paneMaximized).toBe(true);

    view.rerender({
      root: group("g1", "horizontal", [pane("a", ["t1", "t2", "t3"]), pane("c", ["t4"])]),
      focusedPaneId: "a",
    });
    expect(h.tabRows.get("a")?.paneMaximized).toBe(false);
    expect(h.tabRows.get("c")?.paneMaximized).toBe(false);
    expect(screen.getAllByTestId("split-group-child")).toHaveLength(2);
  });

  it("does not carry a maximized pane over to another workspace", () => {
    const view = mount(twoPaneLayout());
    act(() => h.tabRows.get("b")?.onTogglePaneMaximized());
    view.rerender(twoPaneLayout(), { workspaceKey: "host-1:workspace-2" });
    expect(h.tabRows.get("b")?.paneMaximized).toBe(false);
    expect(screen.getAllByTestId("split-group-child")).toHaveLength(2);
  });

  it("isolates the focused pane in focus mode and hides split and maximize actions", () => {
    useWorkspaceLayoutStore.setState({
      explorerSidebarPaneIdByWorkspace: { [WORKSPACE_KEY]: "explorer" },
    });
    mount({ ...withExplorer(), focusedPaneId: "b" }, { focusModeEnabled: true });
    expect(screen.getByTestId("workspace-pane-b")).toBeTruthy();
    expect(screen.queryByTestId("workspace-pane-a")).toBeNull();
    expect(screen.queryByTestId("explorer-dock")).toBeNull();
    expect(h.tabRows.get("b")).toMatchObject({
      focusModeEnabled: true,
      showPaneSplitActions: false,
      showPaneMaximizeAction: false,
    });
  });

  it("keeps the whole layout in focus mode when the focused pane is not in the main area", () => {
    mount({ ...twoPaneLayout(), focusedPaneId: "missing" }, { focusModeEnabled: true });
    expect(screen.getByTestId("workspace-pane-a")).toBeTruthy();
    expect(screen.getByTestId("workspace-pane-b")).toBeTruthy();
  });
});

describe("split container explorer sidebar", () => {
  beforeEach(() => {
    useWorkspaceLayoutStore.setState({
      explorerSidebarPaneIdByWorkspace: { [WORKSPACE_KEY]: "explorer" },
    });
  });

  it("docks the explorer pane beside the main panes instead of inside the split tree", () => {
    mount(withExplorer(), {
      renderExplorerSidebarHeaderAction: () => <span>header action</span>,
    });
    expect(screen.getByTestId("explorer-dock").textContent).toBe("header action");
    expect(h.explorer?.pane.id).toBe("explorer");
    expect(screen.queryByTestId("workspace-pane-explorer")).toBeNull();
    expect(screen.getByTestId("workspace-pane-a")).toBeTruthy();
    expect(screen.getByTestId("workspace-explorer-sidebar-resize-handle")).toBeTruthy();
  });

  it("bounds floating windows opened from the main panes to the area beside the dock", () => {
    const boundaries = new Map<string, HTMLElement | null | undefined>();
    function Probe({ name }: { name: string }) {
      const boundaryRef = useFloatingBoundaryRef();
      React.useEffect(() => {
        boundaries.set(name, boundaryRef?.current as HTMLElement | null | undefined);
      });
      return null;
    }
    mount(withExplorer(), {
      renderMainHeader: () => <Probe name="main" />,
      renderExplorerSidebarHeaderAction: () => <Probe name="dock" />,
    });

    const main = boundaries.get("main")!;
    expect(main.contains(screen.getByTestId("workspace-pane-a"))).toBe(true);
    expect(main.contains(screen.getByTestId("workspace-pane-b"))).toBe(true);
    expect(main.contains(screen.getByTestId("explorer-dock"))).toBe(false);
    // A composer that lives in the dock keeps the window edge: it opens above its own pane.
    expect(boundaries.has("dock")).toBe(true);
    expect(boundaries.get("dock")).toBeUndefined();
  });

  it("puts the status bar beneath the main panes and leaves the dock the full height", () => {
    mount(withExplorer(), {}, AppShell);
    const bar = screen.getByTestId("status-bar");
    expect(screen.queryByTestId("content-status-bar")).toBeNull();

    const mainStack = bar.parentElement!;
    const pane = screen.getByTestId("workspace-pane-a");
    const dock = screen.getByTestId("explorer-dock");
    expect(mainStack.contains(pane)).toBe(true);
    expect(mainStack.contains(dock)).toBe(false);
    expect(bar.previousElementSibling?.contains(pane)).toBe(true);
    expect(mainStack.parentElement?.contains(dock)).toBe(true);
  });

  it("keeps the status bar in the main column with the dock hidden and in focus mode", () => {
    const view = mount(
      {
        root: group("g0", "horizontal", [
          pane("a", ["t1"]),
          pane("explorer", ["files"], { hidden: true }),
        ]),
        focusedPaneId: "a",
      },
      {},
      AppShell,
    );
    expect(screen.queryByTestId("explorer-dock")).toBeNull();
    expect(screen.getAllByTestId("status-bar")).toHaveLength(1);
    expect(screen.queryByTestId("content-status-bar")).toBeNull();

    view.rerender(withExplorer(), { focusModeEnabled: true });
    expect(screen.getAllByTestId("status-bar")).toHaveLength(1);
    expect(screen.queryByTestId("content-status-bar")).toBeNull();
  });

  it("leaves the status bar to the app shell while the workspace is in the background", () => {
    const view = mount(withExplorer(), { isWorkspaceFocused: false }, AppShell);
    expect(screen.queryByTestId("status-bar")).toBeNull();
    expect(screen.getByTestId("content-status-bar")).toBeTruthy();

    view.rerender(withExplorer(), { isWorkspaceFocused: true });
    expect(screen.getByTestId("status-bar")).toBeTruthy();
    expect(screen.queryByTestId("content-status-bar")).toBeNull();
  });

  it("renders no status bar of its own outside the app shell", () => {
    mount(withExplorer());
    expect(screen.queryByTestId("status-bar")).toBeNull();
  });

  it("routes explorer tab selection to the pane tab selection handler", () => {
    const { handlers } = mount(withExplorer());
    h.explorer?.onSelectTab("explorer", "files");
    expect(handlers.onSelectTabInPane).toHaveBeenCalledWith("explorer", "files");
  });

  it("shows only the explorer dock when it is the only other pane", () => {
    mount({
      root: group("g0", "horizontal", [pane("a", ["t1"]), pane("explorer", ["files"])]),
      focusedPaneId: "a",
    });
    expect(screen.getByTestId("workspace-pane-a")).toBeTruthy();
    expect(screen.getByTestId("explorer-dock")).toBeTruthy();
    expect(screen.queryByTestId("workspace-split-resize-handle")).toBeNull();
    expect(h.tabRows.get("a")?.showPaneMaximizeAction).toBe(false);
  });

  it("omits the dock while the explorer pane is hidden", () => {
    mount({
      root: group("g0", "horizontal", [
        pane("a", ["t1"]),
        pane("explorer", ["files"], { hidden: true }),
      ]),
      focusedPaneId: "a",
    });
    expect(screen.queryByTestId("explorer-dock")).toBeNull();
    expect(screen.queryByTestId("workspace-explorer-sidebar-resize-handle")).toBeNull();
  });

  it("sizes the dock from the stored width, clamped so the main area keeps its minimum", () => {
    useWorkspaceLayoutStore.setState({
      explorerSidebarWidthByWorkspace: { [WORKSPACE_KEY]: 500 },
    });
    mount(withExplorer());
    const dock = () => screen.getByTestId("explorer-dock").parentElement as HTMLElement;
    reportLayout(1000, 600);
    expect(dock().style.width).toBe("500px");
    expect(h.resizeHandles.get("explorer-sidebar:0")).toMatchObject({
      containerSize: 1000,
      sizes: [0.5, 0.5],
    });

    reportLayout(800, 600);
    expect(dock().style.width).toBe("400px");
  });

  it("previews a sidebar resize locally and stores the width when it commits", () => {
    mount(withExplorer());
    const dock = () => screen.getByTestId("explorer-dock").parentElement as HTMLElement;
    reportLayout(1000, 600);
    expect(dock().style.width).toBe("320px");

    act(() => h.resizeHandles.get("explorer-sidebar:0")?.onPreviewResizeSplit("x", [0.6, 0.4]));
    expect(dock().style.width).toBe("400px");
    expect(useWorkspaceLayoutStore.getState().explorerSidebarWidthByWorkspace).toEqual({});

    // A drag past the minimum main width is clamped before it is stored.
    act(() => h.resizeHandles.get("explorer-sidebar:0")?.onResizeSplit("x", [0.1, 0.9]));
    expect(useWorkspaceLayoutStore.getState().explorerSidebarWidthByWorkspace).toEqual({
      [WORKSPACE_KEY]: 600,
    });
    expect(dock().style.width).toBe("600px");
  });

  it("ignores a sidebar resize that reports no sidebar ratio", () => {
    mount(withExplorer());
    const dock = () => screen.getByTestId("explorer-dock").parentElement as HTMLElement;
    reportLayout(1000, 600);
    act(() => h.resizeHandles.get("explorer-sidebar:0")?.onPreviewResizeSplit("x", [1]));
    act(() => h.resizeHandles.get("explorer-sidebar:0")?.onResizeSplit("x", [1]));
    expect(dock().style.width).toBe("320px");
    expect(useWorkspaceLayoutStore.getState().explorerSidebarWidthByWorkspace).toEqual({});
  });
});

describe("split container tab drag and drop", () => {
  it("shows the dragged tab's title in the overlay and activates the drop zones", () => {
    mount(twoPaneLayout());
    expect(screen.getByTestId("drag-overlay").textContent).toBe("");
    expect(h.dropZones.get("a")?.active).toBe(false);

    startDrag(tabData("a", "t2"));
    expect(screen.getByTestId("drag-overlay").textContent).toBe("Title of t2");
    expect(h.dropZones.get("a")?.active).toBe(true);
    expect(h.dropZones.get("b")?.active).toBe(true);
    expect(h.tabRows.get("a")?.activeDragTabId).toBe("t2");

    act(() => h.dnd?.onDragCancel?.({} as never));
    expect(screen.getByTestId("drag-overlay").textContent).toBe("");
    expect(h.dropZones.get("a")?.active).toBe(false);
  });

  it("labels the overlay as loading while the tab title resolves", () => {
    h.titleState = "loading";
    mount(twoPaneLayout());
    startDrag(tabData("a", "t1"));
    expect(screen.getByTestId("drag-overlay").textContent).toBe("common.states.loading");
  });

  it("shows no overlay for a tab that is no longer open or a drag that is not a tab", () => {
    mount(twoPaneLayout());
    startDrag(tabData("a", "gone"));
    expect(screen.getByTestId("drag-overlay").textContent).toBe("");
    startDrag({ kind: "something-else" });
    expect(h.dropZones.get("a")?.active).toBe(false);
  });

  it("reorders tabs within a pane at the previewed insertion point", () => {
    const { handlers } = mount(twoPaneLayout());
    startDrag(tabData("a", "t1"));
    // The dragged chip's centre is past the centre of t3, so it lands after it.
    moveDrag({
      active: tabData("a", "t1"),
      activeRect: { left: 260, top: 0, ...CHIP },
      over: tabData("a", "t3"),
      overRect: { left: 200, top: 0, width: 100, height: 30 },
    });
    expect(h.tabRows.get("a")?.tabDropPreviewIndex).toBe(3);
    expect(h.tabRows.get("b")?.tabDropPreviewIndex).toBeNull();

    endDrag({ active: tabData("a", "t1"), over: tabData("a", "t3") });
    expect(handlers.onReorderTabsInPane).toHaveBeenCalledWith("a", ["t2", "t3", "t1"]);
    expect(handlers.onMoveTabToPane).not.toHaveBeenCalled();
    expect(h.tabRows.get("a")).toMatchObject({ tabDropPreviewIndex: null, activeDragTabId: null });
  });

  it("does not reorder when the tab is dropped back in its own place", () => {
    const { handlers } = mount(twoPaneLayout());
    startDrag(tabData("a", "t1"));
    moveDrag({
      active: tabData("a", "t1"),
      activeRect: { left: 0, top: 0, ...CHIP },
      over: tabData("a", "t1"),
      overRect: { left: 0, top: 0, width: 100, height: 30 },
    });
    endDrag({ active: tabData("a", "t1"), over: tabData("a", "t1") });
    expect(handlers.onReorderTabsInPane).not.toHaveBeenCalled();
  });

  it("moves a tab into another pane's strip at the previewed position", () => {
    const { handlers } = mount(twoPaneLayout());
    startDrag(tabData("a", "t2"));
    // Left of t4's centre: insert before it.
    moveDrag({
      active: tabData("a", "t2"),
      activeRect: { left: 500, top: 0, ...CHIP },
      over: tabData("b", "t4"),
      overRect: { left: 500, top: 0, width: 100, height: 30 },
    });
    expect(h.tabRows.get("b")?.tabDropPreviewIndex).toBe(0);
    expect(h.dropZones.get("b")?.preview).toBeNull();

    endDrag({ active: tabData("a", "t2"), over: tabData("b", "t4") });
    expect(handlers.onMoveTabToPane).toHaveBeenCalledWith("t2", "b");
    expect(handlers.onReorderTabsInPane).toHaveBeenCalledWith("b", ["t2", "t4"]);
  });

  it("ignores a tab drop whose preview belongs to a different pane", () => {
    const { handlers } = mount(twoPaneLayout());
    startDrag(tabData("a", "t2"));
    moveDrag({
      active: tabData("a", "t2"),
      activeRect: { left: 500, top: 0, ...CHIP },
      over: tabData("b", "t4"),
      overRect: { left: 500, top: 0, width: 100, height: 30 },
    });
    endDrag({ active: tabData("a", "t2"), over: tabData("a", "t3") });
    endDrag({ active: tabData("a", "t2"), over: tabData("missing", "t3") });
    expect(handlers.onMoveTabToPane).not.toHaveBeenCalled();
    expect(handlers.onReorderTabsInPane).not.toHaveBeenCalled();
  });

  it("splits the target pane when a tab is dropped on its edge", () => {
    const { handlers } = mount(twoPaneLayout());
    startDrag(tabData("a", "t2"));
    moveDrag({
      active: tabData("a", "t2"),
      activeRect: { left: 370, top: 140, ...CHIP },
      over: paneDropData("b"),
      overRect: PANE_RECT,
    });
    expect(h.dropZones.get("b")?.preview).toEqual({ paneId: "b", position: "right" });
    expect(h.tabRows.get("b")?.tabDropPreviewIndex).toBeNull();

    endDrag({ active: tabData("a", "t2"), over: paneDropData("b") });
    expect(handlers.onSplitPane).toHaveBeenCalledWith({
      tabId: "t2",
      targetPaneId: "b",
      position: "right",
    });
    expect(h.dropZones.get("b")).toMatchObject({ preview: null, active: false });
  });

  it("moves a tab to another pane when dropped on its centre, but not onto its own pane", () => {
    const { handlers } = mount(twoPaneLayout());
    const centre = { left: 190, top: 140, ...CHIP };
    startDrag(tabData("a", "t2"));
    moveDrag({
      active: tabData("a", "t2"),
      activeRect: centre,
      over: paneDropData("b"),
      overRect: PANE_RECT,
    });
    expect(h.dropZones.get("b")?.preview).toEqual({ paneId: "b", position: "center" });
    endDrag({ active: tabData("a", "t2"), over: paneDropData("b") });
    expect(handlers.onMoveTabToPane).toHaveBeenCalledWith("t2", "b");

    startDrag(tabData("a", "t2"));
    moveDrag({
      active: tabData("a", "t2"),
      activeRect: centre,
      over: paneDropData("a"),
      overRect: PANE_RECT,
    });
    endDrag({ active: tabData("a", "t2"), over: paneDropData("a") });
    expect(handlers.onMoveTabToPane).toHaveBeenCalledTimes(1);
    expect(handlers.onSplitPane).not.toHaveBeenCalled();
  });

  it("drops nothing when the release lands on a pane other than the previewed one", () => {
    const { handlers } = mount(twoPaneLayout());
    startDrag(tabData("a", "t2"));
    moveDrag({
      active: tabData("a", "t2"),
      activeRect: { left: 370, top: 140, ...CHIP },
      over: paneDropData("b"),
      overRect: PANE_RECT,
    });
    endDrag({ active: tabData("a", "t2"), over: paneDropData("a") });
    endDrag({ active: tabData("a", "t2") });
    expect(handlers.onSplitPane).not.toHaveBeenCalled();
    expect(handlers.onMoveTabToPane).not.toHaveBeenCalled();
  });

  it("clears the pane preview when the drag has no measurable target", () => {
    mount(twoPaneLayout());
    const overB = {
      active: tabData("a", "t2"),
      activeRect: { left: 370, top: 140, ...CHIP },
      over: paneDropData("b"),
      overRect: PANE_RECT,
    };
    startDrag(tabData("a", "t2"));
    moveDrag(overB);
    expect(h.dropZones.get("b")?.preview).not.toBeNull();

    // The dragged chip has no translated rect yet.
    moveDrag({ ...overB, activeRect: null });
    expect(h.dropZones.get("b")?.preview).toBeNull();

    moveDrag(overB);
    // The chip's centre is outside the pane it is nominally over.
    moveDrag({ ...overB, activeRect: { left: 900, top: 140, ...CHIP } });
    expect(h.dropZones.get("b")?.preview).toBeNull();

    moveDrag(overB);
    // The drag leaves every droppable.
    act(() =>
      h.dnd?.onDragOver?.(
        dragEvent({ ...overB, over: { kind: "unknown" } }) as unknown as DragMoveEvent,
      ),
    );
    expect(h.dropZones.get("b")?.preview).toBeNull();

    moveDrag(overB);
    moveDrag({ ...overB, active: { kind: "not-a-tab" } });
    expect(h.dropZones.get("b")?.preview).toBeNull();
  });

  it("offers no drop target for a panel the destination cannot host", () => {
    useWorkspaceLayoutStore.setState({
      explorerSidebarPaneIdByWorkspace: { [WORKSPACE_KEY]: "explorer" },
    });
    const { handlers } = mount({
      root: group("g0", "horizontal", [
        pane("a", ["t1", "browser"]),
        pane("b", ["t4"]),
        pane("explorer", ["files"]),
      ]),
      focusedPaneId: "a",
    });
    // A browser panel only lives in the main area, so the explorer rail rejects it.
    startDrag(tabData("a", "browser"));
    moveDrag({
      active: tabData("a", "browser"),
      activeRect: { left: 500, top: 0, ...CHIP },
      over: tabData("explorer", "files"),
      overRect: { left: 500, top: 0, width: 100, height: 30 },
    });
    endDrag({ active: tabData("a", "browser"), over: tabData("explorer", "files") });
    expect(handlers.onMoveTabToPane).not.toHaveBeenCalled();

    // The same panel can still be dropped on another main pane.
    startDrag(tabData("a", "browser"));
    moveDrag({
      active: tabData("a", "browser"),
      activeRect: { left: 190, top: 140, ...CHIP },
      over: paneDropData("b"),
      overRect: PANE_RECT,
    });
    expect(h.dropZones.get("b")?.preview).toEqual({ paneId: "b", position: "center" });
  });

  it("prefers the tab under the pointer, then the pane, then the nearest droppable", () => {
    mount(twoPaneLayout());
    const rect = (left: number, top: number, width: number, height: number) => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
    const container = (id: string, kind: string) => ({
      id,
      key: id,
      disabled: false,
      node: { current: null },
      rect: { current: null },
      data: { current: { kind } },
    });
    const containers = [
      container("tab", "workspace-tab"),
      container("pane", "split-pane-drop"),
      container("other", "sortable"),
    ];
    const droppableRects = new Map([
      ["tab", rect(0, 0, 100, 30)],
      ["pane", rect(0, 0, 400, 300)],
      ["other", rect(600, 0, 100, 30)],
    ]);
    const collide = (x: number, y: number) =>
      h.dnd?.collisionDetection?.({
        active: { id: "drag" },
        collisionRect: rect(x - 10, y - 10, 20, 20),
        droppableRects,
        droppableContainers: containers,
        pointerCoordinates: { x, y },
      } as never) ?? [];

    expect(collide(50, 15).map((hit) => hit.id)).toEqual(["tab"]);
    expect(collide(200, 200).map((hit) => hit.id)).toEqual(["pane"]);
    // Outside every tab and pane the nearest droppable wins.
    expect(collide(640, 15)[0]?.id).toBe("other");
    expect(collide(900, 15)[0]?.id).toBe("other");
  });
});

describe("split container native tab drag", () => {
  function frame(paneId: string, rect: Rect) {
    const content = screen.getByTestId(`host-${paneId}`).parentElement as HTMLElement & {
      measureInWindow: (callback: (...frame: number[]) => void) => void;
    };
    content.measureInWindow = (callback) => callback(rect.left, rect.top, rect.width, rect.height);
  }

  function setup() {
    const view = mount(twoPaneLayout());
    frame("a", { left: 0, top: 0, width: 400, height: 300 });
    frame("b", { left: 400, top: 0, width: 400, height: 300 });
    return view;
  }

  it("previews and splits the pane under the finger", () => {
    const { handlers } = setup();
    const row = h.tabRows.get("a")!;
    act(() => row.onNativeTabDragStart("a", "t2", 200, 150));
    expect(h.tabRows.get("a")?.activeDragTabId).toBe("t2");
    expect(h.dropZones.get("a")).toMatchObject({
      active: true,
      preview: { paneId: "a", position: "center" },
    });

    act(() => row.onNativeTabDragMove("a", "t2", 790, 150));
    expect(h.dropZones.get("b")?.preview).toEqual({ paneId: "b", position: "right" });

    act(() => row.onNativeTabDragEnd("a", "t2", 790, 150));
    expect(handlers.onSplitPane).toHaveBeenCalledWith({
      tabId: "t2",
      targetPaneId: "b",
      position: "right",
    });
    expect(h.dropZones.get("b")).toMatchObject({ active: false, preview: null });
    expect(h.tabRows.get("a")?.activeDragTabId).toBeNull();
  });

  it("moves the tab to the pane whose centre it is released over", () => {
    const { handlers } = setup();
    const row = h.tabRows.get("a")!;
    act(() => row.onNativeTabDragStart("a", "t2", 200, 150));
    act(() => row.onNativeTabDragEnd("a", "t2", 600, 150));
    expect(handlers.onMoveTabToPane).toHaveBeenCalledWith("t2", "b");
    expect(handlers.onSplitPane).not.toHaveBeenCalled();
  });

  it("does nothing when released over its own pane centre or outside every pane", () => {
    const { handlers } = setup();
    const row = h.tabRows.get("a")!;
    act(() => row.onNativeTabDragStart("a", "t2", 200, 150));
    act(() => row.onNativeTabDragEnd("a", "t2", 200, 150));
    act(() => row.onNativeTabDragStart("a", "t2", 200, 150));
    act(() => row.onNativeTabDragEnd("a", "t2", 2000, 2000));
    expect(handlers.onMoveTabToPane).not.toHaveBeenCalled();
    expect(handlers.onSplitPane).not.toHaveBeenCalled();
    expect(h.tabRows.get("a")?.activeDragTabId).toBeNull();
  });

  it("ignores move, end and cancel events from a drag it is not tracking", () => {
    const { handlers } = setup();
    const row = h.tabRows.get("a")!;
    act(() => row.onNativeTabDragMove("a", "t2", 790, 150));
    act(() => row.onNativeTabDragEnd("a", "t2", 790, 150));
    expect(handlers.onSplitPane).not.toHaveBeenCalled();

    act(() => row.onNativeTabDragStart("a", "t2", 200, 150));
    act(() => row.onNativeTabDragCancel("b", "t4"));
    expect(h.tabRows.get("a")?.activeDragTabId).toBe("t2");
    act(() => row.onNativeTabDragMove("b", "t4", 790, 150));
    expect(h.dropZones.get("b")?.preview).toEqual({ paneId: "a", position: "center" });

    act(() => row.onNativeTabDragCancel("a", "t2"));
    expect(h.tabRows.get("a")?.activeDragTabId).toBeNull();
    expect(h.dropZones.get("a")).toMatchObject({ active: false, preview: null });
  });

  it("skips panes that report an empty frame", () => {
    const { handlers } = mount(twoPaneLayout());
    frame("a", { left: 0, top: 0, width: 400, height: 300 });
    frame("b", { left: 400, top: 0, width: 0, height: 0 });
    const row = h.tabRows.get("a")!;
    act(() => row.onNativeTabDragStart("a", "t2", 200, 150));
    act(() => row.onNativeTabDragEnd("a", "t2", 600, 150));
    expect(handlers.onMoveTabToPane).not.toHaveBeenCalled();
    expect(handlers.onSplitPane).not.toHaveBeenCalled();
  });
});
