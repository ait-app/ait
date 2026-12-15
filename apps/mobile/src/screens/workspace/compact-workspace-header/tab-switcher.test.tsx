/**
 * @vitest-environment jsdom
 */
import { i18n } from "@/i18n/i18next";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React, { type ReactElement, type ReactNode } from "react";
import { Keyboard } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { CompactWorkspaceHeader, MobileWorkspaceTabSwitcher } from "./index";

interface ComboboxOption {
  id: string;
  label: string;
  description?: string;
}

interface CapturedCombobox {
  options: ComboboxOption[];
  value: string;
  searchable: boolean;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  renderOption: (input: {
    option: ComboboxOption;
    selected: boolean;
    active: boolean;
    onPress: () => void;
  }) => ReactElement;
}

const h = vi.hoisted(() => ({
  combobox: null as unknown,
  profiles: null as unknown,
  descriptors: new Map<string, unknown>(),
  descriptorInputs: [] as unknown[],
  hostBadges: new Map<string, unknown>(),
  activeOptionId: null as string | null,
}));

vi.mock("@/components/ui/combobox", () => ({
  Combobox: (
    props: {
      options: Array<{ id: string; label: string; description?: string }>;
      value: string;
      open: boolean;
      title: string;
      onSelect: (id: string) => void;
      renderOption: (input: {
        option: { id: string; label: string };
        selected: boolean;
        active: boolean;
        onPress: () => void;
      }) => ReactNode;
      footer: ReactNode;
    } & Record<string, unknown>,
  ) => {
    h.combobox = props;
    if (!props.open) return null;
    return (
      <div data-testid="tab-switcher-sheet" aria-label={props.title}>
        {props.options.map((option) => (
          <div key={option.id} data-testid={`option-${option.id}`}>
            {props.renderOption({
              option,
              selected: option.id === props.value,
              active: option.id === h.activeOptionId,
              onPress: () => props.onSelect(option.id),
            })}
          </div>
        ))}
        {props.footer}
      </div>
    );
  },
}));

vi.mock("@/screens/workspace/workspace-tab-trailing-accessory", () => ({
  MobileTabTrailingAccessory: ({
    menuTestIDBase,
    presentationLabel,
    menuEntries,
  }: {
    menuTestIDBase: string;
    presentationLabel: string;
    menuEntries: Array<{
      kind: string;
      key: string;
      testID?: string;
      label?: string;
      disabled?: boolean;
      onSelect?: () => void;
    }>;
  }) => (
    <div data-testid={menuTestIDBase} aria-label={presentationLabel}>
      {menuEntries.map((entry) =>
        entry.kind === "separator" ? (
          <hr key={entry.key} />
        ) : (
          <button
            key={entry.key}
            type="button"
            data-testid={entry.testID}
            disabled={entry.disabled}
            onClick={entry.onSelect}
          >
            {entry.label}
          </button>
        ),
      )}
    </div>
  ),
}));

vi.mock("./terminal-profiles", () => ({
  TabSwitcherTerminalProfiles: (props: Record<string, unknown>) => {
    h.profiles = props;
    return <div data-testid="terminal-profiles" data-disabled={String(props.disabled)} />;
  },
}));

vi.mock("@/panels/register-panels", () => ({ ensurePanelsRegistered: vi.fn() }));

vi.mock("@/panels/panel-registry", () => ({
  getPanelRegistration: (kind: string) =>
    kind === "plugin"
      ? null
      : {
          kind,
          showCloseButton: kind !== "files",
          useDescriptor: (target: unknown, context: { tabId: string }) => {
            h.descriptorInputs.push({ target, context });
            return h.descriptors.get(context.tabId);
          },
        },
}));

vi.mock("@/components/status-ring", () => ({
  StatusRing: () => <span data-testid="status-ring" />,
}));

vi.mock("@/components/headers/compact-header", () => ({
  CompactHeader: ({
    title,
    titleTestID,
    subtitle,
    loading,
    actions,
  }: {
    title: string;
    titleTestID: string;
    subtitle: ReactNode;
    loading: boolean;
    actions: ReactNode;
  }) => (
    <header data-loading={String(loading)}>
      <h1 data-testid={titleTestID}>{title}</h1>
      {subtitle}
      <div data-testid="header-actions">{actions}</div>
    </header>
  ),
}));

