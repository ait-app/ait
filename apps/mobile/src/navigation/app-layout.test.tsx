// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import RootLayout, {
  useEarliestOnlineHostServerId,
  useHostRuntimeBootstrapState,
  useStoreReady,
} from "@/app/_layout";

interface NotificationHandler {
  handleNotification: (notification: {
    request: { content: { data: Record<string, unknown> } };
  }) => Promise<{ shouldShowBanner: boolean; shouldPlaySound: boolean; shouldSetBadge: boolean }>;
}

interface NotificationResponse {
  notification: { request: { identifier: string; content: { data?: Record<string, unknown> } } };
}

const h = vi.hoisted(() => {
  const storeListeners = new Set<() => void>();
  const serviceListeners = new Set<() => void>();
  return {
    favicon: vi.fn(),
    platform: { isNative: false, isWeb: true, electron: false },
    compact: { current: false },
    viewportWidth: { current: 1440 },
    pathname: { current: "/open-project" },
    router: { navigate: vi.fn() },
    navigationRef: { current: "nav-ref" },
    storeListeners,
    serviceListeners,
    onlineHost: { current: null as string | null },
    store: { setAppVisible: vi.fn() },
    service: {
      lastError: null as string | null,
      running: false,
      startIfEnabled: vi.fn(async () => {}),
    },
    startHostRuntimeBootstrap: vi.fn(),
    desktopDaemon: { current: false },
    localOverride: { current: false },
    desktopSettings: { current: { daemon: { manageBuiltInDaemon: true } } },
    hosts: [] as { serverId: string; label: string }[],
    clients: new Map<string, unknown>(),
    connected: new Set<string>(),
    registryLoaded: { current: true },
    sessions: {} as Record<string, Record<string, unknown>>,
    migrateHost: vi.fn(async () => {}),
    settings: { current: { theme: "dark" } as Record<string, unknown> },
    settingsLoading: { current: false },
    updateSettings: vi.fn(async () => {}),
    dispatch: vi.fn(() => false),
    toggleAgentList: vi.fn(),
    shortcuts: { current: null as Record<string, unknown> | null },
    mobilePanelActive: { current: false },
    activeWorkspace: { current: null as unknown },
    windowControls: { current: false },
    navigateToAgent: vi.fn(),
    ensurePermission: vi.fn(async () => {}),
    desktopHost: { current: null as Record<string, unknown> | null },
    desktopEvents: new Map<string, (payload: unknown) => void>(),
    disposeDesktopEvent: vi.fn(),
    updateWindowChrome: vi.fn(async () => {}),
    chooseHost: vi.fn(),
    openProject: vi.fn(),
    openProjectServerIds: [] as (string | null)[],
    toast: { error: vi.fn(), show: vi.fn(), copied: vi.fn() },
    installScrollbars: vi.fn(),
    uninstallScrollbars: vi.fn(),
    observeDrafts: vi.fn(),
    stopDraftSync: vi.fn(),
    flushDrafts: vi.fn(async () => {}),
    registerNavigationRef: vi.fn(),
    unregisterNavigationRef: vi.fn(),
    notifications: {
      handler: null as unknown,
      responseListener: null as unknown,
      removeListener: vi.fn(),
      lastResponse: null as unknown,
      lastResponseError: null as Error | null,
    },
    probe: { current: null as null | (() => React.ReactNode) },
  };
});

