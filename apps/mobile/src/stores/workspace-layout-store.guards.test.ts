import { describe, expect, it, vi } from "vitest";
import type { StateStorage } from "zustand/middleware";
import type { WorkspaceTab, WorkspaceTabTarget } from "@/workspace-tabs/model";
import {
  collectAllPanes,
  createWorkspaceLayoutStore,
  getTreeDepth,
  normalizeLayout,
  type SplitNode,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}));

const KEY = "server-1:ws";

function memoryStorage(initial: Record<string, string> = {}): StateStorage {
  const values = new Map(Object.entries(initial));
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

function createIds() {
  let next = 0;
  return {
    createNodeId: (prefix: "pane" | "group") => `${prefix}_${++next}`,
    createFocusRestorationToken: () => `token_${++next}`,
  };
}

function createStore(storage = memoryStorage()) {
  return createWorkspaceLayoutStore(createIds(), storage);
}

function tab(tabId: string, target: WorkspaceTabTarget = { kind: "agent", agentId: tabId }) {
  return { tabId, target, createdAt: 1 } satisfies WorkspaceTab;
}

function paneNode(id: string, tabs: WorkspaceTab[], hidden = false): SplitNode {
  return {
    kind: "pane",
    pane: {
      id,
      tabs,
      tabIds: tabs.map((entry) => entry.tabId),
      focusedTabId: tabs[0]?.tabId ?? null,
      ...(hidden ? { hidden: true } : {}),
    },
  } as SplitNode;
}

function groupNode(id: string, children: SplitNode[], direction: "horizontal" | "vertical") {
  return {
    kind: "group",
    group: { id, direction, children, sizes: children.map(() => 1 / children.length) },
  } as SplitNode;
}

/** main: [a, b], side: [c], hidden explorer: [files]. */
function seededStore() {
  const store = createStore();
  const layout = normalizeLayout({
    root: groupNode(
      "root",
      [
        paneNode("main", [tab("a"), tab("b")]),
        paneNode("side", [tab("c")]),
        paneNode("explorer", [tab("files", { kind: "files" })], true),
      ],
      "horizontal",
    ),
    focusedPaneId: "main",
  });
  store.setState({ layoutByWorkspace: { [KEY]: layout } });
  return store;
}

/** A tree already at the store's depth limit, with the focused pane at the bottom. */
function deepestLayout(): WorkspaceLayout {
  let node = paneNode("main", [tab("a")]);
  for (let level = 0; level < 4; level += 1) {
    node = groupNode(
      `g${level}`,
      [node, paneNode(`p${level}`, [tab(`t${level}`)])],
      level % 2 === 0 ? "vertical" : "horizontal",
    );
  }
  return normalizeLayout({ root: node, focusedPaneId: "main" });
}

type Store = ReturnType<typeof seededStore>;

describe("workspace layout store guards", () => {
  it.each<[string, (store: Store) => unknown, unknown]>([
    [
      "opening into a blank workspace",
      (s) =>
        s.getState().openTab({
          workspaceKey: " ",
          target: { kind: "agent", agentId: "x" },
          intent: "reveal",
        }),
      null,
    ],
    [
      "opening an invalid target",
      (s) =>
        s
          .getState()
          .openTab({ workspaceKey: KEY, target: { kind: "agent", agentId: "" }, intent: "reveal" }),
      null,
    ],
    [
      "asking a blank workspace about sheets",
      (s) =>
        s
          .getState()
          .opensInSheet({ workspaceKey: " ", target: { kind: "files" }, intent: "reveal" }),
      false,
    ],
    ["promoting a sheet in a blank workspace", (s) => s.getState().openSheetAsTab(" ", "a"), null],
    ["promoting a sheet that does not exist", (s) => s.getState().openSheetAsTab(KEY, "a"), null],
    [
      "showing the Explorer of a blank workspace",
      (s) => s.getState().showExplorerSidebar(" "),
      null,
    ],
    [
      "hiding the Explorer of a blank workspace",
      (s) => s.getState().hideExplorerSidebar(" "),
      undefined,
    ],
    ["ensuring a side pane in a blank workspace", (s) => s.getState().ensureSidePane(" "), null],
    ["closing a tab in a blank workspace", (s) => s.getState().closeTab(" ", "a"), undefined],
    ["closing a missing tab", (s) => s.getState().closeTab(KEY, "missing"), undefined],
    ["focusing a tab in a blank workspace", (s) => s.getState().focusTab(" ", "a"), undefined],
    ["focusing a blank tab", (s) => s.getState().focusTab(KEY, " "), undefined],
    [
      "selecting a tab with a blank pane",
      (s) => s.getState().selectTabInPane(KEY, " ", "a"),
      undefined,
    ],
    [
      "replacing a tab with an invalid target",
      (s) => s.getState().replaceTab(KEY, "a", { kind: "agent", agentId: " " }),
      null,
    ],
    [
      "replacing a missing tab",
      (s) => s.getState().replaceTab(KEY, "missing", { kind: "agent", agentId: "z" }),
      null,
    ],
    ["setting state in a blank workspace", (s) => s.getState().setTabState(" ", "a", 1), undefined],
    [
      "setting state on a missing tab",
      (s) => s.getState().setTabState(KEY, "missing", 1),
      undefined,
    ],
    [
      "reconciling a blank workspace",
      (s) =>
        s.getState().reconcileTabs(" ", {
          agentsHydrated: true,
          terminalsHydrated: true,
          activeAgentIds: [],
          autoOpenAgentIds: [],
          standaloneTerminalIds: [],
        }),
      undefined,
    ],
    ["listing tabs of a blank workspace", (s) => s.getState().getWorkspaceTabs(" "), []],
    [
      "splitting with a blank tab",
      (s) => s.getState().splitPane(KEY, { tabId: " ", targetPaneId: "main", position: "right" }),
      null,
    ],
    [
      "splitting the Explorer",
      (s) =>
        s.getState().splitPane(KEY, { tabId: "a", targetPaneId: "explorer", position: "right" }),
      null,
    ],
    [
      "splitting an Explorer-only tab into the canvas",
      (s) =>
        s.getState().splitPane(KEY, { tabId: "files", targetPaneId: "main", position: "right" }),
      null,
    ],
    [
      "splitting into a missing pane",
      (s) =>
        s.getState().splitPane(KEY, { tabId: "a", targetPaneId: "missing", position: "right" }),
      null,
    ],
    [
      "splitting an empty pane in a blank workspace",
      (s) => s.getState().splitPaneEmpty(" ", { targetPaneId: "main", position: "right" }),
      null,
    ],
    [
      "splitting an empty pane off the Explorer",
      (s) => s.getState().splitPaneEmpty(KEY, { targetPaneId: "explorer", position: "right" }),
      null,
    ],
    [
      "splitting an empty pane off a missing pane",
      (s) => s.getState().splitPaneEmpty(KEY, { targetPaneId: "missing", position: "right" }),
      null,
    ],
    [
      "moving a tab in a blank workspace",
      (s) => s.getState().moveTabToPane(KEY, "a", " "),
      undefined,
    ],
    [
      "moving a tab to a missing pane",
      (s) => s.getState().moveTabToPane(KEY, "a", "missing"),
      undefined,
    ],
    ["closing a pane in a blank workspace", (s) => s.getState().closePane(" ", "main"), undefined],
    ["focusing a pane in a blank workspace", (s) => s.getState().focusPane(" ", "main"), undefined],
    ["unfocusing a blank workspace", (s) => s.getState().unfocusPane(" "), null],
    [
      "restoring focus with a blank token",
      (s) => s.getState().restorePaneFocus(KEY, " "),
      undefined,
    ],
    [
      "resizing a split with a blank group",
      (s) => s.getState().resizeSplit(KEY, " ", [1, 1]),
      undefined,
    ],
    [
      "resizing the Explorer to an invalid width",
      (s) => s.getState().resizeExplorerSidebar(KEY, Number.NaN),
      undefined,
    ],
    ["reordering a blank pane", (s) => s.getState().reorderTabsInPane(KEY, " ", []), undefined],
    [
      "reordering a missing pane",
      (s) => s.getState().reorderTabsInPane(KEY, "missing", []),
      undefined,
    ],
    ["unpinning in a blank workspace", (s) => s.getState().unpinAgent(KEY, " "), undefined],
    ["hiding an agent in a blank workspace", (s) => s.getState().hideAgent(" ", "a"), undefined],
    ["purging a blank workspace", (s) => s.getState().purgeWorkspace(" "), undefined],
    [
      "purging an unknown workspace",
      (s) => s.getState().purgeWorkspace("server-1:other"),
      undefined,
    ],
  ])("leaves state unchanged when %s", (_case, act, expected) => {
    const store = seededStore();
    const before = store.getState();

    expect(act(store)).toEqual(expected);

    expect(store.getState()).toBe(before);
  });
});

describe("workspace layout store edge behaviour", () => {
  it("splits an Explorer out of a layout saved without one", () => {
    const store = createStore();
    store.setState({
      layoutByWorkspace: {
        [KEY]: normalizeLayout({ root: paneNode("main", [tab("a")]), focusedPaneId: "main" }),
      },
    });

    const paneId = store.getState().showExplorerSidebar(KEY);

    const layout = store.getState().layoutByWorkspace[KEY]!;
    expect(paneId).toBe("pane_1");
    expect(collectAllPanes(layout.root).map((pane) => pane.id)).toEqual(["main", "pane_1"]);
    expect(store.getState().explorerSidebarPaneIdByWorkspace[KEY]).toBe("pane_1");
  });

  it("cannot add an Explorer or a side pane to a layout at the depth limit", () => {
    const store = createStore();
    const layout = deepestLayout();
    store.setState({ layoutByWorkspace: { [KEY]: layout } });
    expect(getTreeDepth(layout.root)).toBe(5);
    const before = store.getState();

    expect(store.getState().showExplorerSidebar(KEY)).toBeNull();
    expect(store.getState().ensureSidePane(KEY)).toBeNull();
    expect(store.getState()).toBe(before);
  });

  it("removes one agent from several hidden agents when it is opened again", () => {
    const store = seededStore();
    store.getState().hideAgent(KEY, "x1");
    store.getState().hideAgent(KEY, "x2");
    store.getState().hideAgent(KEY, "x2");

    store.getState().openTab({
      workspaceKey: KEY,
      target: { kind: "agent", agentId: "x1" },
      intent: "reveal",
    });

    expect([...store.getState().hiddenAgentIdsByWorkspace[KEY]!]).toEqual(["x2"]);
  });

  it("unpins one of several pinned agents and ignores agents that are not pinned", () => {
    const store = seededStore();
    for (const agentId of ["p1", "p2"]) {
      store.getState().openTab({
        workspaceKey: KEY,
        target: { kind: "agent", agentId },
        intent: "reveal",
        pin: true,
      });
    }

    store.getState().unpinAgent(KEY, "p1");
    const afterUnpin = store.getState();
    store.getState().unpinAgent(KEY, "p1");

    expect([...store.getState().pinnedAgentIdsByWorkspace[KEY]!]).toEqual(["p2"]);
    expect(store.getState()).toBe(afterUnpin);
  });

  it("restores focus only after the last overlapping unfocus is released", () => {
    const store = seededStore();
    const first = store.getState().unfocusPane(KEY)!;
    const second = store.getState().unfocusPane(KEY)!;

    store.getState().restorePaneFocus(KEY, first);
    expect(store.getState().layoutByWorkspace[KEY]?.focusedPaneId).toBeNull();
    expect(store.getState().focusRestorationByWorkspace[KEY]?.tokens).toEqual([second]);

    store.getState().restorePaneFocus(KEY, second);
    expect(store.getState().layoutByWorkspace[KEY]?.focusedPaneId).toBe("main");
    expect(store.getState().focusRestorationByWorkspace[KEY]).toBeUndefined();
  });

  it("drops a pending restoration when the user focused a pane in the meantime", () => {
    const store = seededStore();
    const token = store.getState().unfocusPane(KEY)!;
    store.setState({
      layoutByWorkspace: {
        [KEY]: { ...store.getState().layoutByWorkspace[KEY]!, focusedPaneId: "side" },
      },
    });

    store.getState().restorePaneFocus(KEY, token);

    expect(store.getState().layoutByWorkspace[KEY]?.focusedPaneId).toBe("side");
    expect(store.getState().focusRestorationByWorkspace[KEY]).toBeUndefined();
  });

  it("discards persisted state that fails validation", async () => {
    const storage = memoryStorage({
      "workspace-layout-state": JSON.stringify({
        state: { layoutByWorkspace: "not a record" },
        version: 1,
      }),
    });
    const store = createStore(storage);

    await store.persist.rehydrate();

    expect(store.getState().layoutByWorkspace).toEqual({});
  });
});
