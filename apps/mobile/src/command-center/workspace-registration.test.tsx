/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitControl, GitControlAction } from "@/git/control";
import { i18n } from "@/i18n/i18next";
import type { WorkspaceLayout } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey, type WorkspaceTab } from "@/workspace-tabs/model";
import type { CommandCenterContribution } from "./contributions";
import { CommandCenterProvider, useCommandCenterContributions } from "./provider";
import { CommandCenterWorkspaceActions } from "./workspace-registration";

interface WorkspaceFixture {
  id: string;
  workspaceDirectory?: string | null;
  gitRuntime?: { currentBranch: string | null } | null;
  pinnedAt?: string | null;
  labels?: string[];
}

const mocks = vi.hoisted(() => ({
  selection: null as { serverId: string; workspaceId: string } | null,
  workspace: null as unknown,
  cwd: null as string | null,
  layoutByWorkspace: {} as Record<string, unknown>,
  setup: { summaries: {} as Record<string, unknown>, snapshots: {} as Record<string, unknown> },
  isElectron: true,
  splits: true,
  compact: false,
  canPin: true,
  gitControl: null as unknown,
  isGit: true,
  runGitAction: vi.fn(),
  archive: { archive: vi.fn(), canArchive: true, isArchiving: false },
  copyPath: vi.fn(),
  copyBranchName: vi.fn(),
  dispatch: vi.fn(),
  toastError: vi.fn(),
  clearFocusRestore: vi.fn(),
  labelProjection: { hosts: [], labels: [], targetHost: undefined } as unknown,
  setAssignment: vi.fn(),
}));

vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  getIsElectron: () => mocks.isElectron,
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  supportsDesktopPaneSplits: () => mocks.splits,
  useIsCompactFormFactor: () => mocks.compact,
}));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => "mac" }));
vi.mock("@/git/use-actions", () => ({
  useGitActions: () => ({ gitControl: mocks.gitControl, isGit: mocks.isGit }),
  useGitActionRunner: () => mocks.runGitAction,
}));
vi.mock("@/hooks/use-keyboard-shortcut-overrides", () => ({
  useKeyboardShortcutOverrides: () => ({ overrides: {} }),
}));
vi.mock("@/hooks/use-workspace-clipboard-actions", () => ({
  useWorkspaceClipboardActions: () => ({
    copyPath: mocks.copyPath,
    copyBranchName: mocks.copyBranchName,
  }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: mocks.toastError }) }));
vi.mock("@/keyboard/keyboard-action-dispatcher-context", () => ({
  useKeyboardActionDispatcher: () => ({ dispatch: mocks.dispatch }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => mocks.canPin }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => mocks.selection,
}));
vi.mock("@/stores/session-store-hooks", async () => {
  const ReactModule = await import("react");
  return {
    useWorkspaceFields: (
      _serverId: string | null,
      workspaceId: string | null,
      project: (workspace: unknown) => unknown,
    ) => {
      const workspace = workspaceId ? mocks.workspace : null;
      return ReactModule.useMemo(() => (workspace ? project(workspace) : null), [workspace]);
    },
    useWorkspaceDirectory: () => mocks.cwd,
  };
});
vi.mock("@/stores/workspace-layout-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/workspace-layout-store")>()),
  useWorkspaceLayoutStore: (select: (state: unknown) => unknown) =>
    select({ layoutByWorkspace: mocks.layoutByWorkspace }),
}));
vi.mock("@/stores/workspace-setup-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/workspace-setup-store")>()),
  useWorkspaceSetupStore: (select: (state: unknown) => unknown) => select(mocks.setup),
}));
vi.mock("@/utils/command-center-focus-restore", () => ({
  clearCommandCenterFocusRestoreElement: mocks.clearFocusRestore,
}));
vi.mock("@/workspace-labels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/workspace-labels")>()),
  useWorkspaceLabelProjection: () => mocks.labelProjection,
  workspaceLabels: { setAssignment: mocks.setAssignment },
}));
vi.mock("@/workspace/use-workspace-screen-archive", () => ({
  useWorkspaceScreenArchive: () => mocks.archive,
}));

const WORKSPACE_KEY = buildWorkspaceTabPersistenceKey({ serverId: "host", workspaceId: "ws-1" });
const BUG = { name: "bug", color: "red" };
const URGENT = { name: "urgent", color: "amber" };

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

