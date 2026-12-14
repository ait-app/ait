// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import { useCheckoutGitActionsStore } from "@/git/actions-store";
import type { ParsedDiffFile } from "@/git/use-diff-query";
import { defaultChangesState, type ChangesState } from "@/panels/changes/state";
import { useSessionStore } from "@/stores/session-store";
import { ChangesSurface, DiffLayoutToggle, resolveDiffLayout } from "./diff-pane";

interface DocumentMode {
  kind: string;
  focusPath?: string;
  focusRequestId?: number;
  workspaceFileDragScope?: { serverId: string; workspaceId: string };
  onCopyPath: (path: string) => void;
  onCopyRelativePath: (path: string) => void;
  onReveal?: (path: string) => Promise<void>;
  revealTargetName?: string;
  onDownload: (path: string) => void;
  onDuplicate?: (path: string) => Promise<void>;
  onRevert?: (path: string, oldPath?: string) => void;
}

interface DocumentProps {
  files: ParsedDiffFile[];
  contentInsetBottom: number;
  collapseState: { paths: string[]; onChange: (paths: string[]) => void };
  displayPreferences: {
    layout: string;
    wrapLines: boolean;
    codeFontSize: number;
    monoFontFamily: string;
  };
  mode: DocumentMode;
}

const harness = vi.hoisted(() => ({
  compact: false,
  preferences: {
    layout: "unified" as "unified" | "split",
    wrapLines: false,
    hideWhitespace: false,
    inlineDiff: false,
  },
  updatePreferences: vi.fn(async (_updates: Record<string, unknown>) => undefined),
  workingDiff: {} as Record<string, unknown>,
  prStatus: {} as Record<string, unknown>,
  gitActions: {
    gitControl: { id: "control" },
    branchLabel: "",
    baseRefLabel: "",
    baseBranch: null as null | {
      selected: string | null;
      pending: boolean;
      onSelect: (branch: string) => void;
    },
  },
  desktopTargets: [] as Array<{ id: string; label: string; kind: string }>,
  document: null as unknown,
  workingDiffOptions: null as unknown,
  prStatusOptions: null as unknown,
  download: vi.fn(),
  openDesktopTarget: vi.fn(async (_input: Record<string, unknown>) => undefined),
  openExternalUrl: vi.fn(async (_url: string) => undefined),
  openWorkspacePullRequest: vi.fn(),
  openTab: vi.fn(),
  confirmDialog: vi.fn(async (_input: Record<string, unknown>) => true),
  setStringAsync: vi.fn(async (_text: string) => true),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));
vi.mock("lucide-react-native", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    AlignJustify: () => <span data-testid="icon-unified" />,
    ArrowRight: () => <span data-testid="icon-into-base" />,
    Columns2: () => <span data-testid="icon-split" />,
    ListChevronsDownUp: () => <span data-testid="icon-collapse-all" />,
    ListChevronsUpDown: () => <span data-testid="icon-expand-all" />,
    FileWarning: Icon,
    Maximize: Icon,
    Pilcrow: Icon,
    WrapText: Icon,
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: harness.setStringAsync }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useIsCompactFormFactor: () => harness.compact,
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { codeFontSize: 13, monoFontFamily: "Test Mono", pullRequestOpenLocation: "side" },
  }),
}));
vi.mock("@/hooks/use-changes-preferences", () => ({
  useChangesPreferences: () => ({
    preferences: harness.preferences,
    updatePreferences: harness.updatePreferences,
  }),
}));
vi.mock("@/hooks/use-file-download", () => ({ useFileDownload: () => harness.download }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => true }));
vi.mock("@/workspace/desktop-open-targets", () => ({
  openDesktopTarget: harness.openDesktopTarget,
  useDesktopOpenTargets: () => ({ targets: harness.desktopTargets }),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: harness.openExternalUrl }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: harness.confirmDialog }));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({
  openWorkspacePullRequest: harness.openWorkspacePullRequest,
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  FOCUSED_PANE_PLACEMENT: "focused-pane",
  useWorkspaceLayoutStore: (selector: (state: { openTab: unknown }) => unknown) =>
    selector({ openTab: harness.openTab }),
}));
vi.mock("@/git/use-working-diff", () => ({
  useWorkingDiff: (options: unknown) => {
    harness.workingDiffOptions = options;
    return harness.workingDiff;
  },
  usePublishWorkingDiffAttachment: () => undefined,
}));
vi.mock("@/git/use-pr-status-query", async () => {
  const { selectPrHintFromStatus } = await import("@/git/pr-hint");
  return {
    selectPrHintFromStatus,
    useCheckoutPrStatusQuery: (options: unknown) => {
      harness.prStatusOptions = options;
      return harness.prStatus;
    },
  };
});
vi.mock("@/git/use-actions", () => ({ useGitActions: () => harness.gitActions }));
vi.mock("@/git/diff-document", () => ({
  DiffDocument: (props: { files: ParsedDiffFile[] }) => {
    harness.document = props;
    return <div data-testid="diff-document">{props.files.map((file) => file.path).join(",")}</div>;
  },
}));
vi.mock("@/git/changed-files-tree", () => ({
  ChangedFilesTree: ({
    files,
    onSelectFile,
    collapsedFolderPaths,
    onCollapsedFolderPathsChange,
  }: {
    files: ParsedDiffFile[];
    onSelectFile: (path: string) => void;
    collapsedFolderPaths: string[];
    onCollapsedFolderPathsChange: (paths: string[]) => void;
  }) => (
    <div data-testid="changed-files-tree" data-collapsed={collapsedFolderPaths.join(",")}>
      {files.map((file) => (
        <button
          key={file.path}
          data-testid={`tree-file-${file.path}`}
          onClick={() => onSelectFile(file.path)}
        />
      ))}
      <button
        data-testid="tree-collapse-src"
        onClick={() => onCollapsedFolderPathsChange(["src"])}
      />
    </div>
  ),
}));
vi.mock("@/git/jump-to-file", () => ({
  JUMP_TO_FILE_CLEARANCE: 72,
  JumpToFile: ({ onSelectFile }: { onSelectFile: (path: string) => void }) => (
    <button data-testid="jump-to-file" onClick={() => onSelectFile("src/b.ts")} />
  ),
}));
vi.mock("@/git/commits-section/commits-section", () => ({
  CommitsSection: ({
    collapsed,
    onCommitPress,
    onCollapsedChange,
  }: {
    collapsed: boolean;
    onCommitPress: (sha: string) => void;
    onCollapsedChange: (collapsed: boolean) => void;
  }) => (
    <div data-testid="commits-section" data-collapsed={String(collapsed)}>
      <button data-testid="commit-abc" onClick={() => onCommitPress("abc123")} />
      <button data-testid="commits-expand" onClick={() => onCollapsedChange(false)} />
    </div>
  ),
}));
vi.mock("@/git/actions-split-button", () => ({
  GitActionsSplitButton: ({ menuOnly }: { menuOnly?: boolean }) => (
    <div data-testid="git-actions" data-menu-only={String(Boolean(menuOnly))} />
  ),
}));
vi.mock("@/components/branch-switcher", () => ({
  BranchSwitcher: ({
    currentBranchName,
    workspaceId,
  }: {
    currentBranchName: string | null;
    workspaceId: string;
  }) => (
    <div data-testid="changes-branch-switcher" data-workspace={workspaceId}>
      {currentBranchName}
    </div>
  ),
}));
vi.mock("@/git/base-branch-switcher", () => ({
  BaseBranchSwitcher: ({
    serverId: host,
    cwd: directory,
    selected,
    pending,
    onSelect,
  }: {
    serverId: string;
    cwd: string;
    selected: string | null;
    pending: boolean;
    onSelect: (branch: string) => void;
  }) => (
    <button
      data-testid="changes-base-branch-switcher"
      data-checkout={`${host}:${directory}`}
      data-pending={String(pending)}
      onClick={() => onSelect("develop")}
    >
      {selected}
    </button>
  ),
}));
vi.mock("@/components/tree-rail", () => ({
  TreeRail: ({
    children,
    width,
    onWidthChange,
    testID,
  }: {
    children: ReactNode;
    width: number;
    onWidthChange: (width: number) => void;
    testID: string;
  }) => (
    <div data-testid={testID} data-width={String(width)}>
      <button data-testid="tree-rail-resize" onClick={() => onWidthChange(310)} />
      {children}
    </div>
  ),
}));
vi.mock("@/review", () => ({
  ReviewCommentSheet: () => null,
  ReviewFeedbackAction: ({ bottomOffset, hasDiff }: { bottomOffset: number; hasDiff: boolean }) => (
    <div
      data-testid="review-feedback"
      data-bottom-offset={String(bottomOffset)}
      data-has-diff={String(hasDiff)}
    />
  ),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipContent: () => null,
  TooltipTrigger: ({
    asChild,
    children,
    testID,
    accessibilityLabel,
    accessibilityState,
    disabled,
    onPress,
  }: {
    asChild?: boolean;
    children: ReactNode | ((state: { hovered: boolean; pressed: boolean }) => ReactNode);
    testID?: string;
    accessibilityLabel?: string;
    accessibilityState?: { selected?: boolean };
    disabled?: boolean;
    onPress?: () => void;
  }) =>
    asChild ? (
      children
    ) : (
      <button
        data-testid={testID}
        aria-label={accessibilityLabel}
        aria-pressed={Boolean(accessibilityState?.selected)}
        disabled={Boolean(disabled)}
        onClick={onPress}
      >
        {typeof children === "function" ? children({ hovered: false, pressed: false }) : children}
      </button>
    ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuContent: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  DropdownMenuTrigger: ({
    children,
    testID,
    accessibilityLabel,
  }: {
    children: ReactNode | ((state: { hovered: boolean; pressed: boolean }) => ReactNode);
    testID: string;
    accessibilityLabel?: string;
  }) => (
    <button data-testid={testID} aria-label={accessibilityLabel}>
      {typeof children === "function" ? children({ hovered: false, pressed: false }) : children}
    </button>
  ),
  DropdownMenuItem: ({
    children,
    testID,
    onSelect,
    selected,
    description,
  }: {
    children: ReactNode;
    testID: string;
    onSelect: () => void;
    selected?: boolean;
    description?: string;
  }) => (
    <button data-testid={testID} data-selected={String(Boolean(selected))} onClick={onSelect}>
      {children}
      {description ? <span data-testid={`${testID}-description`}>{description}</span> : null}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
}));

const serverId = "server-1";
const cwd = "/repo";

function diffFile(path: string, additions: number, deletions: number): ParsedDiffFile {
  return { path, isNew: false, isDeleted: false, additions, deletions, hunks: [] };
}

const files = [diffFile("src/a.ts", 3, 1), diffFile("src/b.ts", 10, 4)];

function gitStatus(overrides: Record<string, unknown> = {}) {
  return {
    isGit: true,
    isDirty: true,
    remoteUrl: "git@gitlab.example.com:acme/repo.git",
    aheadBehind: { ahead: 0, behind: 0 },
    ...overrides,
  };
}

function workingDiff(overrides: Record<string, unknown> = {}) {
  return {
    status: gitStatus(),
    isStatusLoading: false,
    isGit: true,
    notGit: false,
    statusErrorMessage: null,
    currentBranchName: "feature",
    diffMode: "uncommitted",
    selectUncommitted: vi.fn(),
    selectBase: vi.fn(),
    files,
    diffPayloadError: null,
    diffTooLarge: false,
    isDiffLoading: false,
    reviewActions: { sheetEditor: null, onChangeEditorBody: vi.fn() },
    reviewAttachment: null,
    reviewFeedback: { clearance: 0, model: null, state: null },
    ...overrides,
  };
}

function prStatus(overrides: Record<string, unknown> = {}) {
  return {
    status: null,
    githubFeaturesEnabled: true,
    forge: "github",
    authState: "authenticated",
    payloadError: null,
    ...overrides,
  };
}

function seedSession(
  features: Record<string, boolean> = {},
  client: Record<string, unknown> | null = null,
) {
  useSessionStore.setState((state) => ({
    ...state,
    sessions: {
      [serverId]: {
        serverInfo: { features },
        client,
      } as unknown as (typeof state.sessions)[string],
    },
  }));
}

function seedWorkspaceDiffStat(diffStat: { additions: number; deletions: number }) {
  useSessionStore.setState((state) => ({
    ...state,
    sessions: {
      ...state.sessions,
      [serverId]: {
        ...state.sessions[serverId],
        workspaces: new Map([["workspace-1", { id: "workspace-1", diffStat }]]),
      } as unknown as (typeof state.sessions)[string],
    },
  }));
}

function toastApi(): ToastApi {
  return { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
}

function renderSurface(
  props: Partial<React.ComponentProps<typeof ChangesSurface>> = {},
  api: ToastApi = toastApi(),
) {
  const view = render(
    <ToastApiProvider api={api}>
      <ChangesSurface serverId={serverId} cwd={cwd} workspaceId="workspace-1" {...props} />
    </ToastApiProvider>,
  );
  return { ...view, api };
}

function documentProps(): DocumentProps {
  return harness.document as DocumentProps;
}

const initialGitActionsState = useCheckoutGitActionsStore.getState();

beforeEach(() => {
  vi.stubGlobal("React", React);
  harness.compact = false;
  harness.preferences = {
    layout: "unified",
    wrapLines: false,
    hideWhitespace: false,
    inlineDiff: false,
  };
  harness.workingDiff = workingDiff();
  harness.prStatus = prStatus();
  harness.gitActions = {
    gitControl: { id: "control" },
    branchLabel: "",
    baseRefLabel: "",
    baseBranch: null,
  };
  harness.desktopTargets = [];
  harness.document = null;
  seedSession();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useCheckoutGitActionsStore.setState(initialGitActionsState, true);
});

describe("resolveDiffLayout", () => {
  it("falls back to unified where the surface cannot show two columns", () => {
    expect(resolveDiffLayout("split", false)).toBe("unified");
    expect(resolveDiffLayout("split", true)).toBe("split");
    expect(resolveDiffLayout("unified", true)).toBe("unified");
  });
});

describe("DiffLayoutToggle", () => {
  it("offers the layout the diff is not in and reports a press", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <DiffLayoutToggle layout="unified" isMobile={false} testID="toggle" onToggle={onToggle} />,
    );

    expect(screen.getByLabelText("Switch to side-by-side diff")).toBeTruthy();
    expect(screen.getByTestId("icon-split")).toBeTruthy();
    fireEvent.click(screen.getByTestId("toggle"));
    expect(onToggle).toHaveBeenCalledOnce();

    rerender(<DiffLayoutToggle layout="split" isMobile testID="toggle" onToggle={onToggle} />);
    expect(screen.getByLabelText("Switch to unified diff")).toBeTruthy();
    expect(screen.getByTestId("icon-unified")).toBeTruthy();
  });
});

describe("ChangesSurface body states", () => {
  it("says it is checking the repository while the status loads", () => {
    harness.workingDiff = workingDiff({ isStatusLoading: true, isGit: false, status: null });
    renderSurface();

    expect(screen.getByText("Checking repository...")).toBeTruthy();
    expect(screen.queryByTestId("diff-document")).toBeNull();
    expect(screen.queryByTestId("changes-header")).toBeNull();
  });

  it("shows the status error instead of a diff", () => {
    harness.workingDiff = workingDiff({ statusErrorMessage: "git exploded", isGit: false });
    renderSurface();

    expect(screen.getByText("git exploded")).toBeTruthy();
    expect(screen.queryByTestId("diff-document")).toBeNull();
  });

  it("names a directory that is not a repository and offers no git toolbar", () => {
    harness.workingDiff = workingDiff({
      status: { isGit: false },
      isGit: false,
      notGit: true,
      files: [],
    });
    renderSurface();

    expect(screen.getByTestId("changes-not-git").textContent).toBe("Not a git repository");
    expect(screen.queryByTestId("changes-repository-header")).toBeNull();
    expect((harness.prStatusOptions as { enabled: boolean }).enabled).toBe(false);
  });

  it("holds back the diff stat and document while the diff loads", () => {
    harness.workingDiff = workingDiff({ isDiffLoading: true, files: [] });
    renderSurface();

    expect(screen.queryByTestId("diff-document")).toBeNull();
    expect(screen.queryByTestId("changes-selected-diff-stat")).toBeNull();
    expect(screen.queryByText("No changes to display")).toBeNull();
  });

  it("explains a diff too large to preview", () => {
    harness.workingDiff = workingDiff({ diffTooLarge: true, files: [] });
    renderSurface();

    expect(screen.getByText("This diff is too large to preview")).toBeTruthy();
    expect(screen.queryByTestId("diff-document")).toBeNull();
  });

  it("claims no +0 -0 for a diff too large to load when no matching total is known", () => {
    harness.workingDiff = workingDiff({ diffTooLarge: true, files: [], diffMode: "base" });
    seedWorkspaceDiffStat({ additions: 1_272_970, deletions: 400_295 });
    renderSurface();

    expect(screen.getByText("This diff is too large to preview")).toBeTruthy();
    // The tree is dirty, so the workspace total covers more than the committed comparison.
    expect(screen.queryByTestId("changes-selected-diff-stat")).toBeNull();
  });

  it("shows the workspace total for a committed diff too large to load on a clean tree", () => {
    harness.workingDiff = workingDiff({
      diffTooLarge: true,
      files: [],
      diffMode: "base",
      status: gitStatus({ isDirty: false, aheadBehind: { ahead: 3, behind: 0 } }),
    });
    seedWorkspaceDiffStat({ additions: 1_272_970, deletions: 400_295 });
    renderSurface();

    expect(screen.getByTestId("changes-selected-diff-stat").textContent).toBe("+1.3m-400.3k");
  });

  it("shows the workspace total for an uncommitted diff too large to load at the merge base", () => {
    harness.workingDiff = workingDiff({ diffTooLarge: true, files: [] });
    seedWorkspaceDiffStat({ additions: 1_272_970, deletions: 400_295 });
    renderSurface();

    expect(screen.getByTestId("changes-selected-diff-stat").textContent).toBe("+1.3m-400.3k");
  });

  it("shows the workspace total for all changes too large to load on a branch", () => {
    harness.workingDiff = workingDiff({
      diffTooLarge: true,
      files: [],
      diffMode: "all",
      status: gitStatus({ currentBranch: "feature", aheadBehind: { ahead: 3, behind: 0 } }),
    });
    seedWorkspaceDiffStat({ additions: 1_272_970, deletions: 400_295 });
    const first = renderSurface();
    expect(screen.getByTestId("changes-selected-diff-stat").textContent).toBe("+1.3m-400.3k");
    first.unmount();

    // The workspace total of a detached HEAD counts from HEAD, not from the base branch.
    for (const currentBranch of ["HEAD", null]) {
      harness.workingDiff = workingDiff({
        diffTooLarge: true,
        files: [],
        diffMode: "all",
        status: gitStatus({ currentBranch }),
      });
      const detached = renderSurface();
      expect(screen.queryByTestId("changes-selected-diff-stat")).toBeNull();
      detached.unmount();
    }
  });

  it("shows no stat for a diff too large to load while whitespace is hidden", () => {
    harness.preferences = { ...harness.preferences, hideWhitespace: true };
    harness.workingDiff = workingDiff({ diffTooLarge: true, files: [] });
    seedWorkspaceDiffStat({ additions: 1_272_970, deletions: 400_295 });
    renderSurface();

    expect(screen.queryByTestId("changes-selected-diff-stat")).toBeNull();
  });

  it("shows no stat for a diff too large to load without a workspace total", () => {
    harness.workingDiff = workingDiff({ diffTooLarge: true, files: [] });
    renderSurface();

    expect(screen.queryByTestId("changes-selected-diff-stat")).toBeNull();
  });

  it("shows the diff error from the host", () => {
    harness.workingDiff = workingDiff({ diffPayloadError: { message: "bad base ref" }, files: [] });
    renderSurface();

    expect(screen.getByText("bad base ref")).toBeTruthy();
  });

  it("renders the document with the files and the user's display preferences", () => {
    harness.preferences = { ...harness.preferences, layout: "split", wrapLines: true };
    renderSurface();

    expect(screen.getByTestId("diff-document").textContent).toBe("src/a.ts,src/b.ts");
    expect(documentProps().displayPreferences).toEqual({
      layout: "split",
      wrapLines: true,
      codeFontSize: 13,
      monoFontFamily: "Test Mono",
    });
    expect(screen.getByTestId("changes-selected-diff-stat").textContent).toBe("+13-5");
  });

  it("forces the unified layout on a compact form factor", () => {
    harness.compact = true;
    harness.preferences = { ...harness.preferences, layout: "split" };
    renderSurface();

    expect(documentProps().displayPreferences.layout).toBe("unified");
    expect(screen.queryByTestId("changes-toggle-layout")).toBeNull();
  });

  it("passes the whitespace preference and enabled flag to the diff query", () => {
    harness.preferences = { ...harness.preferences, hideWhitespace: true };
    renderSurface({ enabled: false, workspaceId: null });

    expect(harness.workingDiffOptions).toEqual({
      presentation: "combined",
      serverId,
      workspaceId: undefined,
      cwd,
      ignoreWhitespace: true,
      enabled: false,
    });
    expect(documentProps().mode.workspaceFileDragScope).toBeUndefined();
  });
});

describe("ChangesSurface empty state", () => {
  it("offers the uncommitted changes when the committed comparison is empty but the tree is dirty", () => {
    const selectUncommitted = vi.fn();
    harness.workingDiff = workingDiff({ files: [], diffMode: "base", selectUncommitted });
    renderSurface();

    expect(screen.getByText("No changes to display")).toBeTruthy();
    const action = screen.getByTestId("changes-empty-switch-mode");
    expect(action.textContent).toBe("See uncommitted changes");
    fireEvent.click(action);
    expect(selectUncommitted).toHaveBeenCalledOnce();
  });

  it("offers the committed changes when nothing is uncommitted but the branch is ahead", () => {
    const selectBase = vi.fn();
    harness.workingDiff = workingDiff({
      files: [],
      status: gitStatus({ isDirty: false, aheadBehind: { ahead: 2, behind: 0 } }),
      selectBase,
    });
    renderSurface();

    const action = screen.getByTestId("changes-empty-switch-mode");
    expect(action.textContent).toBe("See committed changes");
    fireEvent.click(action);
    expect(selectBase).toHaveBeenCalledOnce();
  });

  it("offers no other comparison when the other one is empty too", () => {
    harness.workingDiff = workingDiff({ files: [], status: gitStatus({ isDirty: false }) });
    renderSurface();

    expect(screen.getByText("No changes to display")).toBeTruthy();
    expect(screen.queryByTestId("changes-empty-switch-mode")).toBeNull();
  });

  it("offers no other comparison when all changes are empty", () => {
    harness.workingDiff = workingDiff({
      files: [],
      diffMode: "all",
      status: gitStatus({ aheadBehind: { ahead: 2, behind: 0 } }),
    });
    renderSurface();

    expect(screen.getByText("No changes to display")).toBeTruthy();
    expect(screen.queryByTestId("changes-empty-switch-mode")).toBeNull();
  });

  it("offers no other comparison while whitespace is hidden, since the filter may be why it is empty", () => {
    harness.preferences = { ...harness.preferences, hideWhitespace: true };
    harness.workingDiff = workingDiff({ files: [], diffMode: "base" });
    renderSurface();

    expect(screen.queryByTestId("changes-empty-switch-mode")).toBeNull();
  });
});

describe("ChangesSurface comparison toolbar", () => {
  it("lists all changes first, against the base branch, and selects it", () => {
    const selectAll = vi.fn();
    harness.gitActions = { ...harness.gitActions, branchLabel: "feature", baseRefLabel: "main" };
    harness.workingDiff = workingDiff({ diffMode: "all", selectAll });
    renderSurface();

    expect(screen.getByTestId("changes-diff-status-trigger").textContent).toBe("All");
    const items = screen
      .getAllByTestId(/^changes-diff-mode-[a-z]+$/)
      .map((item) => [item.dataset.testid, item.dataset.selected]);
    expect(items).toEqual([
      ["changes-diff-mode-all", "true"],
      ["changes-diff-mode-uncommitted", "false"],
      ["changes-diff-mode-committed", "false"],
    ]);
    expect(screen.getByTestId("changes-diff-mode-all-description").textContent).toBe(
      "feature -> main",
    );

    fireEvent.click(screen.getByTestId("changes-diff-mode-all"));
    expect(selectAll).toHaveBeenCalledOnce();
  });

  it("labels the trigger with the comparison in force and switches on selection", () => {
    const selectUncommitted = vi.fn();
    const selectBase = vi.fn();
    harness.gitActions = { ...harness.gitActions, branchLabel: "feature", baseRefLabel: "main" };
    harness.workingDiff = workingDiff({ selectUncommitted, selectBase });
    renderSurface();

    expect(screen.getByTestId("changes-diff-status-trigger").textContent).toBe("Uncommitted");
    // COMPAT(checkoutDiffAll): added in v0.3.17, remove after 2027-03-14 with the gate.
    expect(screen.queryByTestId("changes-diff-mode-all")).toBeNull();
    expect(screen.getByTestId("changes-diff-mode-uncommitted").dataset.selected).toBe("true");
    expect(screen.getByTestId("changes-diff-mode-committed-description").textContent).toBe(
      "feature -> main",
    );

    fireEvent.click(screen.getByTestId("changes-diff-mode-committed"));
    fireEvent.click(screen.getByTestId("changes-diff-mode-uncommitted"));
    expect(selectBase).toHaveBeenCalledOnce();
    expect(selectUncommitted).toHaveBeenCalledOnce();
  });

  it("drops the branch description when the branch is its own base", () => {
    harness.gitActions = { ...harness.gitActions, branchLabel: "main", baseRefLabel: "main" };
    harness.workingDiff = workingDiff({ diffMode: "base" });
    renderSurface();

    expect(screen.getByTestId("changes-diff-status-trigger").textContent).toBe("Committed");
    expect(screen.getByTestId("changes-diff-mode-committed").dataset.selected).toBe("true");
    expect(screen.queryByTestId("changes-diff-mode-committed-description")).toBeNull();
  });

  it("toggles each diff preference from the options menu", () => {
    renderSurface();

    expect(screen.getByTestId("changes-toggle-whitespace").textContent).toBe("Hide whitespace");
    expect(screen.getByTestId("changes-toggle-wrap-lines").textContent).toBe("Wrap long lines");
    fireEvent.click(screen.getByTestId("changes-toggle-whitespace"));
    fireEvent.click(screen.getByTestId("changes-toggle-wrap-lines"));
    fireEvent.click(screen.getByTestId("changes-toggle-layout"));
    fireEvent.click(screen.getByTestId("changes-toggle-inline-diff"));

    expect(harness.updatePreferences.mock.calls.map(([updates]) => updates)).toEqual([
      { hideWhitespace: true },
      { wrapLines: true },
      { layout: "split" },
      { inlineDiff: true },
    ]);
  });

  it("names the opposite action once a preference is on", () => {
    harness.preferences = {
      layout: "split",
      wrapLines: true,
      hideWhitespace: true,
      inlineDiff: true,
    };
    renderSurface();

    expect(screen.getByTestId("changes-toggle-whitespace").textContent).toBe("Show whitespace");
    expect(screen.getByTestId("changes-toggle-wrap-lines").textContent).toBe("Scroll long lines");
    expect(screen.getByTestId("changes-toggle-layout").dataset.selected).toBe("true");
    expect(screen.getByTestId("changes-toggle-inline-diff").dataset.selected).toBe("true");
    fireEvent.click(screen.getByTestId("changes-toggle-layout"));
    expect(harness.updatePreferences).toHaveBeenCalledWith({ layout: "unified" });
  });

  it("collapses every file, then offers to expand them", () => {
    const onStateChange = vi.fn();
    const { rerender, api } = renderSurface({ onStateChange });

    expect(screen.getByTestId("changes-toggle-collapse-all").textContent).toBe(
      "Collapse all files",
    );
    fireEvent.click(screen.getByTestId("changes-toggle-collapse-all"));
    expect(onStateChange).toHaveBeenLastCalledWith({
      ...defaultChangesState,
      collapsedFilePaths: ["src/a.ts", "src/b.ts"],
    });

    const collapsed: ChangesState = {
      ...defaultChangesState,
      collapsedFilePaths: ["src/a.ts", "src/b.ts"],
    };
    rerender(
      <ToastApiProvider api={api}>
        <ChangesSurface
          serverId={serverId}
          cwd={cwd}
          workspaceId="workspace-1"
          state={collapsed}
          onStateChange={onStateChange}
        />
      </ToastApiProvider>,
    );
    expect(documentProps().collapseState.paths).toEqual(["src/a.ts", "src/b.ts"]);
    expect(screen.getByTestId("changes-toggle-collapse-all").textContent).toBe("Expand all files");
    fireEvent.click(screen.getByTestId("changes-toggle-collapse-all"));
    expect(onStateChange).toHaveBeenLastCalledWith({ ...collapsed, collapsedFilePaths: [] });
  });

  it("offers no collapse action without changed files", () => {
    harness.workingDiff = workingDiff({ files: [] });
    renderSurface();

    expect(screen.queryByTestId("changes-toggle-collapse-all")).toBeNull();
    expect(screen.queryByTestId("changes-toggle-tree")).toBeNull();
  });

  it("stores a file collapsed from the document in the pane state", () => {
    const onStateChange = vi.fn();
    renderSurface({ onStateChange });

    act(() => documentProps().collapseState.onChange(["src/b.ts"]));

    expect(onStateChange).toHaveBeenCalledWith({
      ...defaultChangesState,
      collapsedFilePaths: ["src/b.ts"],
    });
  });
});

describe("ChangesSurface refresh", () => {
  it("offers no refresh on a host that does not support it", () => {
    renderSurface();

    expect(screen.queryByTestId("changes-refresh")).toBeNull();
  });

  it("refreshes the checkout and reports a failure", async () => {
    seedSession({ checkoutRefresh: true });
    const refresh = vi.fn(async () => {
      throw new Error("remote unreachable");
    });
    useCheckoutGitActionsStore.setState({ refresh });
    const { api } = renderSurface();

    const button = screen.getByTestId("changes-refresh");
    expect(button.getAttribute("aria-label")).toBe("Refresh");
    fireEvent.click(button);

    expect(refresh).toHaveBeenCalledWith({ serverId, cwd });
    await waitFor(() => expect(api.error).toHaveBeenCalledWith("remote unreachable"));
  });

  it("falls back to a generic message when the refresh fails without an error", async () => {
    seedSession({ checkoutRefresh: true });
    useCheckoutGitActionsStore.setState({ refresh: vi.fn(() => Promise.reject("nope")) });
    const { api } = renderSurface();

    fireEvent.click(screen.getByTestId("changes-refresh"));

    await waitFor(() => expect(api.error).toHaveBeenCalledWith("Failed to refresh git state."));
  });

  it("disables the button while a refresh is running", () => {
    seedSession({ checkoutRefresh: true });
    const refresh = vi.fn(async () => undefined);
    useCheckoutGitActionsStore.setState({ refresh, getStatus: () => "pending" });
    renderSurface();

    const button = screen.getByTestId("changes-refresh") as HTMLButtonElement;
    expect(button.getAttribute("aria-label")).toBe("Refreshing");
    expect(button.disabled).toBe(true);
  });
});

describe("ChangesSurface repository toolbar", () => {
  it("shows the branch and, on desktop, leaves git actions to the workspace header", () => {
    renderSurface();

    const switcher = screen.getByTestId("changes-branch-switcher");
    expect(switcher.textContent).toBe("feature");
    expect(switcher.dataset.workspace).toBe("workspace-1");
    expect(screen.queryByTestId("git-actions")).toBeNull();
    expect(screen.queryByTestId("changes-open-pull-request")).toBeNull();
  });

  it("offers the base branch after the current one and hands the pick to the checkout", () => {
    const onSelect = vi.fn();
    harness.gitActions = {
      ...harness.gitActions,
      baseBranch: { selected: "main", pending: true, onSelect },
    };
    renderSurface();
    const current = screen.getByTestId("changes-branch-switcher");
    const arrow = screen.getByTestId("icon-into-base");
    const base = screen.getByTestId("changes-base-branch-switcher");

    expect(base.textContent).toBe("main");
    expect(base.dataset.checkout).toBe(`${serverId}:${cwd}`);
    expect(base.dataset.pending).toBe("true");
    expect(current.compareDocumentPosition(arrow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(arrow.compareDocumentPosition(base) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(base);

    expect(onSelect).toHaveBeenCalledWith("develop");
  });

  it("offers no base branch on a host that cannot record one", () => {
    renderSurface();

    expect(screen.queryByTestId("changes-base-branch-switcher")).toBeNull();
    expect(screen.queryByTestId("icon-into-base")).toBeNull();
  });

  it("draws no arrow from a detached HEAD, which has no branch to start it", () => {
    harness.gitActions = {
      ...harness.gitActions,
      baseBranch: { selected: "main", pending: false, onSelect: vi.fn() },
    };
    harness.workingDiff = workingDiff({ currentBranchName: null });
    renderSurface();

    expect(screen.getByTestId("changes-base-branch-switcher").textContent).toBe("main");
    expect(screen.queryByTestId("icon-into-base")).toBeNull();
  });

  it("keeps the base branch in the tree presentation's sidebar header", () => {
    harness.gitActions = {
      ...harness.gitActions,
      baseBranch: { selected: "main", pending: false, onSelect: vi.fn() },
    };
    renderSurface({ presentation: "tree" });

    expect(screen.getByTestId("changes-base-branch-switcher").textContent).toBe("main");
  });

  it("puts the git actions menu in the compact toolbar and keys the branch switcher by cwd without a workspace", () => {
    harness.compact = true;
    renderSurface({ workspaceId: null });

    expect(screen.getByTestId("git-actions").dataset.menuOnly).toBe("true");
    expect(screen.getByTestId("changes-branch-switcher").dataset.workspace).toBe(cwd);
  });

  it("links the pull request, opening it in the app or on the forge", () => {
    harness.prStatus = prStatus({
      status: { url: "https://github.com/acme/repo/pull/42", state: "open", isMerged: false },
    });
    renderSurface();

    const link = screen.getByTestId("changes-open-pull-request");
    expect(link.textContent).toBe("#42");
    expect(link.getAttribute("aria-label")).toBe("Pull request #42");
    fireEvent.click(link);
    expect(harness.openWorkspacePullRequest).toHaveBeenCalledWith({
      isCompact: false,
      workspaceKey: expect.stringContaining("workspace-1"),
      checkout: { serverId, cwd, isGit: true },
      destination: "side",
    });

    const external = screen.getByTestId("changes-open-pull-request-external");
    expect(external.getAttribute("aria-label")).toBe("Open on GitHub");
    fireEvent.click(external);
    expect(harness.openExternalUrl).toHaveBeenCalledWith("https://github.com/acme/repo/pull/42");
  });

  it("shows a pull request error only when forge features are on", () => {
    harness.prStatus = prStatus({ payloadError: { message: "rate limited" } });
    const { unmount } = renderSurface();
    expect(screen.getByText("rate limited")).toBeTruthy();
    unmount();

    harness.prStatus = prStatus({
      payloadError: { message: "rate limited" },
      githubFeaturesEnabled: false,
    });
    renderSurface();
    expect(screen.queryByText("rate limited")).toBeNull();
  });
});

describe("ChangesSurface forge setup callout", () => {
  it("stays hidden for an authenticated forge", () => {
    renderSurface();

    expect(screen.queryByTestId("forge-setup-callout")).toBeNull();
  });

  it("asks for the CLI when it is missing", () => {
    harness.prStatus = prStatus({ authState: "cli_missing" });
    renderSurface();

    expect(screen.getByTestId("forge-setup-callout").textContent).toBe(
      "Install the gh CLI to use GitHub features.",
    );
  });

  it("gives the sign-in command for the remote's host", () => {
    seedSession({ forgeProviders: true });
    harness.prStatus = prStatus({ forge: "gitlab", authState: "unauthenticated" });
    renderSurface();

    const callout = screen.getByTestId("forge-setup-callout").textContent ?? "";
    expect(callout).toContain("gitlab.example.com");
    expect(callout).toMatch(/^Run glab auth login .* to use GitLab features\.$/);
  });

  it("offers nothing for a non-GitHub forge the host cannot drive", () => {
    harness.prStatus = prStatus({ forge: "gitlab", authState: "unauthenticated" });
    renderSurface();

    expect(screen.queryByTestId("forge-setup-callout")).toBeNull();
  });
});

describe("ChangesSurface tree", () => {
  it("opens and closes the tree rail from the toolbar and remembers its width", () => {
    const onStateChange = vi.fn();
    const { rerender, api } = renderSurface({ onStateChange });

    expect(screen.queryByTestId("changes-tree-rail")).toBeNull();
    fireEvent.click(screen.getByTestId("changes-toggle-tree"));
    expect(onStateChange).toHaveBeenLastCalledWith({ ...defaultChangesState, treeVisible: true });

    const open: ChangesState = { ...defaultChangesState, treeVisible: true };
    rerender(
      <ToastApiProvider api={api}>
        <ChangesSurface
          serverId={serverId}
          cwd={cwd}
          workspaceId="workspace-1"
          state={open}
          onStateChange={onStateChange}
        />
      </ToastApiProvider>,
    );
    expect(screen.getByTestId("changes-tree-rail").dataset.width).toBe("220");
    expect(screen.getByTestId("diff-document")).toBeTruthy();

    fireEvent.click(screen.getByTestId("tree-rail-resize"));
    expect(onStateChange).toHaveBeenLastCalledWith({ ...open, treeWidth: 310 });
    fireEvent.click(screen.getByTestId("tree-collapse-src"));
    expect(onStateChange).toHaveBeenLastCalledWith({ ...open, collapsedFolderPaths: ["src"] });
  });

  it("focuses the document on a file chosen in the tree, newest request winning", () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    renderSurface({
      state: { ...defaultChangesState, treeVisible: true, treeWidth: 280 },
      focusPath: "src/a.ts",
      focusRequestId: 9_000,
    });

    expect(screen.getByTestId("changes-tree-rail").dataset.width).toBe("280");
    expect(documentProps().mode.focusPath).toBe("src/a.ts");
    expect(documentProps().mode.focusRequestId).toBe(9_000);

    // An older local request does not displace a newer external one.
    fireEvent.click(screen.getByTestId("tree-file-src/b.ts"));
    expect(documentProps().mode.focusPath).toBe("src/a.ts");

    vi.mocked(Date.now).mockReturnValue(12_000);
    fireEvent.click(screen.getByTestId("tree-file-src/b.ts"));
    expect(documentProps().mode.focusPath).toBe("src/b.ts");
    expect(documentProps().mode.focusRequestId).toBe(12_000);

    // Two selections inside one millisecond still produce a new request.
    fireEvent.click(screen.getByTestId("tree-file-src/a.ts"));
    expect(documentProps().mode.focusPath).toBe("src/a.ts");
    expect(documentProps().mode.focusRequestId).toBe(12_001);
  });

  it("shows only the tree in the tree presentation and hands a selection to the host", () => {
    const onSelectDiffFile = vi.fn();
    renderSurface({ presentation: "tree", onSelectDiffFile });

    expect(screen.getByTestId("changed-files-tree")).toBeTruthy();
    expect(screen.queryByTestId("diff-document")).toBeNull();
    fireEvent.click(screen.getByTestId("tree-file-src/b.ts"));
    expect(onSelectDiffFile).toHaveBeenCalledWith("src/b.ts");

    fireEvent.click(screen.getByTestId("changes-open-tab"));
    expect(harness.openTab).toHaveBeenCalledWith({
      workspaceKey: expect.stringContaining("workspace-1"),
      target: { kind: "working_diff" },
      intent: "reveal",
      placement: "focused-pane",
    });
  });

  it("falls back to the empty state in the tree presentation when nothing changed", () => {
    harness.workingDiff = workingDiff({ files: [], status: gitStatus({ isDirty: false }) });
    renderSurface({ presentation: "tree" });

    expect(screen.queryByTestId("changed-files-tree")).toBeNull();
    expect(screen.getByText("No changes to display")).toBeTruthy();
    expect(screen.getByTestId("review-feedback").dataset.hasDiff).toBe("false");
  });

  it("does not open a diff tab from a compact tree", () => {
    harness.compact = true;
    renderSurface({ presentation: "tree" });

    fireEvent.click(screen.getByTestId("changes-open-tab"));

    expect(harness.openTab).not.toHaveBeenCalled();
    expect(screen.queryByTestId("changes-toggle-inline-diff")).toBeNull();
  });
});

describe("ChangesSurface diff presentation", () => {
  it("shows the diff with icon toggles and neither repository toolbar nor commits", () => {
    seedSession({ checkoutRefresh: true });
    renderSurface({ presentation: "diff" });

    expect(screen.getByTestId("diff-document")).toBeTruthy();
    expect(screen.queryByTestId("changes-repository-header")).toBeNull();
    expect(screen.queryByTestId("changes-diff-status-trigger")).toBeNull();
    expect(screen.queryByTestId("commits-section")).toBeNull();
    expect(screen.queryByTestId("changes-options-menu")).toBeNull();
    expect(screen.getByTestId("changes-refresh")).toBeTruthy();

    expect(screen.getByTestId("changes-toggle-collapse-all").getAttribute("aria-label")).toBe(
      "Collapse all files",
    );
    expect(screen.getByTestId("icon-collapse-all")).toBeTruthy();
    expect(screen.getByTestId("changes-toggle-layout").getAttribute("aria-label")).toBe(
      "Switch to side-by-side diff",
    );
    fireEvent.click(screen.getByTestId("changes-toggle-whitespace"));
    fireEvent.click(screen.getByTestId("changes-toggle-wrap-lines"));
    fireEvent.click(screen.getByTestId("changes-toggle-layout"));
    expect(harness.updatePreferences.mock.calls.map(([updates]) => updates)).toEqual([
      { hideWhitespace: true },
      { wrapLines: true },
      { layout: "split" },
    ]);
  });

  it("marks the active toggles and offers the opposite actions", () => {
    harness.preferences = {
      layout: "split",
      wrapLines: true,
      hideWhitespace: true,
      inlineDiff: false,
    };
    renderSurface({
      presentation: "diff",
      state: { ...defaultChangesState, collapsedFilePaths: ["src/a.ts", "src/b.ts"] },
    });

    const collapse = screen.getByTestId("changes-toggle-collapse-all");
    expect(collapse.getAttribute("aria-label")).toBe("Expand all files");
    expect(screen.getByTestId("icon-expand-all")).toBeTruthy();
    const layout = screen.getByTestId("changes-toggle-layout");
    expect(layout.getAttribute("aria-label")).toBe("Switch to unified diff");
    expect(layout.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("changes-toggle-whitespace").getAttribute("aria-label")).toBe(
      "Show whitespace",
    );
    expect(screen.getByTestId("changes-toggle-wrap-lines").getAttribute("aria-label")).toBe(
      "Scroll long lines",
    );
  });
});

describe("ChangesSurface commits", () => {
  it("opens a commit in a tab and stores the section's collapsed state", () => {
    const onStateChange = vi.fn();
    renderSurface({ onStateChange });

    expect(screen.getByTestId("commits-section").dataset.collapsed).toBe("true");
    fireEvent.click(screen.getByTestId("commit-abc"));
    expect(harness.openTab).toHaveBeenCalledWith({
      workspaceKey: expect.stringContaining("workspace-1"),
      target: { kind: "commit_diff", sha: "abc123" },
      intent: "reveal",
      placement: "focused-pane",
    });

    fireEvent.click(screen.getByTestId("commits-expand"));
    expect(onStateChange).toHaveBeenCalledWith({ ...defaultChangesState, commitsCollapsed: false });
  });
});

describe("ChangesSurface jump to file", () => {
  it("floats over a compact combined diff and reserves room under the content", () => {
    harness.compact = true;
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    renderSurface();

    expect(screen.getByTestId("review-feedback").dataset.bottomOffset).toBe("72");
    expect(documentProps().contentInsetBottom).toBeGreaterThanOrEqual(72);
    fireEvent.click(screen.getByTestId("jump-to-file"));
    expect(documentProps().mode.focusPath).toBe("src/b.ts");
  });

  it("is not offered on desktop, in the diff presentation, or without a loaded diff", () => {
    renderSurface();
    expect(screen.queryByTestId("jump-to-file")).toBeNull();
    expect(screen.getByTestId("review-feedback").dataset.bottomOffset).toBe("0");
    cleanup();

    harness.compact = true;
    renderSurface({ presentation: "diff" });
    expect(screen.queryByTestId("jump-to-file")).toBeNull();
    cleanup();

    harness.workingDiff = workingDiff({ files: [], isDiffLoading: true });
    renderSurface();
    expect(screen.queryByTestId("jump-to-file")).toBeNull();
  });
});

describe("ChangesSurface file actions", () => {
  it("copies the absolute and the relative path", () => {
    renderSurface();

    documentProps().mode.onCopyPath("src/a.ts");
    documentProps().mode.onCopyRelativePath("src/a.ts");

    expect(harness.setStringAsync.mock.calls).toEqual([["/repo/src/a.ts"], ["src/a.ts"]]);
  });

  it("downloads a file under its base name", () => {
    renderSurface();

    documentProps().mode.onDownload("src/nested/a.ts");

    expect(harness.download).toHaveBeenCalledWith({ fileName: "a.ts", path: "src/nested/a.ts" });
  });

  it("offers reveal only with a file manager and reports a failed reveal", async () => {
    const first = renderSurface();
    expect(documentProps().mode.onReveal).toBeUndefined();
    first.unmount();

    harness.desktopTargets = [
      { id: "vscode", label: "VS Code", kind: "editor" },
      { id: "finder", label: "Finder", kind: "file-manager" },
    ];
    const { api } = renderSurface();
    expect(documentProps().mode.revealTargetName).toBe("Finder");

    await documentProps().mode.onReveal?.("src/a.ts");
    expect(harness.openDesktopTarget).toHaveBeenCalledWith({
      editorId: "finder",
      workspacePath: cwd,
      filePath: "/repo/src/a.ts",
    });

    harness.openDesktopTarget.mockRejectedValueOnce(new Error("no such file"));
    await documentProps().mode.onReveal?.("src/a.ts");
    expect(api.error).toHaveBeenLastCalledWith("no such file");

    harness.openDesktopTarget.mockRejectedValueOnce("boom");
    await documentProps().mode.onReveal?.("src/a.ts");
    expect(api.error).toHaveBeenLastCalledWith("Failed to reveal entry");
  });

  it("offers duplicate only on a host that supports it and reports why it failed", async () => {
    const first = renderSurface();
    expect(documentProps().mode.onDuplicate).toBeUndefined();
    first.unmount();

    const duplicateFileEntry = vi.fn(async (_input: { cwd: string; path: string }) => ({
      success: true as boolean,
      error: null as string | null,
    }));
    seedSession({ fsEntryDuplicate: true }, { duplicateFileEntry });
    const { api } = renderSurface();

    await documentProps().mode.onDuplicate?.("src/a.ts");
    expect(duplicateFileEntry).toHaveBeenCalledWith({ cwd, path: "src/a.ts" });
    expect(api.error).not.toHaveBeenCalled();

    duplicateFileEntry.mockResolvedValueOnce({ success: false, error: "name taken" });
    await documentProps().mode.onDuplicate?.("src/a.ts");
    expect(api.error).toHaveBeenLastCalledWith("name taken");

    duplicateFileEntry.mockResolvedValueOnce({ success: false, error: null });
    await documentProps().mode.onDuplicate?.("src/a.ts");
    expect(api.error).toHaveBeenLastCalledWith("Failed to duplicate entry");

    duplicateFileEntry.mockRejectedValueOnce(new Error("socket closed"));
    await documentProps().mode.onDuplicate?.("src/a.ts");
    expect(api.error).toHaveBeenLastCalledWith("socket closed");
  });

  it("does nothing when asked to duplicate without a connected client", async () => {
    seedSession({ fsEntryDuplicate: true }, null);
    const { api } = renderSurface();

    await documentProps().mode.onDuplicate?.("src/a.ts");

    expect(api.error).not.toHaveBeenCalled();
  });
});

describe("ChangesSurface discard", () => {
  it("is offered only for uncommitted changes on a host that supports it", () => {
    const first = renderSurface();
    expect(documentProps().mode.onRevert).toBeUndefined();
    first.unmount();

    seedSession({ checkoutDiscardChanges: true });
    for (const diffMode of ["base", "all"]) {
      harness.workingDiff = workingDiff({ diffMode });
      const committed = renderSurface();
      expect(documentProps().mode.onRevert).toBeUndefined();
      committed.unmount();
    }

    harness.workingDiff = workingDiff();
    renderSurface();
    expect(documentProps().mode.onRevert).toBeTypeOf("function");
  });

  it("discards a renamed file at both paths after the user confirms", async () => {
    seedSession({ checkoutDiscardChanges: true });
    const discardChanges = vi.fn(async () => undefined);
    useCheckoutGitActionsStore.setState({ discardChanges });
    renderSurface();

    documentProps().mode.onRevert?.("src/new.ts", "src/old.ts");

    await waitFor(() =>
      expect(discardChanges).toHaveBeenCalledWith({
        serverId,
        cwd,
        paths: ["src/new.ts", "src/old.ts"],
      }),
    );
    expect(harness.confirmDialog).toHaveBeenCalledWith({
      title: "Discard changes?",
      message: 'Changes to "src/new.ts" will be permanently discarded.',
      confirmLabel: "Discard",
      cancelLabel: "Cancel",
      destructive: true,
    });
  });

  it("keeps the changes when the user cancels", async () => {
    seedSession({ checkoutDiscardChanges: true });
    const discardChanges = vi.fn(async () => undefined);
    useCheckoutGitActionsStore.setState({ discardChanges });
    harness.confirmDialog.mockResolvedValueOnce(false);
    renderSurface();

    documentProps().mode.onRevert?.("src/a.ts");

    await waitFor(() => expect(harness.confirmDialog).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(discardChanges).not.toHaveBeenCalled();
  });

  it("reports a failed discard", async () => {
    seedSession({ checkoutDiscardChanges: true });
    const discardChanges = vi.fn(async () => {
      throw new Error("index locked");
    });
    useCheckoutGitActionsStore.setState({ discardChanges });
    const { api } = renderSurface();

    documentProps().mode.onRevert?.("src/a.ts");
    await waitFor(() => expect(api.error).toHaveBeenCalledWith("index locked"));
    expect(discardChanges).toHaveBeenCalledWith({ serverId, cwd, paths: ["src/a.ts"] });

    discardChanges.mockImplementationOnce(() => Promise.reject("nope"));
    documentProps().mode.onRevert?.("src/a.ts");
    await waitFor(() => expect(api.error).toHaveBeenLastCalledWith("Failed to discard changes"));
  });
});

describe("ChangesSurface context menu", () => {
  it("suppresses the browser's context menu over the pane", () => {
    renderSurface();
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });

    screen.getByTestId("diff-document").dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });
});
