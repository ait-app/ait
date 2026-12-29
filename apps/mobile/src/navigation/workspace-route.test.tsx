// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeFilePathForPathSegment } from "@/utils/host-routes";
import HostWorkspaceIndexRoute from "@/app/h/[serverId]/workspace/[workspaceId]/index";

interface Selection {
  serverId: string;
  workspaceId: string;
}

const h = vi.hoisted(() => ({
  platform: { isNative: false, isWeb: true },
  params: { current: {} as Record<string, unknown> },
  globalParams: { current: {} as Record<string, unknown> },
  rootState: { current: { key: "root" } as { key?: string } | undefined },
  layoutHydrated: { current: true },
  active: { current: null as { serverId: string; workspaceId: string } | null },
  hydrated: new Set<string>(),
  workspaces: new Set<string>(),
  setParams: vi.fn(),
  prepareWorkspaceTab: vi.fn(),
  replaceBrowserRoute: vi.fn(),
  stripEcho: vi.fn(),
}));

vi.mock("@/constants/platform", () => ({
  get isNative() {
    return h.platform.isNative;
  },
  get isWeb() {
    return h.platform.isWeb;
  },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ setParams: h.setParams }),
}));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => h.params.current,
  useGlobalSearchParams: () => h.globalParams.current,
  useRootNavigationState: () => h.rootState.current,
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/utils/render-profiler", () => ({
  RenderProfile: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/retained-panel", () => ({
  RetainedPanel: ({
    active,
    children,
    testID,
  }: {
    active: boolean;
    children: React.ReactNode;
    testID: string;
  }) => (
    <div data-testid={testID} data-active={active}>
      {children}
    </div>
  ),
}));
vi.mock("@/screens/workspace/workspace-screen", () => ({
  WorkspaceScreen: (props: {
    serverId: string;
    workspaceId: string;
    isRouteFocused: boolean;
    recoveryRequested: boolean;
  }) => (
    <div
      data-testid={`workspace-screen-${props.serverId}:${props.workspaceId}`}
      data-focused={props.isRouteFocused}
      data-recovery={props.recoveryRequested}
    />
  ),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => h.active.current,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useHasHydratedWorkspaces: (serverId: string) => h.hydrated.has(serverId),
  useWorkspaceExists: (serverId: string, workspaceId: string) =>
    h.workspaces.has(`${serverId}:${workspaceId}`),
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStoreHydrated: () => h.layoutHydrated.current,
}));
vi.mock("@/workspace-tabs/workspace-navigation", () => ({
  prepareWorkspaceTab: h.prepareWorkspaceTab,
}));
vi.mock("@/utils/host-route-browser", () => ({
  replaceBrowserRouteWithCanonicalHostWorkspaceRoute: h.replaceBrowserRoute,
  stripHostWorkspaceRouteEchoSearchFromBrowserUrlAfterCommit: h.stripEcho,
}));

const A: Selection = { serverId: "host", workspaceId: "a" };
const B: Selection = { serverId: "host", workspaceId: "b" };

function entries(view: ReturnType<typeof render>): Record<string, string | undefined> {
  return Object.fromEntries(
    view
      .queryAllByTestId(/^workspace-deck-entry-/)
      .map((entry) => [
        entry.dataset.testid!.replace("workspace-deck-entry-", ""),
        entry.dataset.active,
      ]),
  );
}