function gitControl(primary: GitControlAction | null): GitControl {
  return {
    primary: primary
      ? { kind: "action", action: primary, label: primary.label, incoming: null, outgoing: null }
      : null,
    sections: [],
    mergeMethod: null,
    base: null,
    summary: null,
  };
}

function tab(tabId: string, target: WorkspaceTab["target"]): WorkspaceTab {
  return { tabId, target, createdAt: 0 };
}

function showLayout(tabs: WorkspaceTab[], focusedTabId: string | null) {
  const pane = { id: "pane-1", tabIds: tabs.map((entry) => entry.tabId), focusedTabId, tabs };
  const layout: WorkspaceLayout = { root: { kind: "pane", pane }, focusedPaneId: "pane-1" };
  if (WORKSPACE_KEY === null) throw new Error("No workspace key");
  mocks.layoutByWorkspace = { [WORKSPACE_KEY]: layout };
}

function showWorkspace(overrides: Partial<WorkspaceFixture> = {}) {
  mocks.selection = { serverId: "host", workspaceId: "ws-1" };
  mocks.cwd = "/repo";
  mocks.workspace = {
    id: "ws-1",
    workspaceDirectory: "/repo",
    gitRuntime: { currentBranch: "feature/search" },
    pinnedAt: null,
    labels: ["bug"],
    ...overrides,
  } satisfies WorkspaceFixture;
}

let published: readonly CommandCenterContribution[] = [];

function Probe() {
  published = useCommandCenterContributions().contributions;
  return null;
}

function tree() {
  return (
    <CommandCenterProvider>
      <CommandCenterWorkspaceActions />
      <Probe />
    </CommandCenterProvider>
  );
}

function ids(): string[] {
  return published.map((contribution) => contribution.id.replace(/^workspace:/, ""));
}

function contribution(id: string): CommandCenterContribution {
  const found = published.find((entry) => entry.id === `workspace:${id}`);
  if (!found) throw new Error(`No contribution ${id}; have ${ids().join(", ")}`);
  return found;
}

function title(id: string): string {
  const { presentation } = contribution(id);
  return presentation.kind === "action" ? presentation.title : presentation.path.join(" › ");
}

