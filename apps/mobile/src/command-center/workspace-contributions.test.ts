import { describe, expect, it } from "vitest";
import type { GitControl, GitControlAction, GitControlPrimary } from "@/git/control";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import {
  buildWorkspaceCommandCenterContributions,
  type WorkspaceCommandCenterSource,
} from "./workspace-contributions";

function gitAction(id: GitControlAction["id"], label: string): GitControlAction {
  return {
    id,
    label,
    pendingLabel: `${label} pending`,
    successLabel: `${label} complete`,
    disabled: false,
    status: "idle",
    handler: () => undefined,
  };
}

function actionPrimary(action: GitControlAction): GitControlPrimary {
  return { kind: "action", action, label: action.label, incoming: null, outgoing: null };
}

function gitControl(
  primary: GitControlPrimary | null,
  actions: GitControlAction[] = [],
): GitControl {
  return {
    primary,
    sections: actions.length > 0 ? [{ id: "sync", label: "Sync", actions }] : [],
    mergeMethod: null,
    base: null,
    summary: null,
  };
}

const NO_GIT = gitControl(null);

function source(control: GitControl = NO_GIT): {
  value: WorkspaceCommandCenterSource;
  runGitActions: GitControlAction[];
  dispatched: KeyboardActionDefinition[];
  copiedPaths: number;
  copiedBranchNames: number;
  archives: number;
  toggledLabels: Array<{ name: string; assigned: boolean }>;
} {
  const runGitActions: GitControlAction[] = [];
  const dispatched: KeyboardActionDefinition[] = [];
  const toggledLabels: Array<{ name: string; assigned: boolean }> = [];
  const counters = { copiedPaths: 0, copiedBranchNames: 0, archives: 0 };
  return {
    value: {
      gitControl: control,
      labels: {
        section: "Workspace actions",
        newAgent: "New agent",
        newTerminal: "New terminal",
        newBrowser: "New browser",
        splitRight: "Split pane right",
        splitDown: "Split pane down",
        changes: "Changes",
        files: "Files",
        pullRequest: "Pull request",
        openPanel: (name, placement) => `Open ${name} ${placement}`,
        previousTab: "Previous tab",
        nextTab: "Next tab",
        closeCurrentTab: "Close current tab",
        renameTab: "Rename",
        reloadAgent: "Reload agent",
        copyResumeCommand: "Copy resume command",
        copyAgentId: "Copy agent id",
        copyTerminalId: "Copy terminal id",
        copyRelativePath: "Copy relative path",
        copyAbsolutePath: "Copy path",
        closeTabsLeft: "Close tabs left",
        closeTabsRight: "Close tabs right",
        closeOtherTabs: "Close other tabs",
        focusPaneLeft: "Focus pane left",
        focusPaneRight: "Focus pane right",
        focusPaneUp: "Focus pane up",
        focusPaneDown: "Focus pane down",
        moveTabLeft: "Move tab left",
        moveTabRight: "Move tab right",
        moveTabUp: "Move tab up",
        moveTabDown: "Move tab down",
        closePane: "Close pane",
        toggleFocusMode: "Toggle focus mode",
        toggleExplorerSidebar: "Toggle Explorer sidebar",
        rename: "Rename workspace",
        copyPath: "Copy workspace path",
        copyBranchName: "Copy branch name",
        pin: "Pin to top",
        unpin: "Unpin",
        showSetup: "Show setup",
        archive: "Archive workspace",
        labelsGroup: "Labels",
      },
      icons: {},
      shortcuts: {},
      capabilities: {
        canSplitPanes: true,
        canOpenBrowserTabs: true,
        isGit: false,
        canPin: false,
        canShowSetup: false,
        canArchive: false,
      },
      activeTabKind: null,
      activeTabIndex: -1,
      activeTabCount: 0,
      currentBranch: null,
      isPinned: false,
      labelCatalog: null,
      dispatch: (action) => dispatched.push(action),
      runGitAction: (action) => runGitActions.push(action),
      copyPath: () => {
        counters.copiedPaths += 1;
      },
      copyBranchName: () => {
        counters.copiedBranchNames += 1;
      },
      archiveWorkspace: () => {
        counters.archives += 1;
      },
      toggleLabel: (name, assigned) => {
        toggledLabels.push({ name, assigned });
      },
    },
    runGitActions,
    dispatched,
    toggledLabels,
    get copiedPaths() {
      return counters.copiedPaths;
    },
    get copiedBranchNames() {
      return counters.copiedBranchNames;
    },
    get archives() {
      return counters.archives;
    },
  };
}

