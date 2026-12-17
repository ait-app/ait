/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import {
  CompactExplorerSidebar,
  NativeExplorerSidebarDock,
} from "@/components/compact-explorer-sidebar";
import { usePanelStore } from "@/stores/panel-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";

type PanHandler = (event: { translationX: number }) => void;

interface FakePan {
  handlers: Record<string, PanHandler>;
  config: Record<string, unknown>;
}

interface HandleProps {
  edge: string;
  gesture: FakePan;
  pressed: boolean;
  testID: string;
}

const mocks = vi.hoisted(() => ({
  panelActive: true,
  pullRequest: {
    isDraft: false,
    prNumber: null as number | null,
    isLoading: false,
    forge: "github",
  },
  availabilityInput: null as null | Record<string, unknown>,
  canAddToChat: false,
  addFile: vi.fn(),
  keyboardShift: null as null | { mode: string; enabled: boolean },
  handle: null as HandleProps | null,
  changes: null as null | Record<string, unknown>,
  files: null as null | Record<string, unknown>,
  pr: null as null | Record<string, unknown>,
}));

vi.mock("@/mobile-panels/gestures", () => ({
  useCloseFileExplorerGesture: () => ({ gesture: {} }),
}));
vi.mock("@/mobile-panels/provider", () => ({
  useIsMobilePanelActive: () => mocks.panelActive,
}));
vi.mock("@/mobile-panels/presentation", () => ({
  MobilePanelOverlay: ({ children, panel }: { children: ReactNode; panel: string }) => (
    <section data-testid="mobile-panel-overlay" data-panel={panel}>
      {children}
    </section>
  ),
}));
vi.mock("@/git/diff-pane", () => ({
  ChangesSurface: (props: Record<string, unknown>) => {
    mocks.changes = props;
    return <div data-testid="changes-surface" />;
  },
}));
vi.mock("@/components/file-explorer-pane", () => ({
  FileExplorerPane: (props: Record<string, unknown>) => {
    mocks.files = props;
    return <div data-testid="files-pane" />;
  },
}));
vi.mock("@/panels/pull-request", () => ({
  PullRequestContent: (props: Record<string, unknown>) => {
    mocks.pr = props;
    return <div data-testid="pull-request-content" />;
  },
}));
vi.mock("@/git/pull-request-panel", async () => ({
  ...(await vi.importActual<typeof import("@/git/pull-request-panel/tab-label")>(
    "@/git/pull-request-panel/tab-label",
  )),
  PullRequestTabIcon: ({ forge }: { forge: string }) => <i data-testid="pr-tab-icon">{forge}</i>,
}));
vi.mock("@/panels/pull-request-availability", () => ({
  usePullRequestPanelAvailability: (input: Record<string, unknown>) => {
    mocks.availabilityInput = input;
    return {
      prPane: mocks.pullRequest,
      showPullRequest:
        mocks.pullRequest.prNumber !== null ||
        (input.requested === true && mocks.pullRequest.isLoading),
    };
  },
}));
vi.mock("@/panels/use-add-file-to-chat", () => ({
  useAddFileToChat: () => ({ addFile: mocks.addFile, canAddToChat: mocks.canAddToChat }),
}));
vi.mock("@/keyboard/shift", async () => ({
  ...(await vi.importActual<typeof import("@/keyboard/shift/internal/policy")>(
    "@/keyboard/shift/internal/policy",
  )),
  useKeyboardShiftStyle: (input: { mode: string; enabled: boolean }) => {
    mocks.keyboardShift = input;
    return { style: null };
  },
}));
vi.mock("@/desktop/desktop-window", () => ({
  WindowChromeSafeArea: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <header data-testid={testID}>{children}</header>
  ),
}));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => true,
}));
// A pan gesture that records its configuration and callbacks so the test can play a drag.
vi.mock("react-native-gesture-handler", () => ({
  Gesture: {
    Pan: () => {
      const pan: FakePan = { handlers: {}, config: {} };
      const builder: unknown = new Proxy(pan, {
        get: (target, name: string) => {
          if (name === "handlers" || name === "config") return target[name];
          return (value: unknown) => {
            if (typeof value === "function") target.handlers[name] = value as PanHandler;
            else target.config[name] = value;
            return builder;
          };
        },
      });
      return builder;
    },
  },
}));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  const { View } = await import("react-native");
  const { useMemo, useRef, useState } = await import("react");
  return {
    ...actual,
    default: { ...actual.default, View },
    runOnJS: <T,>(callback: T) => callback,
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: <T,>(initial: T) => {
      const current = useRef(initial);
      const [, setVersion] = useState(0);
      return useMemo(
        () => ({
          get value() {
            return current.current;
          },
          set value(next: T) {
            if (current.current === next) return;
            current.current = next;
            setVersion((version) => version + 1);
          },
        }),
        [],
      );
    },
  };
});
vi.mock("react-native-worklets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-worklets")>()),
  scheduleOnRN: (callback: () => void) => callback(),
}));
vi.mock("@/components/sidebar-resize-handle", () => ({
  SidebarResizeHandle: (props: HandleProps) => {
    mocks.handle = props;
    return <div data-testid={props.testID} data-pressed={String(props.pressed)} />;
  },
}));