vi.mock("@/components/headers/header-toggle-button", () => ({
  HeaderToggleButton: ({
    testID,
    onPress,
    tooltipLabel,
    accessibilityLabel,
    accessibilityState,
    children,
  }: {
    testID: string;
    onPress: () => void;
    tooltipLabel: string;
    accessibilityLabel: string;
    accessibilityState: { expanded: boolean };
    children: ReactNode;
  }) => (
    <button
      type="button"
      data-testid={testID}
      title={tooltipLabel}
      aria-label={accessibilityLabel}
      aria-expanded={accessibilityState.expanded}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));

vi.mock("@/hosts/use-host-badges", () => ({ useHostBadges: () => h.hostBadges }));

vi.mock("@/hosts/host-badge", () => ({
  HostBadge: ({ badge }: { badge: { label: string } }) => (
    <span data-testid="host-badge">{badge.label}</span>
  ),
}));

// The shared icon stub has no PanelRight, which the explorer toggle draws.
vi.mock("lucide-react-native", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("lucide-react-native")),
  PanelRight: () => null,
}));

const SERVER_ID = "server-1";
const WORKSPACE_ID = "ws-1";

function TabGlyph() {
  return <span data-testid="tab-glyph" />;
}

function tab(tabId: string, target: WorkspaceTabTarget): WorkspaceTabDescriptor {
  return { key: tabId, tabId, kind: target.kind, target };
}

function describeTab(
  descriptor: WorkspaceTabDescriptor,
  overrides: Record<string, unknown> = {},
): void {
  h.descriptors.set(descriptor.tabId, {
    label: `${descriptor.tabId} label`,
    subtitle: "",
    tooltip: "",
    titleState: "ready",
    icon: TabGlyph,
    statusBucket: null,
    ...overrides,
  });
}

function makeHandlers() {
  return {
    onSelectSwitcherTab: vi.fn(),
    onCreateDraftTab: vi.fn(),
    onCreateTerminal: vi.fn(),
    onCreateTerminalWithProfile: vi.fn(),
    onCopyResumeCommand: vi.fn(),
    onCopyAgentId: vi.fn(),
    onCopyTerminalId: vi.fn(),
    onCopyFilePath: vi.fn(),
    onReloadAgent: vi.fn(),
    onRenameTab: vi.fn(),
    onCloseTab: vi.fn(),
    onCloseTabsAbove: vi.fn(),
    onCloseTabsBelow: vi.fn(),
    onCloseOtherTabs: vi.fn(),
  };
}

function renderSwitcher(
  tabs: WorkspaceTabDescriptor[],
  options: { activeTabKey?: string; createTerminalDisabled?: boolean } = {},
) {
  for (const descriptor of tabs) {
    if (!h.descriptors.has(descriptor.tabId)) describeTab(descriptor);
  }
  const handlers = makeHandlers();
  render(
    <MobileWorkspaceTabSwitcher
      tabs={tabs}
      activeTabKey={options.activeTabKey ?? tabs[0]?.key ?? ""}
      normalizedServerId={SERVER_ID}
      normalizedWorkspaceId={WORKSPACE_ID}
      createTerminalDisabled={options.createTerminalDisabled ?? false}
      {...handlers}
    />,
  );
  return handlers;
}

function combobox(): CapturedCombobox {
  return h.combobox as CapturedCombobox;
}

function openSwitcher(): void {
  fireEvent.click(screen.getByTestId("workspace-tab-switcher-trigger"));
}

function t(key: string, options?: Record<string, unknown>): string {
  return i18n.t(key, options ?? {});
}

const agent = tab("tab-agent", { kind: "agent", agentId: "agent-1" });
const terminal = tab("tab-terminal", { kind: "terminal", terminalId: "term-1" });
const file = tab("tab-file", { kind: "file", path: "/repo/app/src/main.ts" });
const modifiedTabIds: string[] = [];

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.combobox = null;
  h.profiles = null;
  h.descriptors.clear();
  h.descriptorInputs.length = 0;
  h.hostBadges = new Map();
  h.activeOptionId = null;
});

