import { describe, expect, it, vi } from "vitest";
import type { StateStorage } from "zustand/middleware";
import type { WorkspaceTab, WorkspaceTabTarget } from "@/workspace-tabs/model";
import {
  collectAllPanes,
  createWorkspaceLayoutStore,
  type SplitNode,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import { pinTabFirstInLayout } from "@/stores/workspace-layout-actions";
import {
  createWorkspaceManagerTab,
  isWorkspaceManagerTabEnabled,
  WORKSPACE_MANAGER_TAB_ID,
} from "@/workspace-tabs/workspace-manager";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}));

const KEY = "server-1:ws";

function memoryStorage(): StateStorage {
  const values = new Map<string, string>();
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
}

function createStore() {
  let next = 0;
  return createWorkspaceLayoutStore(
    {
      createNodeId: (prefix) => `${prefix}_${++next}`,
      createFocusRestorationToken: () => `token_${++next}`,
    },
    memoryStorage(),
  );
}

function tab(tabId: string, target: WorkspaceTabTarget = { kind: "agent", agentId: tabId }) {
  return { tabId, target, createdAt: 1 } satisfies WorkspaceTab;
}

function paneNode(id: string, tabs: WorkspaceTab[], focusedTabId?: string): SplitNode {
  return {
    kind: "pane",
    pane: {
      id,
      tabs,
      tabIds: tabs.map((entry) => entry.tabId),
      focusedTabId: focusedTabId ?? tabs[0]?.tabId ?? null,
    },
  } as SplitNode;
}

function twoPaneLayout(left: WorkspaceTab[], right: WorkspaceTab[]): WorkspaceLayout {
  return {
    root: {
      kind: "group",
      group: {
        id: "group",
        direction: "horizontal",
        children: [paneNode("main", left, "a"), paneNode("side", right)],
        sizes: [0.5, 0.5],
      },
    },
    focusedPaneId: "main",
  };
}

function paneTabIds(layout: WorkspaceLayout | undefined) {
  return layout ? collectAllPanes(layout.root).map((pane) => [pane.id, pane.tabIds]) : [];
}

describe("pinTabFirstInLayout", () => {
  it("adds the manager first without moving focus", () => {
    const layout = twoPaneLayout([tab("a"), tab("b")], [tab("c")]);

    const pinned = pinTabFirstInLayout({
      layout,
      tab: createWorkspaceManagerTab(),
      explorerSidebarPaneId: null,
    });

    expect(paneTabIds(pinned ?? undefined)).toEqual([
      ["main", [WORKSPACE_MANAGER_TAB_ID, "a", "b"]],
      ["side", ["c"]],
    ]);
    expect(collectAllPanes(pinned!.root)[0]?.focusedTabId).toBe("a");
    expect(pinned?.focusedPaneId).toBe("main");
  });

  it("moves an existing Bot tab back to the front, keeping its view", () => {
    const bot = tab(WORKSPACE_MANAGER_TAB_ID, { kind: "bot", view: "settings" });
    const layout = twoPaneLayout([tab("a")], [tab("c"), bot]);

    const pinned = pinTabFirstInLayout({
      layout,
      tab: createWorkspaceManagerTab(),
      explorerSidebarPaneId: null,
    });

    expect(paneTabIds(pinned ?? undefined)).toEqual([
      ["main", [WORKSPACE_MANAGER_TAB_ID, "a"]],
      ["side", ["c"]],
    ]);
    const allTabs = collectAllPanes(pinned!.root).flatMap(
      (pane) => (pane as unknown as { tabs: WorkspaceTab[] }).tabs,
    );
    expect(allTabs.find((entry) => entry.tabId === WORKSPACE_MANAGER_TAB_ID)?.target).toEqual({
      kind: "bot",
      view: "settings",
    });
  });

  it("returns null when the manager is already first", () => {
    const layout = twoPaneLayout([createWorkspaceManagerTab(), tab("a")], [tab("c")]);

    expect(
      pinTabFirstInLayout({
        layout,
        tab: createWorkspaceManagerTab(),
        explorerSidebarPaneId: null,
      }),
    ).toBeNull();
  });
});

describe("workspace manager pinning in the layout store", () => {
  it("pins the manager and refuses to close it until released", () => {
    const store = createStore();
    store.getState().setWorkspaceManagerPinned(KEY, true);
    expect(store.getState().workspaceManagerPinnedByWorkspace[KEY]).toBe(true);
    expect(store.getState().getWorkspaceTabs(KEY)[0]?.tabId).toBe(WORKSPACE_MANAGER_TAB_ID);

    store.getState().closeTab(KEY, WORKSPACE_MANAGER_TAB_ID);
    expect(store.getState().getWorkspaceTabs(KEY)[0]?.tabId).toBe(WORKSPACE_MANAGER_TAB_ID);

    store.getState().setWorkspaceManagerPinned(KEY, false);
    expect(store.getState().workspaceManagerPinnedByWorkspace[KEY]).toBeUndefined();
    store.getState().closeTab(KEY, WORKSPACE_MANAGER_TAB_ID);
    expect(
      store
        .getState()
        .getWorkspaceTabs(KEY)
        .some((entry) => entry.tabId === WORKSPACE_MANAGER_TAB_ID),
    ).toBe(false);
  });

  it("restores the manager to the front after a reorder", () => {
    const store = createStore();
    store.getState().openTab({ workspaceKey: KEY, target: tab("a").target, intent: "new" });
    store.getState().setWorkspaceManagerPinned(KEY, true);
    const tabIds = store
      .getState()
      .getWorkspaceTabs(KEY)
      .map((entry) => entry.tabId);
    store.getState().reorderTabsInPane(KEY, "main", [...tabIds].reverse());

    store.getState().setWorkspaceManagerPinned(KEY, true);

    expect(store.getState().getWorkspaceTabs(KEY)[0]?.tabId).toBe(WORKSPACE_MANAGER_TAB_ID);
  });
});

describe("isWorkspaceManagerTabEnabled", () => {
  it("requires experimental features as well as the opt-in", () => {
    expect(
      isWorkspaceManagerTabEnabled({ experimentalFeatures: true, workspaceManagerTab: true }),
    ).toBe(true);
    expect(
      isWorkspaceManagerTabEnabled({ experimentalFeatures: false, workspaceManagerTab: true }),
    ).toBe(false);
    expect(
      isWorkspaceManagerTabEnabled({ experimentalFeatures: true, workspaceManagerTab: false }),
    ).toBe(false);
  });
});