beforeEach(() => {
  h.platform = { isNative: false, isWeb: true };
  h.params.current = { serverId: "host", workspaceId: "a" };
  h.globalParams.current = {};
  h.rootState.current = { key: "root" };
  h.layoutHydrated.current = true;
  h.active.current = A;
  h.hydrated = new Set(["host"]);
  h.workspaces = new Set(["host:a", "host:b"]);
  window.history.replaceState(null, "", "/h/host/workspace/a");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("workspace route deck", () => {
  it("renders the active workspace focused and cleans the echoed route params", () => {
    const view = render(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({ "host:a": "true" });
    const screen = view.getByTestId("workspace-screen-host:a");
    expect(screen.dataset.focused).toBe("true");
    expect(screen.dataset.recovery).toBe("false");
    expect(h.stripEcho).toHaveBeenCalledTimes(1);
    expect(h.prepareWorkspaceTab).not.toHaveBeenCalled();
  });

  it("renders nothing when no workspace is selected", () => {
    h.active.current = null;
    h.params.current = {};
    const view = render(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({});
    expect(h.stripEcho).not.toHaveBeenCalled();
  });

  it("keeps the previous workspace mounted but unfocused after switching", () => {
    const view = render(<HostWorkspaceIndexRoute />);
    h.active.current = B;
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({ "host:a": "false", "host:b": "true" });
    expect(view.getByTestId("workspace-screen-host:a").dataset.focused).toBe("false");
    expect(view.getByTestId("workspace-screen-host:b").dataset.focused).toBe("true");
  });

  it("drops an inactive workspace that no longer exists on its host", () => {
    const view = render(<HostWorkspaceIndexRoute />);
    h.active.current = B;
    h.workspaces = new Set(["host:b"]);
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({ "host:b": "true" });
  });

  it("keeps an inactive workspace mounted while its host has not loaded workspaces yet", () => {
    const view = render(<HostWorkspaceIndexRoute />);
    h.active.current = B;
    h.workspaces = new Set();
    h.hydrated = new Set();
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({ "host:a": "false", "host:b": "true" });
  });

  it("unmounts an inactive workspace once it has been idle for ten minutes", () => {
    vi.useFakeTimers();
    const view = render(<HostWorkspaceIndexRoute />);
    h.active.current = B;
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({ "host:a": "false", "host:b": "true" });
    act(() => {
      vi.advanceTimersByTime(9 * 60 * 1000); // virtual time
    });
    expect(entries(view)).toEqual({ "host:a": "false", "host:b": "true" });
    act(() => {
      vi.advanceTimersByTime(60 * 1000 + 2); // virtual time
    });
    expect(entries(view)).toEqual({ "host:b": "true" });
  });

  it("mounts only the active workspace on native", () => {
    h.platform = { isNative: true, isWeb: false };
    const view = render(<HostWorkspaceIndexRoute />);
    h.active.current = B;
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({ "host:b": "true" });
  });
});

describe("workspace route open intent", () => {
  it.each([
    ["agent:agent-1", { kind: "agent", agentId: "agent-1" }, true],
    ["terminal:term-1", { kind: "terminal", terminalId: "term-1" }, false],
    ["draft:draft-1", { kind: "draft", draftId: "draft-1" }, false],
    ["setup:ws-setup", { kind: "setup", workspaceId: "ws-setup" }, false],
  ])("opens the tab named by ?open=%s once and clears the parameter", (open, target, pin) => {
    h.globalParams.current = { open };
    window.history.replaceState(null, "", `/h/host/workspace/a?open=${open}&x=1#top`);
    const view = render(<HostWorkspaceIndexRoute />);
    expect(h.prepareWorkspaceTab).toHaveBeenCalledWith({
      serverId: "host",
      workspaceId: "a",
      target,
      pin,
    });
    expect(h.setParams).toHaveBeenCalledWith({ open: undefined });
    expect(h.replaceBrowserRoute).toHaveBeenCalledWith("/h/host/workspace/a?x=1#top");
    expect(entries(view)).toEqual({ "host:a": "true" });

    // The effect can run again before the router drops the parameter.
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(h.prepareWorkspaceTab).toHaveBeenCalledTimes(1);
  });

  it("opens a file intent with its decoded path", () => {
    h.globalParams.current = { open: `file:${encodeFilePathForPathSegment("src/a b.ts")}` };
    render(<HostWorkspaceIndexRoute />);
    expect(h.prepareWorkspaceTab).toHaveBeenCalledWith({
      serverId: "host",
      workspaceId: "a",
      target: { kind: "file", path: "src/a b.ts" },
      pin: false,
    });
  });

  it("asks the workspace screen to recover while an agent intent is open", () => {
    h.globalParams.current = { open: "agent:agent-1" };
    const view = render(<HostWorkspaceIndexRoute />);
    expect(view.getByTestId("workspace-screen-host:a").dataset.recovery).toBe("true");
  });

  it("shows the workspace but holds an agent intent until the workspace is known", () => {
    h.globalParams.current = { open: "agent:agent-1" };
    h.workspaces = new Set();
    const view = render(<HostWorkspaceIndexRoute />);
    expect(h.prepareWorkspaceTab).not.toHaveBeenCalled();
    expect(h.setParams).not.toHaveBeenCalled();
    expect(entries(view)).toEqual({ "host:a": "true" });

    h.workspaces = new Set(["host:a"]);
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(h.prepareWorkspaceTab).toHaveBeenCalledTimes(1);
  });

  it("renders nothing until the layout store and the navigator are ready to take the intent", () => {
    h.globalParams.current = { open: "terminal:term-1" };
    h.layoutHydrated.current = false;
    const view = render(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({});
    expect(h.prepareWorkspaceTab).not.toHaveBeenCalled();

    h.layoutHydrated.current = true;
    h.rootState.current = undefined;
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(entries(view)).toEqual({});
    expect(h.prepareWorkspaceTab).not.toHaveBeenCalled();

    h.rootState.current = { key: "root" };
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(h.prepareWorkspaceTab).toHaveBeenCalledTimes(1);
    expect(entries(view)).toEqual({ "host:a": "true" });
  });

  it("clears an unrecognised intent without opening anything", () => {
    h.globalParams.current = { open: ["bogus"] };
    const view = render(<HostWorkspaceIndexRoute />);
    expect(h.prepareWorkspaceTab).not.toHaveBeenCalled();
    expect(h.setParams).toHaveBeenCalledWith({ open: undefined });
    expect(entries(view)).toEqual({ "host:a": "true" });
  });

  it("opens the same intent again after the parameter was cleared in between", () => {
    h.globalParams.current = { open: "terminal:term-1" };
    const view = render(<HostWorkspaceIndexRoute />);
    h.globalParams.current = {};
    view.rerender(<HostWorkspaceIndexRoute />);
    h.globalParams.current = { open: "terminal:term-1" };
    view.rerender(<HostWorkspaceIndexRoute />);
    expect(h.prepareWorkspaceTab).toHaveBeenCalledTimes(2);
  });

  it("leaves the browser URL alone on native and when it carries no open parameter", () => {
    h.globalParams.current = { open: "terminal:term-1" };
    render(<HostWorkspaceIndexRoute />);
    // The address bar was already clean.
    expect(h.replaceBrowserRoute).not.toHaveBeenCalled();
    cleanup();
    vi.clearAllMocks();

    h.platform = { isNative: true, isWeb: false };
    window.history.replaceState(null, "", "/h/host/workspace/a?open=terminal:term-1");
    render(<HostWorkspaceIndexRoute />);
    expect(h.setParams).toHaveBeenCalledWith({ open: undefined });
    expect(h.replaceBrowserRoute).not.toHaveBeenCalled();
  });
});
