/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  getBindingIdForAction,
  getDefaultKeysForAction,
  resolveShortcutKeysForAction,
} from "@/keyboard/keyboard-shortcuts";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import type { CommandCenterContribution } from "./contributions";
import { CommandCenterProvider, useCommandCenterContributions } from "./provider";
import { CommandCenterRootActions } from "./root-registration";

const mocks = vi.hoisted(() => ({
  compact: false,
  shortcutsAvailable: true,
  overrides: {} as Record<string, string | null>,
  groupMode: "project",
  setGroupMode: vi.fn(),
  openAddProject: vi.fn(),
  openImportSession: vi.fn(),
  openArchivedWorkspaces: vi.fn(),
  dispatch: vi.fn(),
  toggleAgentList: vi.fn(),
  toggleAgentListCompact: [] as boolean[],
  clearFocusRestore: vi.fn(),
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  getIsElectronRuntime: () => false,
  useIsCompactFormFactor: () => mocks.compact,
}));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => "mac" }));
vi.mock("lucide-react-native", async (importOriginal) => {
  const glyph = (name: string) =>
    function Glyph(props: { size?: number; color?: string; strokeWidth?: number }) {
      return (
        <i
          data-glyph={name}
          data-size={props.size}
          data-color={props.color}
          data-stroke={props.strokeWidth}
        />
      );
    };
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    // The shared stub has no CircleDashed export, which the grouping action's icon needs.
    CircleDashed: glyph("circle-dashed"),
    ArchiveRestore: glyph("archive-restore"),
    Plus: glyph("plus"),
    Settings: glyph("settings"),
  };
});
vi.mock("@/hooks/use-keyboard-shortcut-overrides", () => ({
  useKeyboardShortcutOverrides: () => ({ overrides: mocks.overrides }),
}));
vi.mock("@/hooks/use-open-add-project", () => ({
  useOpenAddProject: () => mocks.openAddProject,
}));
vi.mock("@/components/use-import-session", () => ({
  useImportSession: () => ({
    open: mocks.openImportSession,
    sheet: <div data-testid="import-session-sheet" />,
  }),
}));
vi.mock("@/workspace-recovery/use-archived-workspaces-sheet", () => ({
  useArchivedWorkspacesSheet: () => ({
    open: mocks.openArchivedWorkspaces,
    sheet: <div data-testid="archived-workspaces-sheet" />,
  }),
}));
vi.mock("@/keyboard/keyboard-action-dispatcher-context", () => ({
  useKeyboardActionDispatcher: () => ({ dispatch: mocks.dispatch }),
}));
vi.mock("@/keyboard/availability", () => ({
  useKeyboardShortcutsAvailable: () => mocks.shortcutsAvailable,
}));
vi.mock("@/components/use-toggle-agent-list", () => ({
  useToggleAgentList: (compact: boolean) => {
    mocks.toggleAgentListCompact.push(compact);
    return mocks.toggleAgentList;
  },
}));
vi.mock("@/stores/sidebar-view-store", () => ({
  useSidebarViewStore: (select: (state: unknown) => unknown) =>
    select({ groupMode: mocks.groupMode, setGroupMode: mocks.setGroupMode }),
}));
vi.mock("@/utils/command-center-focus-restore", () => ({
  clearCommandCenterFocusRestoreElement: mocks.clearFocusRestore,
}));

const PLATFORM = { isMac: true, isDesktop: false };

let published: readonly CommandCenterContribution[] = [];

function Probe() {
  published = useCommandCenterContributions().contributions;
  return null;
}

function renderRootActions() {
  return render(
    <CommandCenterProvider>
      <CommandCenterRootActions />
      <Probe />
    </CommandCenterProvider>,
  );
}

function action(id: string) {
  const found = published.find((contribution) => contribution.id === `root:${id}`);
  if (!found || found.presentation.kind !== "action") throw new Error(`No action ${id}`);
  return { ...found, presentation: found.presentation };
}

function titles(): string[] {
  return published.map((contribution) =>
    contribution.presentation.kind === "action" ? contribution.presentation.title : "",
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  published = [];
  mocks.compact = false;
  mocks.shortcutsAvailable = true;
  mocks.overrides = {};
  mocks.groupMode = "project";
  mocks.toggleAgentListCompact = [];
  useKeyboardShortcutsStore.setState({ shortcutsDialogOpen: false });
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  useKeyboardShortcutsStore.setState({ shortcutsDialogOpen: false });
});

