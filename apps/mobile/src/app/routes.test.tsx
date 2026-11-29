// @vitest-environment jsdom
import React from "react";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRouteProvider } from "@/navigation/host-route-context";
import AccountCallback from "./auth/callback";
import HostRouteLayout from "./h/[serverId]/_layout";
import HostIndexRoute from "./h/[serverId]/index";
import HostOpenProjectRoute from "./h/[serverId]/open-project";
import HostSessionsRoute from "./h/[serverId]/sessions";
import LegacyHostSettingsRoute from "./h/[serverId]/settings";
import Index from "./index";
import NewWorkspaceRoute from "./new";
import OpenProjectRoute from "./open-project";
import BotsRoute from "./bots";
import SchedulesRoute from "./schedules";
import SessionsRoute from "./sessions";
import SettingsSectionRoute from "./settings/[section]";
import SettingsHostSectionRoute from "./settings/hosts/[serverId]/[hostSection]";
import SettingsHostAgentProfileCreateRoute from "./settings/hosts/[serverId]/agent-profiles/create";
import SettingsHostAgentProfileEditRoute from "./settings/hosts/[serverId]/agent-profiles/edit/[profileId]";
import SettingsHostIndexRoute from "./settings/hosts/[serverId]/index";
import SettingsHostProjectDetailRoute from "./settings/hosts/[serverId]/projects/[projectId]";
import SettingsHostProjectsRoute from "./settings/hosts/[serverId]/projects/index";
import SettingsIndexRoute from "./settings/index";
import SharedRoute from "./shared";
import SignedInRoute from "./signed-in";
import TasksRoute from "./tasks";
import WelcomeRoute from "./welcome";

const h = vi.hoisted(() => ({
  params: { current: {} as Record<string, unknown> },
  pathname: { current: "/" },
  bootstrap: {
    current: {
      startupBlocker: { kind: "none" } as { kind: string },
      hasGivenUpWaitingForHost: false,
      splashError: null as string | null,
      retry: () => {},
    },
  },
  onlineHost: { current: null as string | null },
  hosts: [] as { serverId: string }[],
  registryStatus: { current: "ready" },
  selection: { current: null as { serverId: string; workspaceId: string } | null },
  selectionLoaded: { current: true },
  hydrated: new Set<string>(),
  workspaces: new Set<string>(),
  desktopDaemon: false,
  compact: { current: false },
  localDaemon: { current: { status: "resolved", serverId: null } as Record<string, unknown> },
  newWorkspaceProps: [] as Record<string, unknown>[],
  editingSessions: { current: null as unknown },
  editingScope: { current: null as unknown },
}));
h.desktopDaemon = false;

