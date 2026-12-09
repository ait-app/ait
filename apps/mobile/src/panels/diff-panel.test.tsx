/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelDescriptor } from "@/panels/panel-registry";
import { defaultChangesState } from "@/panels/changes/state";

interface SurfaceProps {
  serverId: string;
  workspaceId: string;
  cwd: string;
  enabled: boolean;
  presentation: string;
  focusPath?: string;
  focusRequestId?: number;
  onSelectDiffFile?: (path: string) => void;
  onOpenFile: (path: string) => void;
  onOpenToSide?: (path: string) => void;
  onAddToChat?: (path: string) => void;
  state: unknown;
  onStateChange: (state: unknown) => void;
}

interface DocumentProps {
  files: unknown[];
  displayPreferences: {
    layout: string;
    wrapLines: boolean;
    codeFontSize: number;
    monoFontFamily: string;
  };
  mode: { kind: string };
}

const h = vi.hoisted(() => ({
  web: true,
  compact: false,
  active: true,
  cwd: "/repo" as string | null,
  pane: null as unknown,
  preferences: { layout: "split", wrapLines: true, hideWhitespace: false, inlineDiff: false },
  updatePreferences: null as unknown as (patch: unknown) => Promise<void>,
  canAddToChat: true,
  addFile: null as unknown as (path: string) => void,
  commit: {
    files: [] as unknown[],
    isLoading: false,
    error: null as Error | null,
    capabilityMissing: false,
  },
  commitInput: null as unknown,
  surface: null as unknown,
  document: null as unknown,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/hooks/use-retained-panel-active", () => ({
  useRetainedPanelActive: () => h.active,
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  get isWeb() {
    return h.web;
  },
}));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  PaneContentToolbar: (props: { children: ReactNode; testID: string }) => (
    <div data-testid={props.testID}>{props.children}</div>
  ),
}));
vi.mock("@/git/diff-document", () => ({
  DiffDocument: (props: unknown) => {
    h.document = props;
    return <div data-testid="diff-document" />;
  },
}));
vi.mock("@/git/diff-pane", () => ({
  ChangesSurface: (props: unknown) => {
    h.surface = props;
    return <div data-testid="changes-surface" />;
  },
  DiffLayoutToggle: (props: {
    layout: string;
    isMobile: boolean;
    testID: string;
    onToggle: () => void;
  }) => (
    <button
      type="button"
      data-testid={props.testID}
      data-layout={props.layout}
      data-mobile={String(props.isMobile)}
      onClick={props.onToggle}
    />
  ),
  // Same rule as the real module, which is covered by its own tests.
  resolveDiffLayout: (layout: string, canUseSplitLayout: boolean) =>
    canUseSplitLayout ? layout : "unified",
}));
vi.mock("@/git/use-diff-files", () => ({
  useCommitDiffFiles: (input: unknown) => {
    h.commitInput = input;
    return h.commit;
  },
}));
vi.mock("@/hooks/use-changes-preferences", () => ({
  useChangesPreferences: () => ({
    preferences: h.preferences,
    updatePreferences: (patch: unknown) => h.updatePreferences(patch),
  }),
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { codeFontSize: 13, monoFontFamily: "Fira Code" } }),
}));
vi.mock("@/panels/pane-context", () => ({ usePaneContext: () => h.pane }));
vi.mock("@/panels/use-add-file-to-chat", () => ({
  useAddFileToChat: () => ({ addFile: h.addFile, canAddToChat: h.canAddToChat }),
}));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceDirectory: () => h.cwd }));
vi.mock("@/utils/render-profiler", () => ({
  RenderProfile: (props: { children: ReactNode }) => <>{props.children}</>,
}));

const {
  changesTreePanelRegistration,
  commitDiffPanelRegistration,
  workingDiffPanelRegistration,
  turnFileDiffPanelRegistration,
} = await import("./diff-panel");
const ChangesPanel = workingDiffPanelRegistration.component;
const CommitDiffPanel = commitDiffPanelRegistration.component;
const TurnFileDiffPanel = turnFileDiffPanelRegistration.component;

function paneContext(target: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return {
    serverId: "host-a",
    workspaceId: "workspace-a",
    tabId: "tab-1",
    target,
    state: undefined,
    setCurrentTabState: vi.fn(),
    openPreferredTarget: vi.fn(),
    openTargetToSide: vi.fn(),
    ...overrides,
  };
}

function pane(): ReturnType<typeof paneContext> {
  return h.pane as ReturnType<typeof paneContext>;
}

function surface(): SurfaceProps {
  return h.surface as SurfaceProps;
}

