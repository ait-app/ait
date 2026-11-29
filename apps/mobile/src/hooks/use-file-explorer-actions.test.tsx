/** @vitest-environment jsdom */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import {
  useSessionStore,
  type AgentFileExplorerState,
  type ExplorerDirectory,
} from "@/stores/session-store";
import {
  buildWorkspaceExplorerStateKey,
  useFileExplorerActions,
} from "./use-file-explorer-actions";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const SERVER_ID = "host-1";
const ROOT = "/repo";
const STATE_KEY = "root:/repo";

const client = {
  listDirectory: vi.fn(),
  readFile: vi.fn(),
  requestDownloadToken: vi.fn(),
  createFileEntry: vi.fn(),
  renameFileEntry: vi.fn(),
  duplicateFileEntry: vi.fn(),
  deleteFileEntry: vi.fn(),
};

function directory(path: string, names: string[] = []): ExplorerDirectory {
  return {
    path,
    entries: names.map((name) => ({
      name,
      path: path === "." ? name : `${path}/${name}`,
      kind: "file",
      size: 1,
      modifiedAt: "2026-04-01T00:00:00.000Z",
    })),
  };
}

function explorerState(key = STATE_KEY): AgentFileExplorerState | undefined {
  return useSessionStore.getState().sessions[SERVER_ID]?.fileExplorer.get(key);
}

interface Scope {
  serverId?: string;
  workspaceId?: string | null;
  workspaceRoot?: string | null;
}

function mount(scope: Scope = { workspaceRoot: ROOT }) {
  return renderHook(
    (props: Scope) => useFileExplorerActions({ serverId: props.serverId ?? SERVER_ID, ...props }),
    { initialProps: scope },
  );
}

const initialPanelState = usePanelStore.getState();

beforeEach(() => {
  for (const mock of Object.values(client)) mock.mockReset();
  client.listDirectory.mockImplementation(async (_cwd: string, path: string) => directory(path));
  usePanelStore.setState(initialPanelState, true);
  useSessionStore.getState().initializeSession(SERVER_ID, client as unknown as DaemonClient);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER_ID);
});

describe("buildWorkspaceExplorerStateKey", () => {
  it("prefers the workspace id and falls back to the root path", () => {
    expect(buildWorkspaceExplorerStateKey({ workspaceId: " ws-1 ", workspaceRoot: ROOT })).toBe(
      "workspace:ws-1",
    );
    expect(buildWorkspaceExplorerStateKey({ workspaceId: "  ", workspaceRoot: " /repo " })).toBe(
      STATE_KEY,
    );
    expect(buildWorkspaceExplorerStateKey({ workspaceId: null, workspaceRoot: "  " })).toBeNull();
    expect(buildWorkspaceExplorerStateKey({})).toBeNull();
  });
});