beforeEach(async () => {
  vi.clearAllMocks();
  published = [];
  mocks.selection = null;
  mocks.workspace = null;
  mocks.cwd = null;
  mocks.layoutByWorkspace = {};
  mocks.setup = { summaries: {}, snapshots: {} };
  mocks.isElectron = true;
  mocks.splits = true;
  mocks.compact = false;
  mocks.canPin = true;
  mocks.gitControl = gitControl(null);
  mocks.isGit = true;
  mocks.archive = { archive: vi.fn(), canArchive: true, isArchiving: false };
  mocks.labelProjection = { hosts: [], labels: [], targetHost: undefined };
  mocks.setAssignment.mockResolvedValue(undefined);
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("CommandCenterWorkspaceActions", () => {
  it("registers nothing until a workspace with a directory is active", () => {
    const view = render(tree());
    expect(published).toEqual([]);

    showWorkspace();
    mocks.cwd = null;
    view.rerender(tree());
    expect(published).toEqual([]);

    mocks.cwd = "/repo";
    view.rerender(tree());
    expect(ids()).toContain("tab:new-agent");
  });

  it("withdraws its actions when the workspace is left", () => {
    showWorkspace();
    const view = render(tree());
    expect(published.length).toBeGreaterThan(0);
    mocks.selection = null;
    mocks.cwd = null;
    view.rerender(tree());
    expect(published).toEqual([]);
  });

  it("names its actions in the app language under the workspace section", () => {
    showWorkspace();
    render(tree());
    expect(contribution("tab:new-agent").presentation).toMatchObject({
      kind: "action",
      title: "New agent",
      sectionTitle: "Workspace actions",
    });
    expect(title("workspace:copy-path")).toBe("Copy workspace path");
    expect(title("workspace:copy-branch-name")).toBe("Copy branch name");
    expect(title("workspace:archive")).toBe("Archive workspace");
    expect(title("tab:open:files")).toBe("Open Files");
    expect(title("tab:open:pull-request:side-pane")).toBe("Open Pull request in side pane");
    expect(title("tab:open:pull-request:focused-pane")).toBe("Open Pull request in focused pane");
  });

  it("dispatches a picked action as a keyboard action, dropping the saved focus", () => {
    showWorkspace();
    render(tree());
    void contribution("tab:new-terminal").run();
    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith({
      id: "workspace.terminal.new",
      scope: "workspace",
    });
    expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
  });

  describe("capabilities", () => {
    it("offers pane splits on a wide desktop layout only", () => {
      showWorkspace();
      const view = render(tree());
      expect(ids()).toContain("pane:split-right");
      expect(ids()).not.toContain("workspace:toggle-focus-mode");

      mocks.compact = true;
      view.rerender(tree());
      expect(ids()).not.toContain("pane:split-right");
      expect(ids()).toContain("workspace:toggle-focus-mode");

      mocks.compact = false;
      mocks.splits = false;
      view.rerender(tree());
      expect(ids()).not.toContain("pane:split-right");
    });

    it("offers browser tabs in the desktop app only", () => {
      showWorkspace();
      const view = render(tree());
      expect(ids()).toContain("tab:new-browser");
      mocks.isElectron = false;
      view.rerender(tree());
      expect(ids()).not.toContain("tab:new-browser");
    });

    it("offers the git panels only in a git checkout", () => {
      showWorkspace();
      mocks.isGit = false;
      render(tree());
      expect(ids()).toContain("tab:open:files");
      expect(ids()).not.toContain("tab:open:changes");
      expect(ids()).not.toContain("tab:open:pull-request");
    });

    it("offers pinning only where the host supports it, naming the opposite state", () => {
      showWorkspace();
      const view = render(tree());
      expect(title("workspace:pin")).toBe("Pin to top");

      showWorkspace({ pinnedAt: "2026-01-01T00:00:00Z" });
      view.rerender(tree());
      expect(title("workspace:pin")).toBe("Unpin");

      mocks.canPin = false;
      view.rerender(tree());
      expect(ids()).not.toContain("workspace:pin");
    });

    it("offers archiving unless it is unavailable or already under way", () => {
      showWorkspace();
      const view = render(tree());
      void contribution("workspace:archive").run();
      expect(mocks.archive.archive).toHaveBeenCalledOnce();

      mocks.archive = { ...mocks.archive, isArchiving: true };
      view.rerender(tree());
      expect(ids()).not.toContain("workspace:archive");

      mocks.archive = { ...mocks.archive, isArchiving: false, canArchive: false };
      view.rerender(tree());
      expect(ids()).not.toContain("workspace:archive");
    });

    it("offers the setup log once the workspace has setup to show", () => {
      showWorkspace();
      const view = render(tree());
      expect(ids()).not.toContain("workspace:show-setup");

      if (WORKSPACE_KEY === null) throw new Error("No workspace key");
      mocks.setup = {
        summaries: {},
        snapshots: { [WORKSPACE_KEY]: { status: "blocked" } },
      };
      view.rerender(tree());
      expect(ids()).toContain("workspace:show-setup");
    });
  });

  describe("the focused tab", () => {
    it("offers agent-only actions for an agent tab", () => {
      showWorkspace();
      showLayout([tab("t1", { kind: "agent", agentId: "a1" })], "t1");
      render(tree());
      expect(ids()).toEqual(
        expect.arrayContaining([
          "tab:rename-current",
          "tab:reload-current",
          "tab:copy-resume-command",
        ]),
      );
      expect(title("tab:copy-id")).toBe("Copy agent id");
      expect(ids()).not.toContain("tab:copy-absolute-path");
    });

    it("offers terminal actions, but not agent ones, for a terminal tab", () => {
      showWorkspace();
      showLayout(
        [
          tab("t1", { kind: "agent", agentId: "a1" }),
          tab("t2", { kind: "terminal", terminalId: "term-1" }),
        ],
        "t2",
      );
      render(tree());
      expect(title("tab:copy-id")).toBe("Copy terminal id");
      expect(ids()).toContain("tab:rename-current");
      expect(ids()).not.toContain("tab:reload-current");
    });

    it("offers closing tabs to either side only where there are tabs on that side", () => {
      showWorkspace();
      const tabs = [
        tab("t1", { kind: "agent", agentId: "a1" }),
        tab("t2", { kind: "agent", agentId: "a2" }),
        tab("t3", { kind: "agent", agentId: "a3" }),
      ];
      showLayout(tabs, "t1");
      const view = render(tree());
      expect(ids()).toContain("tab:close-right");
      expect(ids()).not.toContain("tab:close-left");

      showLayout(tabs, "t3");
      view.rerender(tree());
      expect(ids()).toContain("tab:close-left");
      expect(ids()).not.toContain("tab:close-right");
    });

    it("offers no tab-specific actions before the workspace has a layout", () => {
      showWorkspace();
      render(tree());
      expect(ids()).not.toContain("tab:rename-current");
      expect(ids()).not.toContain("tab:copy-id");
      expect(ids()).not.toContain("tab:close-others");
    });
  });

  describe("git", () => {
    it("offers the checkout's primary git action and runs it through the git runner", () => {
      showWorkspace();
      const commit = gitAction("commit", "Commit");
      mocks.gitControl = gitControl(commit);
      render(tree());
      expect(title("git:commit")).toBe("Commit");
      void contribution("git:commit").run();
      expect(mocks.runGitAction).toHaveBeenCalledExactlyOnceWith(commit);
    });

    it("draws a git action with the icon the git control supplies", () => {
      showWorkspace();
      mocks.gitControl = gitControl({
        ...gitAction("commit", "Commit"),
        icon: <i data-git-icon="commit" />,
      });
      render(tree());
      const Icon = contribution("git:commit").presentation.icon;
      if (!Icon) throw new Error("Commit has no icon");
      const view = render(<Icon size={16} />);
      expect(view.container.querySelector('[data-git-icon="commit"]')).not.toBeNull();
    });

    it("gives a git action without an icon no icon at all", () => {
      showWorkspace();
      mocks.gitControl = gitControl(gitAction("commit", "Commit"));
      render(tree());
      expect(contribution("git:commit").presentation.icon).toBeUndefined();
    });
  });

  describe("clipboard", () => {
    it("copies the workspace path and branch name for the active workspace", () => {
      showWorkspace();
      render(tree());
      const copied = {
        workspaceId: "ws-1",
        workspaceDirectory: "/repo",
        currentBranch: "feature/search",
      };
      void contribution("workspace:copy-path").run();
      expect(mocks.copyPath).toHaveBeenCalledExactlyOnceWith(copied);
      void contribution("workspace:copy-branch-name").run();
      expect(mocks.copyBranchName).toHaveBeenCalledExactlyOnceWith(copied);
    });

    it("does not offer the branch name outside a git branch", () => {
      showWorkspace({ gitRuntime: null, workspaceDirectory: undefined });
      render(tree());
      expect(ids()).not.toContain("workspace:copy-branch-name");
      void contribution("workspace:copy-path").run();
      expect(mocks.copyPath).toHaveBeenCalledExactlyOnceWith({
        workspaceId: "ws-1",
        workspaceDirectory: null,
        currentBranch: null,
      });
    });
  });

  describe("labels", () => {
    function showCatalog(status: string) {
      mocks.labelProjection = {
        hosts: [],
        labels: [BUG, URGENT],
        targetHost: { status },
      };
    }

    it("lists the host's labels, ticking the ones this workspace carries", () => {
      showWorkspace();
      showCatalog("online");
      render(tree());
      expect(contribution("workspace:label:bug").presentation).toMatchObject({
        kind: "choice",
        path: ["Labels", "bug"],
        selected: true,
      });
      expect(contribution("workspace:label:urgent").presentation).toMatchObject({
        selected: false,
      });
    });

    it("omits the labels while the host's catalog is not loaded", () => {
      showWorkspace();
      showCatalog("loading");
      render(tree());
      expect(ids().filter((id) => id.startsWith("workspace:label:"))).toEqual([]);
    });

    it("assigns an unticked label and removes a ticked one", async () => {
      showWorkspace();
      showCatalog("online");
      render(tree());
      await contribution("workspace:label:urgent").run();
      expect(mocks.setAssignment).toHaveBeenLastCalledWith({
        serverId: "host",
        workspaceId: "ws-1",
        label: URGENT,
        assigned: true,
      });
      await contribution("workspace:label:bug").run();
      expect(mocks.setAssignment).toHaveBeenLastCalledWith({
        serverId: "host",
        workspaceId: "ws-1",
        label: BUG,
        assigned: false,
      });
    });

    it("reports a label change the host rejected", async () => {
      showWorkspace();
      showCatalog("online");
      mocks.setAssignment.mockRejectedValue(new Error("Label no longer exists"));
      render(tree());
      await contribution("workspace:label:urgent").run();
      await waitFor(() =>
        expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("Label no longer exists"),
      );
    });
  });
});