afterEach(() => {
  cleanup();
  for (const tabId of modifiedTabIds.splice(0)) {
    setPanelInstanceAttributes(
      { serverId: SERVER_ID, workspaceId: WORKSPACE_ID, tabId },
      { modified: false },
    );
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MobileWorkspaceTabSwitcher", () => {
  it("shows the tab count and opens the switcher, dismissing the keyboard first", () => {
    const dismiss = vi.spyOn(Keyboard, "dismiss").mockImplementation(() => undefined);
    renderSwitcher([agent, terminal, file], { activeTabKey: terminal.key });
    const trigger = screen.getByTestId("workspace-tab-switcher-trigger");

    expect(trigger.textContent).toBe("3");
    expect(trigger.getAttribute("aria-label")).toBe(
      t("workspace.tabs.switcher.trigger", { count: 3 }),
    );
    expect(screen.queryByTestId("tab-switcher-sheet")).toBeNull();

    openSwitcher();

    expect(dismiss).toHaveBeenCalledOnce();
    expect(screen.getByTestId("tab-switcher-sheet").getAttribute("aria-label")).toBe(
      t("workspace.tabs.switcher.title"),
    );
    expect(combobox()).toMatchObject({ value: terminal.key, searchable: false, open: true });
  });

  it("gives every kind of tab a searchable fallback label and description", () => {
    const tabs = [
      tab("t-schedule", { kind: "schedule" }),
      tab("t-bot", { kind: "bot" }),
      tab("t-notebook", { kind: "notebook" }),
      tab("t-settings", { kind: "settings" }),
      tab("t-new", { kind: "new_tab" }),
      tab("t-draft", { kind: "draft", draftId: "draft-1" }),
      tab("t-setup", { kind: "setup", workspaceId: WORKSPACE_ID }),
      agent,
      terminal,
      tab("t-browser", { kind: "browser", browserId: "browser-1" }),
      file,
      tab("t-diff", { kind: "working_diff" }),
      tab("t-changes", { kind: "changes_tree" }),
      tab("t-files", { kind: "files" }),
      tab("t-pr", { kind: "pull_request" }),
      tab("t-commit", { kind: "commit_diff", sha: "0123456789abcdef" }),
      tab("t-subagent", {
        kind: "provider_subagent",
        parentAgentId: "agent-1",
        subagentId: "sub-1",
      }),
      tab("t-plugin", {
        kind: "plugin",
        pluginId: "plugin-1",
        panelId: "panel-notes",
        context: "workspace",
      }),
    ];
    renderSwitcher(tabs);

    const agentLabel = t("workspace.tabs.fallback.agent");
    expect(combobox().options.map((option) => [option.label, option.description])).toEqual([
      [t("schedules.product.schedule"), t("schedules.product.schedule")],
      [t("bots.title"), t("bots.title")],
      [t("panels.notebook.label"), t("panels.notebook.label")],
      [t("settings.title"), t("settings.title")],
      [t("workspace.tabs.actions.newTab"), t("workspace.tabs.actions.newTab")],
      [t("workspace.tabs.fallback.newAgent"), t("workspace.tabs.fallback.newAgent")],
      [t("workspace.tabs.fallback.setup"), t("workspace.tabs.fallback.workspaceSetup")],
      [agentLabel, agentLabel],
      [t("workspace.tabs.fallback.terminal"), t("workspace.tabs.fallback.terminal")],
      [t("workspace.tabs.fallback.browser"), t("workspace.tabs.fallback.browser")],
      ["main.ts", "/repo/app/src/main.ts"],
      [t("panels.diff.changesLabel"), t("panels.diff.changesLabel")],
      [t("panels.diff.changesLabel"), t("panels.diff.changesLabel")],
      [t("panels.files.label"), t("panels.files.label")],
      [t("panels.pullRequest.label"), t("panels.pullRequest.label")],
      ["0123456", "0123456"],
      [agentLabel, agentLabel],
      [agentLabel, "panel-notes"],
    ]);
  });

  it("lists each tab with its resolved title and marks the current one", () => {
    describeTab(agent, { label: "Fix login", statusBucket: "running" });
    describeTab(terminal, { titleState: "loading", label: "" });
    describeTab(file, { label: "main.ts" });
    modifiedTabIds.push(file.tabId);
    setPanelInstanceAttributes(
      { serverId: SERVER_ID, workspaceId: WORKSPACE_ID, tabId: file.tabId },
      { modified: true },
    );
    h.activeOptionId = terminal.key;
    renderSwitcher([agent, terminal, file], { activeTabKey: agent.key });
    openSwitcher();
    const option = (descriptor: WorkspaceTabDescriptor) =>
      within(screen.getByTestId(`option-${descriptor.key}`));

    expect(option(agent).getByText("Fix login")).toBeTruthy();
    expect(option(agent).getByRole("progressbar").getAttribute("aria-label")).toBe("Agent running");
    expect(option(terminal).getByText(t("workspace.tabs.loading"))).toBeTruthy();
    expect(option(file).getByLabelText(t("workspace.tabs.modified"))).toBeTruthy();
    expect(option(agent).queryByLabelText(t("workspace.tabs.modified"))).toBeNull();
    // The menu accessory is named after the tab even before its title resolves.
    expect(
      screen.getByTestId(`workspace-tab-menu-${terminal.tabId}`).getAttribute("aria-label"),
    ).toBe(t("workspace.tabs.fallback.terminal"));
    expect(h.descriptorInputs).toContainEqual({
      target: agent.target,
      context: { serverId: SERVER_ID, workspaceId: WORKSPACE_ID, tabId: agent.tabId },
    });
  });

  it("selects the tab whose row is pressed", () => {
    describeTab(file, { label: "main.ts" });
    const handlers = renderSwitcher([agent, file]);
    openSwitcher();

    fireEvent.click(within(screen.getByTestId(`option-${file.key}`)).getByText("main.ts"));

    expect(handlers.onSelectSwitcherTab).toHaveBeenCalledWith(file.key);
  });

  it("offers the tab menu with above and below wording for the vertical list", () => {
    const handlers = renderSwitcher([terminal, agent, file]);
    openSwitcher();
    const base = `workspace-tab-menu-${agent.tabId}`;

    expect(screen.getByTestId(`${base}-close-above`).textContent).toBe(
      t("workspace.tabs.menu.closeAbove"),
    );
    fireEvent.click(screen.getByTestId(`${base}-close-above`));
    expect(handlers.onCloseTabsAbove).toHaveBeenCalledWith(agent.tabId);
    fireEvent.click(screen.getByTestId(`${base}-close-below`));
    expect(handlers.onCloseTabsBelow).toHaveBeenCalledWith(agent.tabId);
    fireEvent.click(screen.getByTestId(`${base}-close-others`));
    expect(handlers.onCloseOtherTabs).toHaveBeenCalledWith(agent.tabId);
    fireEvent.click(screen.getByTestId(`${base}-copy-agent-id`));
    expect(handlers.onCopyAgentId).toHaveBeenCalledWith("agent-1");
    fireEvent.click(screen.getByTestId(`${base}-copy-resume-command`));
    expect(handlers.onCopyResumeCommand).toHaveBeenCalledWith("agent-1");
    fireEvent.click(screen.getByTestId(`${base}-reload-agent`));
    expect(handlers.onReloadAgent).toHaveBeenCalledWith("agent-1");
    fireEvent.click(screen.getByTestId(`${base}-rename`));
    expect(handlers.onRenameTab).toHaveBeenCalledWith(agent);
    fireEvent.click(screen.getByTestId(`${base}-close`));
    expect(handlers.onCloseTab).toHaveBeenCalledWith(agent.tabId);

    fireEvent.click(screen.getByTestId(`workspace-tab-menu-${terminal.tabId}-copy-terminal-id`));
    expect(handlers.onCopyTerminalId).toHaveBeenCalledWith("term-1");
    expect(screen.getByTestId(`workspace-tab-menu-${terminal.tabId}-close-above`)).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByTestId(`workspace-tab-menu-${file.tabId}-close-below`)).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("starts a new agent or terminal from the footer and closes the switcher", () => {
    const handlers = renderSwitcher([agent]);

    openSwitcher();
    fireEvent.click(screen.getByTestId("workspace-tab-switcher-new-agent"));
    expect(handlers.onCreateDraftTab).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("tab-switcher-sheet")).toBeNull();

    openSwitcher();
    fireEvent.click(screen.getByTestId("workspace-tab-switcher-new-terminal"));
    expect(handlers.onCreateTerminal).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("tab-switcher-sheet")).toBeNull();
  });

  it("hands terminal profiles their launcher and lets them dismiss the switcher", () => {
    const handlers = renderSwitcher([agent]);
    openSwitcher();
    const profiles = h.profiles as {
      serverId: string;
      disabled: boolean;
      onCreateTerminalWithProfile: unknown;
      onDismiss: () => void;
    };

    expect(profiles).toMatchObject({
      serverId: SERVER_ID,
      disabled: false,
      onCreateTerminalWithProfile: handlers.onCreateTerminalWithProfile,
    });
    act(() => {
      profiles.onDismiss();
    });
    expect(screen.queryByTestId("tab-switcher-sheet")).toBeNull();
  });

  it("blocks new terminals while one is already being created", () => {
    const handlers = renderSwitcher([agent], { createTerminalDisabled: true });
    openSwitcher();

    expect(screen.getByTestId("terminal-profiles").getAttribute("data-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("workspace-tab-switcher-new-terminal"));
    expect(handlers.onCreateTerminal).not.toHaveBeenCalled();
    expect(screen.getByTestId("tab-switcher-sheet")).toBeTruthy();
  });

  it("renders nothing for an option that no longer matches a tab", () => {
    renderSwitcher([agent]);

    const rendered = render(
      combobox().renderOption({
        option: { id: "tab-closed-meanwhile", label: "Gone" },
        selected: false,
        active: false,
        onPress: vi.fn(),
      }),
    );

    expect(rendered.container.textContent).toBe("");
  });
});

describe("CompactWorkspaceHeader", () => {
  function renderHeader(overrides: { isLoading?: boolean; expanded?: boolean } = {}) {
    const onToggleExplorer = vi.fn();
    render(
      <CompactWorkspaceHeader
        serverId={SERVER_ID}
        isLoading={overrides.isLoading ?? false}
        title="feature-login"
        subtitle="acme/app"
        onToggleExplorer={onToggleExplorer}
        explorerToggleLabel="Open explorer"
        explorerToggleAccessibilityState={{ expanded: overrides.expanded ?? false }}
      >
        <span data-testid="header-child" />
      </CompactWorkspaceHeader>,
    );
    return onToggleExplorer;
  }

  it("shows the workspace, its project and the explorer toggle after its other actions", () => {
    const onToggleExplorer = renderHeader({ expanded: true });

    expect(screen.getByTestId("workspace-header-title").textContent).toBe("feature-login");
    expect(screen.getByTestId("workspace-header-subtitle").textContent).toBe("acme/app");
    expect(screen.queryByTestId("host-badge")).toBeNull();
    const actions = Array.from(screen.getByTestId("header-actions").children).map((child) =>
      child.getAttribute("data-testid"),
    );
    expect(actions).toEqual(["header-child", "workspace-explorer-toggle"]);
    const toggle = screen.getByTestId("workspace-explorer-toggle");
    expect(toggle.getAttribute("aria-label")).toBe("Open explorer");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("title")).toBe(t("workspace.tabs.explorerSidebar.toggle"));

    fireEvent.click(toggle);
    expect(onToggleExplorer).toHaveBeenCalledOnce();
  });

  it("names the host next to the project when the host has a badge", () => {
    h.hostBadges = new Map([[SERVER_ID, { label: "Studio" }]]);
    renderHeader({ isLoading: true });

    expect(screen.getByTestId("host-badge").textContent).toBe("Studio");
    expect(screen.getByText("·")).toBeTruthy();
    expect(screen.getByRole("banner").getAttribute("data-loading")).toBe("true");
  });
});