vi.mock("expo-router", () => {
  const Stack = Object.assign(({ children }: { children: React.ReactNode }) => <>{children}</>, {
    Screen: ({ name }: { name: string }) => <span data-testid="stack-screen">{name}</span>,
  });
  return {
    Redirect: ({ href }: { href: unknown }) => (
      <div
        data-testid="redirect"
        data-href={typeof href === "string" ? href : JSON.stringify(href)}
      />
    ),
    Stack,
    useLocalSearchParams: () => h.params.current,
    usePathname: () => h.pathname.current,
  };
});
vi.mock("@/app/_layout", () => ({
  useHostRuntimeBootstrapState: () => h.bootstrap.current,
  useEarliestOnlineHostServerId: () => h.onlineHost.current,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => h.hosts,
  useHostRegistryStatus: () => h.registryStatus.current,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useHasHydratedWorkspaces: (serverId: string | null) =>
    serverId ? h.hydrated.has(serverId) : false,
  useWorkspaceExists: (serverId: string | null, workspaceId: string | null) =>
    h.workspaces.has(`${serverId}:${workspaceId}`),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useLastWorkspaceSelection: () => h.selection.current,
  useIsLastWorkspaceSelectionHydrated: () => h.selectionLoaded.current,
}));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  shouldUseDesktopDaemon: () => h.desktopDaemon,
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => h.compact.current }));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useLocalDaemonServerIdState: () => h.localDaemon.current,
}));
vi.mock("@/navigation/themed-stack", () => ({
  ThemedStack: ({
    children,
    persistentScreens,
  }: {
    children: React.ReactNode;
    persistentScreens: readonly string[];
  }) => (
    <div data-testid="host-stack" data-persistent={persistentScreens.join(",")}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="bootstrap-boundary">{children}</div>
  ),
}));
vi.mock("@/screens/startup-splash-screen", () => ({
  StartupSplashScreen: ({ bootstrapState }: { bootstrapState?: unknown }) => (
    <div data-testid="splash" data-has-bootstrap={bootstrapState !== undefined} />
  ),
}));
vi.mock("@/screens/settings-screen", () => ({
  default: ({ view, openAddHostIntent }: { view: unknown; openAddHostIntent?: string | null }) => (
    <div
      data-testid="settings-screen"
      data-view={JSON.stringify(view)}
      data-add-host={openAddHostIntent ?? ""}
    />
  ),
}));
vi.mock("@/screens/new-workspace-screen", () => ({
  NewWorkspaceScreen: (props: Record<string, unknown>) => {
    h.newWorkspaceProps.push(props);
    return <div data-testid="new-workspace-screen" />;
  },
}));
vi.mock("@/composer/editing-session", () => ({
  WorkspaceComposerEditingSessionsProvider: (props: {
    children: React.ReactNode;
    workspaceKey: string;
    tabIds: string[];
  }) => {
    h.editingSessions.current = { workspaceKey: props.workspaceKey, tabIds: props.tabIds };
    return <>{props.children}</>;
  },
  ComposerEditingScope: (props: {
    children: React.ReactNode;
    tabId: string;
    targetKey: string;
  }) => {
    h.editingScope.current = { tabId: props.tabId, targetKey: props.targetKey };
    return <>{props.children}</>;
  },
}));
function screen(name: string) {
  return () => <div data-testid={`screen-${name}`} />;
}
vi.mock("@/screens/bots-screen", () => ({ BotsScreen: screen("bots") }));
vi.mock("@/screens/open-project-screen", () => ({ OpenProjectScreen: screen("open-project") }));
vi.mock("@/screens/schedules-screen", () => ({ SchedulesScreen: screen("schedules") }));
vi.mock("@/screens/sessions-screen", () => ({ SessionsScreen: screen("sessions") }));
vi.mock("@/screens/shared-resources-screen", () => ({ SharedResourcesScreen: screen("shared") }));
vi.mock("@/screens/tasks-screen", () => ({ TasksScreen: screen("tasks") }));
vi.mock("@/components/signed-in-screen", () => ({ SignedInScreen: screen("signed-in") }));
vi.mock("@/components/welcome-screen", () => ({ WelcomeScreen: screen("welcome") }));

function redirectOf(view: ReturnType<typeof render>): string | undefined {
  return view.getByTestId("redirect").dataset.href;
}

function settingsView(view: ReturnType<typeof render>): unknown {
  return JSON.parse(view.getByTestId("settings-screen").dataset.view!);
}

beforeEach(() => {
  h.params.current = {};
  h.pathname.current = "/";
  h.bootstrap.current = {
    startupBlocker: { kind: "none" },
    hasGivenUpWaitingForHost: false,
    splashError: null,
    retry: () => {},
  };
  h.onlineHost.current = null;
  h.hosts = [];
  h.registryStatus.current = "ready";
  h.selection.current = null;
  h.selectionLoaded.current = true;
  h.hydrated = new Set();
  h.workspaces = new Set();
  h.compact.current = false;
  h.localDaemon.current = { status: "resolved", serverId: null };
  h.newWorkspaceProps = [];
});

afterEach(cleanup);