describe("useFileExplorerActions directory listings", () => {
  it("shows the listing as loading, then stores it and records the visit", async () => {
    const listing = Promise.withResolvers<ExplorerDirectory>();
    client.listDirectory.mockReturnValue(listing.promise);
    const { result } = mount();
    expect(result.current.workspaceStateKey).toBe(STATE_KEY);

    let pending = Promise.resolve<ExplorerDirectory | null>(null);
    act(() => {
      pending = result.current.requestDirectoryListing("src");
    });

    expect(explorerState()).toMatchObject({
      isLoading: true,
      lastError: null,
      pendingRequest: { path: "src", mode: "list" },
      currentPath: "src",
      history: [".", "src"],
      lastVisitedPath: "src",
    });
    expect(client.listDirectory).toHaveBeenCalledWith(ROOT, "src");

    const loaded = directory("src", ["app.ts"]);
    listing.resolve(loaded);
    await act(async () => {
      await expect(pending).resolves.toBe(loaded);
    });

    expect(explorerState()).toMatchObject({
      isLoading: false,
      lastError: null,
      pendingRequest: null,
      currentPath: "src",
    });
    expect(explorerState()?.directories.get("src")).toBe(loaded);
  });

  it("treats an empty path as the root and does not repeat a history entry", async () => {
    const { result } = mount();

    await act(async () => {
      await result.current.requestDirectoryListing("");
      await result.current.requestDirectoryListing("src");
      await result.current.requestDirectoryListing("src");
    });

    expect(client.listDirectory.mock.calls.map(([, path]) => path)).toEqual([".", "src", "src"]);
    expect(explorerState()?.history).toEqual([".", "src"]);
  });

  it("can refresh a directory without navigating to it", async () => {
    const { result } = mount();
    await act(async () => {
      await result.current.requestDirectoryListing("src");
      await result.current.requestDirectoryListing("docs", { setCurrentPath: false });
    });

    expect(explorerState()).toMatchObject({ currentPath: "src", history: [".", "src"] });
    expect(explorerState()?.directories.has("docs")).toBe(true);

    await act(async () => {
      await result.current.requestDirectoryListing("docs", { recordHistory: false });
    });
    expect(explorerState()).toMatchObject({
      currentPath: "docs",
      lastVisitedPath: "docs",
      history: [".", "src"],
    });
  });

  it("records the host's failure and keeps earlier listings", async () => {
    const { result } = mount();
    await act(async () => {
      await result.current.requestDirectoryListing(".");
    });
    client.listDirectory.mockRejectedValueOnce(new Error("permission denied"));

    let listed: ExplorerDirectory | null = directory("x");
    await act(async () => {
      listed = await result.current.requestDirectoryListing("secret");
    });

    expect(listed).toBeNull();
    expect(explorerState()).toMatchObject({
      isLoading: false,
      lastError: "permission denied",
      pendingRequest: null,
    });
    expect(explorerState()?.directories.has(".")).toBe(true);

    client.listDirectory.mockRejectedValueOnce("offline");
    await act(async () => {
      await result.current.requestDirectoryListing("secret");
    });
    expect(explorerState()?.lastError).toBe("workspace.fileExplorer.errors.failedToListDirectory");
  });

  it("reports a disconnected host", async () => {
    useSessionStore.getState().clearSession(SERVER_ID);
    useSessionStore.getState().initializeSession(SERVER_ID, null as unknown as DaemonClient);
    const { result } = mount();

    await act(async () => {
      await expect(result.current.requestDirectoryListing("src")).resolves.toBeNull();
      await result.current.requestFilePreview("a.txt");
    });

    expect(explorerState()).toMatchObject({
      isLoading: false,
      lastError: "workspace.terminal.hostDisconnected",
    });
    await expect(result.current.requestFileDownloadToken("a.txt")).rejects.toThrow(
      "workspace.terminal.hostDisconnected",
    );
    await expect(result.current.requestFileBytes("a.txt", 10)).rejects.toThrow(
      "workspace.terminal.hostDisconnected",
    );
    await expect(
      result.current.createEntry({ parentPath: ".", name: "a", kind: "file" }),
    ).resolves.toBeNull();
    await expect(result.current.renameEntry({ path: "a", name: "b" })).resolves.toBeNull();
    await expect(result.current.duplicateEntry("a")).resolves.toBeNull();
    await expect(result.current.deleteEntry("a")).resolves.toBeNull();
  });

  it("reports the explorer as unavailable for a workspace without a root", async () => {
    const { result } = mount({ workspaceId: "ws-1", workspaceRoot: null });
    expect(result.current.workspaceStateKey).toBe("workspace:ws-1");

    await act(async () => {
      await expect(result.current.requestDirectoryListing("src")).resolves.toBeNull();
    });
    expect(explorerState("workspace:ws-1")).toMatchObject({
      isLoading: false,
      lastError: "workspace.fileExplorer.states.unavailable",
      currentPath: "src",
    });

    await act(async () => {
      await result.current.requestFilePreview("a.txt");
    });
    expect(explorerState("workspace:ws-1")?.lastError).toBe(
      "workspace.fileExplorer.states.unavailable",
    );
    await expect(result.current.requestFileDownloadToken("a.txt")).rejects.toThrow(
      "workspace.fileExplorer.states.unavailable",
    );
    await expect(result.current.requestFileBytes("a.txt", 10)).rejects.toThrow(
      "workspace.fileExplorer.states.unavailable",
    );
    await expect(result.current.deleteEntry("a")).resolves.toBeNull();
    expect(client.listDirectory).not.toHaveBeenCalled();
    expect(client.readFile).not.toHaveBeenCalled();
  });

  it("does nothing without a workspace to key the state by", async () => {
    const { result } = mount({ workspaceId: null, workspaceRoot: "  " });
    expect(result.current.workspaceStateKey).toBeNull();

    await act(async () => {
      await expect(result.current.requestDirectoryListing("src")).resolves.toBeNull();
      await result.current.requestFilePreview("a.txt");
      await result.current.revealDirectory("src");
      result.current.selectExplorerEntry("a.txt");
    });

    expect(useSessionStore.getState().sessions[SERVER_ID]?.fileExplorer.size).toBe(0);
    expect(client.listDirectory).not.toHaveBeenCalled();
  });
});

