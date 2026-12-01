/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import React, { useCallback, useMemo, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import type { InlinePathTarget } from "./parse";
import { AssistantFileLinkResolverProvider } from "./provider";
import type { DirectorySuggestionResult } from "./resolver";
import { useAssistantFileLinkActions, useFileLink } from "./use-file-link";
import type { OpenFileDisposition } from "@/workspace/file-open";
import { createAssistantMarkdownParser } from "@/utils/assistant-markdown-parser";
import { openExternalUrl } from "@/utils/open-external-url";

vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: vi.fn(async () => {}),
}));

const localOpening = vi.hoisted(() => ({ local: false, openDirectory: vi.fn(async () => true) }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => localOpening.local }));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => ({ opener: { openDirectory: localOpening.openDirectory } }),
}));
afterEach(() => {
  localOpening.local = false;
  localOpening.openDirectory.mockClear();
});

const SOURCE = {
  href: "http://dumm.md",
  text: "dumm.md",
  markup: "linkify",
};

function resolvedSuggestions(
  entries: DirectorySuggestionResult["entries"],
): DirectorySuggestionResult {
  return { entries, error: null };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return { promise, resolve, reject };
}

interface OpenedFile {
  target: InlinePathTarget;
  disposition: OpenFileDisposition;
}

interface TestClient {
  getDirectorySuggestions: (input: {
    query: string;
    cwd: string;
    includeFiles: true;
    includeDirectories: false;
    matchMode: "suffix";
    limit: number;
  }) => Promise<DirectorySuggestionResult>;
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function createToast(): ToastApi {
  return {
    show: vi.fn<ToastApi["show"]>(),
    copied: vi.fn<ToastApi["copied"]>(),
    error: vi.fn<ToastApi["error"]>(),
  };
}

function createWrapper(input: { client: TestClient; openedFiles: OpenedFile[]; toast?: ToastApi }) {
  const queryClient = createQueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    const openWorkspaceFile = useCallback(
      (target: InlinePathTarget, disposition: OpenFileDisposition) => {
        input.openedFiles.push({ target, disposition });
      },
      [],
    );

    return (
      <QueryClientProvider client={queryClient}>
        <AssistantFileLinkResolverProvider
          client={input.client}
          serverId="server-1"
          workspaceRoot="/Users/test/project"
          onOpenWorkspaceFile={openWorkspaceFile}
          toast={input.toast}
        >
          {children}
        </AssistantFileLinkResolverProvider>
      </QueryClientProvider>
    );
  };
}