describe("screen routes", () => {
  it.each([
    ["bots", BotsRoute],
    ["open-project", OpenProjectRoute],
    ["schedules", SchedulesRoute],
    ["sessions", SessionsRoute],
    ["shared", SharedRoute],
    ["tasks", TasksRoute],
  ])("renders the %s screen behind the host bootstrap boundary", (name, Route) => {
    const view = render(<Route />);
    expect(
      within(view.getByTestId("bootstrap-boundary")).getByTestId(`screen-${name}`),
    ).toBeTruthy();
  });

  it("renders the account screens without waiting for hosts", () => {
    const signedIn = render(<SignedInRoute />);
    expect(signedIn.getByTestId("screen-signed-in")).toBeTruthy();
    expect(signedIn.queryByTestId("bootstrap-boundary")).toBeNull();
    cleanup();
    expect(render(<WelcomeRoute />).getByTestId("screen-welcome")).toBeTruthy();
  });

  it("sends the account callback to the online service settings", () => {
    expect(redirectOf(render(<AccountCallback />))).toBe("/settings/online-service");
  });
});

describe("index route", () => {
  it("shows the splash while startup is blocked or the host registry is loading", () => {
    h.bootstrap.current = {
      ...h.bootstrap.current,
      startupBlocker: { kind: "managed-daemon-starting" },
    };
    const blocked = render(<Index />);
    expect(blocked.getByTestId("splash").dataset.hasBootstrap).toBe("false");
    cleanup();
    h.bootstrap.current = { ...h.bootstrap.current, startupBlocker: { kind: "none" } };
    h.registryStatus.current = "loading";
    expect(render(<Index />).getByTestId("splash")).toBeTruthy();
  });

  it("restores the host of the last workspace when that workspace still exists", () => {
    h.hosts = [{ serverId: "a" }, { serverId: "b" }];
    h.selection.current = { serverId: "b", workspaceId: "ws" };
    h.hydrated = new Set(["b"]);
    h.workspaces = new Set(["b:ws"]);
    h.onlineHost.current = "a";
    expect(redirectOf(render(<Index />))).toBe("/h/b");
  });

  it("falls back to an online host, then to any saved host", () => {
    h.hosts = [{ serverId: "a" }, { serverId: "b" }];
    h.selection.current = { serverId: "b", workspaceId: "gone" };
    h.hydrated = new Set(["b"]);
    h.onlineHost.current = "a";
    expect(redirectOf(render(<Index />))).toBe("/h/a");
    cleanup();
    h.onlineHost.current = null;
    h.selection.current = null;
    expect(redirectOf(render(<Index />))).toBe("/h/a");
  });

  it("goes to the welcome screen only after giving up waiting for a host", () => {
    expect(render(<Index />).getByTestId("splash")).toBeTruthy();
    cleanup();
    h.bootstrap.current = { ...h.bootstrap.current, hasGivenUpWaitingForHost: true };
    expect(redirectOf(render(<Index />))).toBe("/welcome");
  });

  it("waits for the stored workspace selection before choosing a destination", () => {
    h.hosts = [{ serverId: "a" }];
    h.selectionLoaded.current = false;
    expect(render(<Index />).getByTestId("splash")).toBeTruthy();
  });
});