describe("useFileExplorerActions reveal and selection", () => {
  it("loads every ancestor of a revealed directory and expands them", async () => {
    usePanelStore.getState().setExpandedPathsForWorkspace(STATE_KEY, [".", "docs"]);
    const { result } = mount();

    await act(async () => {
      await result.current.revealDirectory("src/lib/util");
    });

    expect(client.listDirectory.mock.calls.map(([, path]) => path)).toEqual([
      ".",
      "src",
      "src/lib",
      "src/lib/util",
    ]);
    expect(usePanelStore.getState().expandedPathsByWorkspace[STATE_KEY]).toEqual([
      ".",
      "docs",
      "src",
      "src/lib",
      "src/lib/util",
    ]);
  });

  it("turns hidden files on before revealing a hidden directory", async () => {
    usePanelStore.setState({ explorerShowHiddenFiles: false });
    const { result } = mount();

    await act(async () => {
      await result.current.revealDirectory("src");
    });
    expect(usePanelStore.getState().explorerShowHiddenFiles).toBe(false);

    await act(async () => {
      await result.current.revealDirectory(".github/workflows");
    });
    expect(usePanelStore.getState().explorerShowHiddenFiles).toBe(true);

    // Already visible: revealing another hidden path must not toggle them back off.
    await act(async () => {
      await result.current.revealDirectory(".vscode");
    });
    expect(usePanelStore.getState().explorerShowHiddenFiles).toBe(true);
  });

  it("leaves the tree as it was when an ancestor cannot be listed", async () => {
    client.listDirectory.mockImplementation(async (_cwd: string, path: string) => {
      if (path === "src/gone") throw new Error("not found");
      return directory(path);
    });
    const { result } = mount();

    await act(async () => {
      await result.current.revealDirectory("src/gone/deeper");
    });

    expect(client.listDirectory).toHaveBeenCalledTimes(3);
    expect(usePanelStore.getState().expandedPathsByWorkspace[STATE_KEY]).toBeUndefined();
  });

  it("selects and clears the highlighted entry", () => {
    const { result } = mount();

    act(() => result.current.selectExplorerEntry("src/app.ts"));
    expect(explorerState()?.selectedEntryPath).toBe("src/app.ts");

    act(() => result.current.selectExplorerEntry(null));
    expect(explorerState()?.selectedEntryPath).toBeNull();
  });

  it("keeps separate state for each workspace", async () => {
    const { result, rerender } = mount({ workspaceId: "ws-1", workspaceRoot: ROOT });
    await act(async () => {
      await result.current.requestDirectoryListing("src");
    });

    rerender({ workspaceId: "ws-2", workspaceRoot: "/other" });
    await act(async () => {
      await result.current.requestDirectoryListing("docs");
    });

    expect(explorerState("workspace:ws-1")?.currentPath).toBe("src");
    expect(explorerState("workspace:ws-2")?.currentPath).toBe("docs");
    expect(client.listDirectory).toHaveBeenLastCalledWith("/other", "docs");
  });
});

describe("useFileExplorerActions files", () => {
  const encoder = new TextEncoder();

  it("stores a decoded text preview and remembers its byte-order mark", async () => {
    client.readFile.mockResolvedValue({
      bytes: new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("hello")]),
      mime: "text/plain",
      size: 8,
      path: "notes.txt",
      kind: "text",
      modifiedAt: "2026-04-01T00:00:00.000Z",
      revision: "rev-1",
    });
    const { result } = mount();

    await act(async () => {
      await result.current.requestFilePreview("notes.txt");
    });

    expect(client.readFile).toHaveBeenCalledWith(ROOT, "notes.txt");
    expect(explorerState()).toMatchObject({ isLoading: false, lastError: null });
    expect(explorerState()?.files.get("notes.txt")).toEqual({
      path: "notes.txt",
      kind: "text",
      encoding: "utf-8",
      content: "hello",
      hasBom: true,
      mimeType: "text/plain",
      size: 8,
      modifiedAt: "2026-04-01T00:00:00.000Z",
      revision: "rev-1",
    });
  });

  it("marks the preview as pending while the file loads", async () => {
    const read = Promise.withResolvers<unknown>();
    client.readFile.mockReturnValue(read.promise);
    const { result } = mount();

    let pending = Promise.resolve();
    act(() => {
      pending = result.current.requestFilePreview("");
    });
    expect(explorerState()).toMatchObject({
      isLoading: true,
      pendingRequest: { path: ".", mode: "file" },
    });

    read.resolve({
      bytes: new Uint8Array([1, 2]),
      mime: "image/png",
      size: 2,
      path: "logo.png",
      kind: "image",
      modifiedAt: "2026-04-01T00:00:00.000Z",
    });
    await act(async () => {
      await pending;
    });
    expect(explorerState()?.pendingRequest).toBeNull();
    expect(explorerState()?.files.get("logo.png")).toMatchObject({
      kind: "image",
      encoding: "none",
      content: undefined,
      hasBom: false,
    });
  });

  it("records why a preview failed", async () => {
    const { result } = mount();

    client.readFile.mockRejectedValueOnce(new Error("too large"));
    await act(async () => {
      await result.current.requestFilePreview("big.bin");
    });
    expect(explorerState()).toMatchObject({ isLoading: false, lastError: "too large" });

    client.readFile.mockRejectedValueOnce(null);
    await act(async () => {
      await result.current.requestFilePreview("big.bin");
    });
    expect(explorerState()?.lastError).toBe("panels.file.failedToLoadPreview");
  });

  it("returns a download token or the host's refusal", async () => {
    const { result } = mount();
    const token = { token: "tok", fileName: "a.txt", error: null };
    client.requestDownloadToken.mockResolvedValueOnce(token);

    await expect(result.current.requestFileDownloadToken("a.txt")).resolves.toBe(token);
    expect(client.requestDownloadToken).toHaveBeenCalledWith(ROOT, "a.txt");

    client.requestDownloadToken.mockResolvedValueOnce({ error: "outside workspace" });
    await expect(result.current.requestFileDownloadToken("../etc")).rejects.toThrow(
      "outside workspace",
    );
  });

  it("reads a bounded number of bytes", async () => {
    const { result } = mount();
    const file = { bytes: new Uint8Array([1]), path: "a.bin" };
    client.readFile.mockResolvedValue(file);

    await expect(result.current.requestFileBytes("a.bin", 1024)).resolves.toBe(file);
    expect(client.readFile).toHaveBeenCalledWith(ROOT, "a.bin", undefined, 1024);
  });
});

