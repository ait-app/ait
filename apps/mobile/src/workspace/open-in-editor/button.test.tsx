// @vitest-environment jsdom
import React, { type ReactElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceOpenInEditorButton } from "./button";

const mocks = vi.hoisted(() => ({
  bridge: { current: null as null | { listTargets: unknown; openTarget: unknown } },
  listTargets: vi.fn(),
  openTarget: vi.fn(),
  openExternalUrl: vi.fn(),
  toastError: vi.fn(),
  updatePreferredEditor: vi.fn(async (_id: string | null) => undefined),
  preferredEditorId: { current: null as string | null | undefined },
  isLocalDaemon: { current: true },
  isConnected: { current: true },
  checkoutStatus: { current: null as unknown },
  resolvedForge: { current: null as unknown },
  statusQueryCwd: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => (mocks.bridge.current ? { editor: mocks.bridge.current } : null),
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: mocks.toastError }),
}));
vi.mock("@/git/use-status-query", () => ({
  useCheckoutStatusQuery: ({ cwd }: { cwd: string }) => {
    mocks.statusQueryCwd(cwd);
    return { status: cwd ? mocks.checkoutStatus.current : null };
  },
}));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: () => ({ resolvedForge: mocks.resolvedForge.current }),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useIsLocalDaemon: () => mocks.isLocalDaemon.current,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => mocks.isConnected.current,
}));
vi.mock("@/hooks/use-preferred-editor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-preferred-editor")>()),
  usePreferredEditor: () => ({
    preferredEditorId: mocks.preferredEditorId.current,
    isLoading: false,
    updatePreferredEditor: mocks.updatePreferredEditor,
  }),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock("@/components/icons/editor-target-icon", () => ({
  EditorTargetIcon: ({ icon }: { icon: { kind: string; name?: string } }) => (
    <span data-testid="editor-icon">{icon.name ?? icon.kind}</span>
  ),
}));
vi.mock("@/git/forge-icon", () => ({
  ForgeBrandIcon: ({ iconKind }: { iconKind: string }) => (
    <span data-testid="forge-icon">{iconKind}</span>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="open-spinner" />,
}));
vi.mock("lucide-react-native", () => ({
  Check: () => <span data-testid="preferred-check" />,
  ChevronDown: () => <span />,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({
    children,
    testID,
    accessibilityLabel,
  }: {
    children: ReactNode;
    testID: string;
    accessibilityLabel: string;
  }) => (
    <button data-testid={testID} aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
  DropdownMenuContent: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    testID,
    leading,
    trailing,
    onSelect,
  }: {
    children: ReactNode;
    testID: string;
    leading?: ReactElement;
    trailing?: ReactElement;
    onSelect: () => void;
  }) => (
    <button data-testid={testID} onClick={onSelect}>
      {leading}
      {children}
      {trailing}
    </button>
  ),
}));

const editors = [
  { id: "vscode", label: "VS Code", kind: "editor", icon: { kind: "symbol", name: "terminal" } },
  { id: "cursor", label: "Cursor", kind: "editor", icon: { kind: "symbol", name: "folder" } },
];
const gitCheckout = {
  isGit: true,
  remoteUrl: "git@github.com:getpaseo/paseo.git",
  currentBranch: "main",
};

let queryClient: QueryClient;

function renderButton(
  props: Partial<React.ComponentProps<typeof WorkspaceOpenInEditorButton>> = {},
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceOpenInEditorButton serverId="host" cwd="/repo" {...props} />
    </QueryClientProvider>,
  );
}

// The forge target is planned synchronously; the editors arrive once the bridge has listed them.
async function primaryWithEditors(): Promise<HTMLElement> {
  await screen.findByTestId("workspace-open-in-editor-item-vscode");
  return screen.getByTestId("workspace-open-in-editor-primary");
}

