import { describe, expect, it } from "vitest";
import {
  buildExplorerCheckoutKey,
  resolveExplorerTabForCheckout,
  type ExplorerTab,
} from "@/stores/explorer-tab-memory";
import {
  buildOpenFileExplorerPatch,
  buildToggleFileExplorerPatch,
  clampSidebarWidth,
  clampTreeRailWidth,
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_TREE_RAIL_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MAX_TREE_RAIL_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MIN_TREE_RAIL_WIDTH,
  migratePanelState,
  selectIsAgentListOpen,
  selectIsCompactFileExplorerOpen,
  setMobilePanelTarget,
  type PanelCoreState,
} from "./state";

function makePanelState(overrides: Partial<PanelCoreState> = {}): PanelCoreState {
  return {
    mobilePanel: { target: "agent", revision: 0 },
    desktop: {
      agentListOpen: false,
      focusModeEnabled: false,
    },
    explorerTab: "changes",
    explorerTabByCheckout: {},
    ...overrides,
  };
}

describe("panel-store explorer tab resolution", () => {
  const serverId = "server-1";
  const cwd = "/tmp/repo";

  it("defaults to changes for git checkouts", () => {
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: true,
        explorerTabByCheckout: {},
      }),
    ).toBe("changes");
  });

  it("defaults to files for non-git checkouts", () => {
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: false,
        explorerTabByCheckout: {},
      }),
    ).toBe("files");
  });

  it("restores a stored files tab for git checkouts", () => {
    const key = buildExplorerCheckoutKey(serverId, cwd)!;
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: true,
        explorerTabByCheckout: {
          [key]: "files",
        },
      }),
    ).toBe("files");
  });

  it("falls back to default when stored tab is invalid", () => {
    const key = buildExplorerCheckoutKey(serverId, cwd)!;
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: true,
        explorerTabByCheckout: {
          [key]: "terminals" as unknown as ExplorerTab,
        },
      }),
    ).toBe("changes");
  });

  it("coerces stored changes to files for non-git checkouts", () => {
    const key = buildExplorerCheckoutKey(serverId, cwd)!;
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: false,
        explorerTabByCheckout: {
          [key]: "changes",
        },
      }),
    ).toBe("files");
  });
});