const WORKSPACE = { serverId: "host-1", workspaceId: "ws-1", workspaceRoot: "/repo" };
const initialPanelState = usePanelStore.getState();
const initialLayoutState = useWorkspaceLayoutStore.getState();

function tabIds(): string[] {
  return Array.from(document.querySelectorAll('[data-testid^="explorer-tab-"]')).map(
    (node) => node.getAttribute("data-testid")?.replace("explorer-tab-", "") ?? "",
  );
}

function setExplorerTab(tab: "changes" | "files" | "pr") {
  act(() => {
    usePanelStore.setState({ explorerTab: tab });
  });
}

/** Whether the retained panel holding a pane is on screen: hidden panes stay mounted. */
function paneIsShown(testId: string): boolean {
  const panel = screen.getByTestId(testId).parentElement as HTMLElement;
  return getComputedStyle(panel).display !== "none";
}

beforeEach(() => {
  mocks.panelActive = true;
  mocks.pullRequest = { isDraft: false, prNumber: null, isLoading: false, forge: "github" };
  mocks.canAddToChat = false;
  mocks.addFile.mockReset();
  mocks.changes = null;
  mocks.files = null;
  mocks.pr = null;
  mocks.handle = null;
  usePanelStore.setState(initialPanelState, true);
  useWorkspaceLayoutStore.setState(initialLayoutState, true);
});

afterEach(cleanup);