describe("useFileLink", () => {
  it("opens a Unicode Markdown link using the filesystem name rather than its encoded href", async () => {
    const parser = createAssistantMarkdownParser();
    const href = parser
      .parse("[采购方案](<docs/采购 与云资源.md#L12>)", {})
      .flatMap((token) => token.children ?? [])
      .find((token) => token.type === "link_open")
      ?.attrGet("href");
    expect(href).toContain("%E9%87%87");
    const getDirectorySuggestions = vi.fn(async () => resolvedSuggestions([]));
    const openedFiles: OpenedFile[] = [];
    const { result } = renderHook(() => useFileLink({ href: href! }), {
      wrapper: createWrapper({ client: { getDirectorySuggestions }, openedFiles }),
    });

    await act(async () => {
      await result.current.onPress();
    });

    expect(openedFiles).toEqual([
      {
        target: {
          raw: href,
          path: "/Users/test/project/docs/采购 与云资源.md",
          lineStart: 12,
          lineEnd: undefined,
        },
        disposition: "preferred",
      },
    ]);
    expect(getDirectorySuggestions).not.toHaveBeenCalled();
  });

  it("returns the same object across no-op parent rerenders", () => {
    const getDirectorySuggestions = vi.fn(async () => resolvedSuggestions([]));
    const queryClient = createQueryClient();
    const Provider = AssistantFileLinkResolverProvider as React.ComponentType<
      Omit<React.ComponentProps<typeof AssistantFileLinkResolverProvider>, "children"> & {
        children?: ReactNode;
      }
    >;

    function ChurningProviderWrapper({ children }: { children: ReactNode }) {
      return React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          Provider,
          {
            client: { getDirectorySuggestions },
            serverId: "server-1",
            workspaceRoot: "/Users/test/project",
            onOpenWorkspaceFile: () => {},
            toast: createToast(),
          },
          children,
        ),
      );
    }

    const { result, rerender } = renderHook(() => useFileLink({ ...SOURCE }), {
      wrapper: ChurningProviderWrapper,
    });
    const first = result.current;

    rerender();

    expect(result.current).toBe(first);
    expect(result.current.onHoverIn).toBe(first.onHoverIn);
    expect(result.current.onPress).toBe(first.onPress);
    expect(result.current.open).toBe(first.open);
  });

  it("does not cache unresolved lookups forever", async () => {
    const getDirectorySuggestions = vi
      .fn()
      .mockResolvedValueOnce(resolvedSuggestions([]))
      .mockResolvedValueOnce(resolvedSuggestions([{ path: "docs/dumm.md", kind: "file" }]));
    const openedFiles: OpenedFile[] = [];
    const toast = createToast();
    const { result } = renderHook(() => useFileLink(SOURCE), {
      wrapper: createWrapper({
        client: { getDirectorySuggestions },
        openedFiles,
        toast,
      }),
    });

    act(() => {
      result.current.onPress();
    });
    await waitFor(() => {
      expect(toast.show).toHaveBeenCalledWith("No file found for dumm.md", {
        variant: "error",
        testID: "assistant-file-link-not-found-toast",
      });
    });

    act(() => {
      result.current.onPress();
    });
    await waitFor(() => {
      expect(openedFiles).toEqual([
        {
          target: {
            raw: "dumm.md",
            path: "/Users/test/project/docs/dumm.md",
            lineStart: undefined,
            lineEnd: undefined,
          },
          disposition: "preferred",
        },
      ]);
    });
    expect(getDirectorySuggestions).toHaveBeenCalledTimes(2);
  });

  it("click retries after hover prefetch fails", async () => {
    const getDirectorySuggestions = vi
      .fn()
      .mockRejectedValueOnce(new Error("daemon unavailable"))
      .mockResolvedValueOnce(resolvedSuggestions([{ path: "docs/dumm.md", kind: "file" }]));
    const openedFiles: OpenedFile[] = [];
    const { result } = renderHook(() => useFileLink(SOURCE), {
      wrapper: createWrapper({
        client: { getDirectorySuggestions },
        openedFiles,
      }),
    });

    act(() => {
      result.current.onHoverIn();
    });
    await waitFor(() => {
      expect(getDirectorySuggestions).toHaveBeenCalledTimes(1);
    });

    act(() => {
      result.current.onPress();
    });
    await waitFor(() => {
      expect(openedFiles).toHaveLength(1);
    });
    expect(getDirectorySuggestions).toHaveBeenCalledTimes(2);
  });

  it("dedupes two links pointing at the same source", async () => {
    const deferred = createDeferred<DirectorySuggestionResult>();
    const getDirectorySuggestions = vi.fn(() => deferred.promise);
    const openedFiles: OpenedFile[] = [];
    const { result } = renderHook(
      () => ({
        first: useFileLink(SOURCE),
        second: useFileLink(SOURCE),
      }),
      {
        wrapper: createWrapper({
          client: { getDirectorySuggestions },
          openedFiles,
        }),
      },
    );

    act(() => {
      result.current.first.onHoverIn();
      result.current.second.onHoverIn();
    });
    await waitFor(() => {
      expect(getDirectorySuggestions).toHaveBeenCalledTimes(1);
    });
    deferred.resolve(resolvedSuggestions([{ path: "docs/dumm.md", kind: "file" }]));
    await waitFor(() => {
      expect(result.current.first.target?.path).toBe("/Users/test/project/docs/dumm.md");
      expect(result.current.second.target?.path).toBe("/Users/test/project/docs/dumm.md");
    });
  });

  it("hover then click uses the prefetched result", async () => {
    const getDirectorySuggestions = vi.fn(async () =>
      resolvedSuggestions([{ path: "docs/dumm.md", kind: "file" }]),
    );
    const openedFiles: OpenedFile[] = [];
    const { result } = renderHook(() => useFileLink(SOURCE), {
      wrapper: createWrapper({
        client: { getDirectorySuggestions },
        openedFiles,
      }),
    });

    act(() => {
      result.current.onHoverIn();
    });
    await waitFor(() => {
      expect(result.current.target?.path).toBe("/Users/test/project/docs/dumm.md");
    });

    act(() => {
      result.current.onPress();
    });
    await waitFor(() => {
      expect(openedFiles).toHaveLength(1);
    });
    expect(getDirectorySuggestions).toHaveBeenCalledTimes(1);
  });

  it("does not open a stale result after the workspace changes", async () => {
    const deferred = createDeferred<DirectorySuggestionResult>();
    const getDirectorySuggestions = vi.fn(() => deferred.promise);
    const openedFiles: OpenedFile[] = [];
    const queryClient = createQueryClient();

    function Wrapper({ children }: { children: ReactNode }) {
      const [workspaceRoot, setWorkspaceRoot] = useState("/Users/test/project");
      const client = useMemo(() => ({ getDirectorySuggestions }), []);
      const openWorkspaceFile = useCallback(
        (target: InlinePathTarget, disposition: OpenFileDisposition) => {
          openedFiles.push({ target, disposition });
        },
        [],
      );
      return (
        <QueryClientProvider client={queryClient}>
          <AssistantFileLinkResolverProvider
            client={client}
            serverId="server-1"
            workspaceRoot={workspaceRoot}
            onOpenWorkspaceFile={openWorkspaceFile}
          >
            <WorkspaceSwitchContext.Provider value={setWorkspaceRoot}>
              {children}
            </WorkspaceSwitchContext.Provider>
          </AssistantFileLinkResolverProvider>
        </QueryClientProvider>
      );
    }

    const { result } = renderHook(
      () => ({
        link: useFileLink(SOURCE),
        setWorkspaceRoot: React.useContext(WorkspaceSwitchContext),
      }),
      { wrapper: Wrapper },
    );

    act(() => {
      result.current.link.onPress();
    });
    act(() => {
      result.current.setWorkspaceRoot("/Users/test/other");
    });
    deferred.resolve(resolvedSuggestions([{ path: "docs/dumm.md", kind: "file" }]));

    await waitFor(() => {
      expect(getDirectorySuggestions).toHaveBeenCalledTimes(1);
    });
    expect(openedFiles).toEqual([]);
  });
});

