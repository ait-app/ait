/** @vitest-environment jsdom */
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { FileExplorerPane } from "@/components/file-explorer-pane";
import { usePanelStore } from "@/stores/panel-store";
import {
  useSessionStore,
  type AgentFileExplorerState,
  type ExplorerDirectory,
  type ExplorerEntry,
} from "@/stores/session-store";

const SERVER_ID = "host-1";
const WORKSPACE_ROOT = "/repo";
const STATE_KEY = "root:/repo";

interface EntryOpResult {
  success: boolean;
  error?: string | null;
  path?: string;
  renamedPath?: string;
  duplicatedPath?: string;
}

const mocks = vi.hoisted(() => ({
  listing: vi.fn<(path: string, options?: object) => Promise<unknown>>(),
  createEntry: vi.fn(),
  renameEntry: vi.fn(),
  duplicateEntry: vi.fn(),
  deleteEntry: vi.fn(),
  selectExplorerEntry: vi.fn(),
  downloadFile: vi.fn(),
  openDesktopTarget: vi.fn(),
  openDirectory: vi.fn(),
  confirmDialog: vi.fn(),
  toastError: vi.fn(),
  setStringAsync: vi.fn(),
  targets: [] as Array<{ id: string; label: string; kind: string }>,
  editorAvailable: false,
}));

vi.mock("@/hooks/use-file-explorer-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-file-explorer-actions")>()),
  useFileExplorerActions: () => ({
    requestDirectoryListing: mocks.listing,
    createEntry: mocks.createEntry,
    renameEntry: mocks.renameEntry,
    duplicateEntry: mocks.duplicateEntry,
    deleteEntry: mocks.deleteEntry,
    selectExplorerEntry: mocks.selectExplorerEntry,
  }),
}));
vi.mock("@/hooks/use-file-download", () => ({ useFileDownload: () => mocks.downloadFile }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => true }));
vi.mock("@/workspace/desktop-open-targets", () => ({
  useDesktopOpenTargets: () => ({ targets: mocks.targets }),
  openDesktopTarget: mocks.openDesktopTarget,
}));
vi.mock("@/workspace/open-in-editor/directory", () => ({
  useOpenDirectoryInEditor: () =>
    mocks.editorAvailable ? { open: mocks.openDirectory, targetName: "Zed" } : null,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: mocks.toastError }) }));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setStringAsync }));
// The shared icon stub does not list every icon these menus and the toolbar use.
vi.mock("lucide-react-native", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    ArrowRightToLine: Icon,
    CopyPlus: Icon,
    FilePlus: Icon,
    FolderMinus: Icon,
    FolderOpen: Icon,
  };
});

// The menu surface is a popover or a native sheet; here its items sit inline so a test can
// choose one, and the root keeps the open/anchor state the pane drives.
vi.mock("@/components/ui/context-menu", () => {
  interface MenuState {
    open: boolean;
    setOpen: (open: boolean) => void;
    anchorRect: { x: number; y: number } | null;
    setAnchorRect: (rect: { x: number; y: number }) => void;
  }
  const MenuContext = createContext<MenuState | null>(null);
  const useContextMenu = () => {
    const value = useContext(MenuContext);
    if (!value) throw new Error("context menu used outside its root");
    return value;
  };
  return {
    useContextMenu,
    ContextMenu: ({ children }: { children: ReactNode }) => {
      const [open, setOpen] = useState(false);
      const [anchorRect, setAnchorRect] = useState<{ x: number; y: number } | null>(null);
      const value = useMemo(
        () => ({ open, setOpen, anchorRect, setAnchorRect }),
        [anchorRect, open],
      );
      return <MenuContext.Provider value={value}>{children}</MenuContext.Provider>;
    },
    ContextMenuTrigger: ({
      children,
      onPress,
      onContextMenu,
      testID,
      "aria-selected": selected,
    }: {
      children: ReactNode;
      onPress: () => void;
      onContextMenu: () => void;
      testID?: string;
      "aria-selected"?: boolean;
    }) => (
      <div
        role="treeitem"
        aria-selected={selected}
        data-testid={testID}
        onClick={onPress}
        onContextMenu={onContextMenu}
      >
        {children}
      </div>
    ),
    ContextMenuContent: ({ children, testID }: { children: ReactNode; testID?: string }) => {
      const menu = useContextMenu();
      return (
        <div
          data-testid={testID}
          data-open={String(menu.open)}
          data-anchor={menu.anchorRect ? `${menu.anchorRect.x},${menu.anchorRect.y}` : ""}
        >
          {children}
        </div>
      );
    },
    ContextMenuItem: ({
      children,
      onSelect,
      testID,
    }: {
      children: ReactNode;
      onSelect: () => void;
      testID?: string;
    }) => (
      <button data-testid={testID} onClick={onSelect}>
        {children}
      </button>
    ),
    ContextMenuSeparator: () => <hr />,
  };
});

