// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandCenterContribution } from "@/command-center/contributions";
import { CommandCenterProvider, useCommandCenterContributions } from "@/command-center/provider";
import { CommandCenterWorkspaceActions } from "@/command-center/workspace-registration";
import { useSidebarWorkspaceRowActions } from "@/components/sidebar/sidebar-workspace-row-actions";
import { createSidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { i18n } from "@/i18n/i18next";
import {
  WorkspaceHeaderMenuDesktop,
  WorkspaceHeaderMenuMobile,
} from "@/screens/workspace/workspace-header-menu";
import { normalizeWorkspaceDescriptor, type WorkspaceDescriptor } from "@/stores/session-store";

/**
 * Archiving a super workspace deletes its member worktrees, and archiving an isolated directory
 * deletes changes that may exist nowhere else, so every place that offers it has to ask first.
 * These tests use the real archive hooks below each of those places.
 */
const mocks = vi.hoisted(() => ({
  workspace: null as unknown as WorkspaceDescriptor,
  confirmDialog: vi.fn(),
  archiveOptimistically: vi.fn(),
  keyboard: null as null | { enabled: boolean; handle: () => boolean },
}));

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/workspace/workspace-archive", () => ({
  archiveWorkspaceOptimistically: mocks.archiveOptimistically,
}));
vi.mock("@/workspace/sidebar-workspace-archive-redirect", () => ({
  redirectIfArchivingActiveWorkspace: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => ({}) }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => false }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/git/use-status-query", () => ({ useCheckoutStatusQuery: () => ({ status: null }) }));
vi.mock("@/git/use-actions", () => ({
  useGitActions: () => ({
    gitControl: { primary: null, sections: [], mergeMethod: null, summary: null },
    isGit: false,
  }),
  useGitActionRunner: () => vi.fn(),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => SELECTION,
  navigateToWorkspace: vi.fn(),
}));
vi.mock("@/stores/session-store-hooks", async () => {
  const { useMemo } = await import("react");
  return {
    useWorkspaceFields: (
      _serverId: string | null,
      _workspaceId: string | null,
      project: (workspace: unknown) => unknown,
    ) => useMemo(() => project(mocks.workspace), []),
    useWorkspaceDirectory: () => "/data/worktrees/holy-gorilla",
  };
});
vi.mock("@/hooks/use-workspace-clipboard-actions", () => ({
  useWorkspaceClipboardActions: () => ({ copyPath: vi.fn(), copyBranchName: vi.fn() }),
}));
vi.mock("@/hooks/use-workspace-read-state", () => ({
  useWorkspaceReadState: () => ({ hasClearableAttention: false, canMarkUnread: false }),
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: (options: NonNullable<typeof mocks.keyboard>) => {
    mocks.keyboard = options;
  },
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/hooks/use-keyboard-shortcut-overrides", () => ({
  useKeyboardShortcutOverrides: () => ({ overrides: {} }),
}));
vi.mock("@/keyboard/keyboard-action-dispatcher-context", () => ({
  useKeyboardActionDispatcher: () => ({ dispatch: vi.fn() }),
}));
vi.mock("@/workspace-labels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/workspace-labels")>()),
  useWorkspaceLabelProjection: () => ({ hosts: [], labels: [], targetHost: undefined }),
}));
vi.mock("@/components/workspace-rename-modal", () => ({ WorkspaceRenameModal: () => null }));
vi.mock("@/components/sharing/share-manager-sheet", () => ({ ShareManagerSheet: () => null }));
vi.mock("@/components/sidebar/sidebar-workspace-menu", () => ({
  SidebarWorkspaceMenu: () => null,
}));
vi.mock("@/components/sidebar/sidebar-workspace-row-content", () => ({}));
vi.mock("@/components/sidebar/workspace-trailing", () => ({}));
vi.mock("@/screens/workspace/scripts/workspace-scripts-menu-pages", () => ({
  useWorkspaceScriptsMenuPages: () => ({ pages: [], trigger: null, needsAttention: false }),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: () => null,
  DropdownMenuSeparator: () => null,
  DropdownMenuItem: ({
    children,
    testID,
    onSelect,
    disabled,
  }: {
    children: ReactNode;
    testID: string;
    onSelect: () => void;
    disabled?: boolean;
  }) => (
    <button data-testid={testID} onClick={onSelect} disabled={disabled}>
      {children}
    </button>
  ),
}));

const SELECTION = { serverId: "host", workspaceId: "ws-super" };

