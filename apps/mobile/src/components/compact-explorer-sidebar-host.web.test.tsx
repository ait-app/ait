// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LayoutChangeEvent } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactExplorerSidebarHost } from "@/components/compact-explorer-sidebar-host";

const mocks = vi.hoisted(() => ({
  gesture: null as null | { enabled: boolean; onOpen: () => void },
  openCompactFileExplorer: vi.fn(),
  showMobileAgent: vi.fn(),
  openFile: vi.fn(),
  openTab: vi.fn(),
  workspaceDirectory: "/workspace" as string | null,
  hasSelection: true,
  explorerActive: false,
  onLayout: null as null | ((event: LayoutChangeEvent) => void),
}));

// The web arrangement of the host; its native arrangement has its own test file.
vi.mock("@/constants/platform", () => ({ isWeb: true }));
// jsdom has no layout engine: the test reports the host row's width.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    View: ({ onLayout, ...props }: ComponentProps<typeof actual.View>) => {
      if (onLayout) mocks.onLayout = onLayout;
      return <actual.View {...props} />;
    },
  };
});
vi.mock("@/stores/navigation-active-workspace-store", () => {
  const selection = { serverId: "host", workspaceId: "workspace" };
  return { useActiveWorkspaceSelection: () => (mocks.hasSelection ? selection : null) };
});
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: () =>
    mocks.workspaceDirectory ? { workspaceDirectory: mocks.workspaceDirectory } : null,
}));
vi.mock("@/components/compact-explorer-sidebar", () => ({
  CompactExplorerSidebar: ({ onOpenFile }: { onOpenFile: (path: string) => void }) => (
    <aside>
      Explorer overlay
      <button onClick={() => onOpenFile("src/app.ts")}>open from overlay</button>
    </aside>
  ),
  NativeExplorerSidebarDock: ({
    onOpenFile,
    containerWidth,
  }: {
    onOpenFile: (path: string) => void;
    containerWidth: number;
  }) => (
    <aside data-testid="dock" data-container-width={containerWidth}>
      Explorer dock
      <button onClick={() => onOpenFile("src/app.ts")}>open from dock</button>
    </aside>
  ),
}));
vi.mock("@/mobile-panels/gestures", () => ({
  useOpenFileExplorerGesture: (input: { enabled: boolean; onOpen: () => void }) => {
    mocks.gesture = input;
    return {};
  },
}));
vi.mock("@/mobile-panels/provider", () => ({
  useIsMobilePanelActive: () => mocks.explorerActive,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
}));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: (select: (state: Record<string, unknown>) => unknown) =>
    select({
      openCompactFileExplorer: mocks.openCompactFileExplorer,
      showMobileAgent: mocks.showMobileAgent,
    }),
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: (select: (state: Record<string, unknown>) => unknown) =>
    select({ openTab: mocks.openTab, focusTab: vi.fn() }),
}));
vi.mock("@/screens/workspace/use-workspace-checkout-status", () => ({
  useWorkspaceCheckoutStatus: () => ({ checkoutQuery: { data: { isGit: true } } }),
}));
vi.mock("@/screens/workspace/workspace-file-open-command", () => ({
  openWorkspaceFileFromExplorer: mocks.openFile,
}));
vi.mock("@/git/diff-document/workspace-cache", () => ({
  DiffDocumentWorkspaceCacheProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/appearance-style-boundary", () => ({
  AppearanceStyleBoundary: ({ children }: { children: ReactNode }) => (
    <div data-testid="appearance-boundary">{children}</div>
  ),
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: { children: ReactNode }) => (
    <div data-testid="open-explorer-gesture">{children}</div>
  ),
}));

function renderHost(presentation: "dock" | "overlay", enabled = true) {
  return render(
    <CompactExplorerSidebarHost enabled={enabled} presentation={presentation}>
      <main>Workspace screen</main>
    </CompactExplorerSidebarHost>,
  );
}

beforeEach(() => {
  mocks.gesture = null;
  mocks.workspaceDirectory = "/workspace";
  mocks.hasSelection = true;
  mocks.explorerActive = false;
  mocks.onLayout = null;
  mocks.openCompactFileExplorer.mockReset();
  mocks.showMobileAgent.mockReset();
  mocks.openFile.mockReset();
  mocks.openTab.mockReset();
});

afterEach(cleanup);