// jsdom reports a zero-width document, which would leave no room for the desktop sidebar.
vi.mock("react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native")>()),
  useWindowDimensions: () => ({
    width: h.viewportWidth.current,
    height: 900,
    scale: 1,
    fontScale: 1,
  }),
}));
vi.mock("@/styles/unistyles", () => ({}));
vi.mock("@/polyfills/crypto", () => ({ polyfillCrypto: () => {} }));
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  LucideProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@gorhom/portal", () => ({
  PortalProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("expo-router", () => {
  const Stack = Object.assign(({ children }: { children: React.ReactNode }) => <>{children}</>, {
    Screen: ({ name, dangerouslySingular }: { name: string; dangerouslySingular?: boolean }) => (
      <span data-testid="stack-screen" data-singular={dangerouslySingular ? "true" : undefined}>
        {name}
      </span>
    ),
    Protected: ({ guard, children }: { guard: boolean; children: React.ReactNode }) => (
      <div data-testid="protected-screens" data-guard={guard}>
        {children}
      </div>
    ),
  });
  return {
    Stack,
    usePathname: () => h.pathname.current,
    useRouter: () => h.router,
    useNavigationContainerRef: () => h.navigationRef,
  };
});
vi.mock("expo-notifications", () => ({
  setNotificationHandler: (handler: unknown) => {
    h.notifications.handler = handler;
  },
  addNotificationResponseReceivedListener: (listener: unknown) => {
    h.notifications.responseListener = listener;
    return { remove: h.notifications.removeListener };
  },
  getLastNotificationResponseAsync: async () => {
    if (h.notifications.lastResponseError) throw h.notifications.lastResponseError;
    return h.notifications.lastResponse;
  },
}));
vi.mock("@/constants/platform", () => ({
  get isNative() {
    return h.platform.isNative;
  },
  get isWeb() {
    return h.platform.isWeb;
  },
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  getIsElectronRuntime: () => h.platform.electron,
  useIsCompactFormFactor: () => h.compact.current,
}));
vi.mock("@/navigation/host-runtime-bootstrap", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/navigation/host-runtime-bootstrap")>()),
  startHostRuntimeBootstrap: h.startHostRuntimeBootstrap,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    ...h.store,
    subscribeAll: (listener: () => void) => {
      h.storeListeners.add(listener);
      return () => h.storeListeners.delete(listener);
    },
    subscribeHostList: (listener: () => void) => {
      h.storeListeners.add(listener);
      return () => h.storeListeners.delete(listener);
    },
    getEarliestOnlineHostServerId: () => h.onlineHost.current,
  }),
  hasConfiguredLocalDaemonOverride: () => h.localOverride.current,
  useHostRegistryLoaded: () => h.registryLoaded.current,
  useHostRuntimeConnectionStatuses: (ids: readonly string[]) =>
    new Map(ids.map((id) => [id, h.connected.has(id) ? "connected" : "offline"])),
  useHostRuntimeClient: (serverId: string) => h.clients.get(serverId) ?? null,
  useHostRuntimeIsConnected: (serverId: string) => h.connected.has(serverId),
  useHosts: () => h.hosts,
}));
vi.mock("@/runtime/daemon-start-service", () => ({
  getDaemonStartService: () => ({
    subscribe: (listener: () => void) => {
      h.serviceListeners.add(listener);
      return () => h.serviceListeners.delete(listener);
    },
    getLastError: () => h.service.lastError,
    isRunning: () => h.service.running,
    startIfEnabled: h.service.startIfEnabled,
  }),
}));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  shouldUseDesktopDaemon: () => h.desktopDaemon.current,
}));
vi.mock("@/desktop/settings/desktop-settings", () => ({
  loadDesktopSettings: async () => h.desktopSettings.current,
}));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => h.desktopHost.current }));
vi.mock("@/desktop/electron/events", () => ({
  listenToDesktopEvent: async (name: string, handler: (payload: unknown) => void) => {
    h.desktopEvents.set(name, handler);
    return h.disposeDesktopEvent;
  },
}));
vi.mock("@/desktop/electron/window", () => ({ updateDesktopWindowChrome: h.updateWindowChrome }));
vi.mock("@/desktop/desktop-window", () => ({
  useHasWindowChromeObstruction: () => h.windowControls.current,
  WindowChromeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  WindowChromeRegion: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  WindowChromeSafeArea: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/stores/session-store", () => {
  const useSessionStore = Object.assign(
    (selector: (state: unknown) => unknown) => selector({ sessions: h.sessions }),
    { getState: () => ({ sessions: h.sessions }) },
  );
  return { useSessionStore, normalizeProjectDescriptor: (value: unknown) => value };
});
vi.mock("@/stores/draft-store", () => ({
  flushDraftPersistStorage: h.flushDrafts,
  observeSharedDraftState: h.observeDrafts,
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => h.activeWorkspace.current,
}));
vi.mock("@/agent-profiles/migration", () => ({
  legacyFavoriteProfileMigration: { migrateHost: h.migrateHost },
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: h.settings.current,
    isLoading: h.settingsLoading.current,
    updateSettings: h.updateSettings,
  }),
}));
vi.mock("@/hooks/use-keyboard-shortcuts", () => ({
  useKeyboardShortcuts: (input: Record<string, unknown>) => {
    h.shortcuts.current = input;
  },
}));
vi.mock("@/hooks/use-compact-web-viewport-zoom-lock", () => ({
  useCompactWebViewportZoomLock: () => {},
}));
vi.mock("@/hooks/use-favicon-status", () => ({ useFaviconStatus: h.favicon }));
vi.mock("@/hooks/use-global-new-workspace-action", () => ({
  useGlobalNewWorkspaceAction: () => {},
}));
vi.mock("@/hooks/use-open-project", () => ({
  useOpenProject: (serverId: string | null) => {
    h.openProjectServerIds.push(serverId);
    return h.openProject;
  },
}));
vi.mock("@/components/use-toggle-agent-list", () => ({
  useToggleAgentList: () => h.toggleAgentList,
}));
vi.mock("@/keyboard/keyboard-action-dispatcher-context", () => ({
  KeyboardActionDispatcherProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  useKeyboardActionDispatcher: () => ({ dispatch: h.dispatch }),
}));
vi.mock("@/keyboard/shift", () => ({
  KeyboardShiftProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/mobile-panels/provider", () => ({
  MobilePanelsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useIsMobilePanelActive: () => h.mobilePanelActive.current,
}));
vi.mock("@/hosts/host-chooser", () => ({
  HostChooserModal: () => null,
  useHostChooser: () => h.chooseHost,
}));
vi.mock("@/contexts/toast-context", () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useToast: () => h.toast,
}));
vi.mock("@/contexts/session-context", () => ({
  SessionProvider: ({ serverId, children }: { serverId: string; children: React.ReactNode }) => (
    <div data-testid={`session-${serverId}`}>{children}</div>
  ),
}));
vi.mock("@/contexts/voice-context", () => ({
  VoiceProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/contexts/horizontal-scroll-context", () => ({
  HorizontalScrollProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/contexts/sidebar-callout-context", () => ({
  SidebarCalloutProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/appearance/provider", () => ({
  AppearanceProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/appearance-style-boundary", () => ({
  AppearanceStyleBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/composer/editing-session", () => ({
  ComposerEditingSessionsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/command-center/provider", () => ({
  CommandCenterProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/runtime/browser-account-gate", () => ({
  BrowserAccountGate: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="account-gate">{children}</div>
  ),
}));
vi.mock("@/components/app-navigation-gesture-surface", () => ({
  AppNavigationGestureSurface: ({
    children,
    isCompact,
    chromeEnabled,
  }: {
    children: React.ReactNode;
    isCompact: boolean;
    chromeEnabled: boolean;
  }) => (
    <div data-testid="gesture-surface" data-compact={isCompact} data-chrome={chromeEnabled}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/compact-explorer-sidebar-host", () => ({
  CompactExplorerSidebarHost: ({
    children,
    enabled,
    presentation,
  }: {
    children: React.ReactNode;
    enabled: boolean;
    presentation: string;
  }) => (
    <div data-testid="explorer-host" data-enabled={enabled} data-presentation={presentation}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/sidebar/sidebar-model", () => ({
  SidebarModelProvider: ({ children, active }: { children: React.ReactNode; active: boolean }) => (
    <div data-testid="sidebar-model" data-active={active}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/left-sidebar", () => ({
  LeftSidebar: ({ active }: { active: boolean }) => (
    <nav data-testid="left-sidebar" data-active={active} />
  ),
}));
vi.mock("@/components/workspace-shortcut-targets-subscriber", () => ({
  WorkspaceShortcutTargetsSubscriber: ({ enabled }: { enabled: boolean }) => (
    <span data-testid="shortcut-targets" data-enabled={enabled} />
  ),
}));
vi.mock("@/components/headers/menu-header", () => ({
  WindowSidebarMenuToggle: () => <button type="button" data-testid="window-sidebar-toggle" />,
}));
vi.mock("@/navigation/themed-stack", () => ({
  ThemedStack: ({
    children,
    nestedNavigatorScreens,
  }: {
    children: React.ReactNode;
    nestedNavigatorScreens: readonly string[];
  }) => {
    const Probe = h.probe.current;
    return (
      <div data-testid="root-stack" data-nested={nestedNavigatorScreens.join(",")}>
        {children}
        {Probe ? <Probe /> : null}
      </div>
    );
  },
}));
vi.mock("@/navigation/workspace-route-navigation", () => ({
  registerWorkspaceRouteNavigationRef: h.registerNavigationRef,
}));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: h.navigateToAgent }));
vi.mock("@/utils/os-notifications", () => ({
  ensureOsNotificationPermission: h.ensurePermission,
  WEB_NOTIFICATION_CLICK_EVENT: "paseo:web-notification-click",
}));
vi.mock("@/workspace-tabs/explorer-sidebar", () => ({
  resolveExplorerSidebarPresentation: ({ isCompact }: { isCompact: boolean }) =>
    isCompact ? "overlay" : "pane",
}));
vi.mock("@/styles/install-web-scrollbar-styles", () => ({
  installWebScrollbarStyles: h.installScrollbars,
}));
vi.mock("@/runtime/account-state", () => ({ AccountRelayLifecycle: () => null }));
vi.mock("@/runtime/account-hub-state", () => ({ AccountHubLifecycle: () => null }));
vi.mock("@/runtime/online-service-host-sync", () => ({
  OnlineServiceHostSyncLifecycle: () => null,
}));
vi.mock("@/agent-skills/legacy-migration", () => ({ LegacyAgentSkillsMigration: () => null }));
vi.mock("@/changelog", () => ({ ChangelogHost: () => null }));
vi.mock("@/command-center/command-center", () => ({ CommandCenter: () => null }));
vi.mock("@/command-center/root-registration", () => ({ CommandCenterRootActions: () => null }));
vi.mock("@/command-center/workspace-registration", () => ({
  CommandCenterWorkspaceActions: () => null,
}));
vi.mock("@/components/add-project-flow-host", () => ({ AddProjectFlowHost: () => null }));
vi.mock("@/components/app-diagnostic-host", () => ({ AppDiagnosticHost: () => null }));
vi.mock("@/components/desktop/window-controls", () => ({ DesktopWindowControls: () => null }));
vi.mock("@/components/download-toast", () => ({ DownloadToast: () => null }));
vi.mock("@/components/keyboard-shortcuts-dialog", () => ({ KeyboardShortcutsDialog: () => null }));
vi.mock("@/components/provider-settings-host", () => ({ ProviderSettingsHost: () => null }));
vi.mock("@/components/quitting-overlay", () => ({ QuittingOverlay: () => null }));
vi.mock("@/components/ui/floating-panel-portal", () => ({ FloatingPanelPortalHost: () => null }));
vi.mock("@/components/workspace-pin-shortcut-handler", () => ({
  WorkspacePinShortcutHandler: () => null,
}));
vi.mock("@/components/workspace-rename-host", () => ({ WorkspaceRenameHost: () => null }));
vi.mock("@/desktop/agent-navigation", () => ({ AgentNavigationListener: () => null }));
vi.mock("@/desktop/updates/rosetta-callout-source", () => ({ RosettaCalloutSource: () => null }));
vi.mock("@/desktop/updates/update-callout-source", () => ({ UpdateCalloutSource: () => null }));
vi.mock("@/status-bar/status-bar", () => ({
  StatusBar: () => <footer data-testid="status-bar" />,
}));
vi.mock("@/workspace-tabs/layout-mode-publisher", () => ({
  WorkspaceLayoutModePublisher: () => null,
}));

