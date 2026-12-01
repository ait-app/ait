import { describe, expect, it } from "vitest";
import type { WorkspaceTab, WorkspaceTabTarget } from "@/workspace-tabs/model";
import {
  canDismissPaneInLayout,
  clampNormalizedSizes,
  closePaneInLayout,
  closeTabInLayout,
  collectAllPanes,
  collectAllTabs,
  createTabInLayout,
  findPaneById,
  findPaneContainingTab,
  focusPaneInLayout,
  focusTabInLayout,
  moveTabToPaneInLayout,
  normalizeLayout,
  openTabInLayoutFocused,
  reconcileWorkspaceTabs,
  removePaneFromTree,
  removeTabFromTree,
  reorderPaneTabsInLayout,
  replaceTabTargetInLayout,
  restoreWorkspaceLayout,
  selectTabInPaneInLayout,
  setPaneHiddenInLayout,
  setTabStateInLayout,
  splitPaneEmptyInLayout,
  splitPaneInLayout,
  splitWorkspaceRootRightInLayout,
  type SplitNode,
  type WorkspaceLayout,
  type WorkspaceTabSnapshot,
} from "./workspace-layout-actions";

const agent = (agentId: string): WorkspaceTabTarget => ({ kind: "agent", agentId });
const terminal = (terminalId: string): WorkspaceTabTarget => ({ kind: "terminal", terminalId });

function tab(tabId: string, target: WorkspaceTabTarget = agent(tabId)): WorkspaceTab {
  return { tabId, target, createdAt: 1 };
}

function paneNode(
  id: string,
  tabs: WorkspaceTab[],
  options: { focusedTabId?: string; hidden?: boolean } = {},
): SplitNode {
  return {
    kind: "pane",
    pane: {
      id,
      tabs,
      tabIds: tabs.map((entry) => entry.tabId),
      focusedTabId: options.focusedTabId ?? tabs[0]?.tabId ?? null,
      ...(options.hidden ? { hidden: true } : {}),
    },
  } as SplitNode;
}

function groupNode(
  id: string,
  children: SplitNode[],
  direction: "horizontal" | "vertical" = "horizontal",
): SplitNode {
  return {
    kind: "group",
    group: { id, direction, children, sizes: children.map(() => 1 / children.length) },
  };
}

function layoutOf(root: SplitNode, focusedPaneId: string | null = "main"): WorkspaceLayout {
  return normalizeLayout({ root, focusedPaneId });
}

/** main: [a, b], side: [c]. */
function twoPaneLayout(): WorkspaceLayout {
  return layoutOf(
    groupNode("root", [paneNode("main", [tab("a"), tab("b")]), paneNode("side", [tab("c")])]),
  );
}

function tabIdsByPane(layout: WorkspaceLayout): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  const visit = (node: SplitNode) => {
    if (node.kind === "pane") result[node.pane.id] = node.pane.tabIds;
    else node.group.children.forEach(visit);
  };
  visit(layout.root);
  return result;
}

let nextNodeId = 0;
const createNodeId = (prefix: string) => `${prefix}-${++nextNodeId}`;