describe("workspace command center contributions", () => {
  it("makes only the main-button Git action default-visible and runs it", () => {
    const primary = gitAction("commit", "Commit");
    const fixture = source(gitControl(actionPrimary(primary), [gitAction("push", "Push")]));

    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);
    const gitContributions = contributions.filter((item) => item.id.startsWith("git:"));
    const defaultGitContributions = gitContributions.filter((item) => item.visibility === "always");

    expect(defaultGitContributions.map((item) => item.id)).toEqual(["git:commit"]);
    defaultGitContributions[0].run();
    expect(fixture.runGitActions).toEqual([primary]);
  });

  it("does not duplicate a main-button action that a panel section also holds", () => {
    const primary = gitAction("pull", "Pull");
    const fixture = source(
      gitControl(actionPrimary(primary), [primary, gitAction("push", "Push")]),
    );

    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    expect(contributions.filter((item) => item.id === "git:pull")).toHaveLength(1);
  });

  it("lists no default Git entry for a state on the main button, and every panel action on query", () => {
    const fixture = source(
      gitControl({ kind: "state", state: "diverged", label: "Diverged", tone: "warning" }, [
        gitAction("pull", "Pull"),
        gitAction("push", "Push"),
      ]),
    );

    const gitContributions = buildWorkspaceCommandCenterContributions(fixture.value).filter(
      (item) => item.id.startsWith("git:"),
    );

    expect(gitContributions.map(({ id, visibility }) => ({ id, visibility }))).toEqual([
      { id: "git:pull", visibility: "query" },
      { id: "git:push", visibility: "query" },
    ]);
  });

  it("orders New agent before Git and keeps terminal, browser, and splits search-only", () => {
    const fixture = source(gitControl(actionPrimary(gitAction("commit", "Commit"))));

    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    expect(
      contributions
        .filter((item) =>
          [
            "tab:new-agent",
            "git:commit",
            "tab:new-terminal",
            "tab:new-browser",
            "pane:split-right",
            "pane:split-down",
          ].includes(item.id),
        )
        .map(({ id, visibility }) => ({ id, visibility })),
    ).toEqual([
      { id: "tab:new-agent", visibility: "always" },
      { id: "git:commit", visibility: "always" },
      { id: "tab:new-terminal", visibility: "query" },
      { id: "tab:new-browser", visibility: "query" },
      { id: "pane:split-right", visibility: "query" },
      { id: "pane:split-down", visibility: "query" },
    ]);
  });

  it("omits browser and split actions when their existing capabilities are unavailable", () => {
    const fixture = source();
    fixture.value.capabilities = {
      canSplitPanes: false,
      canOpenBrowserTabs: false,
      isGit: false,
      canPin: false,
      canShowSetup: false,
      canArchive: false,
    };

    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    expect(contributions.some((item) => item.id === "tab:new-agent")).toBe(true);
    expect(contributions.some((item) => item.id === "tab:new-terminal")).toBe(true);
    expect(contributions.some((item) => item.id === "tab:new-browser")).toBe(false);
    expect(contributions.some((item) => item.id.startsWith("pane:"))).toBe(false);
    expect(contributions.some((item) => item.id === "workspace:rename")).toBe(true);
    expect(contributions.some((item) => item.id === "workspace:copy-path")).toBe(true);
  });

  it.each([null, "file"] as const)(
    "dispatches tab and pane commands with active tab %s",
    (kind) => {
      const fixture = source();
      fixture.value.activeTabKind = kind;
      fixture.value.activeTabIndex = kind === "file" ? 0 : -1;
      fixture.value.activeTabCount = kind === "file" ? 1 : 0;
      const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

      for (const contribution of contributions) contribution.run();

      expect(fixture.dispatched.length).toBeGreaterThan(5);
      expect(
        fixture.dispatched.filter((action) => action.id.startsWith("workspace.tab.copy-")),
      ).toEqual(
        kind === "file"
          ? [
              { id: "workspace.tab.copy-absolute-path", scope: "workspace" },
              { id: "workspace.tab.copy-relative-path", scope: "workspace" },
            ]
          : [],
      );
      // workspace:rename dispatches to workspace scope
      expect(
        fixture.dispatched.some((a) => a.id === "workspace.rename" && a.scope === "workspace"),
      ).toBe(true);
      // workspace:toggle-explorer-sidebar intentionally dispatches to sidebar scope
      expect(
        fixture.dispatched.some((a) => a.id === "sidebar.toggle.right" && a.scope === "sidebar"),
      ).toBe(true);
    },
  );

  it("keeps workspace creation commands available outside Git", () => {
    const fixture = source();

    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    expect(contributions.some((item) => item.id === "tab:new-agent")).toBe(true);
    expect(contributions.some((item) => item.id === "tab:new-terminal")).toBe(true);
    expect(contributions.some((item) => item.id === "tab:new-browser")).toBe(true);
    expect(contributions.some((item) => item.id === "pane:split-right")).toBe(true);
    expect(contributions.some((item) => item.id === "pane:split-down")).toBe(true);
    expect(contributions.some((item) => item.id.startsWith("git:"))).toBe(false);
  });

  it("dispatches rename to the workspace scope", () => {
    const fixture = source();
    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    const rename = contributions.find((item) => item.id === "workspace:rename");
    expect(rename?.presentation).toMatchObject({ title: "Rename workspace" });
    rename?.run();

    expect(fixture.dispatched).toEqual([{ id: "workspace.rename", scope: "workspace" }]);
  });

  it("copies the workspace path without going through the dispatcher", () => {
    const fixture = source();
    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    contributions.find((item) => item.id === "workspace:copy-path")?.run();

    expect(fixture.copiedPaths).toBe(1);
    expect(fixture.dispatched).toEqual([]);
  });

  it("omits Copy branch name when the workspace has no branch, and copies when it does", () => {
    const withoutBranch = source();
    expect(
      buildWorkspaceCommandCenterContributions(withoutBranch.value).some(
        (item) => item.id === "workspace:copy-branch-name",
      ),
    ).toBe(false);

    const withBranch = source();
    withBranch.value.currentBranch = "feature/login";
    const contribution = buildWorkspaceCommandCenterContributions(withBranch.value).find(
      (item) => item.id === "workspace:copy-branch-name",
    );

    expect(contribution?.keywords).toContain("feature/login");
    contribution?.run();
    expect(withBranch.copiedBranchNames).toBe(1);
  });

  it("flips the pin label on pinned state and omits the entry when the host cannot pin", () => {
    const unpinned = source();
    unpinned.value.capabilities.canPin = true;
    const pinContribution = buildWorkspaceCommandCenterContributions(unpinned.value).find(
      (item) => item.id === "workspace:pin",
    );
    expect(pinContribution?.presentation).toMatchObject({ title: "Pin to top" });
    expect(pinContribution?.visibility).toBe("always");
    pinContribution?.run();
    expect(unpinned.dispatched).toEqual([{ id: "workspace.pin", scope: "sidebar" }]);

    const pinned = source();
    pinned.value.capabilities.canPin = true;
    pinned.value.isPinned = true;
    expect(
      buildWorkspaceCommandCenterContributions(pinned.value).find(
        (item) => item.id === "workspace:pin",
      )?.presentation,
    ).toMatchObject({ title: "Unpin" });

    const unsupported = source();
    expect(
      buildWorkspaceCommandCenterContributions(unsupported.value).some(
        (item) => item.id === "workspace:pin",
      ),
    ).toBe(false);
  });

  it("archives the workspace on query, with its shortcut, only while it can be archived", () => {
    const unavailable = source();
    expect(
      buildWorkspaceCommandCenterContributions(unavailable.value).some(
        (item) => item.id === "workspace:archive",
      ),
    ).toBe(false);

    const available = source();
    available.value.capabilities.canArchive = true;
    available.value.shortcuts.archiveWorkspace = [["mod", "shift", "Backspace"]];
    const contribution = buildWorkspaceCommandCenterContributions(available.value).find(
      (item) => item.id === "workspace:archive",
    );

    expect(contribution?.visibility).toBe("query");
    expect(contribution?.presentation).toMatchObject({
      title: "Archive workspace",
      shortcutKeys: [["mod", "shift", "Backspace"]],
    });
    contribution?.run();
    expect(available.archives).toBe(1);
    expect(available.dispatched).toEqual([]);
  });

  it("lists Show setup only when the workspace has setup to show", () => {
    const withoutSetup = source();
    expect(
      buildWorkspaceCommandCenterContributions(withoutSetup.value).some(
        (item) => item.id === "workspace:show-setup",
      ),
    ).toBe(false);

    const withSetup = source();
    withSetup.value.capabilities.canShowSetup = true;
    buildWorkspaceCommandCenterContributions(withSetup.value)
      .find((item) => item.id === "workspace:show-setup")
      ?.run();

    expect(withSetup.dispatched).toEqual([{ id: "workspace.setup.show", scope: "workspace" }]);
  });

  // Regression guard for the registration split: these two are handled only by workspace-screen.tsx
  // behind `enabled: isRouteFocused && ...`, so they must be built here rather than in the global
  // root set, where they would silently no-op off a workspace route.
  it("builds the Explorer sidebar and focus toggles in the workspace set", () => {
    const fixture = source();
    fixture.value.capabilities.canSplitPanes = false;
    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    contributions.find((item) => item.id === "workspace:toggle-explorer-sidebar")?.run();
    contributions.find((item) => item.id === "workspace:toggle-focus-mode")?.run();

    expect(fixture.dispatched).toEqual([
      { id: "sidebar.toggle.right", scope: "sidebar" },
      { id: "workspace.focus.toggle", scope: "workspace" },
    ]);
    for (const contribution of contributions) {
      expect(contribution.group).toBe("workspace");
    }
  });

  // `buildPaneContributions` dispatches this same action as `pane:focus-mode-toggle` once split
  // panes are available, so the standalone entry must step aside there — otherwise the palette
  // lists "Toggle focus mode" twice for the one `workspace.focus.toggle` action.
  it("omits the standalone focus toggle when the pane set already covers it", () => {
    const fixture = source();
    fixture.value.capabilities.canSplitPanes = true;
    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    const focusToggles = contributions.filter(
      (item) =>
        item.presentation.kind === "action" && item.presentation.title === "Toggle focus mode",
    );
    expect(focusToggles).toHaveLength(1);
    expect(focusToggles[0]?.id).toBe("pane:focus-mode-toggle");
  });

  it("omits the labels group when the catalog hasn't loaded", () => {
    const fixture = source();

    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);

    expect(contributions.some((item) => item.id.startsWith("workspace:label:"))).toBe(false);
  });

  it("lists a choice per catalog label, ticked when assigned, and toggles the opposite state on run", () => {
    const fixture = source();
    fixture.value.labelCatalog = [
      { name: "bug", assigned: true },
      { name: "urgent", assigned: false },
    ];

    const contributions = buildWorkspaceCommandCenterContributions(fixture.value);
    const bug = contributions.find((item) => item.id === "workspace:label:bug");
    const urgent = contributions.find((item) => item.id === "workspace:label:urgent");

    expect(bug?.presentation).toMatchObject({
      kind: "choice",
      path: ["Labels", "bug"],
      selected: true,
    });
    expect(urgent?.presentation).toMatchObject({
      kind: "choice",
      path: ["Labels", "urgent"],
      selected: false,
    });

    bug?.run();
    urgent?.run();

    expect(fixture.toggledLabels).toEqual([
      { name: "bug", assigned: false },
      { name: "urgent", assigned: true },
    ]);
  });
});