describe("host routes", () => {
  it("renders the host stack inside the routed host's context", () => {
    h.hosts = [{ serverId: "a" }];
    h.params.current = { serverId: "a" };
    const view = render(<HostRouteLayout />);
    const stack = view.getByTestId("host-stack");
    expect(stack.dataset.persistent).toBe("workspace/[workspaceId]/index");
    expect(
      within(stack)
        .getAllByTestId("stack-screen")
        .map((entry) => entry.textContent),
    ).toEqual([
      "index",
      "workspace/[workspaceId]/index",
      "agent/[agentId]",
      "sessions",
      "open-project",
      "settings",
    ]);
  });

  it("redirects an unknown host to project selection, or to welcome without any host", () => {
    h.hosts = [{ serverId: "a" }];
    h.params.current = { serverId: "missing" };
    expect(redirectOf(render(<HostRouteLayout />))).toBe("/open-project");
    cleanup();
    h.hosts = [];
    h.params.current = { serverId: ["x", "y"] };
    expect(redirectOf(render(<HostRouteLayout />))).toBe("/welcome");
  });

  it("keeps rendering the stack while startup is still settling", () => {
    h.registryStatus.current = "loading";
    h.params.current = {};
    const view = render(<HostRouteLayout />);
    expect(view.getByTestId("host-stack")).toBeTruthy();
  });

  it("restores the host's last workspace from the host index", () => {
    h.selection.current = { serverId: "a", workspaceId: "ws" };
    h.hydrated = new Set(["a"]);
    h.workspaces = new Set(["a:ws"]);
    const view = render(
      <HostRouteProvider serverId="a">
        <HostIndexRoute />
      </HostRouteProvider>,
    );
    expect(redirectOf(view)).toBe("/h/a/workspace/ws");
  });

  it("opens project selection when the last workspace belongs to another host or is gone", () => {
    h.selection.current = { serverId: "b", workspaceId: "ws" };
    h.hydrated = new Set(["a"]);
    h.workspaces = new Set(["b:ws"]);
    const view = render(
      <HostRouteProvider serverId="a">
        <HostIndexRoute />
      </HostRouteProvider>,
    );
    expect(redirectOf(view)).toBe("/open-project");
  });

  it("shows the splash on the host index until the host and the selection are known", () => {
    expect(render(<HostIndexRoute />).getByTestId("splash")).toBeTruthy();
    cleanup();
    h.selectionLoaded.current = false;
    const view = render(
      <HostRouteProvider serverId="a">
        <HostIndexRoute />
      </HostRouteProvider>,
    );
    expect(view.getByTestId("splash")).toBeTruthy();
  });

  it("redirects the legacy per-host pages to their global routes", () => {
    expect(redirectOf(render(<HostOpenProjectRoute />))).toBe("/open-project");
    cleanup();
    expect(redirectOf(render(<HostSessionsRoute />))).toBe("/sessions");
    cleanup();
    h.params.current = { serverId: " a " };
    expect(redirectOf(render(<LegacyHostSettingsRoute />))).toBe("/settings/hosts/a");
    cleanup();
    h.params.current = { serverId: "  " };
    expect(redirectOf(render(<LegacyHostSettingsRoute />))).toBe("/settings");
  });
});

describe("new workspace route", () => {
  it("passes the route's project context to the screen and scopes its composer session", () => {
    h.params.current = {
      serverId: "a",
      dir: "/work/app",
      name: "App",
      projectId: "p1",
      draftId: "d1",
    };
    const view = render(<NewWorkspaceRoute />);
    expect(view.getByTestId("new-workspace-screen")).toBeTruthy();
    expect(h.newWorkspaceProps.at(-1)).toEqual({
      serverId: "a",
      sourceDirectory: "/work/app",
      displayName: "App",
      projectId: "p1",
      draftId: "d1",
    });
    const sessions = h.editingSessions.current as { workspaceKey: string; tabIds: string[] };
    const scope = h.editingScope.current as { tabId: string; targetKey: string };
    expect(sessions.workspaceKey).toBe("new-workspace");
    expect(sessions.tabIds).toEqual([scope.tabId]);
    expect(scope.targetKey).toBe(scope.tabId);
    expect(scope.tabId).toContain("d1");
  });

  it("ignores repeated query parameters instead of passing arrays on", () => {
    h.params.current = { serverId: ["a", "b"], dir: ["/x"], name: 3 };
    render(<NewWorkspaceRoute />);
    expect(h.newWorkspaceProps.at(-1)).toEqual({
      serverId: "",
      sourceDirectory: undefined,
      displayName: undefined,
      projectId: undefined,
      draftId: undefined,
    });
  });
});