describe("CommandCenterRootActions", () => {
  it("registers the global actions in their display order under one Actions section", () => {
    renderRootActions();
    expect(titles()).toEqual([
      "Add project",
      "New workspace",
      "Import session",
      "Home",
      "History",
      "Archived workspaces",
      "Task overview",
      "Schedules",
      "Settings",
      "Keyboard shortcuts",
      "Group by status",
      "Toggle left sidebar",
    ]);
    for (const contribution of published) {
      expect(contribution.presentation).toMatchObject({ kind: "action", sectionTitle: "Actions" });
      expect(contribution.presentation.icon).toBeTypeOf("function");
    }
  });

  it("lists the everyday actions without a query and the rest only when searched for", () => {
    renderRootActions();
    const always = published
      .filter((contribution) => contribution.visibility === "always")
      .map((contribution) => contribution.id);
    expect(always).toEqual([
      "root:new-workspace",
      "root:import-session",
      "root:history",
      "root:archived-workspaces",
      "root:tasks",
      "root:schedules",
      "root:settings",
      "root:keyboard-shortcuts",
    ]);
  });

  it("renders the import session sheet so the import action has somewhere to open", () => {
    const view = renderRootActions();
    expect(view.getByTestId("import-session-sheet")).toBeTruthy();
  });

  it("renders the archived workspaces sheet and opens it from the action", () => {
    const view = renderRootActions();
    expect(view.getByTestId("archived-workspaces-sheet")).toBeTruthy();
    void action("archived-workspaces").run();
    expect(mocks.openArchivedWorkspaces).toHaveBeenCalledOnce();
    expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
  });

  it.each([
    ["home", "/open-project"],
    ["history", "/sessions"],
    ["tasks", "/tasks"],
    ["schedules", "/schedules"],
    ["settings", "/settings"],
  ])("the %s action navigates to %s without restoring the previous focus", (id, route) => {
    renderRootActions();
    void action(id).run();
    expect(router.push).toHaveBeenCalledExactlyOnceWith(route);
    expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
  });

  it("opens the add project flow", () => {
    renderRootActions();
    void action("add-project").run();
    expect(mocks.openAddProject).toHaveBeenCalledOnce();
    expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
  });

  it("opens the import session sheet", () => {
    renderRootActions();
    void action("import-session").run();
    expect(mocks.openImportSession).toHaveBeenCalledOnce();
    expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
  });

  it("starts a new workspace through the sidebar's own keyboard action", () => {
    renderRootActions();
    void action("new-workspace").run();
    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith({
      id: "workspace.new",
      scope: "sidebar",
    });
  });

  it("toggles the left sidebar for the current form factor", () => {
    mocks.compact = true;
    renderRootActions();
    expect(mocks.toggleAgentListCompact).toContain(true);
    void action("toggle-left-sidebar").run();
    expect(mocks.toggleAgentList).toHaveBeenCalledOnce();
    expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
  });

  it("opens the keyboard shortcuts dialog", () => {
    renderRootActions();
    void action("keyboard-shortcuts").run();
    expect(useKeyboardShortcutsStore.getState().shortcutsDialogOpen).toBe(true);
  });

  it("leaves out the keyboard shortcuts action where shortcuts are unavailable", () => {
    mocks.shortcutsAvailable = false;
    renderRootActions();
    expect(published.map((contribution) => contribution.id)).not.toContain(
      "root:keyboard-shortcuts",
    );
    expect(published).toHaveLength(11);
  });

  it("offers the grouping the sidebar is not using, and switches to it", () => {
    renderRootActions();
    expect(action("sidebar-grouping").presentation.title).toBe("Group by status");
    void action("sidebar-grouping").run();
    expect(mocks.setGroupMode).toHaveBeenCalledExactlyOnceWith("status");
  });

  it("offers grouping by project while the sidebar groups by status", () => {
    mocks.groupMode = "status";
    renderRootActions();
    expect(action("sidebar-grouping").presentation.title).toBe("Group by project");
    void action("sidebar-grouping").run();
    expect(mocks.setGroupMode).toHaveBeenCalledExactlyOnceWith("project");
  });

  it("shows each action's default shortcut", () => {
    renderRootActions();
    expect(action("new-workspace").presentation.shortcutKeys).toEqual(
      getDefaultKeysForAction("new-workspace", PLATFORM),
    );
    expect(action("settings").presentation.shortcutKeys).toEqual(
      getDefaultKeysForAction("toggle-settings", PLATFORM),
    );
    expect(action("toggle-left-sidebar").presentation.shortcutKeys).toEqual(
      getDefaultKeysForAction("toggle-left-sidebar", PLATFORM),
    );
    expect(action("history").presentation.shortcutKeys).toBeUndefined();
  });

  it("shows the user's own shortcut once one is bound, and none once it is cleared", () => {
    const bindingId = getBindingIdForAction("new-workspace", PLATFORM);
    if (bindingId === null) throw new Error("new-workspace has no binding");
    mocks.overrides = { [bindingId]: "Ctrl+Alt+J" };
    const view = renderRootActions();
    const rebound = action("new-workspace").presentation.shortcutKeys;
    expect(rebound).toEqual(
      resolveShortcutKeysForAction("new-workspace", mocks.overrides, PLATFORM),
    );
    expect(rebound).not.toEqual(getDefaultKeysForAction("new-workspace", PLATFORM));

    mocks.overrides = { [bindingId]: null };
    view.rerender(
      <CommandCenterProvider>
        <CommandCenterRootActions />
        <Probe />
      </CommandCenterProvider>,
    );
    expect(action("new-workspace").presentation.shortcutKeys).toBeUndefined();
  });

  it.each([
    ["settings", "settings", "2.2"],
    ["new-workspace", "plus", "2.4"],
    ["sidebar-grouping", "circle-dashed", "2.2"],
  ])("draws the %s row with a muted %s glyph at the row's size", (id, glyph, stroke) => {
    renderRootActions();
    const Icon = action(id).presentation.icon;
    if (!Icon) throw new Error(`${id} has no icon`);
    const view = render(<Icon size={16} />);
    const drawn = view.container.querySelector("[data-glyph]");
    expect(drawn?.getAttribute("data-glyph")).toBe(glyph);
    expect(drawn?.getAttribute("data-size")).toBe("16");
    expect(drawn?.getAttribute("data-stroke")).toBe(stroke);
    expect(drawn?.getAttribute("data-color")).toBe("#666666");
  });
});
