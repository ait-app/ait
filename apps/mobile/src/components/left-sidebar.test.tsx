// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRetainedPanelActive } from "@/hooks/use-retained-panel-active";
import { i18n } from "@/i18n/i18next";
import { LeftSidebar } from "./left-sidebar";

interface PanGesture {
  begin?: () => void;
  start?: (event: { translationX: number }) => void;
  update?: (event: { translationX: number }) => void;
  end?: () => void;
  finalize?: () => void;
  activeOffsetX?: number[];
  failOffsetY?: number[];
}

const shell = vi.hoisted(() => ({
  isCompact: false,
  signedIn: false,
  ownsTopLeft: false,
  hostFilters: [] as string[],
  sidebarWidth: 320,
  setSidebarWidth: vi.fn(),
  showMobileAgent: vi.fn(),
  openProjectPicker: vi.fn(async () => undefined),
  openImportSession: vi.fn(),
  openHostOverview: vi.fn(),
  refreshAll: vi.fn(async () => undefined),
  pickerHosts: null as Array<{ serverId: string; label: string }> | null,
  handleHostPickerOpenChange: vi.fn(),
  toggleProjectCollapsed: vi.fn(),
  model: { isInitialLoad: false, resolvedProjectFilters: [] as string[] },
  workspaceListProps: null as Record<string, unknown> | null,
  hostMonitorActive: null as boolean | null,
  retainedActive: null as boolean | null,
  resizeGesture: null as unknown,
  closeGesture: { kind: "close-gesture" },
  closeGestureRef: { current: null },
}));

vi.hoisted(() => {
  process.env.EXPO_PUBLIC_AIT_DEV_BUILD_LABEL = " feature/sidebar ";
});

