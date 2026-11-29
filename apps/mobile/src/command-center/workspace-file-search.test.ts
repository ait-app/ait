/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useWorkspaceFileSearch } from "./workspace-file-search";
import { describeWorkspaceFilePath } from "./workspace-file-search-model";

interface SuggestionsPayload {
  entries: { path: string }[];
  error?: string | null;
}

const mocks = vi.hoisted(() => ({
  selection: null as { serverId: string; workspaceId: string } | null,
  cwd: null as string | null,
  client: null as { getDirectorySuggestions: (input: unknown) => Promise<unknown> } | null,
  openWorkspaceFileFromExplorer: vi.fn(),
  clearFocusRestore: vi.fn(),
  showMobileAgent: vi.fn(),
  openTab: vi.fn(),
  focusTab: vi.fn(),
}));

vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => mocks.selection,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceDirectory: () => mocks.cwd,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({ sessions: { host: { client: mocks.client } } }),
}));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: { getState: () => ({ showMobileAgent: mocks.showMobileAgent }) },
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: {
    getState: () => ({ openTab: mocks.openTab, focusTab: mocks.focusTab }),
  },
}));
vi.mock("@/screens/workspace/workspace-file-open-command", () => ({
  openWorkspaceFileFromExplorer: mocks.openWorkspaceFileFromExplorer,
}));
vi.mock("@/utils/command-center-focus-restore", () => ({
  clearCommandCenterFocusRestoreElement: mocks.clearFocusRestore,
}));

describe("describeWorkspaceFilePath", () => {
  it("separates a workspace-relative file into its row labels", () => {
    expect(describeWorkspaceFilePath("src/components/message.tsx")).toEqual({
      path: "src/components/message.tsx",
      name: "message.tsx",
      directory: "src/components",
    });
  });

  it("normalizes Windows separators before opening or presenting a file", () => {
    expect(describeWorkspaceFilePath("src\\components\\message.tsx")).toEqual({
      path: "src/components/message.tsx",
      name: "message.tsx",
      directory: "src/components",
    });
  });

  it("keeps root files free of a redundant directory label", () => {
    expect(describeWorkspaceFilePath("package.json")).toEqual({
      path: "package.json",
      name: "package.json",
      directory: "",
    });
  });
});