function entry(path: string, kind: ExplorerEntry["kind"] = "file", size = 1): ExplorerEntry {
  return {
    name: path.split("/").at(-1) ?? path,
    path,
    kind,
    size,
    modifiedAt: "2026-01-01T00:00:00.000Z",
  };
}

function directory(path: string, entries: ExplorerEntry[]): ExplorerDirectory {
  return { path, entries };
}

function explorerState(overrides: Partial<AgentFileExplorerState> = {}): AgentFileExplorerState {
  return {
    directories: new Map(),
    files: new Map(),
    isLoading: false,
    lastError: null,
    pendingRequest: null,
    currentPath: ".",
    history: ["."],
    lastVisitedPath: ".",
    selectedEntryPath: null,
    ...overrides,
  };
}

function seedExplorer(overrides: Partial<AgentFileExplorerState> = {}) {
  act(() => {
    useSessionStore
      .getState()
      .setFileExplorer(SERVER_ID, new Map([[STATE_KEY, explorerState(overrides)]]));
  });
}

function seedTree(directories: ExplorerDirectory[], overrides = {}) {
  seedExplorer({
    directories: new Map(directories.map((item) => [item.path, item])),
    ...overrides,
  });
}

function enableEntryOps(features: { fsEntryOps?: boolean; fsEntryDuplicate?: boolean }) {
  useSessionStore.getState().updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "host",
    version: "0.3.0",
    features: features as never,
  });
}

/** Serves listings the way the daemon would: the directory lands in the store and is returned. */
function serveListings(tree: Record<string, ExplorerEntry[]>) {
  mocks.listing.mockImplementation(async (path: string) => {
    const entries = tree[path];
    if (!entries) return null;
    const listed = directory(path, entries);
    useSessionStore.getState().setFileExplorer(SERVER_ID, (previous) => {
      const current = previous.get(STATE_KEY) ?? explorerState();
      const next = new Map(previous);
      next.set(STATE_KEY, {
        ...current,
        directories: new Map(current.directories).set(path, listed),
      });
      return next;
    });
    return listed;
  });
}

function renderPane(props: Partial<Parameters<typeof FileExplorerPane>[0]> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <FileExplorerPane serverId={SERVER_ID} workspaceRoot={WORKSPACE_ROOT} {...props} />
    </QueryClientProvider>,
  );
}

function rowNames(): string[] {
  return screen
    .getAllByTestId(/^file-explorer-row-\d+-name$/)
    .map((node) => node.textContent ?? "");
}

function rowNamed(name: string): HTMLElement {
  const label = screen
    .getAllByTestId(/^file-explorer-row-\d+-name$/)
    .find((node) => node.textContent === name);
  const row = label?.closest('[role="treeitem"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no explorer row named ${name}`);
  return row;
}

function menuItem(name: string, action: string): HTMLElement {
  return screen.getByTestId(`${rowNamed(name).dataset.testid}-${action}`);
}

function expandedPaths(): string[] | undefined {
  return usePanelStore.getState().expandedPathsByWorkspace[STATE_KEY];
}

function listedPaths(): string[] {
  return mocks.listing.mock.calls.map(([path]) => path);
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

const initialPanelState = usePanelStore.getState();

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function") mock.mockReset();
  }
  mocks.targets = [];
  mocks.editorAvailable = false;
  mocks.listing.mockResolvedValue(null);
  mocks.setStringAsync.mockResolvedValue(true);
  mocks.confirmDialog.mockResolvedValue(true);
  usePanelStore.setState(initialPanelState, true);
  useSessionStore.getState().initializeSession(SERVER_ID, null);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER_ID);
  window.getSelection()?.removeAllRanges();
});

describe("explorer availability and loading states", () => {
  it("reports the explorer unavailable without a workspace and requests nothing", () => {
    renderPane({ workspaceRoot: "   " });
    expect(screen.getByText("Workspace is unavailable")).toBeTruthy();
    expect(mocks.listing).not.toHaveBeenCalled();
  });

  it("shows the loading state while the first root listing is pending", () => {
    seedExplorer({ isLoading: true, pendingRequest: { path: ".", mode: "list" } });
    renderPane();
    expect(screen.getByText("Loading files...")).toBeTruthy();
    expect(screen.queryByTestId("files-pane-header")).toBeNull();
  });

  it("requests the root once on mount and restores persisted expanded directories", async () => {
    usePanelStore.getState().setExpandedPathsForWorkspace(STATE_KEY, [".", "src", "gone"]);
    serveListings({
      ".": [entry("src", "directory"), entry("README.md")],
      src: [entry("src/index.ts")],
    });
    renderPane();
    await waitFor(() => expect(rowNames()).toEqual(["src", "index.ts", "README.md"]));
    expect(listedPaths()).toEqual([".", "src"]);
    expect(mocks.listing).toHaveBeenCalledWith(".", {
      recordHistory: false,
      setCurrentPath: false,
    });
    // A persisted directory that no longer exists is dropped rather than re-requested forever.
    expect(expandedPaths()).toEqual([".", "src"]);
  });

  it("retries the root listing after a failed first load when its inputs change", async () => {
    mocks.listing.mockResolvedValue(null);
    renderPane();
    await settle();
    expect(listedPaths()).toEqual(["."]);
    serveListings({ ".": [entry("a.txt")] });
    // A block body: the persisted store's setter returns its storage write, which act would await.
    act(() => {
      usePanelStore.getState().toggleExplorerShowHiddenFiles();
    });
    await waitFor(() => expect(rowNames()).toEqual(["a.txt"]));
    expect(listedPaths()).toEqual([".", "."]);
  });

  it("says which kind of empty the tree is", async () => {
    seedTree([directory(".", [])]);
    renderPane();
    await settle();
    expect(screen.getByText("No files")).toBeTruthy();
    fireEvent.click(screen.getByTestId("files-hidden-toggle"));
    expect(screen.getByText("No visible files")).toBeTruthy();
  });
});

