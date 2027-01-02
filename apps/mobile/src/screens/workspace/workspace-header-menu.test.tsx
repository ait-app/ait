// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { WorkspaceHeaderMenuDesktop, WorkspaceHeaderMenuMobile } from "./workspace-header-menu";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/stores/navigation-active-workspace-store", () => ({ navigateToWorkspace: navigate }));

const { applyState, archiveState, scriptsMenu } = vi.hoisted(() => ({
  applyState: { apply: vi.fn(), isAvailable: false, isApplying: false },
  archiveState: { archive: vi.fn(), canArchive: true, isArchiving: false },
  scriptsMenu: {
    input: null as unknown,
    pages: [] as unknown[],
    trigger: null as ReactNode,
    needsAttention: false,
  },
}));

vi.mock("@/workspace/use-apply-directory", () => ({ useApplyDirectory: () => applyState }));
vi.mock("@/workspace/use-workspace-screen-archive", () => ({
  useWorkspaceScreenArchive: () => archiveState,
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/screens/workspace/scripts/workspace-scripts-menu-pages", () => ({
  useWorkspaceScriptsMenuPages: (input: unknown) => {
    scriptsMenu.input = input;
    return {
      pages: scriptsMenu.pages,
      trigger: scriptsMenu.trigger,
      needsAttention: scriptsMenu.needsAttention,
    };
  },
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({
    children,
    pages,
    sheetTitle,
  }: {
    children: ReactNode;
    pages?: unknown[];
    sheetTitle?: string;
  }) => (
    <div data-testid="menu-content" data-page-count={pages?.length} data-sheet-title={sheetTitle}>
      {children}
    </div>
  ),
  DropdownMenuTrigger: ({
    children,
    testID,
    accessibilityLabel,
    style,
  }: {
    children: ReactNode;
    testID: string;
    accessibilityLabel: string;
    style: unknown;
  }) => (
    <button
      data-testid={testID}
      aria-label={accessibilityLabel}
      data-open-style={
        typeof style === "function"
          ? JSON.stringify(style({ hovered: false, pressed: false, open: true }))
          : "static"
      }
    >
      {children}
    </button>
  ),
  DropdownMenuItem: ({
    children,
    testID,
    onSelect,
    disabled,
    status,
  }: {
    children: ReactNode;
    testID: string;
    onSelect: () => void;
    disabled?: boolean;
    status?: string;
  }) => (
    <button data-testid={testID} data-status={status} onClick={onSelect} disabled={disabled}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
}));

function renderMenu() {
  render(
    <WorkspaceHeaderMenuDesktop
      serverId="server-1"
      workspaceId="workspace-1"
      currentBranchName="feature"
      showWorkspaceSetup={false}
      importAgentDisabled={false}
      copyPathDisabled={false}
      onOpenImportSheet={vi.fn()}
      onCopyWorkspacePath={vi.fn()}
      onCopyBranchName={vi.fn()}
      onOpenSetupTab={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  applyState.apply.mockReset();
  applyState.isAvailable = false;
  applyState.isApplying = false;
  archiveState.archive.mockReset();
  navigate.mockClear();
  scriptsMenu.input = null;
  scriptsMenu.pages = [];
  scriptsMenu.trigger = null;
  scriptsMenu.needsAttention = false;
  archiveState.canArchive = true;
  archiveState.isArchiving = false;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("workspace header menu", () => {
  it("opens settings even when the workspace has no setup script", () => {
    renderMenu();
    fireEvent.click(screen.getByTestId("workspace-header-open-settings"));
    expect(navigate).toHaveBeenCalledWith({
      serverId: "server-1",
      workspaceId: "workspace-1",
      target: { kind: "settings" },
    });
  });

  it("offers to apply changes only on an isolated directory", () => {
    renderMenu();
    expect(screen.queryByTestId("workspace-apply-directory-action")).toBeNull();

    cleanup();
    applyState.isAvailable = true;
    renderMenu();
    fireEvent.click(screen.getByTestId("workspace-apply-directory-action"));
    expect(applyState.apply).toHaveBeenCalledOnce();

    cleanup();
    applyState.isApplying = true;
    renderMenu();
    const item = screen.getByTestId("workspace-apply-directory-action");
    expect(item.getAttribute("data-status")).toBe("pending");
    expect(item.hasAttribute("disabled")).toBe(true);
  });

  it("archives the workspace from the last menu item", () => {
    renderMenu();

    const items = screen.getAllByRole("button").map((item) => item.getAttribute("data-testid"));
    expect(items.at(-1)).toBe("workspace-archive-action");
    fireEvent.click(screen.getByTestId("workspace-archive-action"));
    expect(archiveState.archive).toHaveBeenCalledOnce();
  });

  it("disables archive until the workspace can be archived", () => {
    archiveState.canArchive = false;
    renderMenu();

    expect(screen.getByTestId("workspace-archive-action")).toHaveProperty("disabled", true);
  });

  it("shows archive as pending and disabled while the workspace is archiving", () => {
    archiveState.isArchiving = true;
    renderMenu();

    const archive = screen.getByTestId("workspace-archive-action");
    expect(archive.getAttribute("data-status")).toBe("pending");
    expect(archive).toHaveProperty("disabled", true);
  });
});

describe("workspace header menu actions", () => {
  function renderDesktop(
    overrides: Partial<Parameters<typeof WorkspaceHeaderMenuDesktop>[0]> = {},
  ) {
    const handlers = {
      onOpenImportSheet: vi.fn(),
      onCopyWorkspacePath: vi.fn(),
      onCopyBranchName: vi.fn(),
      onOpenSetupTab: vi.fn(),
    };
    render(
      <WorkspaceHeaderMenuDesktop
        serverId="server-1"
        workspaceId="workspace-1"
        currentBranchName="feature"
        showWorkspaceSetup
        importAgentDisabled={false}
        copyPathDisabled={false}
        {...handlers}
        {...overrides}
      />,
    );
    return handlers;
  }

  it("runs the copy, import and setup actions", () => {
    const handlers = renderDesktop();

    fireEvent.click(screen.getByTestId("workspace-header-copy-path"));
    expect(handlers.onCopyWorkspacePath).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("workspace-header-copy-branch-name"));
    expect(handlers.onCopyBranchName).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("workspace-header-import-agent"));
    expect(handlers.onOpenImportSheet).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("workspace-header-show-setup"));
    expect(handlers.onOpenSetupTab).toHaveBeenCalledOnce();
    expect(screen.getByTestId("workspace-header-menu-trigger").getAttribute("aria-label")).toBe(
      i18n.t("workspace.header.actions.workspaceActions"),
    );
    // The trigger keeps its pressed look while the menu is open.
    expect(
      screen.getByTestId("workspace-header-menu-trigger").getAttribute("data-open-style"),
    ).not.toBe("static");
  });

  it("hides branch and setup actions that do not apply and disables unavailable ones", () => {
    renderDesktop({
      currentBranchName: null,
      showWorkspaceSetup: false,
      importAgentDisabled: true,
      copyPathDisabled: true,
    });

    expect(screen.queryByTestId("workspace-header-copy-branch-name")).toBeNull();
    expect(screen.queryByTestId("workspace-header-show-setup")).toBeNull();
    expect(screen.getByTestId("workspace-header-copy-path")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("workspace-header-import-agent")).toHaveProperty("disabled", true);
  });
});

describe("compact workspace header menu", () => {
  const scripts = {
    serverId: "server-1",
    workspaceId: "workspace-1",
    scripts: [],
    liveTerminalIds: [],
    onScriptTerminalStarted: vi.fn(),
    onViewTerminal: vi.fn(),
    onOpenUrlInBrowserTab: vi.fn(),
  };

  function renderMobile(showCreateBrowserTab: boolean) {
    const handlers = { onCreateBrowser: vi.fn(), onCreateSchedule: vi.fn() };
    render(
      <WorkspaceHeaderMenuMobile
        serverId="server-1"
        workspaceId="workspace-1"
        scripts={scripts}
        showCreateBrowserTab={showCreateBrowserTab}
        currentBranchName="feature"
        showWorkspaceSetup={false}
        importAgentDisabled={false}
        copyPathDisabled={false}
        onOpenImportSheet={vi.fn()}
        onCopyWorkspacePath={vi.fn()}
        onCopyBranchName={vi.fn()}
        onOpenSetupTab={vi.fn()}
        {...handlers}
      />,
    );
    return handlers;
  }

  it("adds the rarer launches and the scripts pages to the workspace actions", () => {
    scriptsMenu.trigger = <div data-testid="scripts-row" />;
    scriptsMenu.pages = [{ id: "workspace-scripts" }, { id: "workspace-scripts/web" }];
    const handlers = renderMobile(true);

    expect(scriptsMenu.input).toBe(scripts);
    const content = screen.getByTestId("menu-content");
    expect(content.getAttribute("data-page-count")).toBe("2");
    expect(content.getAttribute("data-sheet-title")).toBe(
      i18n.t("workspace.header.actions.workspaceActions"),
    );
    expect(Array.from(content.children).map((child) => child.getAttribute("data-testid"))).toEqual([
      "scripts-row",
      "workspace-header-new-browser",
      "workspace-header-new-schedule",
      "workspace-header-copy-path",
      "workspace-header-copy-branch-name",
      "workspace-header-import-agent",
      null,
      "workspace-header-open-settings",
      null,
      "workspace-archive-action",
    ]);

    fireEvent.click(screen.getByTestId("workspace-header-new-browser"));
    expect(handlers.onCreateBrowser).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("workspace-header-new-schedule"));
    expect(handlers.onCreateSchedule).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("workspace-header-open-settings"));
    expect(navigate).toHaveBeenCalledWith({
      serverId: "server-1",
      workspaceId: "workspace-1",
      target: { kind: "settings" },
    });
    fireEvent.click(screen.getByTestId("workspace-archive-action"));
    expect(archiveState.archive).toHaveBeenCalledOnce();
  });

  it("offers no browser tab where the app cannot host one", () => {
    renderMobile(false);

    expect(screen.queryByTestId("workspace-header-new-browser")).toBeNull();
    expect(screen.getByTestId("workspace-header-new-schedule")).toBeTruthy();
  });

  it("flags the menu button while a running service is unhealthy", () => {
    renderMobile(false);
    const trigger = () => screen.getByTestId("workspace-header-menu-trigger");
    expect(trigger().getAttribute("aria-label")).toBe(
      i18n.t("workspace.header.actions.workspaceActions"),
    );
    expect(screen.queryByTestId("workspace-header-menu-attention")).toBeNull();

    cleanup();
    scriptsMenu.needsAttention = true;
    renderMobile(false);

    expect(trigger().getAttribute("aria-label")).toBe(
      i18n.t("workspace.header.actions.workspaceActionsUnhealthy"),
    );
    expect(screen.getByTestId("workspace-header-menu-attention")).toBeTruthy();
  });
});