const probed: {
  bootstrap: ReturnType<typeof useHostRuntimeBootstrapState> | null;
  storeReady: boolean | null;
  online: string | null;
} = { bootstrap: null, storeReady: null, online: null };

function BootstrapProbe() {
  probed.bootstrap = useHostRuntimeBootstrapState();
  probed.storeReady = useStoreReady();
  probed.online = useEarliestOnlineHostServerId();
  return null;
}

function notify(listeners: Set<() => void>) {
  act(() => {
    for (const listener of listeners) listener();
  });
}

async function renderLayout() {
  const view = render(<RootLayout />);
  // Lets the listeners that are registered through promises attach.
  await act(async () => {});
  return view;
}

function shortcuts() {
  return h.shortcuts.current as {
    enabled: boolean;
    isMobile: boolean;
    isWorkspaceFocusModeEnabled: boolean;
    toggleBothSidebars: () => void;
    cycleTheme: () => void;
  };
}

const initialPanelState = usePanelStore.getState();

beforeEach(() => {
  h.platform = { isNative: false, isWeb: true, electron: false };
  h.compact.current = false;
  h.viewportWidth.current = 1440;
  h.pathname.current = "/open-project";
  h.storeListeners.clear();
  h.serviceListeners.clear();
  h.onlineHost.current = null;
  h.service.lastError = null;
  h.service.running = false;
  h.desktopDaemon.current = false;
  h.localOverride.current = false;
  h.desktopSettings.current = { daemon: { manageBuiltInDaemon: true } };
  h.hosts = [];
  h.clients = new Map();
  h.connected = new Set();
  h.registryLoaded.current = true;
  h.sessions = {};
  h.settings.current = { theme: "dark" };
  h.settingsLoading.current = false;
  h.mobilePanelActive.current = false;
  h.activeWorkspace.current = null;
  h.windowControls.current = false;
  h.desktopHost.current = null;
  h.desktopEvents.clear();
  h.openProjectServerIds = [];
  h.openProject.mockResolvedValue({ ok: true });
  h.dispatch.mockReturnValue(false);
  h.installScrollbars.mockReturnValue(h.uninstallScrollbars);
  h.observeDrafts.mockReturnValue(h.stopDraftSync);
  h.registerNavigationRef.mockReturnValue(h.unregisterNavigationRef);
  h.notifications.handler = null;
  h.notifications.responseListener = null;
  h.notifications.lastResponse = null;
  h.notifications.lastResponseError = null;
  h.probe.current = BootstrapProbe;
  probed.bootstrap = null;
  probed.storeReady = null;
  probed.online = null;
  usePanelStore.setState(
    { ...initialPanelState, desktop: { ...initialPanelState.desktop, agentListOpen: true } },
    true,
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("RootLayout startup", () => {
  it("starts the host runtime, shared draft sync and scrollbar styles, and stops them on unmount", async () => {
    const view = await renderLayout();
    expect(view.getByTestId("account-gate")).toBeTruthy();
    expect(h.startHostRuntimeBootstrap).toHaveBeenCalledTimes(1);
    const bootstrap = h.startHostRuntimeBootstrap.mock.calls[0] as unknown as [
      { shouldStartDaemon: () => Promise<boolean>; daemonStartService: unknown; store: unknown },
    ];
    expect(bootstrap[0].daemonStartService).toBeTruthy();
    expect(h.store.setAppVisible).toHaveBeenCalled();
    expect(h.installScrollbars).toHaveBeenCalledTimes(1);
    expect(h.observeDrafts).toHaveBeenCalledTimes(1);
    expect(h.registerNavigationRef).toHaveBeenCalledWith(h.navigationRef);

    view.unmount();
    expect(h.uninstallScrollbars).toHaveBeenCalledTimes(1);
    expect(h.stopDraftSync).toHaveBeenCalledTimes(1);
    expect(h.unregisterNavigationRef).toHaveBeenCalledTimes(1);
  });

  it("starts the built-in daemon only in the desktop app, without an override, when enabled", async () => {
    await renderLayout();
    const { shouldStartDaemon } = (
      h.startHostRuntimeBootstrap.mock.calls[0] as unknown as [
        { shouldStartDaemon: () => Promise<boolean> },
      ]
    )[0];
    await expect(shouldStartDaemon()).resolves.toBe(false);
    h.desktopDaemon.current = true;
    await expect(shouldStartDaemon()).resolves.toBe(true);
    h.desktopSettings.current = { daemon: { manageBuiltInDaemon: false } };
    await expect(shouldStartDaemon()).resolves.toBe(false);
    h.desktopSettings.current = { daemon: { manageBuiltInDaemon: true } };
    h.localOverride.current = true;
    await expect(shouldStartDaemon()).resolves.toBe(false);
  });

  it("persists drafts when the app leaves the foreground", async () => {
    const listeners: ((state: string) => void)[] = [];
    const remove = vi.fn();
    vi.spyOn(AppState, "addEventListener").mockImplementation(((
      _type: string,
      listener: (state: string) => void,
    ) => {
      listeners.push(listener);
      return { remove };
    }) as unknown as typeof AppState.addEventListener);
    const view = await renderLayout();
    for (const listener of listeners) listener("active");
    expect(h.flushDrafts).not.toHaveBeenCalled();
    for (const listener of listeners) listener("background");
    expect(h.flushDrafts).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(remove).toHaveBeenCalled();
  });

  it("gives up waiting for a host after five seconds unless one comes online", async () => {
    vi.useFakeTimers();
    await renderLayout();
    expect(probed.bootstrap?.hasGivenUpWaitingForHost).toBe(false);
    expect(probed.storeReady).toBe(true);
    act(() => {
      vi.advanceTimersByTime(4_999); // virtual time
    });
    expect(probed.bootstrap?.hasGivenUpWaitingForHost).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1); // virtual time
    });
    expect(probed.bootstrap?.hasGivenUpWaitingForHost).toBe(true);
  });

  it("does not give up once a host is online", async () => {
    vi.useFakeTimers();
    await renderLayout();
    h.onlineHost.current = "host-a";
    notify(h.storeListeners);
    expect(probed.online).toBe("host-a");
    act(() => {
      vi.advanceTimersByTime(10_000); // virtual time
    });
    expect(probed.bootstrap?.hasGivenUpWaitingForHost).toBe(false);
  });

  it("holds navigation while the managed daemon starts and reports its failure with a retry", async () => {
    h.desktopDaemon.current = true;
    h.service.running = true;
    const view = await renderLayout();
    expect(probed.bootstrap?.startupBlocker).toEqual({ kind: "managed-daemon-starting" });
    expect(probed.storeReady).toBe(false);
    expect(view.getByTestId("protected-screens").dataset.guard).toBe("false");
    expect(view.getByTestId("gesture-surface").dataset.chrome).toBe("false");

    h.service.running = false;
    h.service.lastError = "port in use";
    notify(h.serviceListeners);
    expect(probed.bootstrap?.splashError).toBe("port in use");
    expect(probed.storeReady).toBe(true);

    act(() => probed.bootstrap?.retry());
    expect(h.service.startIfEnabled).toHaveBeenCalledTimes(1);
    const { shouldStart } = (
      h.service.startIfEnabled.mock.calls[0] as unknown as [{ shouldStart: () => Promise<boolean> }]
    )[0];
    await expect(shouldStart()).resolves.toBe(true);

    h.onlineHost.current = "host-a";
    notify(h.storeListeners);
    expect(probed.bootstrap?.splashError).toBeNull();
    expect(probed.bootstrap?.startupBlocker).toEqual({ kind: "none" });
  });

  it("declares every top-level route, guarding the ones that need the runtime", async () => {
    const view = await renderLayout();
    const stack = view.getByTestId("root-stack");
    expect(stack.dataset.nested).toBe("h/[serverId]");
    const names = Array.from(stack.querySelectorAll('[data-testid="stack-screen"]')).map(
      (entry) => entry.textContent,
    );
    expect(names).toEqual(
      expect.arrayContaining([
        "index",
        "welcome",
        "new",
        "tasks",
        "h/[serverId]",
        "settings/hosts/[serverId]/agent-profiles/edit/[profileId]",
      ]),
    );
    const guarded = Array.from(
      view.getByTestId("protected-screens").querySelectorAll('[data-testid="stack-screen"]'),
    ).map((entry) => entry.textContent);
    expect(guarded).toContain("settings/[section]");
    expect(guarded).toContain("bots");
    expect(guarded).toContain("desktop/[nodeId]");
    expect(guarded).not.toContain("index");
    expect(guarded).not.toContain("h/[serverId]");
    expect(view.getByTestId("protected-screens").dataset.guard).toBe("true");
  });

  it("keeps one copy of each overview page so reopening it does not remount it", async () => {
    const view = await renderLayout();
    const singular = Array.from(
      view.getByTestId("root-stack").querySelectorAll('[data-testid="stack-screen"]'),
    )
      .filter((entry) => (entry as HTMLElement).dataset.singular === "true")
      .map((entry) => entry.textContent);
    expect(singular).toEqual(["sessions", "schedules", "tasks", "bots", "shared"]);
  });
});