describe("web explorer host", () => {
  it("docks the explorer beside the screen without an open gesture", () => {
    renderHost("dock");
    expect(screen.getByText("Workspace screen")).toBeTruthy();
    expect(screen.getByText("Explorer dock")).toBeTruthy();
    expect(screen.queryByText("Explorer overlay")).toBeNull();
    expect(screen.queryByTestId("open-explorer-gesture")).toBeNull();
    // Web content re-reads appearance tokens through the boundary.
    expect(screen.getByTestId("appearance-boundary").textContent).toContain("Explorer dock");
    expect(screen.getByTestId("appearance-boundary").textContent).not.toContain("Workspace screen");
  });

  it("keeps a file opened from the dock beside the explorer", () => {
    renderHost("dock");
    fireEvent.click(screen.getByText("open from dock"));
    expect(mocks.openFile).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: "src/app.ts", closeExplorerAfterOpen: false }),
    );
  });

  it("overlays the explorer and opens it with a swipe on the screen", () => {
    renderHost("overlay");
    expect(screen.getByTestId("open-explorer-gesture").textContent).toBe("Workspace screen");
    expect(screen.getByText("Explorer overlay")).toBeTruthy();
    expect(mocks.gesture?.enabled).toBe(true);
    mocks.gesture?.onOpen();
    expect(mocks.openCompactFileExplorer).toHaveBeenCalledWith({
      serverId: "host",
      cwd: "/workspace",
      isGit: true,
    });
  });

  it("closes the overlay after a file is opened from it", () => {
    renderHost("overlay");
    fireEvent.click(screen.getByText("open from overlay"));
    expect(mocks.openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: "src/app.ts",
        closeExplorerAfterOpen: true,
        showMobileAgent: mocks.showMobileAgent,
      }),
    );
  });

  it("leaves the screen alone and the gesture off while the explorer is disabled", () => {
    renderHost("overlay", false);
    expect(screen.getByText("Workspace screen")).toBeTruthy();
    expect(screen.queryByText("Explorer overlay")).toBeNull();
    expect(mocks.gesture?.enabled).toBe(false);
  });

  it("has nothing to open before the workspace has a directory", () => {
    mocks.workspaceDirectory = null;
    renderHost("overlay");
    expect(mocks.gesture?.enabled).toBe(false);
    mocks.gesture?.onOpen();
    expect(mocks.openCompactFileExplorer).not.toHaveBeenCalled();
  });
});

describe("web explorer host and the selected workspace", () => {
  it("tells the dock how wide the host is once it has been measured", () => {
    renderHost("dock");
    expect(screen.getByTestId("dock").dataset.containerWidth).toBe("0");
    act(() => {
      mocks.onLayout?.({ nativeEvent: { layout: { width: 1180 } } } as LayoutChangeEvent);
    });
    expect(screen.getByTestId("dock").dataset.containerWidth).toBe("1180");
  });

  it("reveals a file opened from the explorer in the focused pane", () => {
    renderHost("dock");
    fireEvent.click(screen.getByText("open from dock"));
    const command = mocks.openFile.mock.calls[0]?.[0] as {
      persistenceKey: string;
      openWorkspaceTabInFocusedPane: (workspaceKey: string, target: object) => void;
    };
    const target = { kind: "file", path: "src/app.ts" };
    command.openWorkspaceTabInFocusedPane(command.persistenceKey, target);
    expect(mocks.openTab).toHaveBeenCalledWith({
      workspaceKey: command.persistenceKey,
      target,
      intent: "reveal",
    });
  });

  it("keeps showing the open explorer for its workspace while the workspace record is refreshed", () => {
    mocks.explorerActive = true;
    const view = renderHost("overlay");
    mocks.workspaceDirectory = null;
    view.rerender(
      <CompactExplorerSidebarHost enabled presentation="overlay">
        <main>Workspace screen</main>
      </CompactExplorerSidebarHost>,
    );
    expect(screen.getByText("Explorer overlay")).toBeTruthy();
    mocks.gesture?.onOpen();
    expect(mocks.openCompactFileExplorer).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/workspace" }),
    );
    expect(mocks.showMobileAgent).not.toHaveBeenCalled();
  });

  it("returns to the agent when the explorer is open but no workspace is selected", () => {
    mocks.explorerActive = true;
    mocks.hasSelection = false;
    renderHost("overlay");
    expect(mocks.showMobileAgent).toHaveBeenCalledOnce();
    expect(screen.queryByText("Explorer overlay")).toBeNull();
    expect(mocks.gesture?.enabled).toBe(false);
  });

  it("leaves the panel alone without a workspace when the explorer is not the active panel", () => {
    mocks.hasSelection = false;
    renderHost("overlay");
    expect(mocks.showMobileAgent).not.toHaveBeenCalled();
    expect(screen.queryByText("Explorer overlay")).toBeNull();
  });
});
