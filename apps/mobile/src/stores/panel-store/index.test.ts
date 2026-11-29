import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAddProjectFlowStore } from "@/stores/add-project-flow-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { usePanelStore } from "./index";
import { MAX_SIDEBAR_WIDTH, MIN_TREE_RAIL_WIDTH } from "./state";

vi.mock("@react-native-async-storage/async-storage", () => {
  const storage = new Map<string, string>();
  return {
    default: {
      getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => {
        storage.set(key, value);
      }),
      removeItem: vi.fn(async (key: string) => {
        storage.delete(key);
      }),
    },
  };
});

const COMPACT = { isCompact: true };
const WIDE = { isCompact: false };

function panel() {
  return usePanelStore.getState();
}

beforeEach(() => {
  usePanelStore.setState({
    mobilePanel: { target: "agent", revision: 0 },
    desktop: { agentListOpen: false, focusModeEnabled: false },
    expandedPathsByWorkspace: {},
    explorerShowHiddenFiles: true,
  });
});

describe("panel store", () => {
  it("toggles focus mode and leaves it only when it is on", () => {
    panel().toggleFocusMode();
    expect(panel().desktop.focusModeEnabled).toBe(true);
    panel().exitFocusMode();
    expect(panel().desktop.focusModeEnabled).toBe(false);

    const untouched = panel().desktop;
    panel().exitFocusMode();
    expect(panel().desktop).toBe(untouched);
  });

  it("opens, closes and toggles the agent list as a desktop sidebar on wide layouts", () => {
    panel().openAgentListForLayout(WIDE);
    expect(panel().desktop.agentListOpen).toBe(true);
    const open = panel().desktop;
    panel().openAgentListForLayout(WIDE);
    panel().openDesktopAgentList();
    expect(panel().desktop).toBe(open);

    panel().closeAgentListForLayout(WIDE);
    expect(panel().desktop.agentListOpen).toBe(false);
    const closed = panel().desktop;
    panel().closeAgentListForLayout(WIDE);
    expect(panel().desktop).toBe(closed);

    panel().openDesktopAgentList();
    expect(panel().desktop.agentListOpen).toBe(true);
    panel().toggleAgentListForLayout(WIDE);
    expect(panel().desktop.agentListOpen).toBe(false);
    expect(panel().mobilePanel).toEqual({ target: "agent", revision: 0 });
  });

  it("shows the agent list as the compact panel on narrow layouts", () => {
    panel().openAgentListForLayout(COMPACT);
    expect(panel().mobilePanel).toEqual({ target: "agent-list", revision: 1 });
    panel().openAgentListForLayout(COMPACT);
    expect(panel().mobilePanel.revision).toBe(1);

    panel().closeAgentListForLayout(COMPACT);
    expect(panel().mobilePanel).toEqual({ target: "agent", revision: 2 });
    panel().toggleAgentListForLayout(COMPACT);
    expect(panel().mobilePanel.target).toBe("agent-list");
    panel().toggleAgentListForLayout(COMPACT);
    expect(panel().mobilePanel.target).toBe("agent");
    expect(panel().desktop.agentListOpen).toBe(false);
  });

  it("switches the compact panel directly", () => {
    panel().showMobileAgentList();
    expect(panel().mobilePanel.target).toBe("agent-list");
    panel().showMobileAgent();
    expect(panel().mobilePanel.target).toBe("agent");
  });

  it("stores expanded explorer paths per workspace, starting from the root", () => {
    panel().setExpandedPathsForWorkspace("host:ws-1", (current) => [...current, "src"]);
    expect(panel().expandedPathsByWorkspace).toEqual({ "host:ws-1": [".", "src"] });
    panel().setExpandedPathsForWorkspace("host:ws-2", ["docs"]);
    panel().setExpandedPathsForWorkspace("host:ws-1", (current) => [...current, "src/app"]);
    expect(panel().expandedPathsByWorkspace).toEqual({
      "host:ws-1": [".", "src", "src/app"],
      "host:ws-2": ["docs"],
    });
  });

  it("remembers the explorer tab per checkout, coercing git-only tabs elsewhere", () => {
    panel().setExplorerTabForCheckout({ serverId: "host", cwd: "/repo", isGit: true, tab: "pr" });
    expect(panel().explorerTab).toBe("pr");
    const remembered = panel().explorerTabByCheckout;
    expect(Object.values(remembered)).toEqual(["pr"]);

    panel().setExplorerTabForCheckout({ serverId: "host", cwd: "/repo", isGit: true, tab: "pr" });
    expect(panel().explorerTabByCheckout).toBe(remembered);

    panel().setExplorerTabForCheckout({
      serverId: "host",
      cwd: "/plain",
      isGit: false,
      tab: "changes",
    });
    expect(panel().explorerTab).toBe("files");
  });

  it("clamps resized widths and flips explorer options", () => {
    panel().setSidebarWidth(5000);
    expect(panel().sidebarWidth).toBe(MAX_SIDEBAR_WIDTH);
    panel().setTreeRailWidth(1);
    expect(panel().treeRailWidth).toBe(MIN_TREE_RAIL_WIDTH);
    panel().setExplorerSortOption("modified");
    expect(panel().explorerSortOption).toBe("modified");
    panel().toggleExplorerShowHiddenFiles();
    expect(panel().explorerShowHiddenFiles).toBe(false);
  });
});

describe("sidebar collapsed sections store", () => {
  function sections() {
    return useSidebarCollapsedSectionsStore.getState();
  }

  beforeEach(() => {
    useSidebarCollapsedSectionsStore.setState({
      collapsedProjectKeys: new Set(),
      collapsedWorkspaceGroupKeys: new Set(),
      collapsedPinned: false,
    });
  });

  it("collapses and expands projects, workspace groups and the pinned section", () => {
    sections().toggleProjectCollapsed("project-a");
    sections().setProjectCollapsed("project-b", true);
    expect([...sections().collapsedProjectKeys].sort()).toEqual(["project-a", "project-b"]);
    sections().toggleProjectCollapsed("project-a");
    sections().setProjectCollapsed("project-b", false);
    expect(sections().collapsedProjectKeys.size).toBe(0);

    sections().toggleWorkspaceGroupCollapsed("group-1");
    expect([...sections().collapsedWorkspaceGroupKeys]).toEqual(["group-1"]);
    sections().togglePinnedCollapsed();
    expect(sections().collapsedPinned).toBe(true);
    sections().togglePinnedCollapsed();
    expect(sections().collapsedPinned).toBe(false);
  });
});

describe("add project flow store", () => {
  it("issues a fresh request each time the flow opens and clears it on close", () => {
    const flow = useAddProjectFlowStore.getState();
    flow.open();
    const first = useAddProjectFlowStore.getState().request;
    expect(first).toEqual({ id: expect.any(Number) });

    flow.open("host-2");
    const second = useAddProjectFlowStore.getState().request;
    expect(second).toEqual({ id: (first?.id ?? 0) + 1, preferredHostId: "host-2" });

    flow.close();
    expect(useAddProjectFlowStore.getState().request).toBeNull();
  });
});
