/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { MutableDaemonConfig } from "@ait/protocol/messages";

const {
  theme,
  snapshotState,
  configState,
  patchConfigMock,
  openProviderSettingsMock,
  featureState,
  confirmDialogMock,
  showAlertMock,
} = vi.hoisted(() => ({
  theme: {
    spacing: { 1: 4, "1.5": 6, 2: 8, 3: 12, 4: 16, 6: 24 },
    iconSize: { sm: 14, md: 20 },
    fontSize: { xs: 11, sm: 13, base: 15 },
    fontWeight: { normal: "400", semibold: "600" },
    borderRadius: { lg: 8 },
    opacity: { 50: 0.5 },
    colors: {
      surface1: "#111",
      surface2: "#222",
      surface3: "#333",
      foreground: "#fff",
      foregroundMuted: "#aaa",
      foregroundExtraMuted: "#888",
      border: "#555",
      accent: "#0a84ff",
      statusSuccess: "#00ff00",
      statusWarning: "#ff9500",
      statusDanger: "#ff0000",
      palette: { red: { 300: "#ff6b6b" }, white: "#fff" },
    },
  },
  snapshotState: {
    entries: undefined as ProviderSnapshotEntry[] | undefined,
    isLoading: false,
    isRefreshing: false,
    error: null as string | null,
    retry: vi.fn(),
    refresh: vi.fn(async (_providers?: string[]) => {}),
  },
  configState: {
    config: null as MutableDaemonConfig | null,
    providerConfiguration: undefined as boolean | undefined,
  },
  patchConfigMock: vi.fn(async () => undefined),
  openProviderSettingsMock: vi.fn(),
  featureState: { providerRemoval: false },
  confirmDialogMock: vi.fn(async () => true),
  showAlertMock: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  Text: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("span", null, children),
  Pressable: ({
    children,
    onPress,
    onHoverIn,
    onHoverOut,
    accessibilityRole,
    accessibilityLabel,
    disabled,
    testID,
  }: {
    children?:
      | React.ReactNode
      | ((state: { pressed: boolean; hovered: boolean }) => React.ReactNode);
    onPress?: (event: React.MouseEvent) => void;
    onHoverIn?: () => void;
    onHoverOut?: () => void;
    accessibilityRole?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    testID?: string;
  }) =>
    React.createElement(
      "div",
      {
        role: accessibilityRole,
        "aria-label": accessibilityLabel,
        "aria-disabled": disabled ? "true" : undefined,
        "data-testid": testID,
        onClick: disabled ? undefined : onPress,
        onMouseEnter: onHoverIn,
        onMouseLeave: onHoverOut,
      },
      typeof children === "function" ? children({ pressed: false, hovered: false }) : children,
    ),
  ActivityIndicator: () => React.createElement("span", { "data-testid": "activity-indicator" }),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function" ? (factory as (t: typeof theme) => unknown)(theme) : factory,
  },
  useUnistyles: () => ({ theme, rt: { breakpoint: "md" } }),
}));

vi.mock("lucide-react-native", () => {
  const icon = (name: string) => () => React.createElement("span", { "data-icon": name });
  return {
    ChevronRight: icon("ChevronRight"),
    CircleAlert: icon("CircleAlert"),
    MoreHorizontal: icon("MoreHorizontal"),
    Trash2: icon("Trash2"),
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      (
        ({
          "settings.providers.providerDetails": "{{name}} provider details",
          "settings.providers.enableProvider": "Enable {{name}}",
          "settings.providers.statuses.disabled": "Disabled",
          "settings.providers.statuses.available": "Available",
          "settings.providers.statuses.loading": "Loading",
          "settings.providers.statuses.error": "Error",
          "settings.providers.statuses.notInstalled": "Not installed",
          "settings.providers.groups.attention": "Needs attention",
          "settings.providers.groups.available": "Available",
          "settings.providers.groups.notInstalled": "Not installed",
          "settings.providers.defaultModel": "default {{name}}",
          "settings.providers.summary.available": "{{count}} available",
          "settings.providers.summary.attention": "{{count}} need attention",
          "settings.providers.models.one": "1 model",
          "settings.providers.models.many": "{{count}} models",
          "settings.providers.addErrorTitle": "Unable to add provider",
          "settings.providers.updateErrorTitle": "Unable to update provider",
          "settings.providers.actions.menu": "{{name}} actions",
          "settings.providers.actions.remove": "Remove provider",
          "settings.providers.actions.removing": "Removing...",
          "settings.providers.remove.confirmTitle": "Remove {{name}}?",
          "settings.providers.remove.confirmMessage":
            "This deletes the provider entry from config.json. It cannot be undone.",
          "settings.providers.remove.confirm": "Remove",
          "settings.providers.remove.errorTitle": "Unable to remove provider",
        })[key] ?? key
      )
        .replaceAll("{{name}}", String(values?.name ?? ""))
        .replaceAll("{{count}}", String(values?.count ?? "")),
  }),
}));

vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange?: (next: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) =>
    React.createElement("div", {
      role: "switch",
      "aria-checked": value ? "true" : "false",
      "aria-disabled": disabled ? "true" : undefined,
      "aria-label": accessibilityLabel,
      "data-testid": testID ?? "provider-switch",
      onClick: (event: React.MouseEvent) => {
        event.stopPropagation();
        if (disabled) return;
        onValueChange?.(!value);
      },
    }),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "loading-spinner" }),
}));

vi.mock("@/components/settings/headings/settings-info-tip", () => ({
  SettingsInfoTip: () => null,
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuTrigger: ({
    children,
    onPressIn,
    accessibilityRole,
    accessibilityLabel,
    testID,
  }: {
    children?:
      | React.ReactNode
      | ((state: { pressed: boolean; hovered: boolean; open: boolean }) => React.ReactNode);
    onPressIn?: (event: { stopPropagation: () => void }) => void;
    accessibilityRole?: string;
    accessibilityLabel?: string;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        role: accessibilityRole,
        "aria-label": accessibilityLabel,
        "data-testid": testID,
        onMouseDown: (event: React.MouseEvent) => onPressIn?.(event),
        onClick: (event: React.MouseEvent) => event.stopPropagation(),
      },
      typeof children === "function"
        ? children({ pressed: false, hovered: false, open: false })
        : children,
    ),
  DropdownMenuContent: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuItem: ({
    children,
    onSelect,
    status,
    pendingLabel,
    testID,
  }: {
    children?: React.ReactNode;
    onSelect?: () => void;
    status?: "idle" | "pending" | "success";
    pendingLabel?: string;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": testID,
        disabled: status === "pending" || status === "success",
        onClick: (event: React.MouseEvent) => {
          event.stopPropagation();
          onSelect?.();
        },
      },
      status === "pending" ? pendingLabel : children,
    ),
}));

vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (provider: string) => () =>
    React.createElement("span", { "data-icon": `provider-${provider}` }),
}));

vi.mock("@/components/ui/form-field", () => ({
  Field: ({ children }: { children: React.ReactNode }) =>
    React.createElement("label", null, children),
  FormTextInput: ({
    testID,
    initialValue,
    secureTextEntry,
    onChangeText,
  }: {
    testID: string;
    initialValue: string;
    secureTextEntry: boolean;
    onChangeText: (value: string) => void;
  }) =>
    React.createElement("input", {
      "data-testid": testID,
      defaultValue: initialValue,
      type: secureTextEntry ? "password" : "text",
      onInput: (e: React.FormEvent<HTMLInputElement>) => onChangeText(e.currentTarget.value),
    }),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) =>
    React.createElement("button", { onClick: onPress }, children),
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {
        "server-1": {
          serverInfo: { features: { providerConfiguration: configState.providerConfiguration } },
        },
      },
    }),
}));

vi.mock("@/stores/provider-settings-store", () => ({
  useProviderSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ open: openProviderSettingsMock }),
}));

vi.mock("@/components/provider-catalog-list", () => ({
  ProviderCatalogList: ({
    installingProviderId,
    onInstall,
  }: {
    installingProviderId: string | null;
    onInstall: (entry: {
      id: string;
      title: string;
      description: string;
      command: string[];
      env?: Record<string, string>;
    }) => void;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": "catalog-install-gemini",
        "data-installing": installingProviderId ?? "",
        onClick: () =>
          onInstall({
            id: "gemini",
            title: "Gemini",
            description: "Gemini CLI",
            command: ["gemini", "--acp"],
            env: { GEMINI_HOME: "/tmp" },
          }),
      },
      "Install Gemini",
    ),
}));

vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: snapshotState.entries,
    isLoading: snapshotState.isLoading,
    isFetching: false,
    isRefreshing: snapshotState.isRefreshing,
    error: snapshotState.error,
    supportsSnapshot: true,
    refresh: snapshotState.refresh,
    refetchIfStale: snapshotState.retry,
  }),
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: configState.config,
    isLoading: false,
    patchConfig: patchConfigMock,
  }),
}));

const connectionClient = vi.hoisted(() => ({ manageModelConnections: vi.fn() }));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => connectionClient,
  useHostRuntimeIsConnected: () => true,
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "providerRemoval" && featureState.providerRemoval,
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: confirmDialogMock,
}));

vi.mock("@/utils/show-alert", () => ({
  showAlert: showAlertMock,
}));

import { ProvidersSection } from "./providers-section";

const claudeEntry: ProviderSnapshotEntry = {
  provider: "claude",
  status: "ready",
  enabled: true,
  label: "Claude",
  description: "Claude Code",
  defaultModeId: null,
  modes: [],
  models: [
    { provider: "claude", id: "claude-opus-4-7", label: "Claude Opus 4.7" },
    { provider: "claude", id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    { provider: "claude", id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ],
};

const disabledCodexEntry: ProviderSnapshotEntry = {
  provider: "codex",
  status: "unavailable",
  enabled: false,
  label: "Codex",
  description: "OpenAI Codex",
  defaultModeId: null,
  modes: [],
};

function makeConfig(providers: MutableDaemonConfig["providers"] = {}): MutableDaemonConfig {
  return {
    relay: { enabled: false },
    mcp: { injectIntoAgents: false },
    browserTools: { enabled: false },
    providers,
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
  };
}

function descendants(el: HTMLElement): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>("*"));
}

function indexOfMatches(nodes: HTMLElement[], selector: string): number {
  return nodes.findIndex((node) => node.matches(selector));
}

function indexOfText(nodes: HTMLElement[], text: string): number {
  return nodes.findIndex((node) => node.textContent?.trim() === text);
}