describe("normalizeLayout of persisted input", () => {
  it("falls back to the default layout for a missing layout", () => {
    const layout = normalizeLayout(null);
    expect(layout.focusedPaneId).toBe("main");
    expect(collectAllTabs(layout.root).map((entry) => entry.target.kind)).toEqual(["new_tab"]);
  });

  it.each([
    ["a non-object root", 5],
    ["an unknown node kind", { kind: "weird" }],
    ["a pane without an id", { kind: "pane", pane: { id: " ", tabs: [] } }],
    ["a group without a body", { kind: "group" }],
    ["a group with an invalid direction", { kind: "group", group: { id: "g", direction: "x" } }],
    [
      "a group without valid children",
      { kind: "group", group: { id: "g", direction: "vertical", children: [null] } },
    ],
  ])("replaces %s with the default pane", (_case, root) => {
    const layout = normalizeLayout({ root, focusedPaneId: "main" });
    expect(layout.root.kind).toBe("pane");
    expect(findPaneById(layout.root, "main")).not.toBeNull();
  });

  it("collapses a group with a single valid child into that child", () => {
    const layout = normalizeLayout({
      root: {
        kind: "group",
        group: {
          id: "g",
          direction: "horizontal",
          children: [paneNode("only", [tab("a")]), { kind: "pane", pane: {} }],
        },
      },
      focusedPaneId: "only",
    });
    expect(layout.root).toMatchObject({ kind: "pane", pane: { id: "only", tabIds: ["a"] } });
  });

  it("drops malformed and duplicate tabs and rebuilds tabs from legacy tab ids", () => {
    const layout = normalizeLayout({
      root: {
        kind: "group",
        group: {
          id: "g",
          direction: "horizontal",
          sizes: [2],
          children: [
            {
              kind: "pane",
              pane: {
                id: "tabs",
                tabs: [null, { target: { kind: "new_tab" } }, tab("a"), tab("a")],
              },
            },
            { kind: "pane", pane: { id: "legacy", tabs: "nope", tabIds: ["d1", "d1", " ", 3] } },
            { kind: "pane", pane: { id: "empty", tabIds: "nope" } },
          ],
        },
      },
      focusedPaneId: "tabs",
    });

    expect(tabIdsByPane(layout)).toEqual({ tabs: ["a"], legacy: ["d1"], empty: [] });
    expect(collectAllTabs(layout.root).find((entry) => entry.tabId === "d1")?.target).toEqual({
      kind: "draft",
      draftId: "d1",
    });
    expect(layout.root.kind === "group" && layout.root.group.sizes).toEqual([0.5, 0.25, 0.25]);
  });
});

describe("clampNormalizedSizes", () => {
  it.each([
    [[], []],
    [[5], [1]],
    [Array.from({ length: 11 }, () => 1), Array.from({ length: 11 }, () => 1 / 11)],
  ])("clamps %j to %j", (sizes, expected) => {
    expect(clampNormalizedSizes(sizes)).toEqual(expected);
  });
});

describe("layout actions that refuse to change anything", () => {
  const layout = twoPaneLayout();
  const split = { createNodeId, maxTreeDepth: 4, position: "right" as const };

  it.each<[string, () => unknown]>([
    [
      "closing a missing tab",
      () => closeTabInLayout({ layout, tabId: "x", explorerSidebarPaneId: null }),
    ],
    ["closing a missing pane", () => closePaneInLayout({ layout, paneId: "x" })],
    ["focusing a missing tab", () => focusTabInLayout({ layout, tabId: "x" })],
    ["focusing the already focused tab", () => focusTabInLayout({ layout, tabId: "a" })],
    [
      "selecting a tab from another pane",
      () => selectTabInPaneInLayout({ layout, paneId: "main", tabId: "c" }),
    ],
    [
      "selecting the selected tab",
      () => selectTabInPaneInLayout({ layout, paneId: "main", tabId: "a" }),
    ],
    [
      "retargeting a missing tab",
      () =>
        replaceTabTargetInLayout({
          layout,
          tabId: "x",
          target: agent("y"),
          explorerSidebarPaneId: null,
          createTabId: () => "new",
        }),
    ],
    ["setting state on a missing tab", () => setTabStateInLayout({ layout, tabId: "x", state: 1 })],
    [
      "splitting a missing pane",
      () => splitPaneInLayout({ ...split, layout, tabId: "a", targetPaneId: "x" }),
    ],
    [
      "splitting with a missing tab",
      () => splitPaneInLayout({ ...split, layout, tabId: "x", targetPaneId: "main" }),
    ],
    [
      "splitting past the depth limit",
      () =>
        splitPaneInLayout({ ...split, maxTreeDepth: 1, layout, tabId: "a", targetPaneId: "main" }),
    ],
    [
      "splitting an empty pane off a missing pane",
      () => splitPaneEmptyInLayout({ ...split, layout, targetPaneId: "x" }),
    ],
    [
      "splitting an empty pane past the depth limit",
      () => splitPaneEmptyInLayout({ ...split, maxTreeDepth: 1, layout, targetPaneId: "main" }),
    ],
    [
      "splitting the root past the depth limit",
      () => splitWorkspaceRootRightInLayout({ createNodeId, maxTreeDepth: 2, layout }),
    ],
    ["moving a missing tab", () => moveTabToPaneInLayout({ layout, tabId: "x", toPaneId: "side" })],
    [
      "moving to a missing pane",
      () => moveTabToPaneInLayout({ layout, tabId: "a", toPaneId: "x" }),
    ],
    ["focusing a missing pane", () => focusPaneInLayout({ layout, paneId: "x" })],
    ["focusing the focused pane", () => focusPaneInLayout({ layout, paneId: "main" })],
    ["hiding a missing pane", () => setPaneHiddenInLayout({ layout, paneId: "x", hidden: true })],
    [
      "showing a visible pane",
      () => setPaneHiddenInLayout({ layout, paneId: "side", hidden: false }),
    ],
    [
      "reordering a missing pane",
      () => reorderPaneTabsInLayout({ layout, paneId: "x", tabIds: [] }),
    ],
    [
      "opening an Explorer-only panel without an Explorer",
      () =>
        openTabInLayoutFocused({
          layout,
          target: { kind: "files" },
          now: 1,
          placement: { mode: "focused" },
          explorerSidebarPaneId: null,
        }),
    ],
  ])("returns null for %s", (_case, act) => {
    expect(act()).toBeNull();
  });

  it("keeps the tree when removing a missing pane or tab", () => {
    expect(removePaneFromTree(layout.root, "x")).toBe(layout.root);
    expect(removeTabFromTree(layout.root, "x")).toBe(layout.root);
  });

  it("keeps the last visible pane and reports it cannot be dismissed", () => {
    const single = layoutOf(paneNode("main", [tab("a")]));
    expect(setPaneHiddenInLayout({ layout: single, paneId: "main", hidden: true })).toBeNull();
    expect(closePaneInLayout({ layout: single, paneId: "main" })).toBeNull();
    expect(canDismissPaneInLayout(single, "main")).toBe(false);
    expect(canDismissPaneInLayout(layout, "missing")).toBe(false);
  });

  it("returns the same layout when the target and state are unchanged", () => {
    const result = replaceTabTargetInLayout({
      layout,
      tabId: "a",
      target: agent("a"),
      explorerSidebarPaneId: null,
      createTabId: () => "new",
    });
    expect(result).toEqual({ layout, tabId: "a" });
  });
});

