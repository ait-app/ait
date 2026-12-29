/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutableDaemonConfig, TerminalProfile } from "@ait/protocol/messages";
import { DEFAULT_TERMINAL_PROFILES } from "@ait/protocol/terminal-profiles";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import {
  HostAgentsPage,
  HostConnectionsPage,
  HostProvidersPage,
  HostSettingsPage,
  HostStoragePage,
  HostTerminalsPage,
  HostUsagePage,
  HostWorkspacesPage,
} from "./host-page";

interface DaemonStatusFixture {
  serverId: string;
  ownedByDesktop: boolean;
}

interface RestartDeps {
  desktop?: {
    getStatus: () => Promise<unknown>;
    restart: () => Promise<DaemonStatusFixture>;
    reconnect: (status: DaemonStatusFixture) => Promise<void>;
  };
  restartServer: (reason: string) => Promise<unknown>;
  getStatus: () => Promise<unknown>;
}

const mocks = vi.hoisted(() => ({
  hosts: [] as unknown[],
  shares: [] as unknown[],
  snapshot: null as unknown,
  runtimeSnapshot: null as unknown,
  runtimeStore: { getSnapshot: (): unknown => null },
  connected: true,
  client: null as unknown,
  serverVersion: null as string | null,
  isLocalDaemon: false,
  isElectron: false,
  compact: false,
  accountRelay: false,
  browserAccount: false,
  config: null as unknown,
  configError: null as Error | null,
  retryConfig: vi.fn(),
  patchConfig: vi.fn(),
  daemonStatus: null as unknown,
  setDaemonStatus: vi.fn(),
  refetchDaemonStatus: vi.fn(),
  updateDesktopSettings: vi.fn(),
  removeHost: vi.fn(),
  removeConnection: vi.fn(),
  getDesktopDaemonStatus: vi.fn(),
  restartDesktopDaemon: vi.fn(),
  startDesktopDaemon: vi.fn(),
  stopDesktopDaemon: vi.fn(),
  upsertDesktopDaemonConnection: vi.fn(),
  confirmDialog: vi.fn(),
  showAlert: vi.fn(),
  restartDaemonFromSettings: vi.fn(),
  nextProfileDraft: { name: "", command: "", args: "" },
}));