describe("ProvidersSection", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    snapshotState.entries = undefined;
    snapshotState.isLoading = false;
    snapshotState.isRefreshing = false;
    snapshotState.error = null;
    snapshotState.retry.mockReset();
    snapshotState.refresh.mockReset();
    snapshotState.refresh.mockResolvedValue(undefined);
    configState.providerConfiguration = undefined;
    configState.config = null;
    patchConfigMock.mockReset();
    patchConfigMock.mockResolvedValue(undefined);
    openProviderSettingsMock.mockReset();
    featureState.providerRemoval = false;
    confirmDialogMock.mockReset();
    confirmDialogMock.mockResolvedValue(true);
    showAlertMock.mockReset();
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    vi.unstubAllGlobals();
  });

  function render(): void {
    act(() => {
      root?.render(<ProvidersSection serverId="server-1" />);
    });
  }

  function findRow(accessibilityLabel: string): HTMLElement {
    const row = container?.querySelector<HTMLElement>(
      `[role="button"][aria-label="${accessibilityLabel}"]`,
    );
    if (!row) throw new Error(`Expected row with aria-label "${accessibilityLabel}"`);
    return row;
  }

  function connectionButton(label: string) {
    const node = Array.from(container?.querySelectorAll("button") ?? []).find(
      (el) => el.textContent === label,
    );
    if (!node) throw new Error(label);
    return node;
  }

  function fillConnectionField(key: string, value: string) {
    const input = container?.querySelector<HTMLInputElement>(`[data-testid="ait-agent-${key}"]`);
    if (!input) throw new Error(key);
    if (key === "apiKey") expect(input.type).toBe("password");
    act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function openConnectionForm() {
    snapshotState.entries = [
      {
        ...claudeEntry,
        provider: "ait-agent",
        source: "builtin",
        label: "AIT Agent",
        status: "unavailable",
        models: [],
      },
    ];
    const rpc = connectionClient.manageModelConnections;
    rpc.mockResolvedValue({ connections: [] });
    await act(async () => {
      root?.render(<ProvidersSection serverId="server-1" />);
    });
    expect(rpc).toHaveBeenCalledWith("ait-agent", { type: "list" });
    act(() => connectionButton("settings.providers.ait.add").click());
    expect(container?.querySelector('[data-testid="ait-agent-model"]')).toBeNull();
    const fields = { name: "Local", apiKey: "fixture-secret" };
    for (const [key, value] of Object.entries(fields)) fillConnectionField(key, value);
    return { rpc, connection: { ...fields, baseUrl: "https://api.openai.com/v1" } };
  }

  it("discovers multiple models with one key and refreshes without resending it", async () => {
    const { rpc, connection } = await openConnectionForm();
    await act(async () => connectionButton("settings.providers.ait.test").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", { type: "test", connection });
    expect(snapshotState.refresh).not.toHaveBeenCalled();
    const entry = {
      name: "Local",
      model: "fixture",
      models: ["fixture", "second"],
      baseUrl: connection.baseUrl,
      id: "saved",
    };
    rpc.mockResolvedValueOnce({ connections: [entry] });
    await act(async () => connectionButton("common.actions.save").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", { type: "save", connection });
    expect(snapshotState.refresh).toHaveBeenCalledWith(["ait-agent"]);
    expect(container?.querySelector('[data-testid="ait-agent-apiKey"]')).toBeNull();
    expect(container?.textContent).toContain("Local · 2 models");
    expect(container?.textContent).toContain("fixture, second");
    rpc.mockRejectedValueOnce(new Error("fixture-secret"));
    await act(async () => connectionButton("settings.providers.ait.refresh").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", { type: "refresh", id: "saved" });
    expect(container?.textContent).toContain("fixture, second");
    expect(container?.textContent).not.toContain("fixture-secret");
    expect(container?.textContent).toContain("settings.providers.ait.refreshError");
    rpc.mockResolvedValueOnce({ connections: [{ ...entry, models: ["fixture", "updated"] }] });
    await act(async () => connectionButton("settings.providers.ait.refresh").click());
    expect(container?.textContent).toContain("fixture, updated");
    expect(snapshotState.refresh).toHaveBeenCalledTimes(2);
    await act(async () => connectionButton("Remove").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", { type: "delete", id: "saved" });
    expect(container?.textContent).not.toContain("Local · 2 models");
  });

  it("keeps the draft and supports a manual model when discovery fails", async () => {
    const { rpc, connection } = await openConnectionForm();
    rpc.mockRejectedValueOnce(new Error("fixture-secret"));
    await act(async () => connectionButton("common.actions.save").click());
    expect(container?.textContent).not.toContain("fixture-secret");
    expect(container?.textContent).toContain("settings.providers.ait.discoveryError");
    expect(snapshotState.refresh).not.toHaveBeenCalled();
    act(() => connectionButton("settings.providers.ait.manual").click());
    fillConnectionField("model", "my-model");
    rpc.mockResolvedValueOnce({
      connections: [{ id: "old", name: "Local", baseUrl: connection.baseUrl, model: "my-model" }],
    });
    await act(async () => connectionButton("common.actions.save").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", {
      type: "save",
      connection: { ...connection, model: "my-model" },
    });
    expect(container?.textContent).toContain("Local · my-model");
  });

  it("keeps native provider details available without unsupported installation or enablement controls", () => {
    snapshotState.entries = [claudeEntry];
    configState.providerConfiguration = false;
    render();
    const row = findRow("Claude provider details");
    expect(row.querySelector('[role="switch"]')).toBeNull();
    expect(container?.querySelector('[data-testid="host-page-add-provider-card"]')).toBeNull();
    act(() => row.click());
    expect(openProviderSettingsMock).toHaveBeenCalledWith({
      serverId: "server-1",
      provider: "claude",
    });
  });

  it("shows failed provider reads with a retry action", () => {
    snapshotState.error = "Catalog unavailable";
    render();
    const error = container?.querySelector('[data-testid="providers-load-error"]');
    expect(error?.textContent).toContain("Catalog unavailable");
    act(() => error?.querySelector("button")?.click());
    expect(snapshotState.refresh).toHaveBeenCalledOnce();
  });

  it("renders the disabled provider with its server-provided label in snapshot order", () => {
    snapshotState.entries = [claudeEntry, disabledCodexEntry];
    configState.config = makeConfig({ codex: { enabled: false } });

    render();

    const rows = Array.from(
      container?.querySelectorAll<HTMLElement>('[role="button"][aria-label$="provider details"]') ??
        [],
    );
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Claude provider details",
      "Codex provider details",
    ]);

    const codexRow = findRow("Codex provider details");
    const codexNodes = descendants(codexRow);
    expect(indexOfText(codexNodes, "Codex")).toBeGreaterThanOrEqual(0);
    expect(indexOfText(codexNodes, "codex")).toBe(-1);
    expect(indexOfText(codexNodes, "Disabled")).toBeGreaterThanOrEqual(0);
  });

  it("composes the row as icon, label, model count, switch, then chevron", () => {
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();

    render();

    const row = findRow("Claude provider details");
    const nodes = descendants(row);
    const icon = indexOfMatches(nodes, '[data-icon="provider-claude"]');
    const label = indexOfText(nodes, "Claude");
    const modelCount = indexOfText(nodes, "3 models");
    const switchEl = indexOfMatches(nodes, '[role="switch"]');
    const chevron = indexOfMatches(nodes, '[data-icon="ChevronRight"]');

    expect(icon).toBeGreaterThanOrEqual(0);
    expect(label).toBeGreaterThan(icon);
    expect(modelCount).toBeGreaterThan(label);
    expect(switchEl).toBeGreaterThan(modelCount);
    expect(chevron).toBeGreaterThan(switchEl);
  });

  it("names the default model next to the model count", () => {
    snapshotState.entries = [
      {
        ...claudeEntry,
        models: [
          { provider: "claude", id: "a", label: "Alpha" },
          { provider: "claude", id: "b", label: "Beta", isDefault: true },
        ],
      },
    ];
    render();
    const row = findRow("Claude provider details");
    expect(indexOfText(descendants(row), "2 models · default Beta")).toBeGreaterThan(-1);
  });

  it("groups providers by state, keeps their order, and omits empty groups", () => {
    const gemini = {
      ...claudeEntry,
      provider: "gemini",
      label: "Gemini",
      status: "error" as const,
    };
    const amp = { ...claudeEntry, provider: "amp", label: "Amp", status: "unavailable" as const };
    snapshotState.entries = [claudeEntry, gemini, disabledCodexEntry, amp];
    render();
    const groupIds = ["attention", "available", "notInstalled"].map((id) =>
      container?.querySelector(`[data-testid="host-page-providers-${id}"]`),
    );
    const labelsIn = (group: Element | null | undefined) =>
      Array.from(
        group?.querySelectorAll('[role="button"][aria-label$="provider details"]') ?? [],
      ).map((row) => row.getAttribute("aria-label"));
    expect(labelsIn(groupIds[0])).toEqual(["Gemini provider details"]);
    expect(labelsIn(groupIds[1])).toEqual(["Claude provider details", "Codex provider details"]);
    expect(labelsIn(groupIds[2])).toEqual(["Amp provider details"]);
    expect(container?.textContent).toContain("1 need attention");

    snapshotState.entries = [claudeEntry];
    render();
    expect(container?.querySelector('[data-testid="host-page-providers-attention"]')).toBeNull();
    expect(container?.querySelector('[data-testid="host-page-providers-notInstalled"]')).toBeNull();
  });

  it("opens the diagnostic sheet when the outer row is pressed for a disabled provider", () => {
    snapshotState.entries = [disabledCodexEntry];
    configState.config = makeConfig({ codex: { enabled: false } });

    render();

    expect(openProviderSettingsMock).not.toHaveBeenCalled();

    const row = findRow("Codex provider details");
    act(() => {
      row.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(openProviderSettingsMock).toHaveBeenCalledTimes(1);
    expect(openProviderSettingsMock).toHaveBeenCalledWith({
      serverId: "server-1",
      provider: "codex",
    });
  });

  it("toggles the provider enabled flag through patchConfig when the switch is pressed", async () => {
    snapshotState.entries = [claudeEntry];
    configState.config = makeConfig();

    render();

    const row = findRow("Claude provider details");
    const switchEl = row.querySelector<HTMLElement>('[role="switch"]');
    expect(switchEl).not.toBeNull();
    expect(switchEl?.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      switchEl?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(patchConfigMock).toHaveBeenCalledTimes(1);
    expect(patchConfigMock).toHaveBeenCalledWith({
      providers: { claude: { enabled: false } },
    });
  });
  it("labels a loading provider with a spinner and an erroring one with a red icon", () => {
    snapshotState.entries = [{ ...claudeEntry, status: "loading", models: [] }];
    render();
    let row = findRow("Claude provider details");
    expect(indexOfText(descendants(row), "Loading")).toBeGreaterThan(-1);
    expect(row.querySelector('[data-testid="loading-spinner"]')).not.toBeNull();

    snapshotState.entries = [{ ...claudeEntry, status: "error", models: [] }];
    render();
    row = findRow("Claude provider details");
    expect(row.querySelector('[data-icon="CircleAlert"]')).not.toBeNull();
    expect(row.querySelector('[data-testid="loading-spinner"]')).toBeNull();
  });

  it("shows a failing provider's error under its name", () => {
    snapshotState.entries = [
      { ...claudeEntry, status: "error", error: "  CLI exited with code 1 \n", models: [] },
    ];
    render();
    const row = findRow("Claude provider details");
    expect(indexOfText(descendants(row), "CLI exited with code 1")).toBeGreaterThan(-1);
  });

  describe("removing a custom provider", () => {
    const customEntry: ProviderSnapshotEntry = {
      ...claudeEntry,
      provider: "my-acp",
      label: "My ACP",
      source: "custom",
    };

    function removeItem(): HTMLButtonElement {
      const item = container?.querySelector<HTMLButtonElement>(
        '[data-testid="provider-remove-my-acp"]',
      );
      if (!item) throw new Error("Expected the remove item for my-acp");
      return item;
    }

    it("is offered only for custom providers on hosts that support removal", () => {
      snapshotState.entries = [claudeEntry, customEntry];
      featureState.providerRemoval = true;
      render();
      const menu = container?.querySelector('[data-testid="provider-actions-my-acp"]');
      expect(menu?.getAttribute("aria-label")).toBe("My ACP actions");
      expect(container?.querySelector('[data-testid="provider-actions-claude"]')).toBeNull();
      expect(removeItem().textContent).toBe("Remove provider");
    });

    it("is not offered when the host cannot remove providers or cannot be configured", () => {
      snapshotState.entries = [customEntry];
      render();
      expect(container?.querySelector('[data-testid="provider-actions-my-acp"]')).toBeNull();

      featureState.providerRemoval = true;
      configState.providerConfiguration = false;
      render();
      expect(container?.querySelector('[data-testid="provider-actions-my-acp"]')).toBeNull();
    });

    it("opening the actions menu does not open the provider's details", () => {
      snapshotState.entries = [customEntry];
      featureState.providerRemoval = true;
      render();
      const trigger = container?.querySelector<HTMLElement>(
        '[data-testid="provider-actions-my-acp"]',
      );
      const pressIn = new window.MouseEvent("mousedown", { bubbles: true });
      const stopPropagation = vi.spyOn(pressIn, "stopPropagation");
      act(() => {
        trigger?.dispatchEvent(pressIn);
        trigger?.click();
      });
      expect(stopPropagation).toHaveBeenCalled();
      expect(openProviderSettingsMock).not.toHaveBeenCalled();
    });

    it("removes the provider from the config once the removal is confirmed", async () => {
      snapshotState.entries = [customEntry];
      featureState.providerRemoval = true;
      render();
      await act(async () => {
        removeItem().click();
      });
      expect(confirmDialogMock).toHaveBeenCalledExactlyOnceWith({
        title: "Remove My ACP?",
        message: "This deletes the provider entry from config.json. It cannot be undone.",
        confirmLabel: "Remove",
        destructive: true,
      });
      expect(patchConfigMock).toHaveBeenCalledExactlyOnceWith({ removeProviders: ["my-acp"] });
      expect(openProviderSettingsMock).not.toHaveBeenCalled();
      expect(removeItem().disabled).toBe(false);
    });

    it("keeps the provider when the removal is declined", async () => {
      snapshotState.entries = [customEntry];
      featureState.providerRemoval = true;
      confirmDialogMock.mockResolvedValue(false);
      render();
      await act(async () => {
        removeItem().click();
      });
      expect(patchConfigMock).not.toHaveBeenCalled();
      expect(showAlertMock).not.toHaveBeenCalled();
    });

    it("locks the provider's controls while the removal is pending and ignores a second request", async () => {
      snapshotState.entries = [customEntry];
      featureState.providerRemoval = true;
      let confirm!: (confirmed: boolean) => void;
      confirmDialogMock.mockReturnValue(
        new Promise<boolean>((resolve) => {
          confirm = resolve;
        }),
      );
      render();
      act(() => {
        removeItem().click();
      });
      expect(removeItem().textContent).toBe("Removing...");
      expect(removeItem().disabled).toBe(true);
      const row = findRow("My ACP provider details");
      expect(row.querySelector('[role="switch"]')?.getAttribute("aria-disabled")).toBe("true");

      await act(async () => {
        confirm(true);
      });
      expect(confirmDialogMock).toHaveBeenCalledOnce();
      expect(patchConfigMock).toHaveBeenCalledExactlyOnceWith({ removeProviders: ["my-acp"] });
      expect(removeItem().textContent).toBe("Remove provider");
    });

    it("reports a removal that the daemon rejected", async () => {
      snapshotState.entries = [customEntry];
      featureState.providerRemoval = true;
      patchConfigMock.mockRejectedValue(new Error("config.json is read-only"));
      render();
      await act(async () => {
        removeItem().click();
      });
      expect(showAlertMock).toHaveBeenCalledExactlyOnceWith(
        "Unable to remove provider",
        "config.json is read-only",
      );
      expect(removeItem().disabled).toBe(false);
    });
  });

  it("reports a provider toggle that the daemon rejected", async () => {
    snapshotState.entries = [claudeEntry];
    patchConfigMock.mockRejectedValue(new Error("daemon went away"));
    render();
    const switchEl =
      findRow("Claude provider details").querySelector<HTMLElement>('[role="switch"]');
    await act(async () => {
      switchEl?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    expect(showAlertMock).toHaveBeenCalledExactlyOnceWith(
      "Unable to update provider",
      "daemon went away",
    );
    expect(switchEl?.getAttribute("aria-disabled")).toBeNull();
  });
  describe("installing a catalog provider", () => {
    function installButton(): HTMLElement {
      const button = container?.querySelector<HTMLElement>(
        '[data-testid="catalog-install-gemini"]',
      );
      if (!button) throw new Error("Expected the catalog install button");
      return button;
    }

    it("adds the provider to the config and refreshes its snapshot", async () => {
      snapshotState.entries = [claudeEntry];
      render();

      await act(async () => {
        installButton().dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      });

      expect(patchConfigMock).toHaveBeenCalledWith({
        providers: {
          gemini: {
            extends: "acp",
            label: "Gemini",
            description: "Gemini CLI",
            command: ["gemini", "--acp"],
            env: { GEMINI_HOME: "/tmp" },
          },
        },
      });
      expect(snapshotState.refresh).toHaveBeenCalledWith(["gemini"]);
      expect(installButton().getAttribute("data-installing")).toBe("");
    });

    it("ignores another install while one is in flight", async () => {
      let finish!: () => void;
      patchConfigMock.mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            finish = () => resolve(undefined);
          }),
      );
      snapshotState.entries = [claudeEntry];
      render();

      await act(async () => {
        installButton().dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      });
      expect(installButton().getAttribute("data-installing")).toBe("gemini");
      await act(async () => {
        installButton().dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      });
      expect(patchConfigMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        finish();
      });
      expect(installButton().getAttribute("data-installing")).toBe("");
    });

    it("reports an install that the daemon rejected", async () => {
      patchConfigMock.mockRejectedValueOnce(new Error("config locked"));
      snapshotState.entries = [claudeEntry];
      render();

      await act(async () => {
        installButton().dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      });

      expect(showAlertMock).toHaveBeenCalledWith("Unable to add provider", "config locked");
      expect(snapshotState.refresh).not.toHaveBeenCalled();
    });

    it("is not offered when the host cannot be configured", () => {
      configState.providerConfiguration = false;
      snapshotState.entries = [claudeEntry];
      render();
      expect(container?.querySelector('[data-testid="catalog-install-gemini"]')).toBeNull();
    });
  });
});