vi.mock("react-native-gesture-handler", () => {
  function createPan() {
    const gesture: PanGesture & Record<string, unknown> = {};
    const chain = (key: keyof PanGesture) => (value: never) => {
      gesture[key] = value;
      return gesture;
    };
    Object.assign(gesture, {
      hitSlop: () => gesture,
      onBegin: chain("begin"),
      onStart: chain("start"),
      onUpdate: chain("update"),
      onEnd: chain("end"),
      onFinalize: chain("finalize"),
    });
    const offsets = gesture as unknown as Record<string, (value: number[]) => unknown>;
    offsets.activeOffsetX = (value) => Object.assign(gesture, { activeOffsetX: value });
    offsets.failOffsetY = (value) => Object.assign(gesture, { failOffsetY: value });
    return gesture;
  }
  return { Gesture: { Pan: createPan } };
});
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  const { View } = await import("react-native");
  const { useRef } = await import("react");
  return {
    ...actual,
    default: { ...actual.default, View },
    runOnJS:
      <Args extends unknown[]>(callback: (...args: Args) => void) =>
      (...args: Args) =>
        callback(...args),
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: (initial: number) => useRef({ value: initial }).current,
  };
});
vi.mock("react-native-worklets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-worklets")>()),
  scheduleOnRN: (callback: () => void) => callback(),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => shell.isCompact,
}));
vi.mock("@/stores/panel-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/panel-store")>()),
  usePanelStore: (selector: (state: unknown) => unknown) =>
    selector({
      showMobileAgent: shell.showMobileAgent,
      sidebarWidth: shell.sidebarWidth,
      setSidebarWidth: shell.setSidebarWidth,
    }),
}));
vi.mock("@/stores/sidebar-view-store", () => ({
  useSidebarViewStore: (selector: (state: unknown) => unknown) =>
    selector({ hostFilters: shell.hostFilters }),
}));
vi.mock("@/components/sidebar/sidebar-model", () => ({
  useSidebarModel: () => ({
    projects: [{ projectKey: "project-1" }],
    hasProjectsBeforeFilter: true,
    resolvedProjectFilters: shell.model.resolvedProjectFilters,
    workspaceEntriesByKey: new Map(),
    isInitialLoad: shell.model.isInitialLoad,
    refreshAll: shell.refreshAll,
    workspaceGroups: [],
    projectIconTargets: [],
    pinnedGroups: { groups: [] },
    collapsedProjectKeys: new Set<string>(),
    toggleProjectCollapsed: shell.toggleProjectCollapsed,
    groupMode: "project",
    shortcutModel: { shortcutIndexByWorkspaceKey: new Map([["workspace-1", 1]]) },
  }),
}));
vi.mock("@/hooks/use-open-add-project", () => ({
  useOpenAddProject: () => shell.openProjectPicker,
}));
vi.mock("@/components/use-import-session", () => ({
  useImportSession: () => ({
    open: shell.openImportSession,
    sheet: <div data-testid="import-session-sheet" />,
  }),
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: (action: string) => [[`key:${action}`]],
}));
vi.mock("@/components/sidebar/use-sidebar-host-picker", () => ({
  useSidebarHostPicker: (onOpenHostSettings: (serverId: string) => void) => ({
    hosts: shell.pickerHosts,
    handleOpenChange: shell.handleHostPickerOpenChange,
    openHostSettings: onOpenHostSettings,
  }),
}));
vi.mock("@/components/sidebar/sidebar-account-menu", () => ({
  useIsAccountSignedIn: () => shell.signedIn,
  SidebarAccountMenu: ({
    onOpenSettings,
    onImportSession,
    onOpenVersions,
    showStatus,
  }: {
    onOpenSettings: () => void;
    onImportSession: () => void;
    onOpenVersions: () => void;
    showStatus: boolean;
  }) => (
    <div data-testid="account-menu" data-show-status={String(showStatus)}>
      <button type="button" onClick={onOpenVersions}>
        Account versions
      </button>
      <button type="button" onClick={onOpenSettings}>
        Account settings
      </button>
      <button type="button" onClick={onImportSession}>
        Account import
      </button>
    </div>
  ),
}));
vi.mock("@/desktop/desktop-window", () => ({
  useOwnsWindowChromeCorner: () => shell.ownsTopLeft,
  WindowChromeSafeArea: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("@/mobile-panels/gestures", () => ({
  useCloseAgentListGesture: () => ({
    gesture: shell.closeGesture,
    gestureRef: shell.closeGestureRef,
  }),
}));
vi.mock("@/mobile-panels/presentation", () => ({
  MobilePanelOverlay: ({
    panel,
    closeGesture,
    children,
  }: {
    panel: string;
    closeGesture: unknown;
    children: ReactNode;
  }) => (
    <div
      data-testid="mobile-panel"
      data-panel={panel}
      data-close-gesture={String(closeGesture === shell.closeGesture)}
    >
      {children}
    </div>
  ),
}));
vi.mock("@/navigation/settings-navigation", () => ({ openHostOverview: shell.openHostOverview }));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({
  TitlebarDragRegion: () => <div data-testid="titlebar-drag-region" />,
}));
vi.mock("@/components/hosts/host-picker", () => ({
  HostPicker: ({
    hosts,
    open,
    onSelect,
    onAddHost,
    children,
  }: {
    hosts: Array<{ serverId: string; label: string }>;
    open: boolean;
    onSelect: (serverId: string) => void;
    onAddHost: () => void;
    children: ReactNode;
  }) => (
    <>
      {children}
      {open ? (
        <div data-testid="host-picker">
          {hosts.map((entry) => (
            <button key={entry.serverId} type="button" onClick={() => onSelect(entry.serverId)}>
              {entry.label}
            </button>
          ))}
          <button type="button" onClick={onAddHost}>
            Add host
          </button>
        </div>
      ) : null}
    </>
  ),
}));
vi.mock("@/components/sidebar/sidebar-nav-rows", () => ({
  SidebarNavRows: ({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) => (
    <button
      type="button"
      data-has-before-navigate={String(Boolean(onBeforeNavigate))}
      onClick={onBeforeNavigate}
    >
      Nav rows
    </button>
  ),
}));
vi.mock("@/components/sidebar/sidebar-help-menu", () => ({
  SidebarHelpMenu: ({ onSignIn }: { onSignIn?: () => void }) => (
    <div data-testid="help-menu">
      {onSignIn ? (
        <button type="button" onClick={onSignIn}>
          Help sign in
        </button>
      ) : null}
    </div>
  ),
}));
vi.mock("@/components/sidebar-resize-handle", () => ({
  SidebarResizeHandle: ({
    gesture,
    pressed,
    edge,
    testID,
  }: {
    gesture: unknown;
    pressed: boolean;
    edge: string;
    testID: string;
  }) => {
    shell.resizeGesture = gesture;
    return <div data-testid={testID} data-pressed={String(pressed)} data-edge={edge} />;
  },
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: ({ chord }: { chord: string[][] }) => <kbd>{chord.flat().join("+")}</kbd>,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <span data-testid="tooltip">{children}</span>
  ),
}));
vi.mock("@/host-monitor/sidebar-item", () => ({
  HostMonitorSidebar: ({ active }: { active: boolean }) => {
    shell.hostMonitorActive = active;
    return null;
  },
}));
vi.mock("@/usage/sidebar-item", () => ({
  UsageSidebarItem: ({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) => (
    <button type="button" onClick={onBeforeNavigate}>
      Usage
    </button>
  ),
}));
vi.mock("./sidebar-agent-list-skeleton", () => ({
  SidebarAgentListSkeleton: () => <div data-testid="sidebar-skeleton" />,
}));
vi.mock("./sidebar-callout-slot", () => ({
  SidebarCalloutSlot: () => <div data-testid="callout-slot" />,
}));
vi.mock("./sidebar-workspace-list", () => ({
  SidebarWorkspaceList: (props: {
    isRefreshing: boolean;
    onRefresh: () => void;
    onWorkspacePress?: () => void;
    onAddProject: () => void;
    onImportSession: () => void;
  }) => {
    shell.workspaceListProps = props as unknown as Record<string, unknown>;
    shell.retainedActive = useRetainedPanelActive();
    return (
      <div data-testid="workspace-list" data-refreshing={String(props.isRefreshing)}>
        <button type="button" onClick={props.onRefresh}>
          Refresh list
        </button>
        <button type="button" onClick={props.onWorkspacePress}>
          Open workspace
        </button>
        <button type="button" onClick={props.onAddProject}>
          List add project
        </button>
        <button type="button" onClick={props.onImportSession}>
          List import session
        </button>
      </div>
    );
  },
}));

const resizeGesture = () => shell.resizeGesture as PanGesture;

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: width,
  });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  shell.isCompact = false;
  shell.signedIn = false;
  shell.ownsTopLeft = false;
  shell.hostFilters = [];
  shell.sidebarWidth = 320;
  shell.pickerHosts = null;
  shell.model = { isInitialLoad: false, resolvedProjectFilters: [] };
  shell.workspaceListProps = null;
  shell.refreshAll.mockImplementation(async () => undefined);
  setViewportWidth(1024);
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("LeftSidebar on a desktop layout", () => {
  it("opens settings, the project picker and session import without touching the mobile panel", () => {
    render(<LeftSidebar active />);

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(router.push).toHaveBeenCalledWith("/settings");
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    expect(shell.openProjectPicker).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Import session" }));
    expect(shell.openImportSession).toHaveBeenCalledTimes(1);

    expect(shell.showMobileAgent).not.toHaveBeenCalled();
    expect(screen.getByTestId("import-session-sheet")).toBeTruthy();
    expect(screen.queryByTestId("mobile-panel")).toBeNull();
  });

  it("names each footer action with its keyboard shortcut in the tooltip", () => {
    render(<LeftSidebar active />);
    const tooltips = screen.getAllByTestId("tooltip").map((node) => node.textContent);
    expect(tooltips).toEqual([
      "Hosts",
      "Add projectkey:new-agent",
      "Import session",
      "Settingskey:toggle-settings",
    ]);
  });

  it("moves settings and import into the account menu once signed in", () => {
    shell.signedIn = true;
    render(<LeftSidebar active />);

    expect(screen.queryByTestId("sidebar-settings")).toBeNull();
    expect(screen.queryByTestId("sidebar-import-session")).toBeNull();
    expect(screen.queryByTestId("help-menu")).toBeNull();
    expect(screen.getByTestId("sidebar-add-project")).toBeTruthy();

    fireEvent.click(screen.getByText("Account settings"));
    expect(router.push).toHaveBeenCalledWith("/settings");
    fireEvent.click(screen.getByText("Account import"));
    expect(shell.openImportSession).toHaveBeenCalledTimes(1);
  });

  it("folds usage and the host monitor into the account row once signed in", () => {
    shell.signedIn = true;
    shell.hostMonitorActive = null;
    render(<LeftSidebar active />);

    expect(screen.getByTestId("account-menu").getAttribute("data-show-status")).toBe("true");
    expect(screen.queryByText("Usage")).toBeNull();
    expect(shell.hostMonitorActive).toBeNull();
    fireEvent.click(screen.getByText("Account versions"));
    expect(router.push).toHaveBeenCalledWith("/settings/about");
  });

  it("offers sign in from the signed-out help menu without touching the mobile panel", () => {
    render(<LeftSidebar active />);

    fireEvent.click(screen.getByRole("button", { name: "Help sign in" }));
    expect(router.push).toHaveBeenCalledWith("/settings/online-service");
    expect(shell.showMobileAgent).not.toHaveBeenCalled();
  });

  it("keeps the usage line, the host monitor and the icon row above and in the footer when signed out", () => {
    shell.hostMonitorActive = null;
    render(<LeftSidebar active />);

    expect(screen.getByText("Usage")).toBeTruthy();
    expect(shell.hostMonitorActive).toBe(true);
    expect(screen.queryByTestId("account-menu")).toBeNull();
    expect(screen.getByTestId("help-menu")).toBeTruthy();
    expect(screen.getByTestId("sidebar-add-project")).toBeTruthy();
    expect(screen.getByTestId("sidebar-import-session")).toBeTruthy();
    expect(screen.getByTestId("sidebar-settings")).toBeTruthy();
  });

  it("opens the host picker from the footer and routes its choices", () => {
    vi.spyOn(Date, "now").mockReturnValue(1234);
    shell.pickerHosts = [{ serverId: "server-1", label: "workbench" }];
    render(<LeftSidebar active />);

    fireEvent.click(screen.getByRole("button", { name: "Hosts" }));
    expect(shell.handleHostPickerOpenChange).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByText("workbench"));
    expect(shell.openHostOverview).toHaveBeenCalledWith("server-1");
    fireEvent.click(screen.getByText("Add host"));
    expect(router.push).toHaveBeenCalledWith("/settings/general?addHost=1234");
    expect(shell.showMobileAgent).not.toHaveBeenCalled();
  });

  it("keeps the host picker closed until its hosts have been requested", () => {
    render(<LeftSidebar active />);
    expect(screen.queryByTestId("host-picker")).toBeNull();
  });

  it("shows the skeleton during the first load unless a host filter narrows the list", () => {
    shell.model.isInitialLoad = true;
    const view = render(<LeftSidebar active />);
    expect(screen.getByTestId("sidebar-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("workspace-list")).toBeNull();

    shell.hostFilters = ["server-1"];
    view.rerender(<LeftSidebar active={false} />);
    expect(screen.queryByTestId("sidebar-skeleton")).toBeNull();
    expect(screen.getByTestId("workspace-list")).toBeTruthy();
  });

  it("hands the workspace list the sidebar model and tracks a manual refresh", async () => {
    let finishRefresh!: () => void;
    shell.refreshAll.mockReturnValueOnce(
      new Promise<undefined>((resolve) => {
        finishRefresh = () => resolve(undefined);
      }),
    );
    shell.model.resolvedProjectFilters = ["project-1"];
    render(<LeftSidebar active />);

    expect(shell.workspaceListProps).toMatchObject({
      groupMode: "project",
      hasProjectsBeforeFilter: true,
      hasActiveProjectFilter: true,
      onToggleProjectCollapsed: shell.toggleProjectCollapsed,
    });
    // The close gesture and close-on-press belong to the mobile sheet only.
    expect(shell.workspaceListProps?.onWorkspacePress).toBeUndefined();
    expect(shell.workspaceListProps?.parentGestureRef).toBeUndefined();

    fireEvent.click(screen.getByText("Refresh list"));
    expect(screen.getByTestId("workspace-list").getAttribute("data-refreshing")).toBe("true");
    await act(async () => {
      finishRefresh();
      await Promise.resolve();
    });
    expect(screen.getByTestId("workspace-list").getAttribute("data-refreshing")).toBe("false");

    fireEvent.click(screen.getByText("List add project"));
    expect(shell.openProjectPicker).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("List import session"));
    expect(shell.openImportSession).toHaveBeenCalledTimes(1);
  });

  it("stays mounted but inert while another panel covers it", () => {
    const view = render(<LeftSidebar active />);
    expect(shell.hostMonitorActive).toBe(true);
    expect(shell.retainedActive).toBe(true);
    const root = () =>
      screen.getByTestId("workspace-list").parentElement?.parentElement as HTMLElement;
    expect(getComputedStyle(root()).display).not.toBe("none");

    view.rerender(<LeftSidebar active={false} />);
    expect(shell.hostMonitorActive).toBe(false);
    expect(shell.retainedActive).toBe(false);
    expect(screen.getByTestId("workspace-list")).toBeTruthy();
    expect(getComputedStyle(root()).display).toBe("none");
  });

  it("badges a development build with its branch label", () => {
    render(<LeftSidebar active />);
    const badge = screen.getByTestId("dev-build-label");
    expect(badge.textContent).toBe("feature/sidebar");
    expect(badge.getAttribute("aria-label")).toBe("Development build: feature/sidebar");
  });

  it("resizes with a horizontal drag and stores the width only when the drag ends", () => {
    render(<LeftSidebar active />);
    const handle = screen.getByTestId("left-sidebar-resize-handle");
    expect(handle.getAttribute("data-edge")).toBe("right");
    expect(resizeGesture().activeOffsetX).toEqual([-6, 6]);
    expect(resizeGesture().failOffsetY).toEqual([-12, 12]);

    act(() => resizeGesture().begin?.());
    expect(handle.getAttribute("data-pressed")).toBe("true");

    // The pan activates 6px into the drag; the width must not jump by that offset.
    act(() => resizeGesture().start?.({ translationX: 6 }));
    act(() => resizeGesture().update?.({ translationX: 86 }));
    expect(shell.setSidebarWidth).not.toHaveBeenCalled();
    act(() => resizeGesture().end?.());
    expect(shell.setSidebarWidth).toHaveBeenCalledWith(400);

    act(() => resizeGesture().finalize?.());
    expect(handle.getAttribute("data-pressed")).toBe("false");
  });

  it("clamps a drag to the widest and narrowest sidebar the window allows", () => {
    render(<LeftSidebar active />);
    act(() => resizeGesture().start?.({ translationX: 0 }));
    act(() => resizeGesture().update?.({ translationX: 5000 }));
    act(() => resizeGesture().end?.());
    expect(shell.setSidebarWidth).toHaveBeenLastCalledWith(600);

    act(() => resizeGesture().update?.({ translationX: -5000 }));
    act(() => resizeGesture().end?.());
    expect(shell.setSidebarWidth).toHaveBeenLastCalledWith(200);
  });

  it("shows a stored width narrowed to leave room for the content on a small window", () => {
    shell.sidebarWidth = 580;
    setViewportWidth(800);
    render(<LeftSidebar active />);
    act(() => resizeGesture().start?.({ translationX: 0 }));
    act(() => resizeGesture().end?.());
    expect(shell.setSidebarWidth).toHaveBeenCalledWith(400);
  });
});

describe("LeftSidebar on a compact layout", () => {
  beforeEach(() => {
    shell.isCompact = true;
  });

  it("renders inside the agent-list sheet with its close gesture", () => {
    render(<LeftSidebar active />);
    const panel = screen.getByTestId("mobile-panel");
    expect(panel.getAttribute("data-panel")).toBe("agent-list");
    expect(panel.getAttribute("data-close-gesture")).toBe("true");
    expect(shell.workspaceListProps?.parentGestureRef).toBe(shell.closeGestureRef);
    expect(screen.queryByTestId("left-sidebar-resize-handle")).toBeNull();
    expect(screen.queryByTestId("callout-slot")).toBeNull();
    expect(screen.getByTestId("import-session-sheet")).toBeTruthy();
  });

  it("closes the sheet from the close button, a workspace press and any navigation row", () => {
    render(<LeftSidebar active />);
    fireEvent.click(screen.getByRole("button", { name: "Close sidebar" }));
    fireEvent.click(screen.getByText("Open workspace"));
    fireEvent.click(screen.getByText("Nav rows"));
    fireEvent.click(screen.getByText("Usage"));
    expect(shell.showMobileAgent).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["Settings", () => expect(router.push).toHaveBeenCalledWith("/settings")],
    ["Add project", () => expect(shell.openProjectPicker).toHaveBeenCalledTimes(1)],
    ["Import session", () => expect(shell.openImportSession).toHaveBeenCalledTimes(1)],
  ])("closes the sheet before running the %s action", (label, expectAction) => {
    render(<LeftSidebar active />);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(shell.showMobileAgent).toHaveBeenCalledTimes(1);
    expectAction();
  });

  it("keeps the signed-out compact footer as the row of icon buttons", () => {
    render(<LeftSidebar active />);

    expect(screen.queryByTestId("account-menu")).toBeNull();
    expect(screen.getByTestId("help-menu")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  });

  it("closes the sheet before opening sign in from the signed-out help menu", () => {
    render(<LeftSidebar active />);

    fireEvent.click(screen.getByRole("button", { name: "Help sign in" }));
    expect(shell.showMobileAgent).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/settings/online-service");
  });

  it("keeps the usage line and a status-free account row on the compact footer", () => {
    shell.signedIn = true;
    render(<LeftSidebar active />);

    expect(screen.getByText("Usage")).toBeTruthy();
    expect(screen.getByTestId("account-menu").getAttribute("data-show-status")).toBe("false");
    fireEvent.click(screen.getByText("Account versions"));
    expect(shell.showMobileAgent).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/settings/about");
  });

  it("closes the sheet before opening a host or the add-host flow", () => {
    vi.spyOn(Date, "now").mockReturnValue(99);
    shell.pickerHosts = [{ serverId: "server-1", label: "workbench" }];
    render(<LeftSidebar active />);

    fireEvent.click(screen.getByText("workbench"));
    expect(shell.showMobileAgent).toHaveBeenCalledTimes(1);
    expect(shell.openHostOverview).toHaveBeenCalledWith("server-1");

    fireEvent.click(screen.getByText("Add host"));
    expect(shell.showMobileAgent).toHaveBeenCalledTimes(2);
    expect(router.push).toHaveBeenCalledWith("/settings/general?addHost=99");
  });

  it("shows the skeleton during the first load unless a host filter narrows the list", () => {
    shell.model.isInitialLoad = true;
    const view = render(<LeftSidebar active />);
    expect(screen.getByTestId("sidebar-skeleton")).toBeTruthy();

    shell.hostFilters = ["server-1"];
    view.rerender(<LeftSidebar active={false} />);
    expect(screen.getByTestId("workspace-list")).toBeTruthy();
    expect(shell.hostMonitorActive).toBe(false);
  });
});