function describePanel(
  registration: { useDescriptor: (target: never, context: never) => PanelDescriptor },
  target: Record<string, unknown>,
): PanelDescriptor {
  let descriptor: PanelDescriptor | null = null;
  function Probe() {
    descriptor = registration.useDescriptor(
      target as never,
      { serverId: "host-a", workspaceId: "workspace-a", tabId: "tab-1" } as never,
    );
    return null;
  }
  render(<Probe />);
  return descriptor!;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.web = true;
  h.compact = false;
  h.active = true;
  h.cwd = "/repo";
  h.pane = paneContext({ kind: "working_diff" });
  h.preferences = { layout: "split", wrapLines: true, hideWhitespace: false, inlineDiff: false };
  h.updatePreferences = vi.fn(async () => undefined);
  h.canAddToChat = true;
  h.addFile = vi.fn();
  h.commit = { files: [], isLoading: false, error: null, capabilityMissing: false };
  h.commitInput = null;
  h.surface = null;
  h.document = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("changes panel descriptors", () => {
  it("labels the working diff and the changes tree differently under the same subtitle", () => {
    const diff = describePanel(workingDiffPanelRegistration, { kind: "working_diff" });
    const tree = describePanel(changesTreePanelRegistration, { kind: "changes_tree" });

    expect(diff).toMatchObject({
      label: "panels.diff.diffLabel",
      subtitle: "panels.diff.changesSubtitle",
      tooltip: "panels.diff.changesSubtitle",
      titleState: "ready",
      statusBucket: null,
    });
    expect(tree).toMatchObject({
      label: "panels.diff.changesLabel",
      subtitle: "panels.diff.changesSubtitle",
    });
    expect(tree.icon).toBe(diff.icon);
  });

  it("titles a commit tab with its short sha and keeps the full sha in the tooltip", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";

    expect(describePanel(commitDiffPanelRegistration, { kind: "commit_diff", sha })).toMatchObject({
      label: "0123456",
      subtitle: "panels.diff.commitSubtitle",
      tooltip: sha,
      titleState: "ready",
      statusBucket: null,
    });
  });
});

describe("TurnFileDiffPanel", () => {
  it("shows an unavailable state when the timeline for the selected call is not loaded", () => {
    const target = {
      kind: "turn_file_diff",
      path: "/tmp/test.yml",
      agentId: "missing",
      anchorCallId: "w1",
    };
    h.pane = paneContext(target);
    expect(describePanel(turnFileDiffPanelRegistration, target)).toMatchObject({
      label: "test.yml",
      tooltip: target.path,
    });
    render(<TurnFileDiffPanel />);
    expect(screen.getByText("panels.diff.turnFileUnavailable")).toBeTruthy();
    expect(h.document).toBeNull();
  });
});

describe("ChangesPanel", () => {
  it("says the workspace directory is missing instead of showing changes", () => {
    h.cwd = null;
    const view = render(<ChangesPanel />);

    expect(view.container.textContent).toBe("panels.diff.directoryMissing");
    expect(screen.queryByTestId("changes-surface")).toBeNull();
  });

  it("rejects a tab that is not a changes tab", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.pane = paneContext({ kind: "files" });

    expect(() => render(<ChangesPanel />)).toThrow(/requires working_diff or changes_tree/);
  });

  it("shows the working diff focused on the requested file", () => {
    h.pane = paneContext({ kind: "working_diff", focusPath: "src/a.ts", focusRequestId: 7 });
    render(<ChangesPanel />);

    expect(screen.getByTestId("working-diff-panel")).toBeTruthy();
    expect(surface()).toMatchObject({
      serverId: "host-a",
      workspaceId: "workspace-a",
      cwd: "/repo",
      enabled: true,
      presentation: "diff",
      focusPath: "src/a.ts",
      focusRequestId: 7,
      state: defaultChangesState,
    });
    expect(surface().onSelectDiffFile).toBeUndefined();
    expect(surface().onOpenToSide).toBeUndefined();
    expect(surface().onAddToChat).toBe(h.addFile);

    surface().onOpenFile("src/a.ts");
    expect(pane().openPreferredTarget).toHaveBeenCalledWith(
      { kind: "file", path: "src/a.ts" },
      "diffFiles",
    );
  });

  it("pauses the surface while its tab is in the background", () => {
    h.active = false;
    render(<ChangesPanel />);

    expect(surface().enabled).toBe(false);
  });

  it("offers no add-to-chat when there is no chat to add to", () => {
    h.canAddToChat = false;
    render(<ChangesPanel />);

    expect(surface().onAddToChat).toBeUndefined();
  });

  it("opens a file's diff from the changes tree, in place or to the side", () => {
    vi.spyOn(Date, "now").mockReturnValue(1234);
    h.pane = paneContext({ kind: "changes_tree" });
    render(<ChangesPanel />);

    expect(screen.getByTestId("changes-tree-panel")).toBeTruthy();
    expect(surface()).toMatchObject({ presentation: "tree" });
    expect(surface().focusPath).toBeUndefined();

    surface().onSelectDiffFile!("src/a.ts");
    expect(pane().openPreferredTarget).toHaveBeenLastCalledWith(
      { kind: "working_diff", focusPath: "src/a.ts", focusRequestId: 1234 },
      "diffs",
    );

    surface().onOpenToSide!("src/b.ts");
    expect(pane().openTargetToSide).toHaveBeenCalledWith({
      kind: "working_diff",
      focusPath: "src/b.ts",
      focusRequestId: 1234,
    });

    surface().onOpenFile("src/c.ts");
    expect(pane().openPreferredTarget).toHaveBeenLastCalledWith(
      { kind: "file", path: "src/c.ts" },
      "diffs",
    );
  });

  it("shows the tree with the diff inline when that is preferred", () => {
    h.preferences = { ...h.preferences, inlineDiff: true };
    h.pane = paneContext({ kind: "changes_tree" });
    render(<ChangesPanel />);

    expect(surface().presentation).toBe("combined");
  });

  it("offers no open-to-side where the pane cannot split", () => {
    h.pane = paneContext({ kind: "changes_tree" }, { openTargetToSide: undefined });
    render(<ChangesPanel />);

    expect(surface().onOpenToSide).toBeUndefined();
  });

  it("restores the tab's saved pane state and saves changes back to the tab", () => {
    const saved = {
      treeVisible: true,
      treeWidth: 240,
      collapsedFilePaths: ["src/a.ts"],
      collapsedFolderPaths: [],
      commitsCollapsed: false,
    };
    h.pane = paneContext({ kind: "working_diff" }, { state: { ...saved, layout: "split" } });
    render(<ChangesPanel />);

    expect(surface().state).toEqual(saved);

    const next = { ...saved, treeVisible: false };
    surface().onStateChange(next);
    expect(pane().setCurrentTabState).toHaveBeenCalledWith(next);
  });

  it("falls back to the default pane state when the saved state is unusable", () => {
    h.pane = paneContext({ kind: "working_diff" }, { state: { treeVisible: "yes" } });
    render(<ChangesPanel />);

    expect(surface().state).toBe(defaultChangesState);
  });
});