describe("explorer errors", () => {
  it("offers only retry when nothing is selected", async () => {
    seedExplorer({ lastError: "Permission denied" });
    renderPane();
    await settle();
    mocks.listing.mockClear();
    expect(screen.getByText("Permission denied")).toBeTruthy();
    expect(screen.queryByText("Back")).toBeNull();
    fireEvent.click(screen.getByText("Retry"));
    expect(mocks.listing).toHaveBeenCalledWith(".", {
      recordHistory: false,
      setCurrentPath: false,
    });
  });

  it("goes back to the last directory in history and clears the selection", async () => {
    seedExplorer({
      lastError: "File vanished",
      selectedEntryPath: "src/gone.ts",
      history: [".", "src"],
    });
    renderPane();
    await settle();
    mocks.listing.mockClear();
    fireEvent.click(screen.getByText("Back"));
    expect(mocks.selectExplorerEntry).toHaveBeenCalledWith(null);
    expect(mocks.listing).toHaveBeenCalledWith("src", {
      recordHistory: false,
      setCurrentPath: true,
    });
  });

  it("falls back to the last visited path, then the root, when history is empty", async () => {
    seedExplorer({
      lastError: "boom",
      selectedEntryPath: "a",
      history: [],
      lastVisitedPath: "docs",
    });
    const view = renderPane();
    await settle();
    mocks.listing.mockClear();
    fireEvent.click(screen.getByText("Back"));
    expect(listedPaths()).toEqual(["docs"]);

    seedExplorer({
      lastError: "boom",
      selectedEntryPath: "a",
      history: [],
      lastVisitedPath: "",
      currentPath: "",
    });
    mocks.listing.mockClear();
    fireEvent.click(view.getByText("Back"));
    expect(listedPaths()).toEqual(["."]);
  });
});