describe("useWorkspaceFileSearch", () => {
  const getDirectorySuggestions = vi.fn<(input: unknown) => Promise<SuggestionsPayload>>();

  function search(initial: { enabled: boolean; query: string }) {
    return renderHook(
      (input: { enabled: boolean; query: string }) => useWorkspaceFileSearch(input),
      {
        initialProps: initial,
      },
    );
  }

  function files(...paths: string[]): SuggestionsPayload {
    return { entries: paths.map((path) => ({ path })) };
  }

  async function elapse(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms); // virtual time
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    getDirectorySuggestions.mockReset().mockResolvedValue(files());
    mocks.selection = { serverId: "host", workspaceId: "ws-1" };
    mocks.cwd = "/repo";
    mocks.client = { getDirectorySuggestions };
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("asks nothing of the daemon while disabled", async () => {
    const hook = search({ enabled: false, query: "mess" });
    await elapse(500);
    expect(getDirectorySuggestions).not.toHaveBeenCalled();
    expect(hook.result.current).toMatchObject({ entries: [], loading: false, error: null });
  });

  it("lists workspace files straight away for an empty query", async () => {
    getDirectorySuggestions.mockResolvedValue(files("src/app.ts", "docs\\guide.md"));
    const hook = search({ enabled: true, query: "" });
    expect(hook.result.current.loading).toBe(true);

    await elapse(0);
    expect(getDirectorySuggestions).toHaveBeenCalledExactlyOnceWith({
      cwd: "/repo",
      query: "",
      includeFiles: true,
      includeDirectories: false,
      limit: 100,
    });
    expect(hook.result.current).toMatchObject({
      loading: false,
      error: null,
      entries: [
        { path: "src/app.ts", name: "app.ts", directory: "src" },
        { path: "docs/guide.md", name: "guide.md", directory: "docs" },
      ],
    });
  });

  it("waits for typing to pause and searches only for the latest query", async () => {
    const hook = search({ enabled: true, query: "m" });
    await elapse(60);
    hook.rerender({ enabled: true, query: "me" });
    await elapse(60);
    expect(getDirectorySuggestions).not.toHaveBeenCalled();

    await elapse(40);
    expect(getDirectorySuggestions).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ query: "me" }),
    );
  });

  it("keeps showing the previous matches while the next query is searched", async () => {
    getDirectorySuggestions.mockResolvedValueOnce(files("src/message.tsx"));
    const hook = search({ enabled: true, query: "mess" });
    await elapse(100);
    expect(hook.result.current.entries).toHaveLength(1);

    getDirectorySuggestions.mockResolvedValueOnce(files("src/messages/index.ts"));
    hook.rerender({ enabled: true, query: "messa" });
    expect(hook.result.current.loading).toBe(true);
    expect(hook.result.current.entries.map((entry) => entry.path)).toEqual(["src/message.tsx"]);

    await elapse(100);
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.entries.map((entry) => entry.path)).toEqual([
      "src/messages/index.ts",
    ]);
  });

  it("drops the previous workspace's matches as soon as the workspace changes", async () => {
    getDirectorySuggestions.mockResolvedValueOnce(files("src/message.tsx"));
    const hook = search({ enabled: true, query: "mess" });
    await elapse(100);
    expect(hook.result.current.entries).toHaveLength(1);

    mocks.selection = { serverId: "host", workspaceId: "ws-2" };
    mocks.cwd = "/other";
    hook.rerender({ enabled: true, query: "mess" });
    expect(hook.result.current.entries).toEqual([]);
    expect(hook.result.current.loading).toBe(true);
  });

  it("ignores an answer that arrives after the query moved on", async () => {
    let answerFirst!: (payload: SuggestionsPayload) => void;
    getDirectorySuggestions.mockReturnValueOnce(
      new Promise<SuggestionsPayload>((resolve) => {
        answerFirst = resolve;
      }),
    );
    const hook = search({ enabled: true, query: "old" });
    await elapse(100);

    getDirectorySuggestions.mockResolvedValueOnce(files("new.ts"));
    hook.rerender({ enabled: true, query: "new" });
    await elapse(100);
    await act(async () => answerFirst(files("old.ts")));
    expect(hook.result.current.entries.map((entry) => entry.path)).toEqual(["new.ts"]);
  });

  it("clears results when the search is turned off", async () => {
    getDirectorySuggestions.mockResolvedValue(files("src/message.tsx"));
    const hook = search({ enabled: true, query: "mess" });
    await elapse(100);
    hook.rerender({ enabled: false, query: "mess" });
    expect(hook.result.current).toMatchObject({ entries: [], loading: false, error: null });
  });

  it("reports the daemon's own error and shows no stale matches", async () => {
    getDirectorySuggestions.mockResolvedValue({
      entries: [{ path: "ignored.ts" }],
      error: "Directory is not readable",
    });
    const hook = search({ enabled: true, query: "mess" });
    await elapse(100);
    expect(hook.result.current).toMatchObject({
      entries: [],
      loading: false,
      error: "Directory is not readable",
    });
  });

  it("reports a failed request", async () => {
    getDirectorySuggestions.mockRejectedValue(new Error("socket closed"));
    const hook = search({ enabled: true, query: "mess" });
    await elapse(100);
    expect(hook.result.current).toMatchObject({
      entries: [],
      loading: false,
      error: "socket closed",
    });
  });

  it("strips the RPC bookkeeping from a daemon error message", async () => {
    const failure = new Error("Search timed out requestType=directory_suggestions code=TIMEOUT");
    failure.name = "DaemonRpcError";
    getDirectorySuggestions.mockRejectedValue(failure);
    const hook = search({ enabled: true, query: "mess" });
    await elapse(100);
    expect(hook.result.current.error).toBe("Search timed out");
  });

  it("reports a thrown non-error value as text", async () => {
    getDirectorySuggestions.mockRejectedValue("offline");
    const hook = search({ enabled: true, query: "mess" });
    await elapse(100);
    expect(hook.result.current.error).toBe("offline");
  });

  it.each([
    ["no workspace is active", () => (mocks.selection = null)],
    ["the workspace has no directory", () => (mocks.cwd = null)],
    ["the host has no client", () => (mocks.client = null)],
  ])("does not search when %s", async (_name, arrange) => {
    arrange();
    const hook = search({ enabled: true, query: "mess" });
    await elapse(200);
    expect(getDirectorySuggestions).not.toHaveBeenCalled();
    expect(hook.result.current).toMatchObject({ entries: [], loading: false, error: null });
  });

  it("opens a picked file in the active workspace and gives up restoring the old focus", () => {
    const hook = search({ enabled: false, query: "" });
    hook.result.current.openFile("src/message.tsx");

    expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
    expect(mocks.openWorkspaceFileFromExplorer).toHaveBeenCalledOnce();
    const [request] = mocks.openWorkspaceFileFromExplorer.mock.calls[0];
    const persistenceKey = buildWorkspaceTabPersistenceKey({
      serverId: "host",
      workspaceId: "ws-1",
    });
    expect(request).toMatchObject({
      filePath: "src/message.tsx",
      persistenceKey,
      closeExplorerAfterOpen: true,
      showMobileAgent: mocks.showMobileAgent,
      focusWorkspaceTab: mocks.focusTab,
    });

    const target = { kind: "file", path: "src/message.tsx" };
    request.openWorkspaceTabInFocusedPane(persistenceKey, target, "focused-pane");
    expect(mocks.openTab).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: persistenceKey,
      target,
      intent: "reveal",
      placement: "focused-pane",
    });
  });

  it("opens nothing when no workspace is active", () => {
    mocks.selection = null;
    const hook = search({ enabled: false, query: "" });
    hook.result.current.openFile("src/message.tsx");
    expect(mocks.openWorkspaceFileFromExplorer).not.toHaveBeenCalled();
    expect(mocks.clearFocusRestore).not.toHaveBeenCalled();
  });
});