function menuItemIds(): string[] {
  return Array.from(
    screen.getByTestId("workspace-open-in-editor-menu").querySelectorAll("button"),
    (item) => item.getAttribute("data-testid") ?? "",
  );
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.listTargets.mockReset().mockResolvedValue(editors);
  mocks.openTarget.mockReset().mockResolvedValue(undefined);
  mocks.openExternalUrl.mockReset().mockResolvedValue(undefined);
  mocks.toastError.mockReset();
  mocks.updatePreferredEditor.mockReset().mockResolvedValue(undefined);
  mocks.statusQueryCwd.mockReset();
  mocks.bridge.current = { listTargets: mocks.listTargets, openTarget: mocks.openTarget };
  mocks.preferredEditorId.current = null;
  mocks.isLocalDaemon.current = true;
  mocks.isConnected.current = true;
  mocks.checkoutStatus.current = gitCheckout;
  mocks.resolvedForge.current = null;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("WorkspaceOpenInEditorButton", () => {
  it("lists local editors before the forge and opens the first one by default", async () => {
    renderButton();

    const primary = await primaryWithEditors();
    expect(primary.getAttribute("aria-label")).toBe(
      'workspace.git.openInEditor.openIn {"target":"VS Code"}',
    );
    expect(primary.textContent).toContain("workspace.git.openInEditor.open");
    expect(menuItemIds()).toEqual([
      "workspace-open-in-editor-item-vscode",
      "workspace-open-in-editor-item-cursor",
      "workspace-open-in-editor-item-github",
    ]);

    fireEvent.click(primary);
    await waitFor(() =>
      expect(mocks.openTarget).toHaveBeenCalledWith({ editorId: "vscode", workspacePath: "/repo" }),
    );
    expect(mocks.openExternalUrl).not.toHaveBeenCalled();
  });

  it("opens the active file at its line in the remembered editor and marks it in the menu", async () => {
    mocks.preferredEditorId.current = "cursor";
    renderButton({ activeFile: { path: "src/app.ts", lineStart: 12 }, hideLabels: true });

    const primary = await primaryWithEditors();
    expect(primary.getAttribute("aria-label")).toBe(
      'workspace.git.openInEditor.openFileIn {"fileName":"app.ts","target":"Cursor"}',
    );
    expect(primary.textContent).not.toContain("workspace.git.openInEditor.open");
    const checks = screen.getAllByTestId("preferred-check");
    expect(checks).toHaveLength(1);
    expect(screen.getByTestId("workspace-open-in-editor-item-cursor").contains(checks[0]!)).toBe(
      true,
    );

    fireEvent.click(primary);
    await waitFor(() =>
      expect(mocks.openTarget).toHaveBeenCalledWith({
        editorId: "cursor",
        workspacePath: "/repo",
        filePath: "/repo/src/app.ts",
        line: 12,
      }),
    );
  });

  it("remembers a target picked from the menu without opening it", async () => {
    renderButton();

    fireEvent.click(await screen.findByTestId("workspace-open-in-editor-item-cursor"));

    expect(mocks.updatePreferredEditor).toHaveBeenCalledWith("cursor");
    expect(mocks.openTarget).not.toHaveBeenCalled();
  });

  it("does not surface a failure to store the preferred editor", async () => {
    mocks.updatePreferredEditor.mockRejectedValue(new Error("storage full"));
    renderButton();

    fireEvent.click(await screen.findByTestId("workspace-open-in-editor-item-github"));

    await waitFor(() => expect(mocks.updatePreferredEditor).toHaveBeenCalledWith("github"));
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("offers only the forge for a remote daemon and opens the branch in the browser", async () => {
    mocks.isLocalDaemon.current = false;
    renderButton();

    const primary = await screen.findByTestId("workspace-open-in-editor-primary");
    expect(primary.getAttribute("aria-label")).toBe(
      'workspace.git.openInEditor.openIn {"target":"GitHub"}',
    );
    expect(screen.getByTestId("forge-icon").textContent).toBe("github");
    expect(screen.queryByTestId("workspace-open-in-editor-caret")).toBeNull();
    expect(mocks.listTargets).not.toHaveBeenCalled();

    fireEvent.click(primary);
    await waitFor(() =>
      expect(mocks.openExternalUrl).toHaveBeenCalledWith(
        "https://github.com/getpaseo/paseo/tree/main",
      ),
    );
  });

  it("shows a spinner and blocks a second open while the editor is launching", async () => {
    let finishOpen: () => void = () => undefined;
    mocks.openTarget.mockReturnValue(
      new Promise<void>((resolve) => {
        finishOpen = resolve;
      }),
    );
    renderButton();
    const primary = await primaryWithEditors();

    fireEvent.click(primary);
    await screen.findByTestId("open-spinner");
    expect(primary.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(primary);
    expect(mocks.openTarget).toHaveBeenCalledTimes(1);

    finishOpen();
    await waitFor(() => expect(screen.queryByTestId("open-spinner")).toBeNull());
    expect(primary.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("reports the editor's error, or a generic message for a non-error rejection", async () => {
    mocks.openTarget.mockRejectedValueOnce(new Error("Cursor is not installed"));
    renderButton();
    const primary = await primaryWithEditors();

    fireEvent.click(primary);
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Cursor is not installed"));

    mocks.openTarget.mockRejectedValueOnce("boom");
    fireEvent.click(primary);
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenLastCalledWith("workspace.git.openInEditor.failedOpen"),
    );
  });

  it("fails the open when the desktop bridge disappears after the targets were listed", async () => {
    renderButton();
    const primary = await primaryWithEditors();

    mocks.bridge.current = null;
    fireEvent.click(primary);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("Desktop editor bridge is unavailable"),
    );
  });

  it("renders nothing for a workspace path it cannot resolve", () => {
    const relative = renderButton({ cwd: "repo" });
    expect(relative.container.innerHTML).toBe("");
    expect(mocks.statusQueryCwd).toHaveBeenLastCalledWith("");
    relative.unmount();

    const blank = renderButton({ cwd: "   " });
    expect(blank.container.innerHTML).toBe("");
  });

  it("skips the checkout query while disconnected and renders nothing without targets", () => {
    mocks.isConnected.current = false;
    mocks.bridge.current = null;

    const view = renderButton();

    expect(mocks.statusQueryCwd).toHaveBeenLastCalledWith("");
    expect(view.container.innerHTML).toBe("");
  });
});
