// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import { usePanelStore } from "@/stores/panel-store";
import {
  collectAllTabs,
  findPaneById,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import {
  isExplorerSidebarOpen,
  openExplorerSidebarView,
  resolveExplorerSidebarPresentation,
  toggleExplorerSidebar,
  useIsExplorerSidebarOpen,
  usesCompactExplorerSidebar,
} from "@/workspace-tabs/explorer-sidebar";

const WORKSPACE_KEY = "server-1:ws-main";
const CHECKOUT = { serverId: "server-1", cwd: "/tmp/repo", isGit: true };

beforeEach(() => {
  useWorkspaceLayoutStore.setState({
    layoutByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    sidePaneIdByWorkspace: {},
    splitSizesByWorkspace: {},
  });
  usePanelStore.setState({
    mobilePanel: { target: "agent", revision: 0 },
    explorerTab: "files",
    explorerTabByCheckout: {},
  });
});

describe("Explorer sidebar", () => {
  it("selects the Explorer shell from layout and split capabilities", () => {
    expect(resolveExplorerSidebarPresentation({ isCompact: true })).toBe("overlay");
    expect(
      resolveExplorerSidebarPresentation({ isCompact: false, supportsPaneSplits: false }),
    ).toBe("dock");
    expect(resolveExplorerSidebarPresentation({ isCompact: false, supportsPaneSplits: true })).toBe(
      "pane",
    );
  });

  it("uses the compact explorer without creating a desktop pane", () => {
    openExplorerSidebarView({
      isCompact: true,
      workspaceKey: WORKSPACE_KEY,
      checkout: CHECKOUT,
      view: "changes",
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]).toBeUndefined();
  });

  it("creates a dedicated desktop Explorer containing only its requested tree", () => {
    openExplorerSidebarView({
      isCompact: false,
      supportsPaneSplits: true,
      workspaceKey: WORKSPACE_KEY,
      checkout: CHECKOUT,
      view: "files",
    });

    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const paneId = selectExplorerSidebarPaneId(state, WORKSPACE_KEY);
    expect(paneId).not.toBeNull();
    expect(layout && collectAllTabs(layout.root).map((tab) => tab.target.kind)).toContain("files");
  });

  it("toggles the desktop Explorer independently of ordinary panes", () => {
    const input = {
      isCompact: false,
      supportsPaneSplits: true,
      workspaceKey: WORKSPACE_KEY,
      checkout: CHECKOUT,
    };
    openExplorerSidebarView({ ...input, view: "files" });
    toggleExplorerSidebar(input);
    expect(isExplorerSidebarOpen(input)).toBe(false);
    toggleExplorerSidebar(input);
    expect(isExplorerSidebarOpen(input)).toBe(true);
    const openedState = useWorkspaceLayoutStore.getState();
    const openedLayout = openedState.layoutByWorkspace[WORKSPACE_KEY];
    const explorerPaneId = selectExplorerSidebarPaneId(openedState, WORKSPACE_KEY);
    const explorerPane =
      openedLayout && explorerPaneId ? findPaneById(openedLayout.root, explorerPaneId) : null;
    const activeExplorerTarget =
      openedLayout && explorerPane
        ? collectAllTabs(openedLayout.root).find((tab) => tab.tabId === explorerPane.focusedTabId)
            ?.target.kind
        : null;
    expect(activeExplorerTarget).toBe("files");
  });

  it("toggles the compact Explorer without changing its selected view", () => {
    usePanelStore.getState().setExplorerTabForCheckout({ ...CHECKOUT, tab: "files" });
    const input = {
      isCompact: true,
      workspaceKey: WORKSPACE_KEY,
      checkout: CHECKOUT,
    };

    toggleExplorerSidebar(input);

    expect(isExplorerSidebarOpen(input)).toBe(true);
    expect(usePanelStore.getState().explorerTab).toBe("files");
  });
});

describe("Explorer sidebar without a target", () => {
  it("does nothing on compact layouts without a checkout", () => {
    const input = { isCompact: true, workspaceKey: WORKSPACE_KEY, checkout: null };

    openExplorerSidebarView({ ...input, view: "changes" });
    toggleExplorerSidebar(input);

    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
    expect(isExplorerSidebarOpen(input)).toBe(false);
  });

  it("does nothing on desktop without a workspace", () => {
    const input = {
      isCompact: false,
      supportsPaneSplits: true,
      workspaceKey: null,
      checkout: CHECKOUT,
    };

    openExplorerSidebarView({ ...input, view: "files" });
    toggleExplorerSidebar(input);

    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace).toEqual({});
    expect(isExplorerSidebarOpen(input)).toBe(false);
  });

  it("treats a dock as compact when panes cannot split", () => {
    expect(usesCompactExplorerSidebar({ isCompact: false, supportsPaneSplits: false })).toBe(true);
    expect(usesCompactExplorerSidebar({ isCompact: false, supportsPaneSplits: true })).toBe(false);
  });
});

describe("useIsExplorerSidebarOpen", () => {
  it("follows the desktop pane for a workspace", () => {
    const input = { isCompact: false, supportsPaneSplits: true, workspaceKey: WORKSPACE_KEY };
    const { result } = renderHook(() => useIsExplorerSidebarOpen(input));
    expect(result.current).toBe(false);

    act(() => {
      openExplorerSidebarView({ ...input, checkout: CHECKOUT, view: "files" });
    });

    expect(result.current).toBe(true);
  });

  it("follows the compact explorer and reports closed without a workspace", () => {
    const compact = renderHook(() =>
      useIsExplorerSidebarOpen({ isCompact: true, workspaceKey: null }),
    );
    const desktop = renderHook(() =>
      useIsExplorerSidebarOpen({ isCompact: false, supportsPaneSplits: true, workspaceKey: null }),
    );

    act(() => {
      usePanelStore.getState().openCompactFileExplorer(CHECKOUT);
    });

    expect(compact.result.current).toBe(true);
    expect(desktop.result.current).toBe(false);
  });
});
