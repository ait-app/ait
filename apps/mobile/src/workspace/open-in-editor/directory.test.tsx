/** @vitest-environment jsdom */
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenDirectoryInEditor } from "./directory";

const mocks = vi.hoisted(() => ({
  isLocalDaemon: true,
  preferredEditorId: null as string | null | undefined,
  listTargets: vi.fn(),
  openTarget: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/hooks/use-is-local-daemon", () => ({
  useIsLocalDaemon: () => mocks.isLocalDaemon,
}));
vi.mock("@/hooks/use-preferred-editor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-preferred-editor")>()),
  usePreferredEditor: () => ({ preferredEditorId: mocks.preferredEditorId }),
}));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => ({
    editor: { listTargets: mocks.listTargets, openTarget: mocks.openTarget },
  }),
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: mocks.toastError }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const targets = [
  { id: "finder", label: "Finder", kind: "file-manager", icon: { kind: "symbol", name: "folder" } },
  { id: "vscode", label: "VS Code", kind: "editor", icon: { kind: "symbol", name: "terminal" } },
  { id: "cursor", label: "Cursor", kind: "editor", icon: { kind: "symbol", name: "terminal" } },
];

let queryClient: QueryClient;

function renderAction() {
  return renderHook(
    () => useOpenDirectoryInEditor({ serverId: "host", workspaceDirectory: "/repos/app" }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.isLocalDaemon = true;
  mocks.preferredEditorId = null;
  mocks.listTargets.mockReset().mockResolvedValue(targets);
  mocks.openTarget.mockReset().mockResolvedValue(undefined);
  mocks.toastError.mockReset();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("useOpenDirectoryInEditor", () => {
  it("opens a workspace subdirectory in the first editor, never the file manager", async () => {
    const { result } = renderAction();
    await waitFor(() => expect(result.current?.targetName).toBe("VS Code"));

    result.current?.open("packages/api");

    await waitFor(() =>
      expect(mocks.openTarget).toHaveBeenCalledWith({
        editorId: "vscode",
        workspacePath: "/repos/app/packages/api",
      }),
    );
  });

  it("uses the remembered editor", async () => {
    mocks.preferredEditorId = "cursor";
    const { result } = renderAction();
    await waitFor(() => expect(result.current?.targetName).toBe("Cursor"));

    result.current?.open("/repos/app/docs");

    await waitFor(() =>
      expect(mocks.openTarget).toHaveBeenCalledWith({
        editorId: "cursor",
        workspacePath: "/repos/app/docs",
      }),
    );
  });

  it("does not open a directory outside the workspace", async () => {
    const { result } = renderAction();
    await waitFor(() => expect(result.current).not.toBeNull());

    result.current?.open("/elsewhere/project");

    expect(mocks.openTarget).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("reports the editor's error, or a generic message for a non-error rejection", async () => {
    mocks.openTarget.mockRejectedValueOnce(new Error("VS Code is not installed"));
    const { result } = renderAction();
    await waitFor(() => expect(result.current).not.toBeNull());

    result.current?.open("packages/api");
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("VS Code is not installed"));

    mocks.openTarget.mockRejectedValueOnce("boom");
    result.current?.open("packages/api");
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenLastCalledWith("sidebar.project.actions.openFolderFailed"),
    );
  });

  it("offers no action for a remote daemon or while the preference is still loading", async () => {
    mocks.isLocalDaemon = false;
    expect(renderAction().result.current).toBeNull();
    expect(mocks.listTargets).not.toHaveBeenCalled();
    cleanup();

    mocks.isLocalDaemon = true;
    mocks.preferredEditorId = undefined;
    const { result } = renderAction();
    await waitFor(() => expect(mocks.listTargets).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(result.current).toBeNull();
  });
});