describe("RootLayout app chrome", () => {
  it.each(["/open-project", "/new", "/sessions", "/schedules", "/shared", "/tasks", "/bots"])(
    "shows the sidebar chrome on %s",
    async (pathname) => {
      h.pathname.current = pathname;
      const view = await renderLayout();
      expect(view.getByTestId("gesture-surface").dataset.chrome).toBe("true");
      expect(view.getByTestId("left-sidebar").dataset.active).toBe("true");
      expect(shortcuts().enabled).toBe(true);
    },
  );

  it("puts the one status bar beneath the routes, beside the sidebar rather than under it", async () => {
    h.pathname.current = "/tasks";
    const view = await renderLayout();
    const bars = view.getAllByTestId("status-bar");
    expect(bars).toHaveLength(1);
    const column = bars[0]!.parentElement!;
    expect(column.contains(view.getByTestId("root-stack"))).toBe(true);
    expect(column.contains(view.getByTestId("left-sidebar"))).toBe(false);
  });

  it("shows no status bar without app chrome or on a compact layout", async () => {
    h.pathname.current = "/settings/general";
    const settings = await renderLayout();
    expect(settings.queryByTestId("status-bar")).toBeNull();
    cleanup();

    h.pathname.current = "/tasks";
    h.compact.current = true;
    const compact = await renderLayout();
    expect(compact.queryByTestId("status-bar")).toBeNull();
  });

  it("shows chrome on a known host's routes but not for an unknown host", async () => {
    h.hosts = [{ serverId: "host-a", label: "A" }];
    h.pathname.current = "/h/host-a/workspace/ws-1";
    const known = await renderLayout();
    expect(known.getByTestId("gesture-surface").dataset.chrome).toBe("true");
    cleanup();

    h.pathname.current = "/h/missing/workspace/ws-1";
    h.activeWorkspace.current = { serverId: "missing", workspaceId: "ws-1" };
    const unknown = await renderLayout();
    expect(unknown.getByTestId("gesture-surface").dataset.chrome).toBe("false");
    expect(unknown.queryByTestId("left-sidebar")).toBeNull();
    expect(shortcuts().enabled).toBe(false);
  });

  it("keeps keyboard shortcuts alive in settings although the sidebar is hidden", async () => {
    h.pathname.current = "/settings/general";
    const view = await renderLayout();
    expect(view.getByTestId("gesture-surface").dataset.chrome).toBe("false");
    expect(view.queryByTestId("left-sidebar")).toBeNull();
    expect(shortcuts().enabled).toBe(true);
    expect(view.getByTestId("shortcut-targets").dataset.enabled).toBe("true");
  });

  it("deactivates the desktop sidebar when the agent list is closed", async () => {
    usePanelStore.setState((state) => ({
      desktop: { ...state.desktop, agentListOpen: false },
    }));
    const view = await renderLayout();
    expect(view.getByTestId("sidebar-model").dataset.active).toBe("false");
    expect(view.getByTestId("left-sidebar").dataset.active).toBe("false");
  });

  it("deactivates the desktop sidebar when the window has no room to share with content", async () => {
    h.viewportWidth.current = 0;
    const view = await renderLayout();
    expect(view.getByTestId("sidebar-model").dataset.active).toBe("false");
    expect(view.getByTestId("gesture-surface").dataset.chrome).toBe("true");
  });

  it("unmounts the sidebar in workspace focus mode and tells the shortcuts about it", async () => {
    h.hosts = [{ serverId: "host-a", label: "A" }];
    h.pathname.current = "/h/host-a/workspace/ws-1";
    usePanelStore.setState((state) => ({
      desktop: { ...state.desktop, agentListOpen: true, focusModeEnabled: true },
    }));
    const view = await renderLayout();
    expect(view.queryByTestId("left-sidebar")).toBeNull();
    expect(shortcuts().isWorkspaceFocusModeEnabled).toBe(true);
    cleanup();

    // Focus mode belongs to workspaces: other pages keep their sidebar.
    h.pathname.current = "/open-project";
    const elsewhere = await renderLayout();
    expect(elsewhere.getByTestId("left-sidebar")).toBeTruthy();
    expect(shortcuts().isWorkspaceFocusModeEnabled).toBe(false);
  });

  it("drives the compact sidebar from the mobile panel and hosts the explorer as an overlay", async () => {
    h.compact.current = true;
    h.mobilePanelActive.current = true;
    const view = await renderLayout();
    expect(view.getByTestId("gesture-surface").dataset.compact).toBe("true");
    expect(view.getByTestId("left-sidebar").dataset.active).toBe("true");
    const explorer = view.getByTestId("explorer-host");
    expect(explorer.dataset.presentation).toBe("overlay");
    expect(explorer.dataset.enabled).toBe("true");
    expect(shortcuts().isMobile).toBe(true);
    cleanup();

    h.mobilePanelActive.current = false;
    const inactive = await renderLayout();
    expect(inactive.getByTestId("left-sidebar").dataset.active).toBe("false");
  });

  it("does not mount web badge subscriptions on native", async () => {
    h.favicon.mockClear();
    h.platform = { isNative: true, isWeb: false, electron: false };
    await renderLayout();
    expect(h.favicon).not.toHaveBeenCalled();
    cleanup();
    h.platform = { isNative: false, isWeb: true, electron: false };
    await renderLayout();
    expect(h.favicon).toHaveBeenCalled();
  });

  it("enables the compact explorer on native only while a workspace is active", async () => {
    h.platform = { isNative: true, isWeb: false, electron: false };
    h.compact.current = true;
    const idle = await renderLayout();
    expect(idle.getByTestId("explorer-host").dataset.enabled).toBe("false");
    cleanup();
    h.activeWorkspace.current = { serverId: "host-a", workspaceId: "ws-1" };
    const active = await renderLayout();
    expect(active.getByTestId("explorer-host").dataset.enabled).toBe("true");
  });

  it("puts the sidebar toggle in the window chrome only beside top-left window controls", async () => {
    const plain = await renderLayout();
    expect(plain.queryByTestId("window-sidebar-toggle")).toBeNull();
    cleanup();
    h.windowControls.current = true;
    const withControls = await renderLayout();
    expect(withControls.getByTestId("window-sidebar-toggle")).toBeTruthy();
    cleanup();
    h.compact.current = true;
    const compact = await renderLayout();
    expect(compact.queryByTestId("window-sidebar-toggle")).toBeNull();
  });

  it("lets the focused workspace toggle both sidebars and falls back to the agent list", async () => {
    await renderLayout();
    h.dispatch.mockReturnValueOnce(true);
    shortcuts().toggleBothSidebars();
    expect(h.dispatch).toHaveBeenCalledWith({ id: "sidebar.toggle.both", scope: "sidebar" });
    expect(h.toggleAgentList).not.toHaveBeenCalled();
    shortcuts().toggleBothSidebars();
    expect(h.toggleAgentList).toHaveBeenCalledTimes(1);
  });

  it("cycles to the next theme preference from the keyboard", async () => {
    await renderLayout();
    shortcuts().cycleTheme();
    expect(h.updateSettings).toHaveBeenCalledTimes(1);
    const next = (h.updateSettings.mock.calls[0] as unknown as [{ theme: string }])[0].theme;
    expect(typeof next).toBe("string");
    expect(next).not.toBe("dark");
  });

  it("matches the desktop window chrome to the theme once settings have loaded", async () => {
    h.settingsLoading.current = true;
    const view = await renderLayout();
    expect(h.updateWindowChrome).not.toHaveBeenCalled();
    h.settingsLoading.current = false;
    view.rerender(<RootLayout />);
    expect(h.updateWindowChrome).toHaveBeenCalledWith({
      backgroundColor: expect.any(String),
      trafficLightOffsetY: -4,
    });
  });

  it("logs a failed window chrome update and skips it entirely on native", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.updateWindowChrome.mockRejectedValueOnce(new Error("no window"));
    await renderLayout();
    expect(warn).toHaveBeenCalledWith(
      "[DesktopWindow] Failed to update window controls overlay",
      expect.any(Error),
    );
    cleanup();
    h.updateWindowChrome.mockClear();
    h.platform = { isNative: true, isWeb: false, electron: false };
    await renderLayout();
    expect(h.updateWindowChrome).not.toHaveBeenCalled();
  });
});