vi.mock("@/runtime/hub-service-store", () => ({
  useHubServices: (select: (state: unknown) => unknown) =>
    select({ snapshot: { shares: mocks.shares } }),
}));
vi.mock("@/runtime/browser-account", () => ({
  supportsBrowserAccount: () => mocks.browserAccount,
}));
vi.mock("@/runtime/account-state", () => ({
  supportsAccountRelay: () => mocks.accountRelay,
}));
vi.mock("@/agent-profiles", () => ({
  AgentProfilesSection: ({ serverId }: { serverId: string }) => (
    <div data-testid="agent-profiles-section">{serverId}</div>
  ),
}));
vi.mock("@/agent-skills", () => ({
  AgentSkillsSection: ({ serverId }: { serverId: string }) => (
    <div data-testid="agent-skills-section">{serverId}</div>
  ),
}));
vi.mock("./online-service-host-section", () => ({
  OnlineServiceHostSection: ({ host }: { host: { serverId: string } }) => (
    <div data-testid="online-service-host-section">{host.serverId}</div>
  ),
}));
vi.mock("./accept-peers-card", () => ({
  AcceptPeersCard: () => <div data-testid="accept-peers-card" />,
}));
vi.mock("./browser-tools-card", () => ({
  BrowserToolsOptInCard: () => <div data-testid="browser-tools-card" />,
}));
vi.mock("@/screens/settings/host-appearance-section", () => ({
  HostAppearanceSection: ({ host }: { host: { label: string } }) => (
    <div data-testid="host-appearance-section">{host.label}</div>
  ),
}));
vi.mock("@/screens/settings/providers-section", () => ({
  ProvidersSection: ({ serverId }: { serverId: string }) => (
    <div data-testid="providers-section">{serverId}</div>
  ),
}));
vi.mock("@/host-monitor/settings-section", () => ({
  HostMonitorSettingsSection: ({ serverId }: { serverId: string }) => (
    <div data-testid="host-monitor-section">{serverId}</div>
  ),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => mocks.compact,
}));
vi.mock("@/usage/settings-page", () => ({
  UsageSettingsPage: ({ serverId }: { serverId: string }) => (
    <div data-testid="usage-settings-page">{serverId}</div>
  ),
}));
vi.mock("@/workspace-storage/settings-page", () => ({
  WorkspaceStorageSettingsPage: ({ serverId }: { serverId: string }) => (
    <div data-testid="workspace-storage-settings-page">{serverId}</div>
  ),
}));
vi.mock("@/desktop/components/desktop-updates-section", () => ({
  LocalDaemonSection: () => <div data-testid="local-daemon-section" />,
}));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (iconKey: string) => () => <span data-provider-icon={iconKey} />,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveTextInput: ({
    initialValue,
    onChangeText,
    testID,
  }: {
    initialValue: string;
    onChangeText: (value: string) => void;
    testID: string;
  }) => (
    <input
      data-testid={testID}
      defaultValue={initialValue}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
  AdaptiveModalSheet: ({
    header,
    visible,
    onClose,
    testID,
    children,
  }: {
    header: { title: string };
    visible: boolean;
    onClose: () => void;
    testID?: string;
    children: React.ReactNode;
  }) =>
    visible ? (
      <div data-testid={testID} role="dialog" aria-label={header.title}>
        <button data-testid={`${testID}-dismiss`} onClick={onClose} />
        {children}
      </div>
    ) : null,
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  SettingsSelect: ({
    label,
    error,
    value,
    options,
    onValueChange,
  }: {
    label: string;
    error?: string | null;
    value: string;
    options: { value: string; label: string }[];
    onValueChange: (value: string) => void;
  }) => (
    <div>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {/* Like the real select, a value without an option shows as it is. */}
      {options.some((option) => option.value === value) ? null : value}
      {error}
    </div>
  ),
}));
vi.mock("@/components/settings-textarea", () => ({
  // Like the real card, the text area reads `value` only when it mounts.
  SettingsTextAreaCard: ({
    value,
    onChangeText,
    testID,
    accessibilityLabel,
    placeholder,
  }: {
    value: string;
    onChangeText: (next: string) => void;
    testID?: string;
    accessibilityLabel?: string;
    placeholder?: string;
  }) => (
    <textarea
      data-testid={testID}
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      defaultValue={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
    accessibilityLabel,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
    accessibilityLabel?: string;
  }) => (
    <button
      data-testid={testID}
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange: (next: boolean) => void;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button
      role="switch"
      aria-checked={value}
      aria-label={accessibilityLabel}
      data-testid={testID}
      onClick={() => onValueChange(!value)}
    />
  ),
}));
vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label, variant }: { label: string; variant: string }) => (
    <span data-testid="status-badge" data-variant={variant}>
      {label}
    </span>
  ),
}));
vi.mock("@/components/sharing/share-manager-sheet", () => ({
  ShareManagerSheet: ({
    visible,
    target,
    onClose,
  }: {
    visible: boolean;
    target: unknown;
    onClose: () => void;
  }) =>
    visible ? (
      <div data-testid="share-manager-sheet" data-target={JSON.stringify(target)}>
        <button data-testid="share-manager-close" onClick={onClose} />
      </div>
    ) : null,
}));
vi.mock("@/screens/settings/terminal-profile-edit-modal", () => ({
  TerminalProfileEditModal: ({
    visible,
    title,
    initialDraft,
    onClose,
    onSave,
    testID,
  }: {
    visible: boolean;
    title: string;
    initialDraft: unknown;
    onClose: () => void;
    onSave: (draft: unknown) => Promise<void>;
    testID?: string;
  }) => {
    const id = testID ?? "terminal-profile-editing-modal";
    return visible ? (
      <div data-testid={id} aria-label={title} data-draft={JSON.stringify(initialDraft)}>
        <button data-testid={`${id}-save`} onClick={() => void onSave(mocks.nextProfileDraft)} />
        <button data-testid={`${id}-close`} onClick={onClose} />
      </div>
    ) : null;
  },
}));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  getIsElectron: () => mocks.isElectron,
}));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  getDesktopDaemonStatus: mocks.getDesktopDaemonStatus,
  restartDesktopDaemon: mocks.restartDesktopDaemon,
  startDesktopDaemon: mocks.startDesktopDaemon,
  stopDesktopDaemon: mocks.stopDesktopDaemon,
}));
vi.mock("@/desktop/hooks/use-daemon-status", () => ({
  useDaemonStatus: () => ({
    data: mocks.daemonStatus ? { status: mocks.daemonStatus } : undefined,
    setStatus: mocks.setDaemonStatus,
    refetch: mocks.refetchDaemonStatus,
  }),
}));
vi.mock("@/desktop/settings/desktop-settings", () => ({
  useDesktopSettings: () => ({ updateSettings: mocks.updateDesktopSettings }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: mocks.config,
    error: mocks.configError,
    retry: mocks.retryConfig,
    patchConfig: mocks.patchConfig,
  }),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useIsLocalDaemon: () => mocks.isLocalDaemon,
}));
vi.mock("@/runtime/daemon-start-service", () => ({
  upsertDesktopDaemonConnection: mocks.upsertDesktopDaemonConnection,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => mocks.runtimeStore,
  isHostRuntimeConnected: (snapshot: { connectionStatus?: string } | null) =>
    snapshot?.connectionStatus === "online",
  isSharedResourceHost: (host: { connections: { type: string; shareId?: string }[] }) =>
    host.connections.some(
      (connection) => connection.type === "accountRelay" && connection.shareId !== undefined,
    ),
  useHostMutations: () => ({
    removeHost: mocks.removeHost,
    removeConnection: mocks.removeConnection,
  }),
  useHostRuntimeClient: () => mocks.client,
  useHostRuntimeIsConnected: () => mocks.connected,
  useHostRuntimeSnapshot: () => mocks.snapshot,
  useHosts: () => mocks.hosts,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({ sessions: { remote: { serverInfo: { version: mocks.serverVersion } } } }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/utils/show-alert", () => ({ showAlert: mocks.showAlert }));
vi.mock("./daemon-lifecycle", () => ({
  restartDaemonFromSettings: mocks.restartDaemonFromSettings,
}));

const TCP: HostConnection = { id: "tcp", type: "directTcp", endpoint: "10.0.0.2:6767" };
const SOCKET: HostConnection = { id: "socket", type: "directSocket", path: "/tmp/ait.sock" };
const PIPE: HostConnection = { id: "pipe", type: "directPipe", path: "\\\\.\\pipe\\ait" };
const SSH: HostConnection = { id: "ssh", type: "remoteSsh", host: "dev@box" };
const RELAY: HostConnection = {
  id: "relay",
  type: "accountRelay",
  hostId: "host-1",
  center: "https://example.test/api",
};
const SHARED_RELAY: HostConnection = {
  ...RELAY,
  id: "shared-relay",
  shareId: "share-1",
  sharePermission: "operate",
};

function hostWith(connections: HostConnection[], overrides: Partial<HostProfile> = {}) {
  const host: HostProfile = {
    serverId: "remote",
    label: "Remote workstation",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections,
    preferredConnectionId: null,
    createdAt: "",
    updatedAt: "",
    ...overrides,
  };
  mocks.hosts = [host];
  return host;
}

function configWith(overrides: Record<string, unknown>): MutableDaemonConfig {
  return { mcp: { injectIntoAgents: true }, ...overrides } as unknown as MutableDaemonConfig;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function isDisabled(element: HTMLElement): boolean {
  return (element as HTMLButtonElement).disabled;
}

function restartDeps(): RestartDeps {
  return mocks.restartDaemonFromSettings.mock.calls[0]?.[2] as RestartDeps;
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.hosts = [];
  mocks.shares = [];
  mocks.compact = false;
  mocks.snapshot = null;
  mocks.runtimeSnapshot = { connectionStatus: "online" };
  mocks.runtimeStore = { getSnapshot: () => mocks.runtimeSnapshot };
  mocks.connected = true;
  mocks.client = null;
  mocks.serverVersion = null;
  mocks.isLocalDaemon = false;
  mocks.isElectron = false;
  mocks.accountRelay = false;
  mocks.browserAccount = false;
  mocks.config = configWith({});
  mocks.configError = null;
  mocks.daemonStatus = null;
  mocks.nextProfileDraft = { name: "", command: "", args: "" };
  mocks.patchConfig.mockResolvedValue(undefined);
  mocks.removeHost.mockResolvedValue(undefined);
  mocks.removeConnection.mockResolvedValue(undefined);
  mocks.updateDesktopSettings.mockResolvedValue(undefined);
  mocks.confirmDialog.mockResolvedValue(true);
  mocks.restartDaemonFromSettings.mockResolvedValue(undefined);
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("pages for a host that is not saved", () => {
  it.each([
    ["connections", <HostConnectionsPage key="c" serverId="remote" />],
    ["agents", <HostAgentsPage key="a" serverId="remote" />],
    ["workspaces", <HostWorkspacesPage key="w" serverId="remote" />],
    ["providers", <HostProvidersPage key="p" serverId="remote" />],
    ["usage", <HostUsagePage key="u" serverId="remote" />],
    ["storage", <HostStoragePage key="d" serverId="remote" />],
    ["overview", <HostSettingsPage key="s" serverId="remote" />],
    ["terminals", <HostTerminalsPage key="t" serverId="remote" />],
  ])("the %s page says the host was not found", (_name, page) => {
    hostWith([TCP], { serverId: "another-host" });
    const view = render(page);
    expect(view.container.textContent).toBe("Host not found");
  });
});

describe("HostConnectionsPage", () => {
  it("labels every connection type and shows what its probe measured", () => {
    hostWith([SOCKET, PIPE, SSH, RELAY, TCP]);
    mocks.snapshot = {
      probeByConnectionId: new Map<string, unknown>([
        ["socket", { status: "available", latencyMs: 42 }],
        ["pipe", { status: "pending" }],
        ["ssh", { status: "unavailable" }],
        ["relay", { status: "available", latencyMs: null }],
      ]),
    };
    const view = render(<HostConnectionsPage serverId="remote" />);
    const card = view.getByTestId("host-page-connections-card");
    const rows = Array.from(card.children).map((row) => row.textContent);
    expect(rows).toEqual([
      "Local (/tmp/ait.sock)42msRemove",
      "Local (\\\\.\\pipe\\ait)...Remove",
      "Remote SSH (dev@box)TimeoutRemove",
      "Online relay—Remove",
      // No probe has reported for this connection yet.
      "TCP (10.0.0.2:6767)...Remove",
    ]);
  });

  it("shows the runtime's last connection error, trimmed", () => {
    hostWith([TCP]);
    mocks.snapshot = { lastError: "  handshake refused \n" };
    const view = render(<HostConnectionsPage serverId="remote" />);
    expect(view.getByText("handshake refused")).toBeTruthy();
  });

  it("shows no error line when the last error is blank", () => {
    hostWith([TCP]);
    mocks.snapshot = { lastError: "   " };
    const view = render(<HostConnectionsPage serverId="remote" />);
    expect(view.container.textContent).toBe(
      "ConnectionsTCP (10.0.0.2:6767)...RemoveSharing" +
        "Share this nodeGive people or groups access to every project and workspace on this Host.Manage",
    );
  });

  it("removes one of several connections after confirmation and keeps the page", async () => {
    hostWith([TCP, SSH]);
    const onHostRemoved = vi.fn();
    const view = render(<HostConnectionsPage serverId="remote" onHostRemoved={onHostRemoved} />);
    fireEvent.click(view.getAllByText("Remove")[1]);

    const modal = view.getByTestId("remove-connection-confirm-modal");
    expect(modal.getAttribute("aria-label")).toBe("Remove connection");
    expect(modal.textContent).toContain("Remove Remote SSH (dev@box)? This cannot be undone.");

    fireEvent.click(view.getByTestId("remove-connection-confirm"));
    await waitFor(() => expect(view.queryByTestId("remove-connection-confirm-modal")).toBeNull());
    expect(mocks.removeConnection).toHaveBeenCalledExactlyOnceWith("remote", "ssh");
    expect(onHostRemoved).not.toHaveBeenCalled();
  });

  it("warns that removing the only connection removes the host, then reports the removal", async () => {
    hostWith([TCP]);
    const onHostRemoved = vi.fn();
    const view = render(<HostConnectionsPage serverId="remote" onHostRemoved={onHostRemoved} />);
    fireEvent.click(view.getByText("Remove"));
    expect(view.getByTestId("remove-connection-confirm-modal").textContent).toContain(
      "TCP (10.0.0.2:6767) is this host's only connection. Removing it also removes the host from this app.",
    );

    fireEvent.click(view.getByTestId("remove-connection-confirm"));
    await waitFor(() => expect(onHostRemoved).toHaveBeenCalledOnce());
    expect(mocks.removeConnection).toHaveBeenCalledExactlyOnceWith("remote", "tcp");
  });

  it("closes the confirmation without removing anything when cancelled", () => {
    hostWith([TCP, SSH]);
    const view = render(<HostConnectionsPage serverId="remote" />);
    fireEvent.click(view.getAllByText("Remove")[0]);
    fireEvent.click(view.getByText("Cancel"));
    expect(view.queryByTestId("remove-connection-confirm-modal")).toBeNull();
    expect(mocks.removeConnection).not.toHaveBeenCalled();
  });

  it("keeps the confirmation open and locked while the removal is in flight", async () => {
    hostWith([TCP, SSH]);
    const removal = deferred<void>();
    mocks.removeConnection.mockReturnValue(removal.promise);
    const view = render(<HostConnectionsPage serverId="remote" />);
    fireEvent.click(view.getAllByText("Remove")[0]);
    fireEvent.click(view.getByTestId("remove-connection-confirm"));

    expect(isDisabled(view.getByTestId("remove-connection-confirm"))).toBe(true);
    expect(isDisabled(view.getByText("Cancel"))).toBe(true);
    // Dismissing the sheet must not hide a removal that is still running.
    fireEvent.click(view.getByTestId("remove-connection-confirm-modal-dismiss"));
    expect(view.getByTestId("remove-connection-confirm-modal")).toBeTruthy();

    await act(async () => removal.resolve());
    expect(view.queryByTestId("remove-connection-confirm-modal")).toBeNull();
  });

  it("dismisses the confirmation from the sheet when nothing is in flight", () => {
    hostWith([TCP, SSH]);
    const view = render(<HostConnectionsPage serverId="remote" />);
    fireEvent.click(view.getAllByText("Remove")[0]);
    fireEvent.click(view.getByTestId("remove-connection-confirm-modal-dismiss"));
    expect(view.queryByTestId("remove-connection-confirm-modal")).toBeNull();
  });

  it("reports a failed removal and lets the user try again", async () => {
    hostWith([TCP]);
    const failure = new Error("registry is read-only");
    mocks.removeConnection.mockRejectedValue(failure);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const onHostRemoved = vi.fn();
    const view = render(<HostConnectionsPage serverId="remote" onHostRemoved={onHostRemoved} />);
    fireEvent.click(view.getByText("Remove"));
    fireEvent.click(view.getByTestId("remove-connection-confirm"));

    await waitFor(() =>
      expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(
        "Error",
        "Unable to remove connection",
      ),
    );
    expect(logged).toHaveBeenCalledWith("[HostPage] Failed to remove connection", failure);
    expect(onHostRemoved).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(isDisabled(view.getByTestId("remove-connection-confirm"))).toBe(false),
    );
  });

  it("lets the owner manage sharing for the whole host", () => {
    hostWith([TCP]);
    const view = render(<HostConnectionsPage serverId="remote" />);
    expect(view.queryByTestId("share-manager-sheet")).toBeNull();
    fireEvent.click(view.getByText("Manage"));
    expect(
      JSON.parse(view.getByTestId("share-manager-sheet").getAttribute("data-target") ?? ""),
    ).toEqual({
      serverId: "remote",
      resourceKind: "node",
      resourceKey: "",
      displayName: "Remote workstation",
    });
    fireEvent.click(view.getByTestId("share-manager-close"));
    expect(view.queryByTestId("share-manager-sheet")).toBeNull();
  });

  it("offers no removal, sharing or online service controls on a host shared with this account", () => {
    hostWith([SHARED_RELAY]);
    mocks.accountRelay = true;
    const view = render(<HostConnectionsPage serverId="remote" />);
    expect(view.getByTestId("host-page-connections-card").textContent).toBe("Online relay...");
    expect(view.queryByTestId("host-page-sharing")).toBeNull();
    expect(view.queryByTestId("online-service-host-section")).toBeNull();
  });

  it("shows the online service section only where the relay is managed from this app", () => {
    hostWith([TCP]);
    mocks.accountRelay = true;
    const view = render(<HostConnectionsPage serverId="remote" />);
    expect(view.getByTestId("online-service-host-section").textContent).toBe("remote");

    mocks.browserAccount = true;
    view.rerender(<HostConnectionsPage serverId="remote" />);
    expect(view.queryByTestId("online-service-host-section")).toBeNull();

    mocks.browserAccount = false;
    mocks.accountRelay = false;
    view.rerender(<HostConnectionsPage serverId="remote" />);
    expect(view.queryByTestId("online-service-host-section")).toBeNull();
  });
});

describe("HostAgentsPage", () => {
  beforeEach(() => {
    hostWith([TCP]);
  });

  it("explains that agent settings need a connection but still lists skills and profiles", () => {
    mocks.connected = false;
    const view = render(<HostAgentsPage serverId="remote" />);
    expect(view.getByText("Connect to this host to manage agents")).toBeTruthy();
    expect(view.queryByTestId("host-page-inject-mcp-card")).toBeNull();
    expect(view.queryByTestId("host-page-append-system-prompt-card")).toBeNull();
    expect(view.getByTestId("agent-skills-section").textContent).toBe("remote");
    expect(view.getByTestId("agent-profiles-section").textContent).toBe("remote");
  });

  it("shows the daemon config error with a retry", () => {
    mocks.configError = new Error("config.json is not valid JSON");
    const view = render(<HostAgentsPage serverId="remote" />);
    const error = view.getByTestId("host-config-error");
    expect(error.textContent).toContain("config.json is not valid JSON");
    fireEvent.click(view.getByText("Retry"));
    expect(mocks.retryConfig).toHaveBeenCalledOnce();
  });

  it("treats tool injection as on until the config says otherwise", () => {
    mocks.config = null;
    const view = render(<HostAgentsPage serverId="remote" />);
    expect(
      view.getByRole("switch", { name: "Inject Ait tools" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("turns background agent notifications off through the daemon config", () => {
    mocks.config = configWith({ backgroundAgentNotifications: true });
    const view = render(<HostAgentsPage serverId="remote" />);
    const toggle = view.getByTestId("host-page-background-agent-notifications-switch");
    expect(toggle.getAttribute("aria-label")).toBe("Notify when background agents finish");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({
      backgroundAgentNotifications: false,
    });
  });

  it("hides background agent notifications for a host without the setting", () => {
    mocks.config = configWith({});
    const view = render(<HostAgentsPage serverId="remote" />);
    expect(view.queryByTestId("host-page-background-agent-notifications-card")).toBeNull();
  });

  it("turns prompt suggestions off through the daemon config", () => {
    mocks.config = configWith({ promptSuggestions: true });
    const view = render(<HostAgentsPage serverId="remote" />);
    const toggle = view.getByTestId("host-page-prompt-suggestions-switch");
    expect(toggle.getAttribute("aria-label")).toBe("Suggest a follow-up prompt");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({ promptSuggestions: false });
  });

  it("hides prompt suggestions for a host without the setting", () => {
    mocks.config = configWith({});
    const view = render(<HostAgentsPage serverId="remote" />);
    expect(view.queryByTestId("host-page-prompt-suggestions-card")).toBeNull();
  });

  it("turns tool injection off through the daemon config", () => {
    const view = render(<HostAgentsPage serverId="remote" />);
    fireEvent.click(view.getByRole("switch", { name: "Inject Ait tools" }));
    expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({
      mcp: { injectIntoAgents: false },
    });
  });

  it("turns tool injection back on when it was disabled", () => {
    mocks.config = configWith({ mcp: { injectIntoAgents: false } });
    const view = render(<HostAgentsPage serverId="remote" />);
    const toggle = view.getByRole("switch", { name: "Inject Ait tools" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({ mcp: { injectIntoAgents: true } });
  });

  it("reports a tool injection change that could not be saved", async () => {
    mocks.patchConfig.mockRejectedValue(new Error("daemon went away"));
    const view = render(<HostAgentsPage serverId="remote" />);
    fireEvent.click(view.getByRole("switch", { name: "Inject Ait tools" }));
    await waitFor(() =>
      expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith("Unable to save", "daemon went away"),
    );
  });

  describe("system prompt", () => {
    function openEditor(view: ReturnType<typeof render>) {
      fireEvent.click(view.getByTestId("host-page-append-system-prompt-edit"));
      return view.getByTestId("host-page-append-system-prompt-input") as HTMLTextAreaElement;
    }

    it("opens on the stored prompt with nothing to save or reset", () => {
      mocks.config = configWith({ appendSystemPrompt: "Be brief." });
      const view = render(<HostAgentsPage serverId="remote" />);
      expect(view.queryByTestId("host-page-append-system-prompt-sheet")).toBeNull();

      const input = openEditor(view);
      expect(
        view.getByTestId("host-page-append-system-prompt-sheet").getAttribute("aria-label"),
      ).toBe("Append system prompt");
      expect(input.value).toBe("Be brief.");
      expect(input.placeholder).toBe("Always keep replies concise.");
      expect(isDisabled(view.getByTestId("host-page-append-system-prompt-save"))).toBe(true);
      expect(isDisabled(view.getByTestId("host-page-append-system-prompt-reset"))).toBe(true);
    });

    it("saves an edited prompt and closes the sheet", async () => {
      mocks.config = configWith({ appendSystemPrompt: "Be brief." });
      const save = deferred<void>();
      mocks.patchConfig.mockReturnValue(save.promise);
      const view = render(<HostAgentsPage serverId="remote" />);
      fireEvent.change(openEditor(view), { target: { value: "Be thorough." } });

      const saveButton = view.getByTestId("host-page-append-system-prompt-save");
      expect(isDisabled(saveButton)).toBe(false);
      fireEvent.click(saveButton);
      expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({
        appendSystemPrompt: "Be thorough.",
      });
      expect(saveButton.textContent).toBe("Saving...");
      expect(isDisabled(saveButton)).toBe(true);
      // The sheet cannot be dismissed out from under a save.
      fireEvent.click(view.getByTestId("host-page-append-system-prompt-sheet-dismiss"));
      expect(view.getByTestId("host-page-append-system-prompt-sheet")).toBeTruthy();

      await act(async () => save.resolve());
      expect(view.queryByTestId("host-page-append-system-prompt-sheet")).toBeNull();
    });

    it("keeps the typed prompt on screen when saving fails", async () => {
      const failure = new Error("disk full");
      mocks.patchConfig.mockRejectedValue(failure);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const view = render(<HostAgentsPage serverId="remote" />);
      const input = openEditor(view);
      fireEvent.change(input, { target: { value: "Be thorough." } });
      fireEvent.click(view.getByTestId("host-page-append-system-prompt-save"));

      await waitFor(() =>
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith("Unable to save", "disk full"),
      );
      expect(logged).toHaveBeenCalledWith(
        "[HostPage] Failed to save append system prompt",
        failure,
      );
      expect(view.getByTestId("host-page-append-system-prompt-sheet")).toBeTruthy();
      expect(input.value).toBe("Be thorough.");
      await waitFor(() =>
        expect(view.getByTestId("host-page-append-system-prompt-save").textContent).toBe("Save"),
      );
      expect(isDisabled(view.getByTestId("host-page-append-system-prompt-save"))).toBe(false);
    });

    it("resets the editor to the stored prompt", () => {
      mocks.config = configWith({ appendSystemPrompt: "Be brief." });
      const view = render(<HostAgentsPage serverId="remote" />);
      fireEvent.change(openEditor(view), { target: { value: "Something else" } });
      fireEvent.click(view.getByTestId("host-page-append-system-prompt-reset"));

      const input = view.getByTestId("host-page-append-system-prompt-input") as HTMLTextAreaElement;
      expect(input.value).toBe("Be brief.");
      expect(isDisabled(view.getByTestId("host-page-append-system-prompt-save"))).toBe(true);
      expect(mocks.patchConfig).not.toHaveBeenCalled();
    });

    it("drops an unsaved draft when the sheet is dismissed", () => {
      mocks.config = configWith({ appendSystemPrompt: "Be brief." });
      const view = render(<HostAgentsPage serverId="remote" />);
      fireEvent.change(openEditor(view), { target: { value: "Something else" } });
      fireEvent.click(view.getByTestId("host-page-append-system-prompt-sheet-dismiss"));
      expect(view.queryByTestId("host-page-append-system-prompt-sheet")).toBeNull();

      expect(openEditor(view).value).toBe("Be brief.");
      expect(mocks.patchConfig).not.toHaveBeenCalled();
    });
  });
});

describe("HostWorkspacesPage", () => {
  beforeEach(() => {
    hostWith([TCP]);
  });

  it("explains that workspace settings need a connection", () => {
    mocks.connected = false;
    const view = render(<HostWorkspacesPage serverId="remote" />);
    expect(view.getByText("Connect to this host to manage workspaces")).toBeTruthy();
    expect(view.queryByTestId("host-page-auto-archive-merged-workspaces-card")).toBeNull();
  });

  it("hides the choice of worktrees for a host without the setting", () => {
    const view = render(<HostWorkspacesPage serverId="remote" />);
    expect(view.queryByLabelText("Git worktrees")).toBeNull();
  });

  it.each([
    ["worktree", "layerfs"],
    ["layerfs", "cow"],
    ["cow", "worktree"],
  ])("changes the worktrees from %s to %s in one step", async (current, next) => {
    mocks.config = configWith({ gitWorktreeSubcommand: current });
    const view = render(<HostWorkspacesPage serverId="remote" />);
    const select = view.getByLabelText("Git worktrees") as HTMLSelectElement;
    expect(select.value).toBe(current);
    fireEvent.change(select, { target: { value: next } });
    await waitFor(() =>
      expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({ gitWorktreeSubcommand: next }),
    );
  });

  it("offers Git, LayerFS and cow", () => {
    mocks.config = configWith({ gitWorktreeSubcommand: "worktree" });
    const view = render(<HostWorkspacesPage serverId="remote" />);
    const select = view.getByLabelText("Git worktrees") as HTMLSelectElement;
    const labels = Array.from(select.options).map((option) => option.textContent);
    expect(labels).toEqual(["Git (default)", "LayerFS", "cow"]);
  });

  it("shows and keeps a worktree subcommand that is not offered", () => {
    mocks.config = configWith({ gitWorktreeSubcommand: "my-worktree" });
    const view = render(<HostWorkspacesPage serverId="remote" />);
    expect(view.getByText("my-worktree")).toBeTruthy();
    expect(mocks.patchConfig).not.toHaveBeenCalled();
  });

  it("shows why a choice of worktrees was not saved", async () => {
    mocks.config = configWith({ gitWorktreeSubcommand: "worktree" });
    mocks.patchConfig.mockRejectedValue(new Error("disk full"));
    const view = render(<HostWorkspacesPage serverId="remote" />);
    fireEvent.change(view.getByLabelText("Git worktrees"), { target: { value: "layerfs" } });
    expect(await view.findByText("disk full")).toBeTruthy();
  });

  it("archives merged workspaces only once the config opts in", () => {
    const view = render(<HostWorkspacesPage serverId="remote" />);
    const toggle = view.getByTestId("host-page-auto-archive-merged-workspaces-switch");
    expect(toggle.getAttribute("aria-label")).toBe("Archive merged PR workspaces");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({ autoArchiveAfterMerge: true });
  });

  it("reflects an opted-in config and turns it off again", () => {
    mocks.config = configWith({ autoArchiveAfterMerge: true });
    const view = render(<HostWorkspacesPage serverId="remote" />);
    const toggle = view.getByTestId("host-page-auto-archive-merged-workspaces-switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({ autoArchiveAfterMerge: false });
  });

  it("reports a change that could not be saved", async () => {
    const failure = new Error("permission denied");
    mocks.patchConfig.mockRejectedValue(failure);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = render(<HostWorkspacesPage serverId="remote" />);
    fireEvent.click(view.getByTestId("host-page-auto-archive-merged-workspaces-switch"));
    await waitFor(() =>
      expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(
        "Unable to update workspaces",
        "permission denied",
      ),
    );
    expect(logged).toHaveBeenCalledWith(
      "[HostPage] Failed to update auto-archive after merge",
      failure,
    );
  });

  it("shows the daemon config error", () => {
    mocks.configError = new Error("config unreadable");
    const view = render(<HostWorkspacesPage serverId="remote" />);
    expect(view.getByTestId("host-config-error").textContent).toContain("config unreadable");
  });
});

describe("provider, usage and storage pages", () => {
  it("render the host's providers", () => {
    hostWith([TCP]);
    const view = render(<HostProvidersPage serverId="remote" />);
    expect(view.getByTestId("providers-section").textContent).toBe("remote");
  });

  it("render the host's usage", () => {
    hostWith([TCP]);
    const view = render(<HostUsagePage serverId="remote" />);
    expect(view.getByTestId("usage-settings-page").textContent).toBe("remote");
  });

  it("render the host's workspace storage", () => {
    hostWith([TCP]);
    const view = render(<HostStoragePage serverId="remote" />);
    expect(view.getByTestId("workspace-storage-settings-page").textContent).toBe("remote");
  });
});

describe("HostSettingsPage", () => {
  it("shows the host's status on phones and leaves it to the status bar on desktop", () => {
    hostWith([TCP]);
    mocks.compact = true;
    const phone = render(<HostSettingsPage serverId="remote" />);
    expect(phone.getByTestId("host-monitor-section").textContent).toBe("remote");
    phone.unmount();

    mocks.compact = false;
    const desktop = render(<HostSettingsPage serverId="remote" />);
    expect(desktop.queryByTestId("host-monitor-section")).toBeNull();
  });

  describe("identity", () => {
    it("shows the host label, appearance settings and a connecting status before any snapshot", () => {
      hostWith([TCP]);
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.getByTestId("host-appearance-section").textContent).toBe("Remote workstation");
      const identity = view.getByTestId("host-page-identity");
      expect(identity.textContent).toBe("Connecting");
      expect(view.getByTestId("status-badge").getAttribute("data-variant")).toBe("warning");
    });

    it.each([
      ["online", "Online", "success"],
      ["connecting", "Connecting", "warning"],
      ["offline", "Offline", "warning"],
      ["error", "Error", "error"],
      ["idle", "Idle", "muted"],
    ])("shows a %s runtime as %s (%s)", (connectionStatus, label, variant) => {
      hostWith([TCP]);
      mocks.snapshot = { connectionStatus };
      const view = render(<HostSettingsPage serverId="remote" />);
      const badge = view.getByTestId("status-badge");
      expect(badge.textContent).toBe(label);
      expect(badge.getAttribute("data-variant")).toBe(variant);
    });

    it.each([
      [{ type: "directSocket", display: "socket" }, "Local"],
      [{ type: "directPipe", display: "pipe" }, "Local"],
      [{ type: "remoteSsh", display: "dev@box" }, "Remote SSH"],
      [{ type: "accountRelay", display: "relay" }, "Online relay"],
      [{ type: "directTcp", display: "10.0.0.2:6767" }, "10.0.0.2:6767"],
    ])("names the active %o connection %s", (activeConnection, text) => {
      hostWith([TCP]);
      mocks.snapshot = { connectionStatus: "online", activeConnection };
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.getByTestId("host-page-identity").textContent).toBe(`Online${text}`);
    });

    it.each([
      ["1.4.2", "v1.4.2"],
      ["  v2.0.0 ", "v2.0.0"],
    ])("shows daemon version %j as %s", (version, text) => {
      hostWith([TCP]);
      mocks.snapshot = { connectionStatus: "online" };
      mocks.serverVersion = version;
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.getByTestId("host-page-identity").textContent).toBe(`Online${text}`);
    });

    it("omits the version badge when the daemon reports a blank version", () => {
      hostWith([TCP]);
      mocks.snapshot = { connectionStatus: "online" };
      mocks.serverVersion = "   ";
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.getByTestId("host-page-identity").textContent).toBe("Online");
    });
  });

  describe("built-in daemon section", () => {
    it("is shown in the desktop app for the local daemon", () => {
      hostWith([SOCKET]);
      mocks.isElectron = true;
      mocks.isLocalDaemon = true;
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.getByTestId("local-daemon-section")).toBeTruthy();
    });

    it("is shown in the desktop app for a host reached through the desktop-managed connection", () => {
      hostWith([{ ...SOCKET, id: "desktop-managed-remote" }]);
      mocks.isElectron = true;
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.getByTestId("local-daemon-section")).toBeTruthy();
    });

    it("is hidden for remote hosts and outside the desktop app", () => {
      hostWith([TCP]);
      mocks.isElectron = true;
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.queryByTestId("local-daemon-section")).toBeNull();

      mocks.isElectron = false;
      mocks.isLocalDaemon = true;
      view.rerender(<HostSettingsPage serverId="remote" />);
      expect(view.queryByTestId("local-daemon-section")).toBeNull();
    });
  });

  describe("restart", () => {
    function connectedClient() {
      const client = {
        restartServer: vi.fn(async () => undefined),
        getDaemonStatus: vi.fn(async () => ({ pid: 77 })),
        getLastServerInfoMessage: vi.fn(() => ({ serverId: "physical-1", version: "1.4.2" })),
      };
      mocks.client = client;
      return client;
    }

    it("cannot be requested without a client or while the host is disconnected", () => {
      hostWith([TCP]);
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(isDisabled(view.getByTestId("host-page-restart-button"))).toBe(true);

      connectedClient();
      mocks.connected = false;
      view.rerender(<HostSettingsPage serverId="remote" />);
      expect(isDisabled(view.getByTestId("host-page-restart-button"))).toBe(true);
    });

    it("is not offered for a shared host whose grant this account does not hold", () => {
      hostWith([SHARED_RELAY]);
      connectedClient();
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.queryByTestId("host-page-restart-card")).toBeNull();
      // A shared host is not this account's to remove either.
      expect(view.queryByTestId("host-page-remove-host-button")).toBeNull();
    });

    it.each([undefined, "viewer", "submitter", "collaborator", "custom"] as const)(
      "hides restart when the Host grant is %s even with a whole-node share",
      (sharePermission) => {
        hostWith([{ ...SHARED_RELAY, sharePermission }]);
        mocks.shares = [{ shareId: "share-1", resourceKind: "node" }];
        connectedClient();
        const view = render(<HostSettingsPage serverId="remote" />);
        expect(view.queryByTestId("host-page-restart-card")).toBeNull();
      },
    );

    it("is offered for a shared host once a legacy node grant is known", () => {
      hostWith([SHARED_RELAY]);
      mocks.shares = [{ shareId: "share-1", resourceKind: "node" }];
      connectedClient();
      const view = render(<HostSettingsPage serverId="remote" />);
      expect(view.getByTestId("host-page-restart-card")).toBeTruthy();
    });

    it("refuses when the runtime dropped offline since the page rendered", () => {
      hostWith([TCP]);
      connectedClient();
      mocks.runtimeSnapshot = { connectionStatus: "connecting" };
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(
        "Host offline",
        "This host is offline. Ait reconnects automatically-wait until it's back online before restarting.",
      );
      expect(mocks.confirmDialog).not.toHaveBeenCalled();
    });

    it("does nothing when the confirmation is declined", async () => {
      hostWith([TCP]);
      connectedClient();
      mocks.confirmDialog.mockResolvedValue(false);
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
      expect(mocks.confirmDialog).toHaveBeenCalledWith({
        title: "Restart Remote workstation",
        message:
          "This will restart the daemon. Agents running on it will keep going; the app will reconnect automatically.",
        confirmLabel: "Restart",
        cancelLabel: "Cancel",
        destructive: true,
      });
      expect(mocks.restartDaemonFromSettings).not.toHaveBeenCalled();
      expect(view.getByTestId("host-page-restart-button").textContent).toBe("Restart");
    });

    it("restarts a remote daemon through its client and shows progress until it is back", async () => {
      hostWith([TCP]);
      const client = connectedClient();
      const restart = deferred<void>();
      mocks.restartDaemonFromSettings.mockReturnValue(restart.promise);
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));

      await waitFor(() => expect(mocks.restartDaemonFromSettings).toHaveBeenCalledOnce());
      const [serverId, reason] = mocks.restartDaemonFromSettings.mock.calls[0];
      expect(serverId).toBe("remote");
      expect(reason).toBe("settings_daemon_restart_remote");
      const button = view.getByTestId("host-page-restart-button");
      expect(button.textContent).toBe("Restarting...");
      expect(isDisabled(button)).toBe(true);

      const deps = restartDeps();
      expect(deps.desktop).toBeUndefined();
      await deps.restartServer("why");
      expect(client.restartServer).toHaveBeenCalledExactlyOnceWith("why");
      await expect(deps.getStatus()).resolves.toEqual({
        pid: 77,
        serverId: "physical-1",
        version: "1.4.2",
      });
      expect(client.getDaemonStatus).toHaveBeenCalledExactlyOnceWith({ timeout: 1500 });

      await act(async () => restart.resolve());
      expect(view.getByTestId("host-page-restart-button").textContent).toBe("Restart");
      expect(mocks.showAlert).not.toHaveBeenCalled();
    });

    it("fills in blank identity when the daemon never announced itself", async () => {
      hostWith([TCP]);
      const client = connectedClient();
      client.getLastServerInfoMessage.mockReturnValue(undefined as never);
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      await waitFor(() => expect(mocks.restartDaemonFromSettings).toHaveBeenCalledOnce());
      await expect(restartDeps().getStatus()).resolves.toEqual({
        pid: 77,
        serverId: "",
        version: null,
      });
    });

    it("checks a shared host's lifecycle against its physical server id", async () => {
      hostWith([SHARED_RELAY], { serverId: "shared:share-1" });
      mocks.shares = [{ shareId: "share-1", resourceKind: "node" }];
      connectedClient();
      const view = render(<HostSettingsPage serverId="shared:share-1" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      await waitFor(() => expect(mocks.restartDaemonFromSettings).toHaveBeenCalledOnce());
      const [serverId, reason] = mocks.restartDaemonFromSettings.mock.calls[0];
      expect(serverId).toBe("physical-1");
      expect(reason).toBe("settings_daemon_restart_shared:share-1");
    });

    it("reports a restart that failed", async () => {
      hostWith([TCP]);
      connectedClient();
      mocks.restartDaemonFromSettings.mockRejectedValue(new Error("worker did not come back"));
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      await waitFor(() =>
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(
          "Error",
          "worker did not come back",
        ),
      );
      await waitFor(() =>
        expect(view.getByTestId("host-page-restart-button").textContent).toBe("Restart"),
      );
    });

    it("reports a confirmation dialog that could not be opened", async () => {
      hostWith([TCP]);
      connectedClient();
      const failure = new Error("no window");
      mocks.confirmDialog.mockRejectedValue(failure);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      await waitFor(() =>
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(
          "Error",
          "Unable to open the restart confirmation dialog.",
        ),
      );
      expect(logged).toHaveBeenCalledWith(
        "[HostPage] Failed to open restart confirmation for Remote workstation",
        failure,
      );
      expect(mocks.restartDaemonFromSettings).not.toHaveBeenCalled();
    });

    it("restarts the built-in daemon through the desktop app and reconnects to it", async () => {
      hostWith([SOCKET]);
      connectedClient();
      mocks.isLocalDaemon = true;
      const restarted = { serverId: "remote", ownedByDesktop: true };
      mocks.restartDesktopDaemon.mockResolvedValue(restarted);
      mocks.upsertDesktopDaemonConnection.mockResolvedValue({ ok: true });
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      await waitFor(() => expect(mocks.restartDaemonFromSettings).toHaveBeenCalledOnce());
      expect(mocks.confirmDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            "Restart the built-in daemon with the saved settings? Running tasks and terminal sessions will be interrupted.",
        }),
      );

      const desktop = restartDeps().desktop;
      expect(desktop?.getStatus).toBe(mocks.getDesktopDaemonStatus);
      await expect(desktop?.restart()).resolves.toBe(restarted);
      expect(mocks.setDaemonStatus).toHaveBeenCalledExactlyOnceWith(restarted);
      expect(mocks.refetchDaemonStatus).toHaveBeenCalledOnce();

      await desktop?.reconnect(restarted);
      expect(mocks.upsertDesktopDaemonConnection).toHaveBeenCalledExactlyOnceWith(
        mocks.runtimeStore,
        restarted,
      );
    });

    it("refreshes the desktop status even when the built-in daemon fails to restart", async () => {
      hostWith([SOCKET]);
      connectedClient();
      mocks.isLocalDaemon = true;
      mocks.restartDesktopDaemon.mockRejectedValue(new Error("spawn failed"));
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      await waitFor(() => expect(mocks.restartDaemonFromSettings).toHaveBeenCalledOnce());

      await expect(restartDeps().desktop?.restart()).rejects.toThrow("spawn failed");
      expect(mocks.setDaemonStatus).not.toHaveBeenCalled();
      expect(mocks.refetchDaemonStatus).toHaveBeenCalledOnce();
    });

    it("fails the restart when the app cannot reconnect to the built-in daemon", async () => {
      hostWith([SOCKET]);
      connectedClient();
      mocks.isLocalDaemon = true;
      mocks.upsertDesktopDaemonConnection.mockResolvedValue({ ok: false, error: "no listener" });
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-restart-button"));
      await waitFor(() => expect(mocks.restartDaemonFromSettings).toHaveBeenCalledOnce());
      await expect(
        restartDeps().desktop?.reconnect({ serverId: "remote", ownedByDesktop: true }),
      ).rejects.toThrow("no listener");
    });
  });

  describe("removal", () => {
    it("removes a remote host after confirmation", async () => {
      hostWith([TCP]);
      const onHostRemoved = vi.fn();
      const view = render(<HostSettingsPage serverId="remote" onHostRemoved={onHostRemoved} />);
      const section = view.getByTestId("host-page-remove-host-card");
      expect(section.textContent).toContain("Danger zone");
      expect(section.textContent).toContain("Remove host");
      expect(section.textContent).toContain(
        "Removes this host and its saved connections from this device",
      );

      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      const modal = view.getByTestId("remove-host-confirm-modal");
      expect(modal.getAttribute("aria-label")).toBe("Remove host");
      expect(modal.textContent).toContain(
        "Remove Remote workstation? This will delete its saved connections.",
      );

      fireEvent.click(view.getByTestId("remove-host-confirm"));
      await waitFor(() => expect(onHostRemoved).toHaveBeenCalledOnce());
      expect(mocks.removeHost).toHaveBeenCalledExactlyOnceWith("remote");
      expect(mocks.updateDesktopSettings).not.toHaveBeenCalled();
      expect(view.queryByTestId("remove-host-confirm-modal")).toBeNull();
    });

    it("closes the confirmation without removing the host when cancelled or dismissed", () => {
      hostWith([TCP]);
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      fireEvent.click(view.getByText("Cancel"));
      expect(view.queryByTestId("remove-host-confirm-modal")).toBeNull();

      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      fireEvent.click(view.getByTestId("remove-host-confirm-modal-dismiss"));
      expect(view.queryByTestId("remove-host-confirm-modal")).toBeNull();
      expect(mocks.removeHost).not.toHaveBeenCalled();
    });

    it("locks the confirmation while the removal is in flight", async () => {
      hostWith([TCP]);
      const removal = deferred<void>();
      mocks.removeHost.mockReturnValue(removal.promise);
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      fireEvent.click(view.getByTestId("remove-host-confirm"));

      expect(isDisabled(view.getByTestId("remove-host-confirm"))).toBe(true);
      fireEvent.click(view.getByTestId("remove-host-confirm-modal-dismiss"));
      expect(view.getByTestId("remove-host-confirm-modal")).toBeTruthy();

      await act(async () => removal.resolve());
      expect(view.queryByTestId("remove-host-confirm-modal")).toBeNull();
    });

    it("reports a remote host that could not be removed", async () => {
      hostWith([TCP]);
      const failure = new Error("registry is read-only");
      mocks.removeHost.mockRejectedValue(failure);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const onHostRemoved = vi.fn();
      const view = render(<HostSettingsPage serverId="remote" onHostRemoved={onHostRemoved} />);
      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      fireEvent.click(view.getByTestId("remove-host-confirm"));
      await waitFor(() =>
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith("Error", "Unable to remove host"),
      );
      expect(logged).toHaveBeenCalledWith("[HostPage] Failed to remove host", failure);
      expect(onHostRemoved).not.toHaveBeenCalled();
      expect(view.getByTestId("remove-host-confirm-modal")).toBeTruthy();
    });

    it("stops the desktop-owned daemon and its management before removing localhost", async () => {
      hostWith([SOCKET]);
      mocks.isLocalDaemon = true;
      mocks.daemonStatus = { serverId: "remote", ownedByDesktop: true };
      const stopped = { serverId: "remote", ownedByDesktop: false };
      mocks.stopDesktopDaemon.mockResolvedValue(stopped);
      const onHostRemoved = vi.fn();
      const view = render(<HostSettingsPage serverId="remote" onHostRemoved={onHostRemoved} />);
      const section = view.getByTestId("host-page-remove-host-card");
      expect(section.textContent).toContain("Remove localhost connection");
      expect(section.textContent).toContain(
        "Removes localhost from this device and stops the built-in daemon",
      );

      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      const modal = view.getByTestId("remove-host-confirm-modal");
      expect(modal.getAttribute("aria-label")).toBe("Remove localhost connection and stop daemon?");
      expect(modal.textContent).toContain("turn off built-in daemon management");

      fireEvent.click(view.getByTestId("remove-host-confirm"));
      await waitFor(() => expect(onHostRemoved).toHaveBeenCalledOnce());
      expect(mocks.updateDesktopSettings).toHaveBeenCalledExactlyOnceWith({
        daemon: { manageBuiltInDaemon: false },
      });
      expect(mocks.stopDesktopDaemon).toHaveBeenCalledExactlyOnceWith("host_remove");
      expect(mocks.setDaemonStatus).toHaveBeenCalledExactlyOnceWith(stopped);
      expect(mocks.removeHost).toHaveBeenCalledExactlyOnceWith("remote");
      expect(mocks.updateDesktopSettings.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.removeHost.mock.invocationCallOrder[0],
      );
    });

    it("leaves a daemon the desktop app does not own running when removing localhost", async () => {
      hostWith([SOCKET]);
      mocks.isLocalDaemon = true;
      mocks.daemonStatus = { serverId: "remote", ownedByDesktop: false };
      const onHostRemoved = vi.fn();
      const view = render(<HostSettingsPage serverId="remote" onHostRemoved={onHostRemoved} />);
      expect(view.getByTestId("host-page-remove-host-card").textContent).toContain(
        "Removes this host and its saved connections from this device",
      );
      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      expect(view.getByTestId("remove-host-confirm-modal").getAttribute("aria-label")).toBe(
        "Remove host",
      );
      fireEvent.click(view.getByTestId("remove-host-confirm"));
      await waitFor(() => expect(onHostRemoved).toHaveBeenCalledOnce());
      expect(mocks.updateDesktopSettings).toHaveBeenCalledExactlyOnceWith({
        daemon: { manageBuiltInDaemon: false },
      });
      expect(mocks.stopDesktopDaemon).not.toHaveBeenCalled();
      expect(mocks.removeHost).toHaveBeenCalledExactlyOnceWith("remote");
    });

    it("restores daemon management and restarts the daemon when localhost removal fails", async () => {
      hostWith([SOCKET]);
      mocks.isLocalDaemon = true;
      mocks.daemonStatus = { serverId: "remote", ownedByDesktop: true };
      mocks.stopDesktopDaemon.mockResolvedValue({ serverId: "remote", ownedByDesktop: false });
      const restarted = { serverId: "remote", ownedByDesktop: true };
      mocks.startDesktopDaemon.mockResolvedValue(restarted);
      mocks.removeHost.mockRejectedValue(new Error("registry is read-only"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const onHostRemoved = vi.fn();
      const view = render(<HostSettingsPage serverId="remote" onHostRemoved={onHostRemoved} />);
      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      fireEvent.click(view.getByTestId("remove-host-confirm"));

      await waitFor(() =>
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(
          "Error",
          "Unable to remove localhost connection",
        ),
      );
      expect(mocks.updateDesktopSettings.mock.calls).toEqual([
        [{ daemon: { manageBuiltInDaemon: false } }],
        [{ daemon: { manageBuiltInDaemon: true } }],
      ]);
      expect(mocks.startDesktopDaemon).toHaveBeenCalledOnce();
      expect(mocks.setDaemonStatus).toHaveBeenLastCalledWith(restarted);
      expect(onHostRemoved).not.toHaveBeenCalled();
    });

    it("restores daemon management without starting a daemon that was never stopped", async () => {
      hostWith([SOCKET]);
      mocks.isLocalDaemon = true;
      mocks.daemonStatus = { serverId: "remote", ownedByDesktop: false };
      mocks.removeHost.mockRejectedValue(new Error("registry is read-only"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      fireEvent.click(view.getByTestId("remove-host-confirm"));

      await waitFor(() => expect(mocks.showAlert).toHaveBeenCalledOnce());
      expect(mocks.updateDesktopSettings).toHaveBeenLastCalledWith({
        daemon: { manageBuiltInDaemon: true },
      });
      expect(mocks.startDesktopDaemon).not.toHaveBeenCalled();
    });

    it("has nothing to roll back when daemon management could not be turned off", async () => {
      hostWith([SOCKET]);
      mocks.isLocalDaemon = true;
      mocks.updateDesktopSettings.mockRejectedValue(new Error("settings locked"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      fireEvent.click(view.getByTestId("remove-host-confirm"));

      await waitFor(() => expect(mocks.showAlert).toHaveBeenCalledOnce());
      expect(mocks.updateDesktopSettings).toHaveBeenCalledOnce();
      expect(mocks.removeHost).not.toHaveBeenCalled();
    });

    it("still reports the original failure when the rollback fails too", async () => {
      hostWith([SOCKET]);
      mocks.isLocalDaemon = true;
      const removalFailure = new Error("registry is read-only");
      const rollbackFailure = new Error("settings locked");
      mocks.updateDesktopSettings
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(rollbackFailure);
      mocks.removeHost.mockRejectedValue(removalFailure);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const view = render(<HostSettingsPage serverId="remote" />);
      fireEvent.click(view.getByTestId("host-page-remove-host-button"));
      fireEvent.click(view.getByTestId("remove-host-confirm"));

      await waitFor(() =>
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(
          "Error",
          "Unable to remove localhost connection",
        ),
      );
      expect(logged).toHaveBeenCalledWith(
        "[HostPage] Failed to roll back localhost removal",
        rollbackFailure,
      );
      expect(logged).toHaveBeenCalledWith("[HostPage] Failed to remove host", removalFailure);
    });
  });
});

describe("HostTerminalsPage", () => {
  const SHELL: TerminalProfile = { id: "shell", name: "Shell", command: "zsh" };
  const CLAUDE: TerminalProfile = {
    id: "claude",
    name: "Claude Code",
    command: "claude",
    args: ["--model", "opus"],
    icon: "claude",
  };
  const CODEX: TerminalProfile = { id: "codex", name: "Codex", command: "codex" };

  beforeEach(() => {
    hostWith([TCP]);
    mocks.config = configWith({ terminalProfiles: [SHELL, CLAUDE, CODEX] });
  });

  function savedProfiles(): TerminalProfile[] {
    const [patch] = mocks.patchConfig.mock.calls.at(-1) as [
      { terminalProfiles: TerminalProfile[] },
    ];
    return patch.terminalProfiles;
  }

  it("offers no terminal agent hooks switch, since the daemon installs no hooks", () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    expect(view.queryByTestId("host-page-terminal-agent-hooks-switch")).toBeNull();
    expect(view.queryByText("Enable terminal agent hooks")).toBeNull();
  });

  it("explains that profiles need a connection", () => {
    mocks.connected = false;
    const view = render(<HostTerminalsPage serverId="remote" />);
    expect(view.getByTestId("terminal-profiles-unavailable").textContent).toBe(
      "Connect to this host to manage terminal profiles",
    );
    expect(view.queryByTestId("terminal-profiles-section")).toBeNull();
  });

  it("lists each stored profile with its command line and icon", () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    const card = view.getByTestId("terminal-profiles-card");
    expect(Array.from(card.children).map((row) => row.textContent)).toEqual([
      "Shellzsh",
      "Claude Codeclaude --model opus",
      "Codexcodex",
    ]);
    const claudeRow = view.getByTestId("terminal-profile-row-claude");
    expect(
      claudeRow.querySelector("[data-provider-icon]")?.getAttribute("data-provider-icon"),
    ).toBe("claude");
    expect(
      view.getByTestId("terminal-profile-row-shell").querySelector("[data-provider-icon]"),
    ).toBe(null);
  });

  it("falls back to the default profiles when the config stores none", () => {
    mocks.config = configWith({});
    const view = render(<HostTerminalsPage serverId="remote" />);
    for (const profile of DEFAULT_TERMINAL_PROFILES) {
      expect(view.getByTestId(`terminal-profile-row-${profile.id}`).textContent).toContain(
        profile.name,
      );
    }
  });

  it("shows the empty state for a config with no profiles", () => {
    mocks.config = configWith({ terminalProfiles: [] });
    const view = render(<HostTerminalsPage serverId="remote" />);
    expect(view.getByTestId("terminal-profiles-card").textContent).toBe(
      "No profiles yet. Add one to launch terminals with a specific command.",
    );
    expect(isDisabled(view.getByTestId("terminal-profiles-add-button"))).toBe(false);
  });

  it("cannot add a profile before the config has loaded", () => {
    mocks.config = null;
    const view = render(<HostTerminalsPage serverId="remote" />);
    expect(isDisabled(view.getByTestId("terminal-profiles-add-button"))).toBe(true);
  });

  it("only lets a profile move where there is room", () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    expect(isDisabled(view.getByTestId("terminal-profile-move-up-shell"))).toBe(true);
    expect(isDisabled(view.getByTestId("terminal-profile-move-down-shell"))).toBe(false);
    expect(isDisabled(view.getByTestId("terminal-profile-move-up-codex"))).toBe(false);
    expect(isDisabled(view.getByTestId("terminal-profile-move-down-codex"))).toBe(true);
  });

  it("saves the reordered list when a profile moves down or up", async () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profile-move-down-shell"));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledOnce());
    expect(savedProfiles()).toEqual([CLAUDE, SHELL, CODEX]);

    fireEvent.click(view.getByTestId("terminal-profile-move-up-codex"));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(savedProfiles()).toEqual([SHELL, CODEX, CLAUDE]);
  });

  it("reports a reorder that could not be saved", async () => {
    mocks.patchConfig.mockRejectedValue(new Error("daemon went away"));
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profile-move-down-shell"));
    await waitFor(() =>
      expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith("Unable to save", "daemon went away"),
    );
  });

  it("adds a profile, splitting its arguments on whitespace", async () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    expect(view.queryByTestId("terminal-profile-edit-modal")).toBeNull();
    fireEvent.click(view.getByTestId("terminal-profiles-add-button"));
    const modal = view.getByTestId("terminal-profile-edit-modal");
    expect(modal.getAttribute("aria-label")).toBe("Add terminal profile");
    expect(JSON.parse(modal.getAttribute("data-draft") ?? "")).toEqual({
      name: "",
      command: "",
      args: "",
    });

    mocks.nextProfileDraft = { name: "Pi", command: "pi", args: "  --fast   --model  small " };
    fireEvent.click(view.getByTestId("terminal-profile-edit-modal-save"));
    await waitFor(() => expect(view.queryByTestId("terminal-profile-edit-modal")).toBeNull());

    const saved = savedProfiles();
    expect(saved.slice(0, 3)).toEqual([SHELL, CLAUDE, CODEX]);
    expect(saved[3]).toEqual({
      id: expect.stringMatching(/^profile_[0-9a-z]+_[0-9a-z]+$/),
      name: "Pi",
      command: "pi",
      args: ["--fast", "--model", "small"],
    });
  });

  it("stores no argument list for a profile added without arguments", async () => {
    mocks.config = configWith({ terminalProfiles: [] });
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profiles-add-button"));
    mocks.nextProfileDraft = { name: "Shell", command: "zsh", args: "   " };
    fireEvent.click(view.getByTestId("terminal-profile-edit-modal-save"));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledOnce());
    expect(savedProfiles()).toEqual([
      { id: expect.stringMatching(/^profile_/), name: "Shell", command: "zsh", args: undefined },
    ]);
  });

  it("closes the add dialog without saving", () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profiles-add-button"));
    fireEvent.click(view.getByTestId("terminal-profile-edit-modal-close"));
    expect(view.queryByTestId("terminal-profile-edit-modal")).toBeNull();
    expect(mocks.patchConfig).not.toHaveBeenCalled();
  });

  it("edits a profile in place, keeping its id, icon and position", async () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profile-edit-claude"));
    const modal = view.getByTestId("terminal-profile-editing-modal");
    expect(modal.getAttribute("aria-label")).toBe("Edit terminal profile");
    expect(JSON.parse(modal.getAttribute("data-draft") ?? "")).toEqual({
      name: "Claude Code",
      command: "claude",
      args: "--model opus",
    });

    mocks.nextProfileDraft = { name: "Claude", command: "claude-next", args: "" };
    fireEvent.click(view.getByTestId("terminal-profile-editing-modal-save"));
    await waitFor(() => expect(view.queryByTestId("terminal-profile-editing-modal")).toBeNull());
    expect(savedProfiles()).toEqual([
      SHELL,
      { id: "claude", name: "Claude", command: "claude-next", args: undefined, icon: "claude" },
      CODEX,
    ]);
  });

  it("opens the editor with blank arguments for a profile that has none", () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profile-edit-shell"));
    expect(
      JSON.parse(
        view.getByTestId("terminal-profile-editing-modal").getAttribute("data-draft") ?? "",
      ),
    ).toEqual({ name: "Shell", command: "zsh", args: "" });
    fireEvent.click(view.getByTestId("terminal-profile-editing-modal-close"));
    expect(view.queryByTestId("terminal-profile-editing-modal")).toBeNull();
    expect(mocks.patchConfig).not.toHaveBeenCalled();
  });

  it("removes a profile once the removal is confirmed", async () => {
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profile-remove-claude"));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledOnce());
    expect(mocks.confirmDialog).toHaveBeenCalledExactlyOnceWith({
      title: "Remove profile?",
      message: 'Remove "Claude Code"?',
      confirmLabel: "Remove",
      cancelLabel: "Cancel",
      destructive: true,
    });
    expect(savedProfiles()).toEqual([SHELL, CODEX]);
  });

  it("keeps the profile when the removal is declined", async () => {
    const declined = deferred<boolean>();
    mocks.confirmDialog.mockReturnValue(declined.promise);
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profile-remove-claude"));
    await act(async () => declined.resolve(false));
    expect(mocks.patchConfig).not.toHaveBeenCalled();
  });

  it("reports a removal that could not be saved", async () => {
    mocks.patchConfig.mockRejectedValue(new Error("daemon went away"));
    const view = render(<HostTerminalsPage serverId="remote" />);
    fireEvent.click(view.getByTestId("terminal-profile-remove-claude"));
    await waitFor(() =>
      expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith("Unable to save", "daemon went away"),
    );
  });
});