describe("panel-store migration", () => {
  it("defaults hidden-file visibility to showing hidden files", () => {
    const state = migratePanelState({}, 10);

    expect(state.explorerShowHiddenFiles).toBe(true);
  });

  it("initializes diffCollapsedFoldersByWorkspace for pre-v12 state", () => {
    const state = migratePanelState({}, 11);

    expect(state.diffCollapsedFoldersByWorkspace).toEqual({});
  });

  it("preserves an existing diffCollapsedFoldersByWorkspace map", () => {
    const state = migratePanelState({ diffCollapsedFoldersByWorkspace: { ws: ["src/app"] } }, 12);

    expect(state.diffCollapsedFoldersByWorkspace).toEqual({ ws: ["src/app"] });
  });

  it("initializes and preserves collapsed diff file paths by workspace", () => {
    expect(migratePanelState({}, 14).collapsedFilePathsByWorkspace).toEqual({});
    expect(
      migratePanelState({ collapsedFilePathsByWorkspace: { ws: ["src/app.ts"] } }, 14)
        .collapsedFilePathsByWorkspace,
    ).toEqual({ ws: ["src/app.ts"] });
  });

  it("drops the retired per-file diff expansion state", () => {
    const state = migratePanelState({ diffExpandedPathsByWorkspace: { ws: ["src/app.ts"] } }, 13);

    expect(state.diffExpandedPathsByWorkspace).toBeUndefined();
  });

  it("replaces the dead explorer split ratio with the shared tree rail width", () => {
    const state = migratePanelState({ explorerFilesSplitRatio: 0.5 }, 12);

    expect(state.explorerFilesSplitRatio).toBeUndefined();
    expect(state.treeRailWidth).toBe(DEFAULT_TREE_RAIL_WIDTH);
  });

  it("narrows an existing install's tree rail to the new default width", () => {
    expect(DEFAULT_TREE_RAIL_WIDTH).toBeLessThan(320);
    expect(migratePanelState({ treeRailWidth: 320 }, 15).treeRailWidth).toBe(
      DEFAULT_TREE_RAIL_WIDTH,
    );
  });

  it("defaults the file panel tree to open and keeps it closed once closed", () => {
    expect(migratePanelState({}, 15).fileTreeVisible).toBe(true);
    expect(migratePanelState({ fileTreeVisible: false }, 16).fileTreeVisible).toBe(false);
  });

  it("drops persisted compact panel state so cold starts return to content", () => {
    const state = migratePanelState(
      { mobileView: "agent-list", mobilePanel: { target: "file-explorer", revision: 42 } },
      11,
    );

    expect(state.mobileView).toBeUndefined();
    expect(state.mobilePanel).toBeUndefined();
  });

  it("keeps the remembered explorer tab per checkout from v4 on and resets older state", () => {
    const remembered = { "host:/repo": "files", "host:/other": "pr" } as const;
    expect(
      migratePanelState({ explorerTabByCheckout: remembered }, 4).explorerTabByCheckout,
    ).toEqual(remembered);
    expect(
      migratePanelState({ explorerTabByCheckout: remembered }, 3).explorerTabByCheckout,
    ).toEqual({});
    expect(migratePanelState({}, 16).explorerTabByCheckout).toEqual({});
  });

  it("falls back to the changes tab when no valid explorer tab was stored", () => {
    expect(migratePanelState({}, 16).explorerTab).toBe("changes");
    expect(migratePanelState({ explorerTab: "files" }, 16).explorerTab).toBe("files");
    // An unknown tab fails the strict schema, so the whole entry starts from defaults.
    expect(migratePanelState({ explorerTab: "terminal" }, 16).explorerTab).toBe("changes");
  });

  it.each([
    ["zoomed", { agentListOpen: true, zoomed: true }],
    ["focused", { agentListOpen: true, focused: true }],
  ])("carries the pre-v8 %s flag over as focus mode", (_name, desktop) => {
    const state = migratePanelState({ desktop }, 7);
    expect(state.desktop).toEqual({ agentListOpen: true, focusModeEnabled: true });
  });

  it("starts pre-v8 desktop state with focus mode off when it never had the flag", () => {
    expect(migratePanelState({ desktop: { agentListOpen: false } }, 7).desktop).toEqual({
      agentListOpen: false,
      focusModeEnabled: false,
    });
    expect(migratePanelState({}, 7).desktop).toBeUndefined();
  });

  it("discards the retired docked explorer sidebar state", () => {
    const state = migratePanelState(
      { explorerWidth: 400, desktop: { agentListOpen: true, fileExplorerOpen: true } },
      16,
    );
    expect(state.explorerWidth).toBeUndefined();
    expect(state.desktop).toEqual({ agentListOpen: true });
  });

  it("keeps a stored sidebar width from v6 on and resets older or missing widths", () => {
    expect(migratePanelState({ sidebarWidth: 410 }, 6).sidebarWidth).toBe(410);
    expect(migratePanelState({ sidebarWidth: 410 }, 5).sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(migratePanelState({}, 16).sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it("keeps a current tree rail width within its bounds", () => {
    expect(migratePanelState({ treeRailWidth: 300 }, 16).treeRailWidth).toBe(300);
    expect(migratePanelState({ treeRailWidth: 5000 }, 16).treeRailWidth).toBe(MAX_TREE_RAIL_WIDTH);
    expect(migratePanelState({ treeRailWidth: 10 }, 16).treeRailWidth).toBe(MIN_TREE_RAIL_WIDTH);
  });

  it("keeps expanded explorer paths from v9 on and resets older state", () => {
    const expanded = { ws: ["src", "src/app"] };
    expect(
      migratePanelState({ expandedPathsByWorkspace: expanded }, 9).expandedPathsByWorkspace,
    ).toEqual(expanded);
    expect(
      migratePanelState({ expandedPathsByWorkspace: expanded }, 8).expandedPathsByWorkspace,
    ).toEqual({});
  });
});

describe("panel-store width clamps", () => {
  it("keeps the sidebar width between its minimum and maximum", () => {
    expect(clampSidebarWidth(350)).toBe(350);
    expect(clampSidebarWidth(50)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(5000)).toBe(MAX_SIDEBAR_WIDTH);
  });

  it("falls back to the minimum for a width that is not a number", () => {
    expect(clampSidebarWidth(Number.NaN)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampTreeRailWidth(Number.POSITIVE_INFINITY)).toBe(MIN_TREE_RAIL_WIDTH);
  });
});

describe("panel-store visibility selectors", () => {
  it("increments the mobile panel revision only when the target changes", () => {
    const initial = { target: "agent" as const, revision: 4 };

    expect(setMobilePanelTarget(initial, "agent")).toBe(initial);
    expect(setMobilePanelTarget(initial, "agent-list")).toEqual({
      target: "agent-list",
      revision: 5,
    });
  });

  it("uses the mobile panel target for compact layout visibility", () => {
    const state = makePanelState({
      mobilePanel: { target: "file-explorer", revision: 1 },
      desktop: { agentListOpen: true, focusModeEnabled: false },
    });

    expect(selectIsAgentListOpen(state, { isCompact: true })).toBe(false);
    expect(selectIsCompactFileExplorerOpen(state)).toBe(true);
  });

  it("uses the desktop flag for the expanded agent list", () => {
    const state = makePanelState({
      mobilePanel: { target: "file-explorer", revision: 1 },
      desktop: { agentListOpen: true, focusModeEnabled: false },
    });

    expect(selectIsAgentListOpen(state, { isCompact: false })).toBe(true);
  });
});

describe("panel-store compact file explorer actions", () => {
  it("opens the compact explorer and resolves the tab from the explicit checkout", () => {
    const checkout = { serverId: "server-1", cwd: "/tmp/repo", isGit: true };
    const key = buildExplorerCheckoutKey(checkout.serverId, checkout.cwd)!;
    const state = makePanelState({
      explorerTab: "changes",
      explorerTabByCheckout: { [key]: "files" },
    });

    const patch = buildOpenFileExplorerPatch(state, checkout);

    expect(patch.mobilePanel).toEqual({ target: "file-explorer", revision: 1 });
    expect(patch.explorerTab).toBe("files");
  });

  it("toggles the explorer closed without changing the active tab", () => {
    const state = makePanelState({
      mobilePanel: { target: "file-explorer", revision: 1 },
      explorerTab: "files",
    });

    const patch = buildToggleFileExplorerPatch(state, {
      serverId: "server-1",
      cwd: "/tmp/repo",
      isGit: true,
    });

    expect(patch).toEqual({ mobilePanel: { target: "agent", revision: 2 } });
  });

  it("coerces changes to files for a non-git checkout", () => {
    const checkout = { serverId: "server-1", cwd: "/tmp/repo", isGit: false };
    const key = buildExplorerCheckoutKey(checkout.serverId, checkout.cwd)!;
    const state = makePanelState({
      explorerTab: "changes",
      explorerTabByCheckout: { [key]: "changes" },
    });

    expect(buildOpenFileExplorerPatch(state, checkout).explorerTab).toBe("files");
  });

  it("opens with the default files tab for an explicit non-git checkout with no stored tab", () => {
    const state = makePanelState({ explorerTab: "changes", explorerTabByCheckout: {} });

    const patch = buildOpenFileExplorerPatch(state, {
      serverId: "server-1",
      cwd: "/tmp/non-git",
      isGit: false,
    });

    expect(patch.mobilePanel).toEqual({ target: "file-explorer", revision: 1 });
    expect(patch.explorerTab).toBe("files");
  });
});