describe("explorer tree rows", () => {
  beforeEach(() => {
    serveListings({
      ".": [entry("src", "directory"), entry("docs", "directory"), entry("README.md")],
      docs: [entry("docs/guide.md")],
      src: [entry("src/index.ts")],
    });
    seedTree([
      directory(".", [entry("src", "directory"), entry("docs", "directory"), entry("README.md")]),
      directory("src", [entry("src/index.ts")]),
    ]);
  });

  it("opens a file and selects it", async () => {
    const onOpenFile = vi.fn();
    renderPane({ onOpenFile });
    await settle();
    fireEvent.click(rowNamed("README.md"));
    expect(mocks.selectExplorerEntry).toHaveBeenCalledWith("README.md");
    expect(onOpenFile).toHaveBeenCalledWith("README.md");
  });

  it("leaves a row alone while the user is selecting text in it", async () => {
    const onOpenFile = vi.fn();
    renderPane({ onOpenFile });
    await settle();
    const range = document.createRange();
    range.selectNodeContents(screen.getByText("README.md"));
    window.getSelection()?.addRange(range);
    fireEvent.click(rowNamed("README.md"));
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(mocks.selectExplorerEntry).not.toHaveBeenCalled();
  });

  it("expands a loaded directory without asking the host again, and collapses it", async () => {
    renderPane();
    await settle();
    mocks.listing.mockClear();
    fireEvent.click(rowNamed("src"));
    expect(rowNames()).toEqual(["docs", "src", "index.ts", "README.md"]);
    expect(mocks.listing).not.toHaveBeenCalled();
    expect(mocks.selectExplorerEntry).toHaveBeenCalledWith("src");
    fireEvent.click(rowNamed("src"));
    expect(rowNames()).toEqual(["docs", "src", "README.md"]);
    expect(expandedPaths()).toEqual(["."]);
  });

  it("lists a directory the first time it is expanded", async () => {
    renderPane();
    await settle();
    mocks.listing.mockClear();
    fireEvent.click(rowNamed("docs"));
    await waitFor(() => expect(rowNames()).toContain("guide.md"));
    expect(mocks.listing).toHaveBeenCalledWith("docs", {
      recordHistory: false,
      setCurrentPath: false,
    });
  });

  it("marks the selected row and selects on right click without opening it", async () => {
    const onOpenFile = vi.fn();
    mocks.listing.mockReset().mockResolvedValue(null);
    seedTree([directory(".", [entry("README.md"), entry("LICENSE")])], {
      selectedEntryPath: "LICENSE",
    });
    renderPane({ onOpenFile });
    await settle();
    expect(rowNamed("LICENSE").getAttribute("aria-selected")).toBe("true");
    expect(rowNamed("README.md").getAttribute("aria-selected")).toBe("false");
    fireEvent.contextMenu(rowNamed("README.md"));
    expect(mocks.selectExplorerEntry).toHaveBeenCalledWith("README.md");
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("collapses an expanded folder and everything under it from its menu", async () => {
    usePanelStore.getState().setExpandedPathsForWorkspace(STATE_KEY, [".", "src", "src/lib"]);
    renderPane();
    await settle();
    expect(screen.queryByTestId(`${rowNamed("docs").dataset.testid}-collapse-folder`)).toBeNull();
    fireEvent.click(menuItem("src", "collapse-folder"));
    expect(expandedPaths()).toEqual(["."]);
  });
});

describe("explorer row actions", () => {
  beforeEach(() => {
    seedTree([
      directory(".", [entry("src", "directory"), entry("README.md")]),
      directory("src", [entry("src/index.ts")]),
    ]);
    usePanelStore.getState().setExpandedPathsForWorkspace(STATE_KEY, [".", "src"]);
  });

  it("copies the absolute and the workspace-relative path", async () => {
    renderPane();
    await settle();
    fireEvent.click(menuItem("index.ts", "copy-path"));
    expect(mocks.setStringAsync).toHaveBeenLastCalledWith("/repo/src/index.ts");
    fireEvent.click(menuItem("index.ts", "copy-relative-path"));
    expect(mocks.setStringAsync).toHaveBeenLastCalledWith("src/index.ts");
    await settle();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["resolves false", () => mocks.setStringAsync.mockResolvedValue(false)],
    ["rejects", () => mocks.setStringAsync.mockRejectedValue(new Error("denied"))],
  ])("reports a clipboard write that %s", async (_name, arrange) => {
    arrange();
    renderPane();
    await settle();
    fireEvent.click(menuItem("README.md", "copy-path"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Unable to copy"));
  });

  it("downloads files and offers no download for folders", async () => {
    renderPane();
    await settle();
    fireEvent.click(menuItem("index.ts", "download"));
    expect(mocks.downloadFile).toHaveBeenCalledWith({ fileName: "index.ts", path: "src/index.ts" });
    expect(screen.queryByTestId(`${rowNamed("src").dataset.testid}-download`)).toBeNull();
  });

  it("adds a file to the chat and opens it to the side when the host pane supports it", async () => {
    const onAddToChat = vi.fn();
    const onOpenFileToSide = vi.fn();
    renderPane({ onAddToChat, onOpenFileToSide });
    await settle();
    fireEvent.click(menuItem("index.ts", "add-to-chat"));
    expect(onAddToChat).toHaveBeenCalledWith("src/index.ts");
    fireEvent.click(menuItem("index.ts", "open-to-side"));
    expect(onOpenFileToSide).toHaveBeenCalledWith("src/index.ts");
    expect(screen.queryByTestId(`${rowNamed("src").dataset.testid}-open-to-side`)).toBeNull();
  });

  it("hides chat, side, reveal, editor and entry operations that are not available", async () => {
    renderPane();
    await settle();
    const prefix = rowNamed("src").dataset.testid;
    for (const action of [
      "add-to-chat",
      "reveal",
      "open-in-editor",
      "new-file",
      "new-folder",
      "rename",
      "duplicate",
      "delete",
    ]) {
      expect(screen.queryByTestId(`${prefix}-${action}`)).toBeNull();
    }
    expect(screen.queryByTestId("files-new-file")).toBeNull();
    expect(screen.queryByTestId("files-empty-area-context-menu")).toBeNull();
  });

  it("reveals an entry in the desktop file manager", async () => {
    mocks.targets = [
      { id: "vscode", label: "VS Code", kind: "editor" },
      { id: "finder", label: "Finder", kind: "file-manager" },
    ];
    mocks.openDesktopTarget.mockResolvedValue(undefined);
    renderPane();
    await settle();
    const reveal = menuItem("index.ts", "reveal");
    expect(reveal.textContent).toBe("Reveal in Finder");
    fireEvent.click(reveal);
    expect(mocks.openDesktopTarget).toHaveBeenCalledWith({
      editorId: "finder",
      workspacePath: "/repo",
      filePath: "/repo/src/index.ts",
    });
    await settle();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it.each([
    [new Error("Finder is not running"), "Finder is not running"],
    ["nope", "Failed to reveal entry"],
  ])("reports a failed reveal (%s)", async (cause, message) => {
    mocks.targets = [{ id: "finder", label: "Finder", kind: "file-manager" }];
    mocks.openDesktopTarget.mockRejectedValue(cause);
    renderPane();
    await settle();
    fireEvent.click(menuItem("README.md", "reveal"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(message));
  });

  it("opens a folder in the configured editor", async () => {
    mocks.editorAvailable = true;
    renderPane();
    await settle();
    const open = menuItem("src", "open-in-editor");
    expect(open.textContent).toBe("Open in Zed");
    fireEvent.click(open);
    expect(mocks.openDirectory).toHaveBeenCalledWith("src");
    expect(
      screen.queryByTestId(`${rowNamed("README.md").dataset.testid}-open-in-editor`),
    ).toBeNull();
  });
});

describe("creating entries", () => {
  beforeEach(() => {
    enableEntryOps({ fsEntryOps: true });
    seedTree([directory(".", [entry("src", "directory"), entry("README.md")])]);
    serveListings({
      ".": [entry("src", "directory"), entry("README.md")],
      src: [entry("src/index.ts")],
    });
  });

  function nameInput(): HTMLInputElement {
    return screen.getByTestId("file-explorer-name-input") as HTMLInputElement;
  }

  function typeName(name: string) {
    fireEvent.change(nameInput(), { target: { value: name } });
  }

  it("creates a file at the root, then selects and opens it", async () => {
    const onOpenFile = vi.fn();
    mocks.createEntry.mockResolvedValue({ success: true, path: "notes.md" } as EntryOpResult);
    renderPane({ onOpenFile });
    await settle();
    fireEvent.click(screen.getByTestId("files-new-file"));
    expect(nameInput().getAttribute("placeholder")).toBe("File name");
    typeName("  notes.md ");
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("notes.md"));
    expect(mocks.createEntry).toHaveBeenCalledWith({
      parentPath: ".",
      name: "notes.md",
      kind: "file",
    });
    expect(mocks.selectExplorerEntry).toHaveBeenCalledWith("notes.md");
    expect(screen.queryByTestId("file-explorer-name-input")).toBeNull();
  });

  it("creates a folder without opening anything", async () => {
    const onOpenFile = vi.fn();
    mocks.createEntry.mockResolvedValue({ success: true, path: "lib" } as EntryOpResult);
    renderPane({ onOpenFile });
    await settle();
    fireEvent.click(screen.getByTestId("files-new-folder"));
    expect(nameInput().getAttribute("placeholder")).toBe("Folder name");
    typeName("lib");
    fireEvent.blur(nameInput());
    await waitFor(() =>
      expect(mocks.createEntry).toHaveBeenCalledWith({
        parentPath: ".",
        name: "lib",
        kind: "directory",
      }),
    );
    await settle();
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(mocks.selectExplorerEntry).not.toHaveBeenCalled();
  });

  it("expands and lists the parent folder and puts the draft row under it", async () => {
    renderPane();
    await settle();
    mocks.listing.mockClear();
    fireEvent.click(menuItem("src", "new-file"));
    expect(expandedPaths()).toEqual([".", "src"]);
    expect(listedPaths()).toEqual(["src"]);
    await waitFor(() => expect(rowNames()).toContain("index.ts"));
    const rows = screen.getAllByTestId(/^file-explorer-(row-\d+-name|name-input)$/);
    expect(rows.map((node) => node.textContent || "<draft>")).toEqual([
      "src",
      "<draft>",
      "index.ts",
      "README.md",
    ]);
    mocks.createEntry.mockResolvedValue({ success: true, path: "src/new.ts" } as EntryOpResult);
    typeName("new.ts");
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    await waitFor(() =>
      expect(mocks.createEntry).toHaveBeenCalledWith({
        parentPath: "src",
        name: "new.ts",
        kind: "file",
      }),
    );
  });

  it("creates a folder inside the folder whose menu was used", async () => {
    renderPane();
    await settle();
    fireEvent.click(menuItem("src", "new-folder"));
    await waitFor(() => expect(rowNames()).toContain("index.ts"));
    mocks.createEntry.mockResolvedValue({ success: true, path: "src/lib" } as EntryOpResult);

    typeName("lib");
    fireEvent.keyDown(nameInput(), { key: "Enter" });

    await waitFor(() =>
      expect(mocks.createEntry).toHaveBeenCalledWith({
        parentPath: "src",
        name: "lib",
        kind: "directory",
      }),
    );
  });

  it("cancels the draft on Escape or an empty name without calling the host", async () => {
    renderPane();
    await settle();
    fireEvent.click(screen.getByTestId("files-new-file"));
    typeName("draft.txt");
    fireEvent.keyDown(nameInput(), { key: "Escape" });
    expect(screen.queryByTestId("file-explorer-name-input")).toBeNull();

    fireEvent.click(screen.getByTestId("files-new-file"));
    typeName("   ");
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    expect(screen.queryByTestId("file-explorer-name-input")).toBeNull();
    await settle();
    expect(mocks.createEntry).not.toHaveBeenCalled();
  });

  it.each([
    [{ success: false, error: "Already exists" }, "Already exists"],
    [{ success: false, error: null }, "Failed to create entry"],
  ])("reports a rejected create (%o)", async (payload, message) => {
    mocks.createEntry.mockResolvedValue(payload);
    renderPane();
    await settle();
    fireEvent.click(screen.getByTestId("files-new-file"));
    typeName("a.txt");
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(message));
    expect(mocks.selectExplorerEntry).not.toHaveBeenCalled();
  });

  it("reports a create that throws and stays quiet when the host is gone", async () => {
    mocks.createEntry.mockRejectedValueOnce(new Error("socket closed"));
    renderPane();
    await settle();
    fireEvent.click(screen.getByTestId("files-new-file"));
    typeName("a.txt");
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("socket closed"));

    mocks.toastError.mockClear();
    mocks.createEntry.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByTestId("files-new-file"));
    typeName("b.txt");
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    await waitFor(() => expect(mocks.createEntry).toHaveBeenCalledTimes(2));
    await settle();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("opens the root creation menu from the empty area but not from a row", async () => {
    renderPane();
    await settle();
    const menu = screen.getByTestId("files-empty-area-context-menu");
    fireEvent.contextMenu(rowNamed("README.md"));
    expect(menu.dataset.open).toBe("false");
    const emptyArea = screen.getByTestId("files-empty-area");
    // jsdom computes no page coordinates for a synthetic mouse event.
    const rightClick = Object.assign(createEvent.contextMenu(emptyArea), { pageX: 40, pageY: 90 });
    fireEvent(emptyArea, rightClick);
    expect(rightClick.defaultPrevented).toBe(true);
    expect(menu.dataset.open).toBe("true");
    expect(menu.dataset.anchor).toBe("40,90");
    fireEvent.click(screen.getByTestId("files-empty-area-new-folder"));
    expect(nameInput().getAttribute("placeholder")).toBe("Folder name");
  });
});

describe("renaming entries", () => {
  beforeEach(() => {
    enableEntryOps({ fsEntryOps: true });
    const tree = {
      ".": [entry("src", "directory"), entry("srcother", "directory"), entry("README.md")],
      src: [entry("src/lib", "directory"), entry("src/index.ts")],
      "src/lib": [],
      srcother: [],
    };
    serveListings(tree);
    seedTree(
      Object.entries(tree).map(([path, entries]) => directory(path, entries)),
      { selectedEntryPath: "src/index.ts" },
    );
    usePanelStore
      .getState()
      .setExpandedPathsForWorkspace(STATE_KEY, [".", "src", "src/lib", "srcother"]);
  });

  function renameTo(row: string, name: string) {
    fireEvent.click(menuItem(row, "rename"));
    const input = screen.getByTestId("file-explorer-name-input") as HTMLInputElement;
    expect(input.value).toBe(row);
    fireEvent.change(input, { target: { value: name } });
    fireEvent.keyDown(input, { key: "Enter" });
  }

  it("renames a folder, carrying expansion and the selection inside it to the new path", async () => {
    const onOpenFile = vi.fn();
    mocks.renameEntry.mockResolvedValue({ success: true, renamedPath: "app" } as EntryOpResult);
    renderPane({ onOpenFile });
    await settle();
    mocks.listing.mockClear();
    renameTo("src", "app");
    await waitFor(() => expect(mocks.selectExplorerEntry).toHaveBeenCalledWith("app/index.ts"));
    expect(mocks.renameEntry).toHaveBeenCalledWith({ path: "src", name: "app" });
    // A sibling that merely shares the prefix keeps its path.
    expect(expandedPaths()?.toSorted()).toEqual([".", "app", "app/lib", "srcother"]);
    expect(listedPaths().toSorted()).toEqual(["app", "app/lib"]);
    // The selection is inside a renamed folder, not the renamed entry: nothing is reopened.
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("reopens a renamed file that was selected", async () => {
    const onOpenFile = vi.fn();
    mocks.renameEntry.mockResolvedValue({
      success: true,
      renamedPath: "src/main.ts",
    } as EntryOpResult);
    renderPane({ onOpenFile });
    await settle();
    renameTo("index.ts", "main.ts");
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("src/main.ts"));
    expect(mocks.selectExplorerEntry).toHaveBeenCalledWith("src/main.ts");
    expect(expandedPaths()?.toSorted()).toEqual([".", "src", "src/lib", "srcother"]);
  });

  it("leaves the selection alone when another entry is renamed", async () => {
    mocks.renameEntry.mockResolvedValue({ success: true, renamedPath: "README" } as EntryOpResult);
    renderPane();
    await settle();
    renameTo("README.md", "README");
    await waitFor(() => expect(mocks.renameEntry).toHaveBeenCalled());
    await settle();
    expect(mocks.selectExplorerEntry).not.toHaveBeenCalled();
  });

  it("does nothing when the name is unchanged", async () => {
    renderPane();
    await settle();
    renameTo("README.md", "README.md");
    await settle();
    expect(mocks.renameEntry).not.toHaveBeenCalled();
    expect(screen.queryByTestId("file-explorer-name-input")).toBeNull();
  });

  it.each([
    [{ success: false, error: "Name taken" }, "Name taken"],
    [{ success: true }, "Failed to rename entry"],
  ])("reports a rejected rename (%o)", async (payload, message) => {
    mocks.renameEntry.mockResolvedValue(payload);
    renderPane();
    await settle();
    renameTo("README.md", "x.md");
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(message));
    expect(expandedPaths()?.toSorted()).toEqual([".", "src", "src/lib", "srcother"]);
  });

  it("reports a rename that throws and stays quiet when the host is gone", async () => {
    mocks.renameEntry.mockRejectedValueOnce(new Error("timed out"));
    renderPane();
    await settle();
    renameTo("README.md", "x.md");
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("timed out"));

    mocks.toastError.mockClear();
    mocks.renameEntry.mockResolvedValueOnce(null);
    renameTo("README.md", "y.md");
    await waitFor(() => expect(mocks.renameEntry).toHaveBeenCalledTimes(2));
    await settle();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});

describe("duplicating and deleting entries", () => {
  beforeEach(() => {
    enableEntryOps({ fsEntryOps: true, fsEntryDuplicate: true });
    seedTree(
      [
        directory(".", [entry("src", "directory"), entry("README.md")]),
        directory("src", [entry("src/index.ts")]),
      ],
      { selectedEntryPath: "src/index.ts" },
    );
    usePanelStore.getState().setExpandedPathsForWorkspace(STATE_KEY, [".", "src"]);
  });

  it("selects the duplicate", async () => {
    mocks.duplicateEntry.mockResolvedValue({
      success: true,
      duplicatedPath: "README copy.md",
    } as EntryOpResult);
    renderPane();
    await settle();
    fireEvent.click(menuItem("README.md", "duplicate"));
    await waitFor(() => expect(mocks.selectExplorerEntry).toHaveBeenCalledWith("README copy.md"));
    expect(mocks.duplicateEntry).toHaveBeenCalledWith("README.md");
  });

  it("reports a failed duplicate in each of its forms", async () => {
    renderPane();
    await settle();
    mocks.duplicateEntry.mockResolvedValueOnce({ success: false, error: "Disk full" });
    fireEvent.click(menuItem("README.md", "duplicate"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenLastCalledWith("Disk full"));
    mocks.duplicateEntry.mockResolvedValueOnce({ success: true });
    fireEvent.click(menuItem("README.md", "duplicate"));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenLastCalledWith("Failed to duplicate entry"),
    );
    mocks.duplicateEntry.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(menuItem("README.md", "duplicate"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenLastCalledWith("offline"));
    mocks.duplicateEntry.mockResolvedValueOnce(null);
    fireEvent.click(menuItem("README.md", "duplicate"));
    await waitFor(() => expect(mocks.duplicateEntry).toHaveBeenCalledTimes(4));
    await settle();
    expect(mocks.toastError).toHaveBeenCalledTimes(3);
    expect(mocks.selectExplorerEntry).not.toHaveBeenCalled();
  });

  it("hides duplicate on a host that cannot duplicate", async () => {
    enableEntryOps({ fsEntryOps: true, fsEntryDuplicate: false });
    renderPane();
    await settle();
    expect(screen.queryByTestId(`${rowNamed("README.md").dataset.testid}-duplicate`)).toBeNull();
    expect(menuItem("README.md", "delete")).toBeTruthy();
  });

  it("asks before deleting and keeps the entry when the user declines", async () => {
    mocks.confirmDialog.mockResolvedValue(false);
    renderPane();
    await settle();
    fireEvent.click(menuItem("README.md", "delete"));
    await waitFor(() =>
      expect(mocks.confirmDialog).toHaveBeenCalledWith({
        title: "Delete file?",
        message: '"README.md" will be permanently deleted.',
        confirmLabel: "Delete",
        cancelLabel: "Cancel",
        destructive: true,
      }),
    );
    await settle();
    expect(mocks.deleteEntry).not.toHaveBeenCalled();
    expect(rowNames()).toContain("README.md");
  });

  it("removes a deleted folder with its expansion, listing and selection", async () => {
    mocks.deleteEntry.mockResolvedValue({ success: true } as EntryOpResult);
    renderPane();
    await settle();
    fireEvent.click(menuItem("src", "delete"));
    // The folder's own row goes when the hook re-lists its parent; its children go at once.
    await waitFor(() => expect(rowNames()).toEqual(["src", "README.md"]));
    expect(mocks.confirmDialog.mock.calls[0]?.[0]).toMatchObject({ title: "Delete folder?" });
    expect(mocks.deleteEntry).toHaveBeenCalledWith("src");
    expect(expandedPaths()).toEqual(["."]);
    const state = useSessionStore.getState().sessions[SERVER_ID]?.fileExplorer.get(STATE_KEY);
    expect(state?.directories.has("src")).toBe(false);
    expect(state?.selectedEntryPath).toBeNull();
  });

  it("reports a failed delete in each of its forms and keeps the entry", async () => {
    renderPane();
    await settle();
    mocks.deleteEntry.mockResolvedValueOnce({ success: false, error: "Read-only" });
    fireEvent.click(menuItem("README.md", "delete"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenLastCalledWith("Read-only"));
    mocks.deleteEntry.mockResolvedValueOnce({ success: false });
    fireEvent.click(menuItem("README.md", "delete"));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenLastCalledWith("Failed to delete entry"),
    );
    mocks.deleteEntry.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(menuItem("README.md", "delete"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenLastCalledWith("offline"));
    mocks.deleteEntry.mockResolvedValueOnce(null);
    fireEvent.click(menuItem("README.md", "delete"));
    await waitFor(() => expect(mocks.deleteEntry).toHaveBeenCalledTimes(4));
    await settle();
    expect(mocks.toastError).toHaveBeenCalledTimes(3);
    expect(rowNames()).toContain("README.md");
  });
});

describe("explorer toolbar", () => {
  it("cycles the sort order and reorders the rows", async () => {
    seedTree([
      directory(".", [
        { ...entry("a.txt", "file", 1), modifiedAt: "2026-01-01T00:00:00.000Z" },
        { ...entry("b.txt", "file", 300), modifiedAt: "2026-03-01T00:00:00.000Z" },
        { ...entry("c.txt", "file", 20), modifiedAt: "2026-02-01T00:00:00.000Z" },
      ]),
    ]);
    renderPane();
    await settle();
    const label = screen.getByTestId("files-sort-label");
    expect(label.textContent).toBe("Name");
    expect(rowNames()).toEqual(["a.txt", "b.txt", "c.txt"]);
    fireEvent.click(screen.getByTestId("files-sort-trigger"));
    expect(label.textContent).toBe("Modified");
    expect(rowNames()).toEqual(["b.txt", "c.txt", "a.txt"]);
    fireEvent.click(screen.getByTestId("files-sort-trigger"));
    expect(label.textContent).toBe("Size");
    expect(rowNames()).toEqual(["b.txt", "c.txt", "a.txt"]);
    fireEvent.click(screen.getByTestId("files-sort-trigger"));
    expect(label.textContent).toBe("Name");
  });

  it("hides dotfiles, then shows them again and restores expanded hidden folders", async () => {
    serveListings({
      ".": [entry(".config", "directory"), entry("README.md")],
      ".config": [entry(".config/settings.json")],
    });
    seedTree([directory(".", [entry(".config", "directory"), entry("README.md")])]);
    usePanelStore.getState().setExpandedPathsForWorkspace(STATE_KEY, [".", ".config"]);
    renderPane();
    await waitFor(() => expect(rowNames()).toEqual([".config", "settings.json", "README.md"]));
    const toggle = screen.getByTestId("files-hidden-toggle");
    expect(toggle.getAttribute("aria-label")).toBe("Hide hidden files");

    fireEvent.click(toggle);
    expect(rowNames()).toEqual(["README.md"]);
    expect(toggle.getAttribute("aria-label")).toBe("Show hidden files");
    // The hidden folder stays remembered while it is out of sight.
    expect(expandedPaths()).toEqual([".", ".config"]);

    mocks.listing.mockClear();
    fireEvent.click(toggle);
    await waitFor(() => expect(rowNames()).toEqual([".config", "settings.json", "README.md"]));
    expect(listedPaths()).toEqual([".config"]);
    expect(expandedPaths()).toEqual([".", ".config"]);
  });

  it("shows hidden files straight away when the root is not loaded yet", async () => {
    usePanelStore.setState({ explorerShowHiddenFiles: false });
    seedExplorer();
    renderPane();
    await settle();
    fireEvent.click(screen.getByTestId("files-hidden-toggle"));
    expect(usePanelStore.getState().explorerShowHiddenFiles).toBe(true);
  });

  it("refreshes the root and every visible expanded directory", async () => {
    usePanelStore.setState({ explorerShowHiddenFiles: false });
    seedTree([directory(".", [entry("src", "directory")]), directory("src", [])]);
    usePanelStore.getState().setExpandedPathsForWorkspace(STATE_KEY, ["src", ".git"]);
    const pendingListings: Array<() => void> = [];
    renderPane();
    await settle();
    mocks.listing.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          pendingListings.push(() => resolve(null));
        }),
    );
    const refresh = screen.getByTestId("files-refresh");
    expect(refresh.getAttribute("aria-label")).toBe("Refresh files");
    fireEvent.click(refresh);
    await waitFor(() => expect(refresh.getAttribute("aria-label")).toBe("Refreshing files"));
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    // The root is always refreshed; a hidden folder is skipped while hidden files are off.
    expect(listedPaths()).toEqual([".", "src"]);
    await act(async () => {
      for (const finish of pendingListings) finish();
    });
    await waitFor(() => expect(refresh.getAttribute("aria-label")).toBe("Refresh files"));
  });
});