describe("settings routes", () => {
  it("opens general settings on wide layouts and the section list on compact ones", () => {
    expect(redirectOf(render(<SettingsIndexRoute />))).toBe("/settings/general");
    cleanup();
    h.compact.current = true;
    expect(settingsView(render(<SettingsIndexRoute />))).toEqual({ kind: "root" });
  });

  it("renders the requested section and falls back to general for unknown ones", () => {
    h.params.current = { section: "appearance", addHost: "intent-1" };
    const view = render(<SettingsSectionRoute />);
    expect(settingsView(view)).toEqual({ kind: "section", section: "appearance" });
    expect(view.getByTestId("settings-screen").dataset.addHost).toBe("intent-1");
    cleanup();
    h.params.current = { section: "nope" };
    const fallback = render(<SettingsSectionRoute />);
    expect(settingsView(fallback)).toEqual({ kind: "section", section: "general" });
    expect(fallback.getByTestId("settings-screen").dataset.addHost).toBe("");
  });

  it("redirects the legacy daemon section to the local host's overview", () => {
    h.params.current = { section: "daemon" };
    h.hosts = [{ serverId: "local" }];
    h.localDaemon.current = { status: "loading" };
    const loading = render(<SettingsSectionRoute />);
    expect(loading.getByTestId("splash").dataset.hasBootstrap).toBe("true");
    cleanup();

    h.localDaemon.current = { status: "resolved", serverId: "local" };
    expect(redirectOf(render(<SettingsSectionRoute />))).toBe("/settings/hosts/local/host");
    cleanup();

    h.localDaemon.current = { status: "resolved", serverId: "gone" };
    expect(redirectOf(render(<SettingsSectionRoute />))).toBe("/settings");
    cleanup();

    h.localDaemon.current = { status: "resolved", serverId: null };
    expect(redirectOf(render(<SettingsSectionRoute />))).toBe("/settings");
  });

  it("opens a host's connections from the host index, or settings without a host id", () => {
    h.params.current = { serverId: " a " };
    expect(redirectOf(render(<SettingsHostIndexRoute />))).toBe("/settings/hosts/a/connections");
    cleanup();
    h.params.current = {};
    expect(redirectOf(render(<SettingsHostIndexRoute />))).toBe("/settings");
  });

  it("maps host section slugs, including legacy ones, onto the settings view", () => {
    h.params.current = { serverId: " a ", hostSection: "usage" };
    expect(settingsView(render(<SettingsHostSectionRoute />))).toEqual({
      kind: "host",
      serverId: "a",
      section: "usage",
    });
    cleanup();
    h.params.current = { serverId: "a", hostSection: "orchestration" };
    expect(settingsView(render(<SettingsHostSectionRoute />))).toEqual({
      kind: "host",
      serverId: "a",
      section: "agents",
    });
    cleanup();
    h.params.current = { hostSection: ["x"] };
    expect(settingsView(render(<SettingsHostSectionRoute />))).toEqual({
      kind: "host",
      serverId: "",
      section: "connections",
    });
  });

  it("renders the host's projects and a single project's settings", () => {
    h.params.current = { serverId: ["a", "b"] };
    expect(settingsView(render(<SettingsHostProjectsRoute />))).toEqual({
      kind: "host",
      serverId: "a",
      section: "projects",
    });
    cleanup();
    h.params.current = { serverId: "a", projectId: "p/1" };
    expect(settingsView(render(<SettingsHostProjectDetailRoute />))).toEqual({
      kind: "project",
      serverId: "a",
      projectId: "p/1",
    });
  });

  it("distinguishes creating an agent profile from editing one", () => {
    h.params.current = { serverId: "a" };
    expect(settingsView(render(<SettingsHostAgentProfileCreateRoute />))).toEqual({
      kind: "agentProfile",
      serverId: "a",
      profileId: null,
    });
    cleanup();
    h.params.current = { serverId: "a", profileId: "create" };
    expect(settingsView(render(<SettingsHostAgentProfileEditRoute />))).toEqual({
      kind: "agentProfile",
      serverId: "a",
      profileId: "create",
    });
    cleanup();
    // A broken edit link must not turn into the create form.
    h.params.current = { serverId: "a" };
    expect(settingsView(render(<SettingsHostAgentProfileEditRoute />))).toEqual({
      kind: "agentProfile",
      serverId: "a",
      profileId: "",
    });
  });
});