describe("layout actions that change the tree", () => {
  it("replaces the only pane with a fresh new tab when it is removed", () => {
    const root = layoutOf(paneNode("main", [tab("a")])).root;
    const next = removePaneFromTree(root, "main");
    expect(next).toMatchObject({ kind: "pane", pane: { id: "main" } });
    expect(collectAllTabs(next).map((entry) => entry.target.kind)).toEqual(["new_tab"]);
  });

  it("appends tabs missing from a partial reorder after the listed ones", () => {
    const layout = layoutOf(paneNode("main", [tab("a"), tab("b"), tab("c")]));
    const next = reorderPaneTabsInLayout({ layout, paneId: "main", tabIds: ["c", "zzz", "c"] });
    expect(next && tabIdsByPane(next).main).toEqual(["c", "a", "b"]);
  });

  it("opens a new target in the focused pane with a deterministic id", () => {
    const result = openTabInLayoutFocused({
      layout: twoPaneLayout(),
      target: terminal("t1"),
      now: 5,
      placement: { mode: "focused" },
      explorerSidebarPaneId: null,
    });
    expect(result?.tabId).toBe("terminal_t1");
    expect(result && tabIdsByPane(result.layout).main).toEqual(["a", "b", "terminal_t1"]);
  });

  it("replaces a tab in place when a created tab reuses its id", () => {
    const result = createTabInLayout({
      layout: twoPaneLayout(),
      target: terminal("t1"),
      now: 5,
      placement: { mode: "pane", paneId: "main" },
      explorerSidebarPaneId: null,
      createTabId: () => "b",
    });
    const replaced = result && collectAllTabs(result.layout.root).find((t) => t.tabId === "b");
    expect(result && tabIdsByPane(result.layout).main).toEqual(["a", "b"]);
    expect(replaced?.target).toEqual(terminal("t1"));
  });

  it("places an Explorer-only panel in the hidden Explorer pane", () => {
    const layout = layoutOf(
      groupNode("root", [
        paneNode("main", [tab("a")]),
        paneNode("explorer", [tab("f", { kind: "changes_tree" })], { hidden: true }),
      ]),
    );
    const result = openTabInLayoutFocused({
      layout,
      target: { kind: "files" },
      now: 1,
      placement: { mode: "focused" },
      explorerSidebarPaneId: "explorer",
    });
    expect(result && findPaneContainingTab(result.layout.root, result.tabId)?.id).toBe("explorer");
  });

  it("unhides a hidden pane when it is focused", () => {
    const layout = layoutOf(
      groupNode("root", [
        paneNode("main", [tab("a")]),
        paneNode("side", [tab("c")], { hidden: true }),
      ]),
    );
    const next = focusPaneInLayout({ layout, paneId: "side" });
    expect(next?.focusedPaneId).toBe("side");
    expect(next && findPaneById(next.root, "side")?.hidden).toBeUndefined();
  });

  it("keeps no focused pane when closing a tab in a layout without focus", () => {
    const layout = { ...twoPaneLayout(), focusedPaneId: null };
    const next = closeTabInLayout({ layout, tabId: "c", explorerSidebarPaneId: null });
    expect(next?.focusedPaneId).toBeNull();
    expect(next && tabIdsByPane(next)).toEqual({ main: ["a", "b"] });
  });

  it("refocuses an ordinary pane when the Explorer was focused and its neighbour closes", () => {
    const layout = layoutOf(
      groupNode("root", [
        paneNode("main", [tab("a")]),
        paneNode("side", [tab("c")]),
        paneNode("explorer", [tab("f", { kind: "files" })]),
      ]),
      "explorer",
    );
    const sideFirst = layoutOf(
      groupNode("root", [
        paneNode("side", [tab("c")]),
        paneNode("explorer", [tab("f", { kind: "files" })]),
        paneNode("main", [tab("a")]),
      ]),
      "explorer",
    );

    expect(
      closePaneInLayout({ layout, paneId: "side", explorerSidebarPaneId: "explorer" })
        ?.focusedPaneId,
    ).toBe("main");
    expect(
      closePaneInLayout({ layout: sideFirst, paneId: "side", explorerSidebarPaneId: "explorer" })
        ?.focusedPaneId,
    ).toBe("main");
  });
});

