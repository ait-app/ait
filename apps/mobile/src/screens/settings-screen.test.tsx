// @vitest-environment jsdom
import React from "react";
import { act, cleanup, configure, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { SettingsView } from "@/navigation/settings-navigation";
import type { HostProfile } from "@/types/host-connection";
import SettingsScreen from "./settings-screen";

// Role queries otherwise compute styles for every ancestor of every element, which dominates
// these tests on a loaded machine. Nothing rendered here is hidden through CSS.
configure({ defaultHidden: true });

const h = vi.hoisted(() => ({
  platform: { isNative: false, isWeb: true, isElectron: false, accountRelay: true },
  compact: { current: false },
  hosts: [] as unknown[],
  shares: [] as unknown[],
  connected: new Set<string>(),
  sessions: {} as Record<string, unknown>,
  localServerId: { current: null as string | null },
  lastSelection: { current: null as { serverId: string } | null },
  settings: { current: {} as Record<string, unknown> },
  settingsLoading: { current: false },
  updateSettings: vi.fn(),
  updateEffectiveSettings: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn() },
  returnFromSettings: vi.fn(),
  openChangelog: vi.fn(),
  openDiagnostic: vi.fn(),
  builtInDaemon: { current: { visible: false, onPress: vi.fn() } },
  voice: { current: null as unknown },
  updater: { current: {} as Record<string, unknown> },
  confirmDialog: vi.fn(),
  showAlert: vi.fn(),
  appVersion: { current: "1.2.3" as string | null },
}));