describe("RootLayout host sessions", () => {
  it("opens a session for every host that has a client", async () => {
    h.hosts = [
      { serverId: "host-a", label: "A" },
      { serverId: "host-b", label: "B" },
    ];
    h.clients = new Map([["host-a", { id: "client-a" }]]);
    const view = await renderLayout();
    expect(view.getByTestId("session-host-a")).toBeTruthy();
    expect(view.queryByTestId("session-host-b")).toBeNull();
  });

  it("migrates legacy favourites once the host is connected and has reported itself", async () => {
    const client = { id: "client-a" };
    h.hosts = [{ serverId: "host-a", label: "A" }];
    h.clients = new Map([["host-a", client]]);
    const view = await renderLayout();
    expect(h.migrateHost).not.toHaveBeenCalled();

    h.connected = new Set(["host-a"]);
    h.sessions = { "host-a": { serverInfo: { version: "1.0.0" } } };
    view.rerender(<RootLayout />);
    expect(h.migrateHost).toHaveBeenCalledWith("host-a", client);
  });

  it("only warns when the migration fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.migrateHost.mockRejectedValueOnce(new Error("rpc failed"));
    h.hosts = [{ serverId: "host-a", label: "A" }];
    h.clients = new Map([["host-a", {}]]);
    h.connected = new Set(["host-a"]);
    h.sessions = { "host-a": { serverInfo: { version: "1.0.0" } } };
    const view = await renderLayout();
    expect(warn).toHaveBeenCalledWith(
      "[AgentProfiles] Failed to migrate legacy favourites",
      expect.any(Error),
    );
    expect(view.getByTestId("session-host-a")).toBeTruthy();
  });
});