describe("compact explorer overlay", () => {
  it("shows changes and files for a git workspace and switches between them", () => {
    const onOpenFile = vi.fn();
    render(<CompactExplorerSidebar {...WORKSPACE} isGit onOpenFile={onOpenFile} />);
    expect(screen.getByTestId("mobile-panel-overlay").dataset.panel).toBe("file-explorer");
    expect(tabIds()).toEqual(["changes", "files"]);
    expect(screen.getByTestId("explorer-tab-changes").textContent).toBe("Changes");
    expect(mocks.changes).toMatchObject({
      serverId: "host-1",
      workspaceId: "ws-1",
      cwd: "/repo",
      enabled: true,
      onOpenFile,
    });
    // The files tree is not mounted until its tab is first shown.
    expect(screen.queryByTestId("files-pane")).toBeNull();
    expect(mocks.keyboardShift).toEqual({ mode: "padding", enabled: false });

    fireEvent.click(screen.getByTestId("explorer-tab-files"));
    expect(usePanelStore.getState().explorerTab).toBe("files");
    expect(mocks.files).toMatchObject({
      serverId: "host-1",
      workspaceId: "ws-1",
      workspaceRoot: "/repo",
      onOpenFile,
    });
    expect(paneIsShown("files-pane")).toBe(true);
    // The changes pane keeps its state behind the files pane.
    expect(paneIsShown("changes-surface")).toBe(false);
    expect(mocks.keyboardShift).toEqual({ mode: "padding", enabled: true });

    fireEvent.click(screen.getByTestId("explorer-tab-changes"));
    expect(paneIsShown("changes-surface")).toBe(true);
    expect(paneIsShown("files-pane")).toBe(false);
  });

  it("offers only files outside a git checkout, whatever tab was last used", () => {
    setExplorerTab("changes");
    render(<CompactExplorerSidebar {...WORKSPACE} isGit={false} />);
    expect(tabIds()).toEqual(["files"]);
    expect(screen.getByTestId("files-pane")).toBeTruthy();
    expect(screen.queryByTestId("changes-surface")).toBeNull();
  });

  it("adds a pull request tab when the checkout has one", () => {
    mocks.pullRequest = { isDraft: false, prNumber: 12, isLoading: false, forge: "gitlab" };
    render(<CompactExplorerSidebar {...WORKSPACE} isGit />);
    expect(tabIds()).toEqual(["changes", "files", "pr"]);
    const prTab = screen.getByTestId("explorer-tab-pr");
    expect(prTab.textContent).toBe("gitlab12");
    expect(mocks.availabilityInput).toMatchObject({
      serverId: "host-1",
      cwd: "/repo",
      isGit: true,
      requested: false,
      enabled: true,
      timelineEnabled: false,
    });
    expect(screen.queryByTestId("pull-request-content")).toBeNull();

    fireEvent.click(prTab);
    expect(usePanelStore.getState().explorerTab).toBe("pr");
    expect(mocks.pr).toMatchObject({
      serverId: "host-1",
      workspaceId: "ws-1",
      cwd: "/repo",
      prPane: mocks.pullRequest,
    });
    expect(mocks.availabilityInput).toMatchObject({ requested: true, timelineEnabled: true });
    expect(paneIsShown("pull-request-content")).toBe(true);
  });

  it("falls back to changes when the remembered pull request tab has no pull request", () => {
    setExplorerTab("pr");
    render(<CompactExplorerSidebar {...WORKSPACE} isGit />);
    expect(tabIds()).toEqual(["changes", "files"]);
    expect(paneIsShown("changes-surface")).toBe(true);
    expect(screen.queryByTestId("pull-request-content")).toBeNull();
  });

  it("shows draft status on the tab before the user opens it", () => {
    mocks.pullRequest = { isDraft: true, prNumber: 12, isLoading: false, forge: "github" };
    render(<CompactExplorerSidebar {...WORKSPACE} isGit />);
    expect(screen.getByTestId("explorer-tab-pr").textContent).toBe("github12 · Draft");
  });

  it("keeps the pull request tab while its data is still loading", () => {
    setExplorerTab("pr");
    mocks.pullRequest = { isDraft: false, prNumber: null, isLoading: true, forge: "github" };
    render(<CompactExplorerSidebar {...WORKSPACE} isGit />);
    expect(tabIds()).toEqual(["changes", "files", "pr"]);
    expect(screen.getByTestId("explorer-tab-pr").textContent).toBe("github—");
    expect(paneIsShown("pull-request-content")).toBe(true);
  });

  it("lets panes add files to the chat only when a chat can take them", () => {
    setExplorerTab("files");
    const view = render(<CompactExplorerSidebar {...WORKSPACE} isGit />);
    fireEvent.click(screen.getByTestId("explorer-tab-changes"));
    expect(mocks.files?.onAddToChat).toBeUndefined();
    expect(mocks.changes?.onAddToChat).toBeUndefined();
    mocks.canAddToChat = true;
    view.rerender(<CompactExplorerSidebar {...WORKSPACE} isGit onOpenFile={vi.fn()} />);
    expect(mocks.files?.onAddToChat).toBe(mocks.addFile);
    expect(mocks.changes?.onAddToChat).toBe(mocks.addFile);
  });

  it("pauses the changes pane while the overlay is not the active panel", () => {
    mocks.panelActive = false;
    render(<CompactExplorerSidebar {...WORKSPACE} isGit />);
    expect(mocks.changes).toMatchObject({ enabled: false });
    expect(mocks.availabilityInput).toMatchObject({ enabled: false });
  });

  it("returns to the agent when closed", () => {
    usePanelStore
      .getState()
      .toggleCompactFileExplorer({ serverId: "host-1", cwd: "/repo", isGit: true });
    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    render(<CompactExplorerSidebar {...WORKSPACE} isGit />);
    const close = screen.getByTestId("explorer-close");
    expect(close.getAttribute("aria-label")).toBe("Close Explorer sidebar");
    fireEvent.click(close);
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
  });
});