vi.mock("expo-router", () => ({ useRouter: () => h.router }));
vi.mock("@react-navigation/native", async () => {
  const { useEffect } = await import("react");
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
vi.mock("@/constants/platform", () => ({
  get isNative() {
    return h.platform.isNative;
  },
  get isWeb() {
    return h.platform.isWeb;
  },
}));
vi.mock("@/desktop/host", () => ({ isElectronRuntime: () => h.platform.isElectron }));
vi.mock("@/runtime/account-state", () => ({
  supportsAccountRelay: () => h.platform.accountRelay,
}));
vi.mock("@/constants/layout", () => ({
  SETTINGS_DESKTOP_SIDEBAR_WIDTH: 240,
  useIsCompactFormFactor: () => h.compact.current,
}));
vi.mock("@/runtime/hub-service-store", () => ({
  useHubServices: (selector: (state: unknown) => unknown) =>
    selector({ snapshot: { shares: h.shares } }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  isSharedResourceServerId: (id: string) => id.startsWith("shared:"),
  useHosts: () => h.hosts,
  useHostRuntimeIsConnected: (serverId: string) => h.connected.has(serverId),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) => selector({ sessions: h.sessions }),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useLastWorkspaceSelection: () => h.lastSelection.current,
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useLocalDaemonServerId: () => h.localServerId.current,
}));
vi.mock("@/hooks/use-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-settings")>()),
  useAppSettings: () => ({
    settings: h.settings.current,
    isLoading: h.settingsLoading.current,
    updateSettings: h.updateSettings,
  }),
  useSettings: () => ({ settings: h.settings.current, updateSettings: h.updateEffectiveSettings }),
}));
vi.mock("@/navigation/settings-navigation", () => ({ returnFromSettings: h.returnFromSettings }));
vi.mock("@/changelog", () => ({ openChangelog: h.openChangelog }));
vi.mock("@/diagnostics/store", () => ({
  useAppDiagnosticStore: (selector: (state: unknown) => unknown) =>
    selector({ open: h.openDiagnostic }),
}));
vi.mock("@/desktop/hooks/use-enable-built-in-daemon-option", () => ({
  useEnableBuiltInDaemonOption: () => h.builtInDaemon.current,
}));
vi.mock("@/contexts/voice-context", () => ({
  useVoiceAudioEngineOptional: () => h.voice.current,
}));
vi.mock("@/desktop/updates/use-desktop-app-updater", () => ({
  useDesktopAppUpdater: () => h.updater.current,
}));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => h.appVersion.current }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: h.confirmDialog }));
vi.mock("@/utils/show-alert", () => ({ showAlert: h.showAlert }));
vi.mock("@/desktop/desktop-window", () => ({
  WindowChromeRegion: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  WindowChromeSafeArea: () => null,
}));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/components/community-links", () => ({
  CommunityLinks: () => <div data-testid="community-links" />,
}));
vi.mock("@/components/host-status-dot", () => ({ HostStatusDot: () => null }));
// The shared icon stub lacks some of the sidebar's section icons.
vi.mock("lucide-react-native", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    Boxes: Icon,
    Code2: Icon,
    FolderGit2: Icon,
    Network: Icon,
    Palette: Icon,
    Plug: Icon,
    Sparkles: Icon,
    Stethoscope: Icon,
  };
});
vi.mock("@/components/sidebar/sidebar-separator", () => ({ SidebarSeparator: () => null }));
vi.mock("@/components/sidebar/sidebar-header-row", () => ({
  SidebarHeaderRow: ({
    label,
    onPress,
    testID,
  }: {
    label: string;
    onPress: () => void;
    testID: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@/components/headers/back-header", () => ({
  BackHeader: ({ title, onBack }: { title?: string; onBack: () => void }) => (
    <header data-testid="back-header">
      <button type="button" aria-label="Back" onClick={onBack} />
      <h1>{title}</h1>
    </header>
  ),
}));
vi.mock("@/components/headers/header-icon-badge", () => ({
  HeaderIconBadge: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/headers/screen-header", () => ({
  ScreenHeader: ({ left, borderless }: { left: React.ReactNode; borderless: boolean }) => (
    <header data-testid="screen-header" data-borderless={borderless}>
      {left}
    </header>
  ),
}));
vi.mock("@/components/headers/screen-title", () => ({
  ScreenTitle: ({ children, testID }: { children: React.ReactNode; testID: string }) => (
    <h1 data-testid={testID}>{children}</h1>
  ),
}));
vi.mock("@/components/hosts/host-picker", () => ({
  HostPicker: ({
    children,
    hosts,
    open,
    value,
    onSelect,
    onAddHost,
    includeEnableBuiltInDaemon,
    onEnableBuiltInDaemon,
    hostOptionTestID,
    addHostTestID,
  }: {
    children: React.ReactNode;
    hosts: { serverId: string; label: string }[];
    open: boolean;
    value: string;
    onSelect: (serverId: string) => void;
    onAddHost: () => void;
    includeEnableBuiltInDaemon: boolean;
    onEnableBuiltInDaemon: () => void;
    hostOptionTestID: (serverId: string) => string;
    addHostTestID: string;
  }) => (
    <div>
      {children}
      {open ? (
        <div data-testid="host-picker-menu" data-value={value}>
          {hosts.map((host) => (
            <button
              key={host.serverId}
              type="button"
              data-testid={hostOptionTestID(host.serverId)}
              onClick={() => onSelect(host.serverId)}
            >
              {host.label}
            </button>
          ))}
          <button type="button" data-testid={addHostTestID} onClick={onAddHost}>
            add
          </button>
          {includeEnableBuiltInDaemon ? (
            <button
              type="button"
              data-testid="picker-enable-daemon"
              onClick={onEnableBuiltInDaemon}
            >
              enable
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div role="menu">{children}</div>
  ),
}));
vi.mock("@/components/ui/dropdown-trigger", () => ({
  DropdownTrigger: ({
    children,
    accessibilityLabel,
  }: {
    children: React.ReactNode;
    accessibilityLabel?: string;
  }) => (
    <button type="button" data-testid="dropdown-trigger" aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/settings", () => ({
  ValueMenuItem: ({
    value,
    label,
    selected,
    onChange,
  }: {
    value: string;
    label: string;
    selected: boolean;
    onChange: (value: string) => void;
  }) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      onClick={() => onChange(value)}
    >
      {label}
    </button>
  ),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: ({
    value,
    options,
    onValueChange,
  }: {
    value: string;
    options: { value: string; label: string }[];
    onValueChange: (value: string) => void;
  }) => (
    <div role="radiogroup">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          onClick={() => onValueChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    testID,
    accessibilityLabel,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    testID: string;
    accessibilityLabel: string;
  }) => (
    <input
      type="checkbox"
      data-testid={testID}
      aria-label={accessibilityLabel}
      checked={value}
      disabled={disabled}
      onChange={(event) => onValueChange(event.target.checked)}
    />
  ),
}));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: ({
    initialValue,
    onChangeText,
    onBlur,
    onSubmitEditing,
    accessibilityLabel,
  }: {
    initialValue: string;
    onChangeText: (value: string) => void;
    onBlur: () => void;
    onSubmitEditing: () => void;
    accessibilityLabel: string;
  }) => (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmitEditing();
      }}
    >
      <input
        aria-label={accessibilityLabel}
        data-value={initialValue}
        onChange={(event) => onChangeText(event.target.value)}
        onBlur={onBlur}
      />
    </form>
  ),
}));

function modal(name: string) {
  return ({
    visible,
    onClose,
    onCancel,
    onSaved,
    onDirectConnection,
    onRemoteSsh,
  }: {
    visible: boolean;
    onClose: () => void;
    onCancel?: () => void;
    onSaved?: (input: { serverId: string }) => void;
    onDirectConnection?: () => void;
    onRemoteSsh?: () => void;
  }) =>
    visible ? (
      <div role="dialog" aria-label={name}>
        <button type="button" onClick={onClose}>
          close
        </button>
        {onCancel ? (
          <button type="button" onClick={onCancel}>
            cancel
          </button>
        ) : null}
        {onSaved ? (
          <button type="button" onClick={() => onSaved({ serverId: "new-host" })}>
            save
          </button>
        ) : null}
        {onDirectConnection ? (
          <button type="button" onClick={onDirectConnection}>
            direct
          </button>
        ) : null}
        {onRemoteSsh ? (
          <button type="button" onClick={onRemoteSsh}>
            ssh
          </button>
        ) : null}
      </div>
    ) : null;
}
vi.mock("@/components/add-host-method-modal", () => ({ AddHostMethodModal: modal("method") }));
vi.mock("@/components/add-host-modal", () => ({ AddHostModal: modal("direct") }));
vi.mock("@/components/add-remote-ssh-host-modal", () => ({
  AddRemoteSshHostModal: modal("ssh"),
}));

function page(name: string) {
  return (props: { serverId?: string; onHostRemoved?: () => void }) => (
    <section data-testid={`page-${name}`} data-server-id={props.serverId}>
      {props.onHostRemoved ? (
        <button type="button" onClick={props.onHostRemoved}>
          remove host
        </button>
      ) : null}
    </section>
  );
}
vi.mock("@/screens/settings/host-page", () => ({
  HostAgentsPage: page("agents"),
  HostConnectionsPage: page("connections"),
  HostProvidersPage: page("providers"),
  HostSettingsPage: page("host"),
  HostTerminalsPage: page("terminals"),
  HostUsagePage: page("usage"),
  HostWorkspacesPage: page("workspaces"),
}));
vi.mock("@/screens/settings/metadata-generation-page", () => ({
  MetadataGenerationPage: page("metadata"),
}));
vi.mock("@/screens/settings/mcp/page", () => ({ McpServersPage: page("mcp") }));
vi.mock("@/screens/projects-screen", () => ({ default: page("projects") }));
vi.mock("@/screens/project-settings-screen", () => ({
  default: (props: {
    serverId: string;
    projectId: string;
    showBackToProjects: boolean;
    onBackToProjects: () => void;
  }) => (
    <section
      data-testid="page-project"
      data-server-id={props.serverId}
      data-project-id={props.projectId}
      data-show-back={props.showBackToProjects}
    >
      <button type="button" onClick={props.onBackToProjects}>
        back to projects
      </button>
    </section>
  ),
}));
vi.mock("@/agent-profiles", () => ({
  AgentProfileEditPage: (props: {
    serverId: string;
    profileId: string | null;
    onDone: () => void;
  }) => (
    <section data-testid="page-agent-profile" data-profile-id={props.profileId ?? "create"}>
      <button type="button" onClick={props.onDone}>
        done
      </button>
    </section>
  ),
}));
vi.mock("@/screens/settings/appearance/appearance-section", () => ({
  AppearanceSection: page("appearance"),
}));
vi.mock("@/screens/settings/editor-section", () => ({ EditorSection: page("editor") }));
vi.mock("@/screens/settings/keyboard-shortcuts-section", () => ({
  KeyboardShortcutsSection: page("shortcuts"),
}));
vi.mock("@/screens/settings/layout/layout-section", () => ({ LayoutSection: page("layout") }));
vi.mock("@/screens/settings/online-service-section", () => ({
  OnlineServiceSection: page("online-service"),
}));
vi.mock("@/screens/settings/native-notifications-section", () => ({
  NativeNotificationsSection: page("native-notifications"),
}));
vi.mock("@/desktop/components/desktop-notifications-section", () => ({
  DesktopNotificationsSection: page("desktop-notifications"),
}));
vi.mock("@/desktop/components/desktop-permissions-section", () => ({
  DesktopPermissionsSection: page("permissions"),
}));
vi.mock("@/desktop/browser/settings/browser-data-section", () => ({
  BrowserDataSection: page("browser-data"),
}));
vi.mock("@/desktop/browser/settings/browser-preferences-section", () => ({
  BrowserPreferencesSection: page("browser-preferences"),
}));

function host(serverId: string, label: string, shareId?: string): HostProfile {
  return {
    serverId,
    label,
    appearance: {} as HostProfile["appearance"],
    lifecycle: {},
    connections: shareId
      ? ([
          { type: "accountRelay", id: shareId, shareId, center: "c", hostId: serverId },
        ] as unknown as HostProfile["connections"])
      : [],
    preferredConnectionId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function section(name: string): SettingsView {
  return { kind: "section", section: name } as SettingsView;
}

function renderScreen(view: SettingsView, openAddHostIntent: string | null = null) {
  return render(<SettingsScreen view={view} openAddHostIntent={openAddHostIntent} />);
}

function sidebarLabels(sidebar: HTMLElement): string[] {
  return within(sidebar)
    .getAllByRole("button")
    .map((button) => button.textContent ?? "");
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.platform = { isNative: false, isWeb: true, isElectron: false, accountRelay: true };
  h.compact.current = false;
  h.hosts = [host("remote", "Remote"), host("local", "This Mac")];
  h.shares = [];
  h.connected = new Set(["local"]);
  h.sessions = { local: { serverInfo: { version: "v1.2.3" } } };
  h.localServerId.current = "local";
  h.lastSelection.current = null;
  h.settings.current = {
    sendBehavior: "interrupt",
    language: "system",
    serviceUrlBehavior: "ask",
    terminalScrollbackLines: 10000,
    useLegacyTerminalRenderer: false,
    experimentalFeatures: false,
    releaseChannel: "stable",
  };
  h.settingsLoading.current = false;
  h.builtInDaemon.current = { visible: false, onPress: vi.fn() };
  h.voice.current = null;
  h.appVersion.current = "1.2.3";
  h.updater.current = {
    isDesktopApp: true,
    statusText: "Up to date",
    availableUpdate: null,
    errorMessage: null,
    isChecking: false,
    isInstalling: false,
    checkForUpdates: vi.fn(async () => {}),
    installUpdate: vi.fn(async () => {}),
  };
  h.updateSettings.mockResolvedValue(undefined);
  h.confirmDialog.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("SettingsScreen layout", () => {
  it("shows a loading notice until settings are available", () => {
    h.settingsLoading.current = true;
    const view = renderScreen(section("general"));
    expect(view.getByText("Loading settings...")).toBeTruthy();
    expect(view.queryByTestId("settings-sidebar")).toBeNull();
  });

  it("renders the desktop split view with the sidebar and the selected section's header", () => {
    const view = renderScreen(section("general"));
    const sidebar = view.getByTestId("settings-sidebar");
    expect(within(sidebar).getByText("App")).toBeTruthy();
    expect(view.getByTestId("settings-detail-header-title").textContent).toBe("General");
    expect(within(view.getByTestId("settings-detail-pane")).getByText("Default send")).toBeTruthy();
  });

  it("lists only the sections this platform supports", () => {
    const web = renderScreen(section("general"));
    const webLabels = sidebarLabels(web.getByTestId("settings-sidebar"));
    expect(webLabels).toEqual(
      expect.arrayContaining(["General", "Online Service", "Appearance", "Editor", "About"]),
    );
    expect(webLabels).not.toContain("Layout");
    expect(webLabels).not.toContain("Shortcuts");
    expect(webLabels).not.toContain("Notifications");
    cleanup();

    h.platform = { isNative: false, isWeb: true, isElectron: true, accountRelay: false };
    const desktop = renderScreen(section("general"));
    const desktopLabels = sidebarLabels(desktop.getByTestId("settings-sidebar"));
    expect(desktopLabels).toEqual(
      expect.arrayContaining(["Layout", "Shortcuts", "Notifications", "Permissions"]),
    );
    expect(desktopLabels).not.toContain("Online Service");
    cleanup();

    h.platform = { isNative: true, isWeb: false, isElectron: false, accountRelay: true };
    const native = renderScreen(section("general"));
    const nativeLabels = sidebarLabels(native.getByTestId("settings-sidebar"));
    expect(nativeLabels).toContain("Notifications");
    expect(nativeLabels).not.toContain("Editor");
    expect(nativeLabels).not.toContain("Permissions");
  });

  it("replaces the route on desktop and pushes on compact when a section is chosen", () => {
    const view = renderScreen(section("general"));
    fireEvent.click(
      within(view.getByTestId("settings-sidebar")).getByRole("button", { name: /About/ }),
    );
    expect(h.router.replace).toHaveBeenCalledWith("/settings/about");
    expect(h.router.push).not.toHaveBeenCalled();
    cleanup();

    h.compact.current = true;
    const compact = renderScreen({ kind: "root" });
    expect(within(compact.getByTestId("back-header")).getByText("Settings")).toBeTruthy();
    fireEvent.click(
      within(compact.getByTestId("settings-sidebar")).getByRole("button", { name: /About/ }),
    );
    expect(h.router.push).toHaveBeenCalledWith("/settings/about");
    fireEvent.click(compact.getByRole("button", { name: "Back" }));
    expect(h.returnFromSettings).toHaveBeenCalledWith({ kind: "root" });
  });

  it("shows only the detail page with a back header on compact screens", () => {
    h.compact.current = true;
    const view = renderScreen(section("appearance"));
    expect(view.queryByTestId("settings-sidebar")).toBeNull();
    expect(within(view.getByTestId("back-header")).getByText("Appearance")).toBeTruthy();
    expect(view.getByTestId("page-appearance")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    expect(h.returnFromSettings).toHaveBeenCalledWith(section("appearance"));
  });

  it("returns to the workspace from the desktop sidebar", () => {
    const view = renderScreen(section("general"));
    fireEvent.click(view.getByTestId("settings-back-to-workspace"));
    expect(h.returnFromSettings).toHaveBeenCalledWith({ kind: "root" });
  });

  it.each([
    ["appearance", "page-appearance"],
    ["online-service", "page-online-service"],
    ["editor", "page-editor"],
  ])("renders the %s section", (name, testId) => {
    const view = renderScreen(section(name));
    expect(view.getByTestId(testId)).toBeTruthy();
  });

  it("renders desktop-only sections in the desktop app and nothing elsewhere", () => {
    for (const name of ["layout", "shortcuts", "permissions", "notifications"]) {
      const view = renderScreen(section(name));
      expect(view.getByTestId("settings-detail-pane").querySelector("section")).toBeNull();
      cleanup();
    }
    h.platform.isElectron = true;
    const expected: Record<string, string> = {
      layout: "page-layout",
      shortcuts: "page-shortcuts",
      permissions: "page-permissions",
      notifications: "page-desktop-notifications",
    };
    for (const [name, testId] of Object.entries(expected)) {
      const view = renderScreen(section(name));
      expect(view.getByTestId(testId)).toBeTruthy();
      cleanup();
    }
    h.platform = { isNative: true, isWeb: false, isElectron: false, accountRelay: false };
    const native = renderScreen(section("notifications"));
    expect(native.getByTestId("page-native-notifications")).toBeTruthy();
    cleanup();
    expect(renderScreen(section("online-service")).queryByTestId("page-online-service")).toBeNull();
    cleanup();
    expect(renderScreen(section("editor")).queryByTestId("page-editor")).toBeNull();
  });
});

describe("SettingsScreen general section", () => {
  it("saves the chosen send behaviour, language and scrollback", () => {
    const view = renderScreen(section("general"));
    expect(view.getByRole("button", { name: "Default send: Interrupt" })).toBeTruthy();
    expect(
      view.getByRole("menuitemradio", { name: "Interrupt" }).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(view.getByRole("menuitemradio", { name: "Queue" }));
    expect(h.updateSettings).toHaveBeenCalledWith({ sendBehavior: "queue" });

    fireEvent.click(view.getByRole("menuitemradio", { name: /Français/ }));
    expect(h.updateSettings).toHaveBeenCalledWith({ language: "fr" });

    // Service URL handling only exists where the desktop app can open in-app tabs.
    expect(view.queryByText("Service URLs")).toBeNull();
    expect(view.queryByTestId("page-browser-preferences")).toBeNull();
    expect(view.queryByTestId("page-browser-data")).toBeNull();
  });

  it("offers the service URL choice and browser settings in the desktop app", () => {
    h.platform.isElectron = true;
    h.settings.current = { ...h.settings.current, serviceUrlBehavior: "in-app" };
    const view = renderScreen(section("general"));
    const browserData = view.getByTestId("page-browser-data");
    expect(view.getByTestId("page-browser-preferences").nextElementSibling).toBe(browserData);
    expect(view.getByRole("menuitemradio", { name: "In Ait" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(view.getByRole("menuitemradio", { name: "External browser" }));
    expect(h.updateSettings).toHaveBeenCalledWith({ serviceUrlBehavior: "external" });
  });

  it("commits a valid scrollback size and restores the saved one for invalid input", () => {
    const view = renderScreen(section("general"));
    const input = view.getByLabelText(/scrollback/i) as HTMLInputElement;
    expect(input.dataset.value).toBe("10000");
    fireEvent.change(input, { target: { value: "5,000 lines" } });
    expect(input.dataset.value).toBe("5000");
    fireEvent.blur(input);
    expect(h.updateSettings).toHaveBeenCalledWith({ terminalScrollbackLines: 5000 });

    h.updateSettings.mockClear();
    fireEvent.change(input, { target: { value: "abc" } });
    expect(input.dataset.value).toBe("");
    fireEvent.submit(input.closest("form")!);
    expect(input.dataset.value).toBe("10000");
    expect(h.updateSettings).not.toHaveBeenCalled();
  });

  it("falls back to the raw value for a language the picker does not know", () => {
    h.settings.current = { ...h.settings.current, language: "tlh", sendBehavior: "later" };
    const view = renderScreen(section("general"));
    expect(view.getByRole("button", { name: "tlh" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Default send: later" })).toBeTruthy();
  });
});

describe("SettingsScreen diagnostics section", () => {
  it("opens the app diagnostic and keeps the audio test disabled without an audio engine", () => {
    const view = renderScreen(section("diagnostics"));
    fireEvent.click(view.getByRole("button", { name: "Run" }));
    expect(h.openDiagnostic).toHaveBeenCalledTimes(1);
    expect(view.getByRole("button", { name: "Play test" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(view.queryByTestId("legacy-terminal-renderer-row")).toBeNull();
  });

  it("plays the test tone through the voice audio engine", async () => {
    let finishPlayback: () => void = () => {};
    const engine = {
      initialize: vi.fn(async () => {}),
      stop: vi.fn(),
      play: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishPlayback = resolve;
          }),
      ),
    };
    h.voice.current = engine;
    const view = renderScreen(section("diagnostics"));
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Play test" }));
    });
    expect(view.getByRole("button", { name: "Playing..." })).toBeTruthy();
    expect(engine.stop).toHaveBeenCalledTimes(1);
    const source = engine.play.mock.calls[0] as unknown as [
      { type: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> },
    ];
    expect(source[0].type).toBe("audio/pcm;rate=16000;bits=16");
    expect(source[0].size).toBeGreaterThan(0);
    expect((await source[0].arrayBuffer()).byteLength).toBe(source[0].size);
    await act(async () => {
      finishPlayback();
    });
    expect(view.getByRole("button", { name: "Play test" })).toBeTruthy();
  });

  it("reports a failed playback next to the test button", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.voice.current = {
      initialize: vi.fn(async () => {
        throw new Error("no output device");
      }),
      stop: vi.fn(),
      play: vi.fn(),
    };
    const view = renderScreen(section("diagnostics"));
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Play test" }));
    });
    expect(view.getByText("Playback failed: no output device")).toBeTruthy();
    expect(view.getByRole("button", { name: "Play test" })).toBeTruthy();
  });

  it("lets native users switch to the legacy terminal renderer", () => {
    h.platform = { isNative: true, isWeb: false, isElectron: false, accountRelay: true };
    const view = renderScreen(section("diagnostics"));
    fireEvent.click(view.getByTestId("legacy-terminal-renderer-switch"));
    expect(h.updateSettings).toHaveBeenCalledWith({ useLegacyTerminalRenderer: true });
  });
});

describe("SettingsScreen about section", () => {
  it("shows this device's version and each host's version, flagging mismatches", () => {
    h.hosts = [host("local", "This Mac"), host("remote", "Remote"), host("old", "Old box")];
    h.connected = new Set(["local", "old", "blank"]);
    h.sessions = {
      local: { serverInfo: { version: "v1.2.3" } },
      old: { serverInfo: { version: "1.0.0" } },
    };
    const view = renderScreen(section("about"));
    const pane = within(view.getByTestId("settings-detail-pane"));
    expect(pane.getAllByText("v1.2.3")).toHaveLength(2);
    expect(pane.getByText("Offline")).toBeTruthy();
    expect(pane.getByText("v1.0.0")).toBeTruthy();
    expect(pane.getAllByText("Version differs from this device")).toHaveLength(1);
    expect(view.getByTestId("community-links")).toBeTruthy();
    fireEvent.click(view.getByTestId("settings-whats-new"));
    expect(h.openChangelog).toHaveBeenCalledTimes(1);
  });

  it("shows a dash for a connected host that has not reported a version", () => {
    h.hosts = [host("blank", "Blank")];
    h.connected = new Set(["blank"]);
    h.sessions = {};
    h.appVersion.current = null;
    const view = renderScreen(section("about"));
    expect(within(view.getByTestId("settings-detail-pane")).getAllByText("—")).toHaveLength(2);
  });

  it("omits the connected hosts list when there are no hosts", () => {
    h.hosts = [];
    const view = renderScreen(section("about"));
    expect(view.queryByText("Connected hosts")).toBeNull();
  });

  it("toggles experimental features and surfaces a failed save", async () => {
    const view = renderScreen(section("about"));
    await act(async () => {
      fireEvent.click(view.getByTestId("settings-experimental-features"));
    });
    expect(h.updateSettings).toHaveBeenCalledWith({ experimentalFeatures: true });
    expect((view.getByTestId("settings-experimental-features") as HTMLInputElement).disabled).toBe(
      false,
    );

    h.updateSettings.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => {
      fireEvent.click(view.getByTestId("settings-experimental-features"));
    });
    expect(view.getByText("disk full")).toBeTruthy();
    // The web build has no updater: no release channel or update controls.
    expect(view.queryByText("Release channel")).toBeNull();
  });

  it("checks for updates and switches release channel in the desktop app", () => {
    h.platform.isElectron = true;
    const view = renderScreen(section("about"));
    expect(view.getByText("Up to date")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Check" }));
    expect(h.updater.current.checkForUpdates).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByRole("radio", { name: "Beta" }));
    expect(h.updateEffectiveSettings).toHaveBeenCalledWith({ releaseChannel: "beta" });
    // Nothing is downloaded yet, so there is nothing to install.
    expect(view.getByRole("button", { name: "Update" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("installs a downloaded update only after confirmation", async () => {
    h.platform.isElectron = true;
    h.updater.current = {
      ...h.updater.current,
      availableUpdate: { readyToInstall: true, latestVersion: "1.3.0" },
      errorMessage: "last check failed",
    };
    const view = renderScreen(section("about"));
    expect(view.getByText("Ready to install: v1.3.0")).toBeTruthy();
    expect(view.getByText("last check failed")).toBeTruthy();

    h.confirmDialog.mockResolvedValueOnce(false);
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Update to v1.3.0" }));
    });
    expect(h.updater.current.installUpdate).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Update to v1.3.0" }));
    });
    expect(h.confirmDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Install desktop update", confirmLabel: "Install update" }),
    );
    expect(h.updater.current.installUpdate).toHaveBeenCalledTimes(1);
  });

  it("alerts when the install confirmation cannot be shown", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.platform.isElectron = true;
    h.updater.current = {
      ...h.updater.current,
      availableUpdate: { readyToInstall: true, latestVersion: null },
    };
    h.confirmDialog.mockRejectedValueOnce(new Error("no window"));
    const view = renderScreen(section("about"));
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Update" }));
    });
    expect(h.showAlert).toHaveBeenCalledWith(
      "Error",
      "Unable to open the update confirmation dialog.",
    );
    expect(h.updater.current.installUpdate).not.toHaveBeenCalled();
  });

  it("labels the buttons for an update in progress and hides them outside the desktop updater", () => {
    h.platform.isElectron = true;
    h.updater.current = { ...h.updater.current, isChecking: true };
    const checking = renderScreen(section("about"));
    expect(
      checking.getByRole("button", { name: "Checking..." }).getAttribute("aria-disabled"),
    ).toBe("true");
    cleanup();

    h.updater.current = { ...h.updater.current, isChecking: false, isInstalling: true };
    const installing = renderScreen(section("about"));
    expect(installing.getByRole("button", { name: "Installing..." })).toBeTruthy();
    cleanup();

    h.updater.current = { ...h.updater.current, isDesktopApp: false, isInstalling: false };
    const unsupported = renderScreen(section("about"));
    expect(unsupported.queryByText("App updates")).toBeNull();
  });
});

describe("SettingsScreen host sections", () => {
  it("scopes the host sections to the local host first and lists it first in the picker", () => {
    const view = renderScreen(section("general"));
    const trigger = view.getByTestId("settings-host-picker");
    expect(within(trigger).getByText("This Mac")).toBeTruthy();
    fireEvent.click(trigger);
    const options = within(view.getByTestId("host-picker-menu"))
      .getAllByTestId(/^settings-host-picker-item-/)
      .map((option) => option.textContent);
    expect(options).toEqual(["This Mac", "Remote"]);

    fireEvent.click(view.getByTestId("settings-host-section-agents"));
    expect(h.router.replace).toHaveBeenCalledWith("/settings/hosts/local/agents");
  });

  it("prefers the host of the last active workspace", () => {
    h.lastSelection.current = { serverId: "remote" };
    const view = renderScreen(section("general"));
    expect(within(view.getByTestId("settings-host-picker")).getByText("Remote")).toBeTruthy();
  });

  it("remembers a host picked from a non-host page without navigating", () => {
    const view = renderScreen(section("general"));
    fireEvent.click(view.getByTestId("settings-host-picker"));
    fireEvent.click(view.getByTestId("settings-host-picker-item-remote"));
    expect(h.router.replace).not.toHaveBeenCalled();
    expect(within(view.getByTestId("settings-host-picker")).getByText("Remote")).toBeTruthy();
    fireEvent.click(view.getByTestId("settings-host-section-usage"));
    expect(h.router.replace).toHaveBeenCalledWith("/settings/hosts/remote/usage");
  });

  it.each([
    ["host", "Overview"],
    ["projects", "Projects"],
    ["connections", "Connections"],
    ["agents", "Agents"],
    ["mcp", "MCP servers"],
    ["metadata", "Metadata"],
    ["workspaces", "Workspaces"],
    ["providers", "Providers"],
    ["usage", "Usage"],
    ["terminals", "Terminals"],
  ] as const)("renders the host %s page for the routed host", (name, title) => {
    const view = renderScreen({ kind: "host", serverId: "remote", section: name });
    expect(view.getByTestId(`page-${name}`).dataset.serverId).toBe("remote");
    expect(view.getByTestId("settings-detail-header-title").textContent).toBe(title);
    expect(within(view.getByTestId("settings-host-picker")).getByText("Remote")).toBeTruthy();
  });

  it("keeps the open section when another host is picked", () => {
    const view = renderScreen({ kind: "host", serverId: "remote", section: "providers" });
    fireEvent.click(view.getByTestId("settings-host-picker"));
    fireEvent.click(view.getByTestId("settings-host-picker-item-local"));
    expect(h.router.replace).toHaveBeenCalledWith("/settings/hosts/local/providers");
  });

  it("shows MCP management only for a host advertising it", () => {
    h.sessions = { remote: { serverInfo: { features: { managedMcpServers: true } } } };
    const remote = renderScreen({ kind: "host", serverId: "remote", section: "agents" });
    fireEvent.click(remote.getByTestId("settings-host-section-mcp"));
    expect(h.router.replace).toHaveBeenCalledWith("/settings/hosts/remote/mcp");
    cleanup();
    const local = renderScreen({ kind: "host", serverId: "local", section: "agents" });
    expect(local.queryByTestId("settings-host-section-mcp")).toBeNull();
  });

  it("leaves host settings for general settings once the host is removed", () => {
    const view = renderScreen({ kind: "host", serverId: "remote", section: "host" });
    fireEvent.click(view.getByRole("button", { name: "remove host" }));
    expect(h.router.replace).toHaveBeenCalledWith("/settings/general");
    cleanup();
    h.router.replace.mockClear();

    h.compact.current = true;
    const compact = renderScreen({ kind: "host", serverId: "remote", section: "connections" });
    fireEvent.click(compact.getByRole("button", { name: "remove host" }));
    expect(h.router.replace).toHaveBeenCalledWith("/settings");
  });

  it("limits a project-scoped share to the overview and connections pages", () => {
    h.hosts = [host("shared:grant", "Shared", "share-1")];
    h.shares = [{ shareId: "share-1", resourceKind: "project" }];
    h.localServerId.current = null;
    const view = renderScreen({ kind: "host", serverId: "shared:grant", section: "agents" });
    expect(view.queryByTestId("page-agents")).toBeNull();
    expect(view.getByText(/These settings require a whole-node share/)).toBeTruthy();
    expect(view.getByTestId("settings-host-section-host")).toBeTruthy();
    expect(view.getByTestId("settings-host-section-connections")).toBeTruthy();
    expect(view.queryByTestId("settings-host-section-agents")).toBeNull();
    cleanup();

    h.shares = [{ shareId: "share-1", resourceKind: "node" }];
    h.sessions = { "shared:grant": { serverInfo: { features: { managedMcpServers: true } } } };
    const node = renderScreen({ kind: "host", serverId: "shared:grant", section: "agents" });
    expect(node.getByTestId("page-agents")).toBeTruthy();
    expect(node.getByTestId("settings-host-section-agents")).toBeTruthy();
    expect(node.queryByTestId("settings-host-section-mcp")).toBeNull();
    cleanup();
    const mcp = renderScreen({ kind: "host", serverId: "shared:grant", section: "mcp" });
    expect(mcp.queryByTestId("page-mcp")).toBeNull();
    expect(mcp.getByText(/Only the host owner/)).toBeTruthy();
  });

  it("shows a project's settings under the Projects section", () => {
    const view = renderScreen({ kind: "project", serverId: "remote", projectId: "p1" });
    const projectPage = view.getByTestId("page-project");
    expect(projectPage.dataset.projectId).toBe("p1");
    expect(projectPage.dataset.showBack).toBe("true");
    expect(view.getByTestId("settings-detail-header-title").textContent).toBe("Projects");
    fireEvent.click(view.getByRole("button", { name: "back to projects" }));
    expect(h.returnFromSettings).toHaveBeenCalledWith({
      kind: "project",
      serverId: "remote",
      projectId: "p1",
    });
    fireEvent.click(view.getByTestId("settings-host-picker"));
    fireEvent.click(view.getByTestId("settings-host-picker-item-local"));
    expect(h.router.replace).toHaveBeenCalledWith("/settings/hosts/local/projects");
  });

  it("titles the agent profile page by whether it creates or edits", () => {
    const create = renderScreen({ kind: "agentProfile", serverId: "remote", profileId: null });
    expect(create.getByTestId("settings-detail-header-title").textContent).toBe(
      "Add agent profile",
    );
    expect(create.getByTestId("page-agent-profile").dataset.profileId).toBe("create");
    fireEvent.click(create.getByTestId("settings-host-picker"));
    fireEvent.click(create.getByTestId("settings-host-picker-item-local"));
    expect(h.router.replace).toHaveBeenCalledWith("/settings/hosts/local/agents");
    cleanup();

    h.compact.current = true;
    const edit = renderScreen({ kind: "agentProfile", serverId: "remote", profileId: "p-9" });
    expect(within(edit.getByTestId("back-header")).getByText("Edit agent profile")).toBeTruthy();
    fireEvent.click(edit.getByRole("button", { name: "done" }));
    expect(h.returnFromSettings).toHaveBeenCalledWith({
      kind: "agentProfile",
      serverId: "remote",
      profileId: "p-9",
    });
  });
});

describe("SettingsScreen add host flow", () => {
  it("offers adding a host, and the built-in daemon when available, while no host exists", () => {
    h.hosts = [];
    h.localServerId.current = null;
    const onPress = vi.fn();
    h.builtInDaemon.current = { visible: true, onPress };
    const view = renderScreen(section("general"));
    expect(view.queryByTestId("settings-host-picker")).toBeNull();
    fireEvent.click(view.getByTestId("settings-enable-built-in-daemon"));
    expect(onPress).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByTestId("settings-add-host"));
    expect(view.getByRole("dialog", { name: "method" })).toBeTruthy();
  });

  it("walks from the method choice to a direct connection and opens the new host", () => {
    const view = renderScreen(section("general"));
    fireEvent.click(view.getByTestId("settings-host-picker"));
    fireEvent.click(view.getByTestId("settings-add-host"));
    const method = view.getByRole("dialog", { name: "method" });
    fireEvent.click(within(method).getByRole("button", { name: "direct" }));
    expect(view.queryByRole("dialog", { name: "method" })).toBeNull();
    const direct = view.getByRole("dialog", { name: "direct" });
    fireEvent.click(within(direct).getByRole("button", { name: "cancel" }));
    expect(view.getByRole("dialog", { name: "method" })).toBeTruthy();
    expect(view.queryByRole("dialog", { name: "direct" })).toBeNull();

    fireEvent.click(
      within(view.getByRole("dialog", { name: "method" })).getByRole("button", { name: "ssh" }),
    );
    const ssh = view.getByRole("dialog", { name: "ssh" });
    fireEvent.click(within(ssh).getByRole("button", { name: "save" }));
    expect(h.router.replace).toHaveBeenCalledWith("/settings/hosts/new-host/connections");
    fireEvent.click(within(ssh).getByRole("button", { name: "close" }));
    expect(view.queryByRole("dialog")).toBeNull();
  });

  it("opens the add-host flow once per intent from the route", () => {
    const view = renderScreen(section("general"), "intent-1");
    const method = view.getByRole("dialog", { name: "method" });
    fireEvent.click(within(method).getByRole("button", { name: "close" }));
    view.rerender(<SettingsScreen view={section("general")} openAddHostIntent="intent-1" />);
    expect(view.queryByRole("dialog", { name: "method" })).toBeNull();
    view.rerender(<SettingsScreen view={section("general")} openAddHostIntent="intent-2" />);
    expect(view.getByRole("dialog", { name: "method" })).toBeTruthy();
  });

  it("offers enabling the built-in daemon from the host picker", () => {
    const onPress = vi.fn();
    h.builtInDaemon.current = { visible: true, onPress };
    const view = renderScreen(section("general"));
    fireEvent.click(view.getByTestId("settings-host-picker"));
    fireEvent.click(view.getByTestId("picker-enable-daemon"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