const WorkspaceSwitchContext = React.createContext<(workspaceRoot: string) => void>(() => {});

describe("directory link dispatch", () => {
  it.each([true, false])(
    "only opens directories through the system for a local Host (%s)",
    async (local) => {
      localOpening.local = local;
      const openedFiles: OpenedFile[] = [];
      const { result } = renderHook(
        () => useFileLink({ href: "/tmp/reports", text: "/tmp/reports", markup: "link" }),
        {
          wrapper: createWrapper({
            client: { getDirectorySuggestions: vi.fn(async () => resolvedSuggestions([])) },
            openedFiles,
          }),
        },
      );
      await act(async () => {
        result.current.onPress();
      });
      expect(localOpening.openDirectory).toHaveBeenCalledTimes(local ? 1 : 0);
      await waitFor(() => expect(openedFiles).toHaveLength(local ? 0 : 1));
    },
  );
});

describe("external link dispatch", () => {
  it("reports a rejected platform opener instead of leaving it unhandled", async () => {
    vi.mocked(openExternalUrl).mockRejectedValueOnce(new Error("No app can open this link"));
    const toast = createToast();
    const { result } = renderHook(
      () => useFileLink({ href: "mailto:someone@example.com", markup: "link" }),
      {
        wrapper: createWrapper({
          client: { getDirectorySuggestions: vi.fn(async () => resolvedSuggestions([])) },
          openedFiles: [],
          toast,
        }),
      },
    );
    await act(async () => {
      result.current.onPress();
    });
    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith("No app can open this link", { variant: "error" }),
    );
  });
});

describe("useAssistantFileLinkActions", () => {
  function renderActions(openedFiles: OpenedFile[] = []) {
    const getDirectorySuggestions = vi.fn(async () =>
      resolvedSuggestions([{ path: "docs/dumm.md", kind: "file" }]),
    );
    const { result } = renderHook(() => useAssistantFileLinkActions(), {
      wrapper: createWrapper({ client: { getDirectorySuggestions }, openedFiles }),
    });
    return { actions: result.current, getDirectorySuggestions };
  }

  it("says which links can be opened and which name a file", () => {
    const { actions } = renderActions();

    expect(actions.canOpen({ href: "https://example.com" })).toBe(true);
    expect(actions.canOpen({ href: "/Users/test/project/src/app.ts" })).toBe(true);
    expect(actions.canOpen(SOURCE)).toBe(true);
    expect(actions.canOpen({ href: "   " })).toBe(false);

    expect(actions.canResolveFile({ href: "/Users/test/project/src/app.ts" })).toBe(true);
    expect(actions.canResolveFile(SOURCE)).toBe(true);
    expect(actions.canResolveFile({ href: "https://example.com" })).toBe(false);
  });

  it("opens any link with the requested disposition", async () => {
    const openedFiles: OpenedFile[] = [];
    const { actions } = renderActions(openedFiles);

    await act(async () => {
      actions.open({ href: "/Users/test/project/src/app.ts:4", markup: "link" }, "side");
    });

    expect(openedFiles).toEqual([
      {
        target: expect.objectContaining({ path: "/Users/test/project/src/app.ts", lineStart: 4 }),
        disposition: "side",
      },
    ]);
  });
});