describe("restoreWorkspaceLayout", () => {
  it("shows a hidden ordinary pane nested in a group when only the Explorer is visible", () => {
    const layout = layoutOf(
      groupNode("root", [
        groupNode(
          "inner",
          [paneNode("main", [tab("a")], { hidden: true }), paneNode("x", [], { hidden: true })],
          "vertical",
        ),
        paneNode("explorer", [tab("f", { kind: "files" })]),
      ]),
      "explorer",
    );

    const restored = restoreWorkspaceLayout(layout, "explorer");

    expect(restored.focusedPaneId).toBe("main");
    expect(collectAllPanes(restored.root).map((pane) => pane.id)).toEqual(["main", "explorer"]);
  });

  it("creates a new canvas pane beside an Explorer that uses the default pane id", () => {
    const layout = layoutOf(paneNode("main", [tab("f", { kind: "files" })]));

    const restored = restoreWorkspaceLayout(layout, "main", (prefix) => `${prefix}-new`);

    expect(restored.focusedPaneId).toBe("pane-new");
    expect(collectAllPanes(restored.root).map((pane) => pane.id)).toEqual(["pane-new", "main"]);
  });
});

describe("reconcileWorkspaceTabs", () => {
  const hydrated: WorkspaceTabSnapshot = {
    agentsHydrated: true,
    terminalsHydrated: true,
    activeAgentIds: ["a1", "a2"],
    autoOpenAgentIds: ["a1", "a2"],
    standaloneTerminalIds: [],
  };

  it("waits for a pending draft before auto-opening an agent no tab represents", () => {
    const layout = layoutOf(paneNode("main", [tab("agent_a1", agent("a1"))]));

    const result = reconcileWorkspaceTabs(
      { layout, explorerSidebarPaneId: null },
      { ...hydrated, hasActivePendingDraftCreate: true },
    );

    expect(tabIdsByPane(result.layout).main).toEqual(["agent_a1"]);
  });

  it("canonicalizes an entity tab and closes tabs whose target cannot be normalized", () => {
    const layout: WorkspaceLayout = {
      root: paneNode("main", [
        tab("agent_a1", { kind: "agent", agentId: " a1 " }),
        tab("broken", { kind: "agent", agentId: "" }),
        tab("keep", { kind: "files" }),
      ]),
      focusedPaneId: "main",
    };

    const result = reconcileWorkspaceTabs(
      { layout, explorerSidebarPaneId: null },
      { ...hydrated, activeAgentIds: ["a1"], autoOpenAgentIds: [] },
    );

    expect(tabIdsByPane(result.layout).main).toEqual(["agent_a1", "keep"]);
    expect(collectAllTabs(result.layout.root)[0]?.target).toEqual(agent("a1"));
  });
});