describe("native explorer dock", () => {
  const KEY = "host-1:ws-1";

  function openExplorer() {
    act(() => {
      usePanelStore
        .getState()
        .toggleCompactFileExplorer({ serverId: "host-1", cwd: "/repo", isGit: true });
    });
  }

  function renderDock(containerWidth: number) {
    return render(
      <NativeExplorerSidebarDock
        {...WORKSPACE}
        isGit
        persistenceKey={KEY}
        containerWidth={containerWidth}
      />,
    );
  }

  function dock(): HTMLElement {
    return screen.getByTestId("native-explorer-sidebar-dock");
  }

  it("is hidden until the explorer is opened and hides again when closed", () => {
    renderDock(1000);
    expect(dock().style.display).toBe("none");
    expect(mocks.changes).toMatchObject({ enabled: false });
    openExplorer();
    expect(dock().style.display).toBe("flex");
    expect(mocks.changes).toMatchObject({ enabled: true });
    fireEvent.click(screen.getByTestId("explorer-close"));
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
    expect(dock().style.display).toBe("none");
  });

  it("uses the stored width, limited so the workspace body keeps its minimum", () => {
    const view = renderDock(1000);
    expect(dock().style.width).toBe("320px");
    act(() => useWorkspaceLayoutStore.getState().resizeExplorerSidebar(KEY, 500));
    expect(dock().style.width).toBe("500px");
    view.rerender(
      <NativeExplorerSidebarDock {...WORKSPACE} isGit persistenceKey={KEY} containerWidth={700} />,
    );
    expect(dock().style.width).toBe("300px");
    // The stored preference is untouched by a narrower container.
    expect(useWorkspaceLayoutStore.getState().explorerSidebarWidthByWorkspace[KEY]).toBe(500);
  });

  it("resizes with a drag on its left edge and stores the width when the drag ends", () => {
    renderDock(1000);
    openExplorer();
    const handle = screen.getByTestId("native-explorer-sidebar-resize-handle");
    expect(mocks.handle?.edge).toBe("left");
    const play = (name: string, translationX = 0) =>
      act(() => mocks.handle?.gesture.handlers[name]?.({ translationX }));

    play("onBegin");
    expect(handle.dataset.pressed).toBe("true");
    play("onStart");
    play("onUpdate", -80);
    expect(dock().style.width).toBe("400px");
    // Dragging past the workspace body's minimum stops at the widest allowed dock.
    play("onUpdate", -900);
    expect(dock().style.width).toBe("600px");
    play("onUpdate", 500);
    expect(dock().style.width).toBe("240px");
    expect(useWorkspaceLayoutStore.getState().explorerSidebarWidthByWorkspace[KEY]).toBeUndefined();
    play("onUpdate", -30);
    play("onEnd");
    expect(useWorkspaceLayoutStore.getState().explorerSidebarWidthByWorkspace[KEY]).toBe(350);
    play("onFinalize");
    expect(handle.dataset.pressed).toBe("false");
    expect(dock().style.width).toBe("350px");
  });

  it("switches tabs like the overlay", () => {
    renderDock(1000);
    openExplorer();
    fireEvent.click(screen.getByTestId("explorer-tab-files"));
    expect(usePanelStore.getState().explorerTab).toBe("files");
    expect(mocks.files).toMatchObject({ workspaceRoot: "/repo" });
  });
});