const superWorkspace = normalizeWorkspaceDescriptor({
  id: "ws-super",
  projectId: "prj_super",
  projectDisplayName: "Super Workspaces",
  projectRootPath: "/data/worktrees/.super-workspaces",
  workspaceDirectory: "/data/worktrees/holy-gorilla",
  projectKind: "non_git",
  workspaceKind: "directory",
  superWorkspace: {
    members: ["app", "server"].map((name) => ({
      projectId: `prj_${name}`,
      name,
      worktreeRoot: `/data/worktrees/holy-gorilla/${name}`,
      branch: "holy-gorilla",
    })),
  },
  name: "holy-gorilla",
  status: "done",
  statusEnteredAt: null,
  activityAt: null,
  archivingAt: null,
  scripts: [],
});

const isolatedDirectory: WorkspaceDescriptor = {
  ...superWorkspace,
  superWorkspace: undefined,
  isolatedDirectory: { sourceDirectory: "/work/notes" },
};

function SidebarRow() {
  const { actions } = useSidebarWorkspaceRowActions({
    workspace: createSidebarWorkspaceEntry({ serverId: "host", workspace: mocks.workspace }),
    selected: true,
    canCopyBranchName: false,
    canPin: false,
    onToggleWorkspacePin: () => {},
  });
  return <button data-testid="sidebar-archive" onClick={actions.onArchive} />;
}

let contributions: readonly CommandCenterContribution[] = [];

function CommandCenterProbe() {
  contributions = useCommandCenterContributions().contributions;
  return null;
}

const headerActions = {
  ...SELECTION,
  currentBranchName: null,
  showWorkspaceSetup: false,
  importAgentDisabled: false,
  copyPathDisabled: false,
  onOpenImportSheet: () => {},
  onCopyWorkspacePath: () => {},
  onCopyBranchName: () => {},
  onOpenSetupTab: () => {},
};

/** Each shows its surface and returns what picks Archive on it. */
const entryPoints: Array<[string, () => () => void]> = [
  [
    "the sidebar row menu",
    () => {
      render(<SidebarRow />);
      return () => fireEvent.click(screen.getByTestId("sidebar-archive"));
    },
  ],
  [
    "the keyboard shortcut",
    () => {
      render(<SidebarRow />);
      expect(mocks.keyboard?.enabled).toBe(true);
      return () => mocks.keyboard?.handle();
    },
  ],
  [
    "the desktop header menu",
    () => {
      render(<WorkspaceHeaderMenuDesktop {...headerActions} />);
      return () => fireEvent.click(screen.getByTestId("workspace-archive-action"));
    },
  ],
  [
    "the compact header menu",
    () => {
      render(
        <WorkspaceHeaderMenuMobile
          {...headerActions}
          scripts={{} as Parameters<typeof WorkspaceHeaderMenuMobile>[0]["scripts"]}
          showCreateBrowserTab={false}
          onCreateBrowser={() => {}}
          onCreateSchedule={() => {}}
        />,
      );
      return () => fireEvent.click(screen.getByTestId("workspace-archive-action"));
    },
  ],
  [
    "the command center",
    () => {
      render(
        <CommandCenterProvider>
          <CommandCenterWorkspaceActions />
          <CommandCenterProbe />
        </CommandCenterProvider>,
      );
      const archive = contributions.find((entry) => entry.id.endsWith("workspace:archive"));
      if (!archive) throw new Error("The command center does not offer archiving");
      return () => void archive.run();
    },
  ],
];

beforeEach(async () => {
  vi.stubGlobal("React", React);
  mocks.workspace = superWorkspace;
  mocks.keyboard = null;
  mocks.confirmDialog.mockReset();
  mocks.archiveOptimistically.mockReset().mockResolvedValue(undefined);
  contributions = [];
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(entryPoints)("archiving a super workspace from %s", (_name, show) => {
  it("archives after a confirmation that names the projects", async () => {
    mocks.confirmDialog.mockResolvedValue(true);

    const archive = show();
    act(archive);

    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(1));
    expect(mocks.archiveOptimistically).toHaveBeenCalledWith(
      expect.objectContaining({ workspace: SELECTION }),
    );
    expect(mocks.confirmDialog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        destructive: true,
        message: expect.stringContaining("uncommitted changes: app, server"),
      }),
    );
  });

  it("does nothing when the confirmation is cancelled", async () => {
    mocks.confirmDialog.mockResolvedValue(false);

    const archive = show();
    // The async act settles the cancelled flow, so an archive it started would be recorded.
    await act(async () => archive());

    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
    expect(mocks.archiveOptimistically).not.toHaveBeenCalled();
  });
});

describe.each(entryPoints)("archiving an isolated directory from %s", (_name, show) => {
  it.each([true, false])(
    "asks about changes that were not applied (answer: %s)",
    async (answer) => {
      mocks.workspace = isolatedDirectory;
      mocks.confirmDialog.mockResolvedValue(answer);

      const archive = show();
      await act(async () => archive());

      expect(mocks.confirmDialog).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          destructive: true,
          message: expect.stringContaining("not applied to /work/notes are lost"),
        }),
      );
      expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(answer ? 1 : 0);
    },
  );
});