describe("RootLayout notifications", () => {
  function clickWebNotification(data: Record<string, unknown> | undefined) {
    const event = new CustomEvent("paseo:web-notification-click", {
      detail: { data },
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(event);
    });
    return event;
  }

  it("opens the agent a clicked web notification names", async () => {
    await renderLayout();
    const event = clickWebNotification({ serverId: "host-a", workspaceId: "ws-1", agentId: "a-1" });
    expect(event.defaultPrevented).toBe(true);
    expect(h.navigateToAgent).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "ws-1",
      agentId: "a-1",
      pin: true,
    });
    expect(h.router.navigate).not.toHaveBeenCalled();
  });

  it("navigates to the best matching route when the notification names no agent", async () => {
    await renderLayout();
    clickWebNotification({ serverId: "host-a", workspaceId: "ws-1", terminalId: "t-1" });
    expect(h.router.navigate).toHaveBeenLastCalledWith(
      expect.stringContaining("/h/host-a/workspace/ws-1"),
    );
    clickWebNotification({ serverId: "host-a" });
    expect(h.router.navigate).toHaveBeenLastCalledWith("/h/host-a");
    clickWebNotification(undefined);
    expect(h.router.navigate).toHaveBeenLastCalledWith("/");
    expect(h.navigateToAgent).not.toHaveBeenCalled();
  });

  it("stops listening for web notification clicks after unmount", async () => {
    const view = await renderLayout();
    view.unmount();
    clickWebNotification({ serverId: "host-a" });
    expect(h.router.navigate).not.toHaveBeenCalled();
  });

  it("asks for permission and follows desktop notification clicks in Electron", async () => {
    h.platform.electron = true;
    let handler: (payload: unknown) => void = () => {};
    const unlisten = vi.fn();
    h.desktopHost.current = {
      events: {
        on: (name: string, listener: (payload: unknown) => void) => {
          expect(name).toBe("notification-click");
          handler = listener;
          return Promise.resolve(unlisten);
        },
      },
    };
    const view = await renderLayout();
    expect(h.ensurePermission).toHaveBeenCalledTimes(1);
    act(() => handler({ data: { serverId: "host-a", workspaceId: "ws-1", agentId: "a-1" } }));
    expect(h.navigateToAgent).toHaveBeenCalledTimes(1);
    act(() => handler("malformed"));
    expect(h.router.navigate).toHaveBeenLastCalledWith("/");
    view.unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("releases a desktop listener that only resolves after unmount", async () => {
    h.platform.electron = true;
    let resolveUnlisten: (unlisten: unknown) => void = () => {};
    const unlisten = vi.fn();
    h.desktopHost.current = {
      events: { on: () => new Promise((resolve) => (resolveUnlisten = resolve)) },
    };
    const view = await renderLayout();
    view.unmount();
    await act(async () => {
      resolveUnlisten(unlisten);
    });
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("ignores a desktop host without an event bridge", async () => {
    h.platform.electron = true;
    h.desktopHost.current = { events: { on: () => "not-a-function" } };
    const view = await renderLayout();
    expect(() => view.unmount()).not.toThrow();
    expect(h.ensurePermission).toHaveBeenCalledTimes(1);
  });

  describe("on native", () => {
    beforeEach(() => {
      h.platform = { isNative: true, isWeb: false, electron: false };
      h.hosts = [{ serverId: "host-a", label: "A" }];
      h.pathname.current = "/h/host-a/workspace/ws-1";
    });

    function response(identifier: string, data?: Record<string, unknown>): NotificationResponse {
      return { notification: { request: { identifier, content: { data } } } };
    }

    it("silences notifications for the agent or terminal that is already on screen", async () => {
      h.sessions = { "host-a": { focusedAgentId: "a-1", focusedTerminalId: "t-1" } };
      await renderLayout();
      const handler = h.notifications.handler as NotificationHandler;
      const notification = (data: Record<string, unknown>) => ({ request: { content: { data } } });
      await expect(
        handler.handleNotification(notification({ serverId: "host-a", agentId: "a-1" })),
      ).resolves.toMatchObject({
        shouldShowBanner: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      });
      await expect(
        handler.handleNotification(notification({ serverId: "host-a", terminalId: "t-1" })),
      ).resolves.toMatchObject({ shouldShowBanner: false });
      await expect(
        handler.handleNotification(notification({ serverId: "host-a", agentId: "other" })),
      ).resolves.toMatchObject({ shouldShowBanner: true, shouldPlaySound: true });
      await expect(
        handler.handleNotification(notification({ serverId: "host-b", agentId: "a-1" })),
      ).resolves.toMatchObject({ shouldShowBanner: true });
      await expect(handler.handleNotification(notification({}))).resolves.toMatchObject({
        shouldShowBanner: true,
      });
    });

    it("opens a tapped notification once and the one that launched the app", async () => {
      h.notifications.lastResponse = response("launch", {
        serverId: "host-a",
        workspaceId: "ws-1",
        agentId: "a-1",
      });
      const view = await renderLayout();
      expect(h.navigateToAgent).toHaveBeenCalledTimes(1);
      const listener = h.notifications.responseListener as (value: NotificationResponse) => void;
      // The launch response is delivered again through the listener on some platforms.
      act(() => listener(response("launch", { serverId: "host-a" })));
      expect(h.router.navigate).not.toHaveBeenCalled();
      act(() => listener(response("tap-2", { serverId: "host-b" })));
      expect(h.router.navigate).toHaveBeenCalledWith("/h/host-b");

      view.unmount();
      expect(h.notifications.removeListener).toHaveBeenCalledTimes(1);
      listener(response("tap-3", { serverId: "host-c" }));
      expect(h.router.navigate).toHaveBeenCalledTimes(1);
    });

    it("warns when the launch notification cannot be read", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      h.notifications.lastResponseError = new Error("unavailable");
      await renderLayout();
      await act(async () => {});
      expect(warn).toHaveBeenCalledWith(
        "[Notifications] Last response lookup failed",
        expect.any(Error),
      );
    });
  });
});

describe("RootLayout open-project requests", () => {
  function chooseFirstHost(serverId = "host-a") {
    h.chooseHost.mockImplementation(
      ({ onChooseHost }: { onChooseHost: (serverId: string) => void }) => onChooseHost(serverId),
    );
  }

  it("opens a project handed over at launch on the host the user chooses", async () => {
    chooseFirstHost();
    h.desktopHost.current = { getPendingOpenProject: async () => "  /work/app  " };
    await renderLayout();
    await act(async () => {});
    expect(h.chooseHost).toHaveBeenCalledTimes(1);
    expect(h.openProject).toHaveBeenCalledWith("/work/app");
    expect(h.openProjectServerIds).toContain("host-a");
    expect(h.toast.error).not.toHaveBeenCalled();
    // The finished request releases the host again.
    expect(h.openProjectServerIds.at(-1)).toBeNull();
  });

  it("opens a project relayed from a second app instance and ignores empty paths", async () => {
    chooseFirstHost();
    const view = await renderLayout();
    const relay = h.desktopEvents.get("open-project")!;
    await act(async () => relay({ path: "/work/other" }));
    expect(h.openProject).toHaveBeenCalledWith("/work/other");
    await act(async () => relay({ path: "   " }));
    await act(async () => relay({ path: 42 }));
    expect(h.chooseHost).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(h.disposeDesktopEvent).toHaveBeenCalledTimes(1);
    relay({ path: "/work/after-unmount" });
    expect(h.chooseHost).toHaveBeenCalledTimes(1);
  });

  it("waits for the host registry before asking which host to use", async () => {
    chooseFirstHost();
    h.registryLoaded.current = false;
    const view = await renderLayout();
    await act(async () => h.desktopEvents.get("open-project")!({ path: "/work/app" }));
    expect(h.chooseHost).not.toHaveBeenCalled();

    h.registryLoaded.current = true;
    await act(async () => {
      view.rerender(<RootLayout />);
    });
    expect(h.chooseHost).toHaveBeenCalledTimes(1);
    expect(h.openProject).toHaveBeenCalledWith("/work/app");
  });

  it("tells the user when the directory does not exist", async () => {
    chooseFirstHost();
    h.openProject.mockResolvedValue({ ok: false, errorCode: "directory_not_found" });
    await renderLayout();
    await act(async () => h.desktopEvents.get("open-project")!({ path: "/missing" }));
    expect(h.toast.error).toHaveBeenCalledTimes(1);
    const message = h.toast.error.mock.calls[0][0] as string;

    h.openProject.mockRejectedValue(new Error("socket closed"));
    await act(async () => h.desktopEvents.get("open-project")!({ path: "/work/app" }));
    expect(h.toast.error).toHaveBeenCalledTimes(2);
    // A generic failure reads differently from a missing directory.
    expect(h.toast.error.mock.calls[1][0]).not.toBe(message);
  });
});