describe("useFileExplorerActions entry mutations", () => {
  it("creates an entry and refreshes its parent in place", async () => {
    client.createFileEntry.mockResolvedValue({ success: true, path: "src/new.ts" });
    const { result } = mount();
    await act(async () => {
      await result.current.requestDirectoryListing(".");
    });
    client.listDirectory.mockClear();

    let payload: unknown;
    await act(async () => {
      payload = await result.current.createEntry({
        parentPath: "src",
        name: "new.ts",
        kind: "file",
      });
    });

    expect(payload).toEqual({ success: true, path: "src/new.ts" });
    expect(client.createFileEntry).toHaveBeenCalledWith({
      cwd: ROOT,
      parentPath: "src",
      name: "new.ts",
      kind: "file",
    });
    expect(client.listDirectory).toHaveBeenCalledWith(ROOT, "src");
    expect(explorerState()).toMatchObject({ currentPath: ".", history: ["."] });
  });

  it("refreshes the parent directory after a rename, duplicate or delete", async () => {
    client.renameFileEntry.mockResolvedValue({ success: true });
    client.duplicateFileEntry.mockResolvedValue({ success: true });
    client.deleteFileEntry.mockResolvedValue({ success: true });
    const { result } = mount();

    await act(async () => {
      await result.current.renameEntry({ path: "src/lib/a.ts", name: "b.ts" });
      await result.current.duplicateEntry("docs/guide.md");
      await result.current.deleteEntry("README.md");
    });

    expect(client.renameFileEntry).toHaveBeenCalledWith({
      cwd: ROOT,
      path: "src/lib/a.ts",
      name: "b.ts",
    });
    expect(client.duplicateFileEntry).toHaveBeenCalledWith({ cwd: ROOT, path: "docs/guide.md" });
    expect(client.deleteFileEntry).toHaveBeenCalledWith({ cwd: ROOT, path: "README.md" });
    expect(client.listDirectory.mock.calls.map(([, path]) => path)).toEqual([
      "src/lib",
      "docs",
      ".",
    ]);
  });

  it("returns the host's failure without refreshing anything", async () => {
    const failure = { success: false, error: "exists" };
    client.createFileEntry.mockResolvedValue(failure);
    client.renameFileEntry.mockResolvedValue(failure);
    client.duplicateFileEntry.mockResolvedValue(failure);
    client.deleteFileEntry.mockResolvedValue(failure);
    const { result } = mount();

    await expect(
      result.current.createEntry({ parentPath: ".", name: "a", kind: "directory" }),
    ).resolves.toBe(failure);
    await expect(result.current.renameEntry({ path: "a", name: "b" })).resolves.toBe(failure);
    await expect(result.current.duplicateEntry("a")).resolves.toBe(failure);
    await expect(result.current.deleteEntry("a")).resolves.toBe(failure);

    expect(client.listDirectory).not.toHaveBeenCalled();
  });
});