describe("resolved link hover", () => {
  it("does not look up a link that is already resolved", () => {
    const getDirectorySuggestions = vi.fn(async () => resolvedSuggestions([]));
    const { result } = renderHook(
      () => useFileLink({ href: "/Users/test/project/src/app.ts", markup: "link" }),
      { wrapper: createWrapper({ client: { getDirectorySuggestions }, openedFiles: [] }) },
    );

    act(() => {
      result.current.onHoverIn();
    });

    expect(getDirectorySuggestions).not.toHaveBeenCalled();
    expect(result.current.target?.path).toBe("/Users/test/project/src/app.ts");
    expect(result.current.tooltipPath).not.toBeNull();
  });
});

describe("local directory opener", () => {
  function renderDirectoryLink(input: { openedFiles: OpenedFile[]; toast?: ToastApi }) {
    localOpening.local = true;
    return renderHook(
      () => useFileLink({ href: "/tmp/reports", text: "/tmp/reports", markup: "link" }),
      {
        wrapper: createWrapper({
          client: { getDirectorySuggestions: vi.fn(async () => resolvedSuggestions([])) },
          ...input,
        }),
      },
    );
  }

  it("falls back to the workspace when the system declines the path", async () => {
    localOpening.openDirectory.mockResolvedValueOnce(false);
    const openedFiles: OpenedFile[] = [];
    const { result } = renderDirectoryLink({ openedFiles });

    await act(async () => {
      result.current.onPress();
    });

    await waitFor(() => expect(openedFiles).toHaveLength(1));
    expect(openedFiles[0]?.target.path).toBe("/tmp/reports");
  });

  it("reports a failed system opener without opening the workspace file", async () => {
    localOpening.openDirectory.mockRejectedValueOnce(new Error("Permission denied"));
    const openedFiles: OpenedFile[] = [];
    const toast = createToast();
    const { result } = renderDirectoryLink({ openedFiles, toast });

    await act(async () => {
      result.current.onPress();
    });

    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith("Permission denied", { variant: "error" }),
    );
    expect(openedFiles).toEqual([]);
  });
});

describe("stale link results", () => {
  function renderSwitchable(input: {
    source: Parameters<typeof useFileLink>[0];
    getDirectorySuggestions: TestClient["getDirectorySuggestions"];
    toast?: ToastApi;
  }) {
    const queryClient = createQueryClient();
    function Wrapper({ children }: { children: ReactNode }) {
      const [workspaceRoot, setWorkspaceRoot] = useState("/Users/test/project");
      const client = useMemo(
        () => ({ getDirectorySuggestions: input.getDirectorySuggestions }),
        [],
      );
      return (
        <QueryClientProvider client={queryClient}>
          <AssistantFileLinkResolverProvider
            client={client}
            serverId="server-1"
            workspaceRoot={workspaceRoot}
            toast={input.toast}
          >
            <WorkspaceSwitchContext.Provider value={setWorkspaceRoot}>
              {children}
            </WorkspaceSwitchContext.Provider>
          </AssistantFileLinkResolverProvider>
        </QueryClientProvider>
      );
    }
    return renderHook(
      () => ({
        link: useFileLink(input.source),
        setWorkspaceRoot: React.useContext(WorkspaceSwitchContext),
      }),
      { wrapper: Wrapper },
    );
  }

  it("does not report a missing file after the workspace changes", async () => {
    const deferred = createDeferred<DirectorySuggestionResult>();
    const getDirectorySuggestions = vi.fn(() => deferred.promise);
    const toast = createToast();
    const { result } = renderSwitchable({ source: SOURCE, getDirectorySuggestions, toast });

    act(() => {
      result.current.link.onPress();
    });
    act(() => {
      result.current.setWorkspaceRoot("/Users/test/other");
    });
    await act(async () => {
      deferred.resolve(resolvedSuggestions([]));
      await deferred.promise;
    });

    expect(getDirectorySuggestions).toHaveBeenCalledOnce();
    expect(toast.show).not.toHaveBeenCalled();
  });
});