describe("CommitDiffPanel", () => {
  const sha = "0123456789abcdef";

  beforeEach(() => {
    h.pane = paneContext({ kind: "commit_diff", sha });
  });

  it("rejects a tab that is not a commit diff", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.pane = paneContext({ kind: "working_diff" });

    expect(() => render(<CommitDiffPanel />)).toThrow(/requires commit_diff target/);
  });

  it("asks for the commit's files and renders them with the display preferences", () => {
    const files = [{ path: "src/a.ts" }];
    h.commit = { ...h.commit, files };
    render(<CommitDiffPanel />);

    expect(h.commitInput).toEqual({ serverId: "host-a", cwd: "/repo", sha, enabled: true });
    const document = h.document as DocumentProps;
    expect(document.files).toBe(files);
    expect(document.mode).toEqual({ kind: "commit" });
    expect(document.displayPreferences).toEqual({
      layout: "split",
      wrapLines: true,
      codeFontSize: 13,
      monoFontFamily: "Fira Code",
    });
  });

  it("does not query without a workspace directory", () => {
    h.cwd = null;
    render(<CommitDiffPanel />);

    expect(h.commitInput).toMatchObject({ cwd: "", enabled: false });
    expect(screen.getByTestId("commit-diff-panel").textContent).toBe(
      "panels.diff.directoryMissing",
    );
  });

  it.each([
    ["capability-missing", { capabilityMissing: true }, "panels.diff.capabilityMissing"],
    ["error", { error: new Error("boom") }, "panels.diff.loadError"],
    ["loading", { isLoading: true }, "workspace.tabs.loading"],
    ["empty", {}, "panels.diff.empty"],
  ])("shows the %s state", (state, commit, message) => {
    h.commit = { ...h.commit, ...commit };
    render(<CommitDiffPanel />);

    expect(screen.getByTestId(`commit-diff-${state}`).textContent).toBe(message);
    expect(screen.queryByTestId("diff-document")).toBeNull();
  });

  it("keeps showing loaded files while they refresh", () => {
    h.commit = { ...h.commit, files: [{ path: "src/a.ts" }], isLoading: true };
    render(<CommitDiffPanel />);

    expect(screen.getByTestId("diff-document")).toBeTruthy();
    expect(screen.queryByTestId("commit-diff-loading")).toBeNull();
  });

  it("switches between split and unified from the toolbar", () => {
    render(<CommitDiffPanel />);
    const toggle = screen.getByTestId("commit-diff-toggle-layout");
    expect(toggle.getAttribute("data-layout")).toBe("split");

    fireEvent.click(toggle);
    expect(h.updatePreferences).toHaveBeenLastCalledWith({ layout: "unified" });

    cleanup();
    h.preferences = { ...h.preferences, layout: "unified" };
    render(<CommitDiffPanel />);
    fireEvent.click(screen.getByTestId("commit-diff-toggle-layout"));
    expect(h.updatePreferences).toHaveBeenLastCalledWith({ layout: "split" });
  });

  it.each([
    ["on a compact screen", () => (h.compact = true)],
    ["outside the web client", () => (h.web = false)],
  ])("shows a unified diff with no layout toggle %s", (_name, arrange) => {
    arrange();
    h.commit = { ...h.commit, files: [{ path: "src/a.ts" }] };
    render(<CommitDiffPanel />);

    expect(screen.queryByTestId("commit-diff-header")).toBeNull();
    expect((h.document as DocumentProps).displayPreferences.layout).toBe("unified");
  });
});
