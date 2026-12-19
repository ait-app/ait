/**
 * @vitest-environment jsdom
 */
import { i18n } from "@/i18n/i18next";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRouter } from "expo-router";
import React, { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import {
  KeyboardActionDispatcherProvider,
  useKeyboardActionDispatcher,
} from "@/keyboard/keyboard-action-dispatcher-context";
import { setPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import { usePaneContext, usePaneFocus, type PaneContextValue } from "@/panels/pane-context";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import {
  collectAllPanes,
  collectAllTabs,
  findPaneContainingTab,
  selectExplorerSidebarPaneId,
  selectIsExplorerSidebarVisible,
  useWorkspaceLayoutStore,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import { useWorkspaceSetupStore } from "@/stores/workspace-setup-store";
import type { WorkspaceTab, WorkspaceTabTarget } from "@/workspace-tabs/model";
import { WorkspaceScreen } from "./workspace-screen";

type Fn = ReturnType<typeof vi.fn>;

const h = vi.hoisted(() => {
  const captured: Record<string, Record<string, unknown> | undefined> = {};
  return {
    captured,
    paneContexts: new Map<
      string,
      { pane: unknown; focus: unknown; mounts: number; unmounts: number }
    >(),
    isCompact: false,
    supportsSplits: true,
    isElectron: false,
    hasTrafficLights: false,
    hasPullRequest: false,
    composerFullscreen: false,
    supportsSetupObservation: false,
    client: null as unknown,
    isConnected: true,
    snapshot: null as unknown,
    hosts: [] as unknown[],
    settings: {} as Record<string, unknown>,
    recovery: {} as Record<string, unknown>,
    terminals: {} as Record<string, unknown>,
    checkout: {} as Record<string, unknown>,
    rename: {} as Record<string, unknown>,
    desktopHost: null as unknown,
    presentation: { label: "Tab label", titleState: "ready" as "ready" | "loading" },
    runtimeStore: {} as Record<string, unknown>,
    toast: {} as Record<string, unknown>,
    pathOpener: {} as Record<string, unknown>,
    fns: {} as Record<string, unknown>,
  };
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock("@/components/headers/menu-header", () => ({
  SidebarMenuToggle: () => <div data-testid="sidebar-menu-toggle" />,
  MenuHeader: () => <div data-testid="gate-menu-header" />,
}));

vi.mock("@/components/headers/screen-header", () => ({
  ScreenHeader: ({ left, right }: { left: ReactNode; right: ReactNode }) => (
    <div data-testid="screen-header">
      {left}
      {right}
    </div>
  ),
}));

vi.mock("@/components/floating-header", () => ({
  FloatingHeaderLayout: ({
    header,
    floating,
    children,
  }: {
    header: ReactNode;
    floating: boolean;
    children: (inset: number) => ReactNode;
  }) => (
    <div data-testid="floating-header-layout" data-floating={String(floating)}>
      <div data-testid="floating-header-slot">{header}</div>
      {children(48)}
    </div>
  ),
}));

vi.mock("@/agent-stream/top-overlay", () => ({
  supportsStreamTopOverlay: true,
  StreamTopOverlayProvider: ({ value, children }: { value: number; children: ReactNode }) => (
    <div data-testid="stream-top-overlay" data-inset={String(value)}>
      {children}
    </div>
  ),
}));

vi.mock("@/screens/workspace/compact-workspace-header", () => ({
  CompactWorkspaceHeader: (props: { children: ReactNode } & Record<string, unknown>) => {
    h.captured.compactHeader = props;
    return <div data-testid="compact-workspace-header">{props.children}</div>;
  },
  MobileWorkspaceTabSwitcher: (props: Record<string, unknown>) => {
    h.captured.tabSwitcher = props;
    return <div data-testid="mobile-tab-switcher" />;
  },
}));

vi.mock("@/screens/workspace/workspace-header-breadcrumb", () => ({
  WorkspaceHeaderBreadcrumb: (props: {
    project: string;
    workspace: string;
    showProject: boolean;
  }) => (
    <div data-testid="workspace-breadcrumb" data-show-project={String(props.showProject)}>
      {props.project}/{props.workspace}
    </div>
  ),
}));

vi.mock("@/components/import-session-sheet", () => ({
  ImportSessionSheet: (props: Record<string, unknown>) => {
    h.captured.importSheet = props;
    return <div data-testid="import-session-sheet" data-visible={String(props.visible)} />;
  },
}));

vi.mock("@/components/split-container", () => ({
  SplitContainer: (
    props: {
      renderMainHeader: () => ReactNode;
      renderExplorerSidebarHeaderAction: () => ReactNode;
    } & Record<string, unknown>,
  ) => {
    h.captured.splitContainer = props;
    return (
      <div data-testid="split-container">
        {props.renderMainHeader()}
        <div data-testid="explorer-sidebar-header-action">
          {props.renderExplorerSidebarHeaderAction()}
        </div>
      </div>
    );
  },
}));

vi.mock("@/components/ui/floating-panel-portal", () => ({
  FloatingPanelPortalHostNameProvider: ({
    hostName,
    children,
  }: {
    hostName: string;
    children: ReactNode;
  }) => <div data-portal-host-provider={hostName}>{children}</div>,
  FloatingPanelPortalHost: ({ name }: { name: string }) => (
    <div data-testid="floating-panel-portal-host" data-name={name} />
  ),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <div data-testid="loading-spinner" />,
}));

vi.mock("@/constants/layout", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/constants/layout")),
  useIsCompactFormFactor: () => h.isCompact,
  supportsDesktopPaneSplits: () => h.supportsSplits,
}));

vi.mock("@/constants/platform", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/constants/platform")),
  isNative: false,
  isWeb: true,
  getIsElectron: () => h.isElectron,
}));

vi.mock("@/contexts/toast-context", () => ({ useToast: () => h.toast }));

vi.mock("@/desktop/browser/new-tab-requests", () => ({
  useDesktopBrowserNewTabRequests: (input: Record<string, unknown>) => {
    h.captured.browserNewTabRequests = input;
  },
}));

vi.mock("@/desktop/browser/resident-webviews", () => ({
  removeResidentBrowserWebview: (browserId: string) =>
    (h.fns.removeResidentBrowserWebview as (id: string) => void)(browserId),
}));

vi.mock("@/desktop/host", () => ({ getDesktopHost: () => h.desktopHost }));

vi.mock("@/git/diff-document/workspace-cache", () => ({
  DiffDocumentWorkspaceCacheProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/git/workspace-actions", () => ({
  WorkspaceActions: (props: Record<string, unknown>) => {
    h.captured.workspaceActions = props;
    return <div data-testid="workspace-git-actions" />;
  },
}));

vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({
    archiveAgent: (input: unknown) => (h.fns.archiveAgent as (i: unknown) => unknown)(input),
  }),
}));

vi.mock("@/components/use-import-session", () => ({
  useNavigateToImportedAgent: () => h.fns.navigateToImportedAgent,
}));

vi.mock("@/hooks/use-providers-snapshot", () => ({
  prefetchProvidersSnapshot: (...args: unknown[]) =>
    (h.fns.prefetchProvidersSnapshot as (...a: unknown[]) => void)(...args),
}));

vi.mock("@/hooks/use-settings", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/hooks/use-settings")),
  useSettings: (selector: (settings: Record<string, unknown>) => unknown) => selector(h.settings),
}));

vi.mock("@/panels/pull-request", () => ({
  useHasPullRequest: (input: Record<string, unknown>) => {
    h.captured.hasPullRequestInput = input;
    return h.hasPullRequest;
  },
  usePullRequestAutoAdd: (input: Record<string, unknown>) => {
    h.captured.pullRequestAutoAdd = input;
  },
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => h.runtimeStore,
  useHostRuntimeClient: () => h.client,
  useHostRuntimeIsConnected: () => h.isConnected,
  useHostRuntimeSnapshot: () => h.snapshot,
  useHosts: () => h.hosts,
}));

vi.mock("@/screens/workspace/terminals/use-workspace-terminals", () => ({
  useWorkspaceTerminals: (input: Record<string, unknown>) => {
    h.captured.terminalsInput = input;
    return h.terminals;
  },
}));

vi.mock("@/screens/workspace/use-workspace-checkout-status", () => ({
  useWorkspaceCheckoutStatus: (input: Record<string, unknown>) => {
    h.captured.checkoutInput = input;
    return h.checkout;
  },
}));

vi.mock("@/screens/workspace/use-workspace-tab-rename", () => ({
  useWorkspaceTabRename: (input: Record<string, unknown>) => {
    h.captured.renameInput = input;
    return h.rename;
  },
  WorkspaceTabRenameModal: (props: Record<string, unknown>) => {
    h.captured.renameModal = props;
    return <div data-testid="rename-modal" />;
  },
}));

vi.mock("@/screens/workspace/workspace-desktop-tabs-row", () => ({
  WorkspaceDesktopTabsRow: (props: Record<string, unknown>) => {
    h.captured.desktopTabsRow = props;
    return <div data-testid="desktop-tabs-row" />;
  },
}));

vi.mock("@/components/headers/header-toggle-button", () => ({
  HeaderToggleButton: ({
    testID,
    onPress,
    accessibilityLabel,
    accessibilityState,
  }: {
    testID: string;
    onPress: () => void;
    accessibilityLabel: string;
    accessibilityState: { expanded: boolean };
  }) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={accessibilityLabel}
      aria-expanded={accessibilityState.expanded}
      onClick={onPress}
    />
  ),
}));

vi.mock("@/screens/workspace/workspace-header-menu", () => ({
  WorkspaceHeaderMenuDesktop: (props: Record<string, unknown>) => {
    h.captured.headerMenuDesktop = props;
    return <div data-testid="header-menu-desktop" />;
  },
  WorkspaceHeaderMenuMobile: (props: Record<string, unknown>) => {
    h.captured.headerMenuMobile = props;
    return <div data-testid="header-menu-mobile" />;
  },
}));

vi.mock("@/components/sharing/workspace-share-status", () => ({
  WorkspaceShareStatus: (props: Record<string, unknown>) => {
    h.captured.shareStatus = props;
    return <div data-testid="share-status" />;
  },
}));

vi.mock("@/screens/workspace/workspace-scripts-button", () => ({
  WorkspaceScriptsButton: (props: Record<string, unknown>) => {
    h.captured.scriptsButton = props;
    return <div data-testid="scripts-button" />;
  },
}));

vi.mock("@/screens/workspace/workspace-tab-presentation", () => ({
  WorkspaceTabPresentationResolver: ({
    children,
  }: {
    children: (presentation: { label: string; titleState: string }) => ReactNode;
  }) => <>{children(h.presentation)}</>,
}));

vi.mock("@/subagents/use-open-agent-tab-labels", () => ({
  useOpenAgentTabLabels: (input: Record<string, unknown>) => {
    h.captured.openAgentTabLabels = input;
  },
}));

vi.mock("@/terminal/hooks/use-workspace-terminal-session-retention", () => ({
  useWorkspaceTerminalSessionRetention: (input: Record<string, unknown>) => {
    h.captured.terminalRetention = input;
  },
}));

vi.mock("@/utils/client-id", () => ({ getOrCreateClientId: async () => "client-1" }));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: (input: unknown) => (h.fns.confirmDialog as (i: unknown) => unknown)(input),
}));

vi.mock("@/desktop/desktop-window", () => ({
  useHasWindowChromeObstruction: () => h.hasTrafficLights,
}));

vi.mock("@/workspace-recovery/use-workspace-recovery", () => ({
  useWorkspaceRecovery: (input: Record<string, unknown>) => {
    h.captured.recoveryInput = input;
    return h.recovery;
  },
}));

vi.mock("@/workspace/open-in-editor/button", () => ({
  WorkspaceOpenInEditorButton: (props: Record<string, unknown>) => {
    h.captured.openInEditor = props;
    return <div data-testid="open-in-editor" />;
  },
}));

vi.mock("expo-clipboard", () => ({
  setStringAsync: (text: string) => (h.fns.setStringAsync as (t: string) => unknown)(text),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_id: string, feature: string) =>
    feature === "workspaceBots" || h.supportsSetupObservation,
}));

vi.mock("@/assistant-file-links", () => ({
  AssistantFileLinkResolverProvider: (props: { children: ReactNode } & Record<string, unknown>) => {
    h.captured.fileLinkProvider = props;
    return <>{props.children}</>;
  },
  createInlinePathOpener: (input: Record<string, unknown>) => {
    h.captured.pathOpenerInput = input;
    return h.pathOpener;
  },
}));

vi.mock("@/hooks/use-file-explorer-actions", () => ({
  useFileExplorerActions: (input: Record<string, unknown>) => {
    h.captured.fileExplorerActionsInput = input;
    return { revealDirectory: h.fns.revealDirectory };
  },
}));

vi.mock("@/composer/editing-session", () => ({
  WorkspaceComposerEditingSessionsProvider: (
    props: { children: ReactNode } & Record<string, unknown>,
  ) => {
    h.captured.editingSessions = props;
    return <>{props.children}</>;
  },
  ComposerEditingScope: ({ children }: { children: ReactNode }) => <>{children}</>,
  useComposerTabFullscreen: () => h.composerFullscreen,
}));

vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  SheetHostScope: ({ children }: { children: ReactNode }) => (
    <div data-testid="sheet-host-scope">{children}</div>
  ),
}));

vi.mock("@/screens/workspace/sheet-tabs", () => ({
  SheetTabs: (props: Record<string, unknown>) => {
    h.captured.sheetTabs = props;
    return <div data-testid="sheet-tabs" />;
  },
}));

vi.mock("@/components/retained-panel", () => ({
  RetainedPanel: ({ active, children }: { active: boolean; children: ReactNode }) => (
    <div data-testid="retained-panel" data-active={String(active)}>
      {children}
    </div>
  ),
}));

vi.mock("@/performance/native-trace", () => ({
  traceInstant: (...args: unknown[]) => (h.fns.traceInstant as (...a: unknown[]) => void)(...args),
}));

vi.mock("@/panels/register-panels", () => ({ ensurePanelsRegistered: vi.fn() }));

vi.mock("@/panels/panel-registry", () => ({
  getPanelRegistration: (kind: string) => ({ kind, component: ProbePanel, useDescriptor: vi.fn() }),
}));

vi.mock("@/components/appearance-style-boundary", () => ({
  AppearanceStyleBoundary: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/workspace-tabs/launcher", () => ({
  NewTabLauncherProvider: ({ value, children }: { value: unknown; children: ReactNode }) => {
    h.captured.launcher = value as Record<string, unknown>;
    return <>{children}</>;
  },
}));

function ProbePanel() {
  const pane = usePaneContext();
  const focus = usePaneFocus();
  const entry = h.paneContexts.get(pane.tabId) ?? { pane, focus, mounts: 0, unmounts: 0 };
  entry.pane = pane;
  entry.focus = focus;
  h.paneContexts.set(pane.tabId, entry);
  return <div data-testid={`panel-${pane.tabId}`} data-kind={pane.target.kind} />;
}

const SERVER_ID = "server-1";
const WORKSPACE_ID = "ws-1";
const WORKSPACE_KEY = `${SERVER_ID}:${WORKSPACE_ID}`;
const WORKSPACE_DIRECTORY = "/repo/app";
const AGENT_TIMESTAMP = new Date("2026-04-21T10:00:00.000Z");

function makeAgent(input: Partial<Agent> & Pick<Agent, "id">): Agent {
  return {
    serverId: SERVER_ID,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: AGENT_TIMESTAMP,
    updatedAt: AGENT_TIMESTAMP,
    lastUserMessageAt: null,
    lastActivityAt: AGENT_TIMESTAMP,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    runtimeInfo: undefined,
    lastUsage: undefined,
    lastError: null,
    title: "Agent",
    cwd: WORKSPACE_DIRECTORY,
    workspaceId: WORKSPACE_ID,
    model: null,
    features: undefined,
    thinkingOptionId: undefined,
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: null,
    parentAgentId: null,
    labels: {},
    projectPlacement: null,
    ...input,
  };
}

function makeWorkspace(input: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return {
    id: WORKSPACE_ID,
    projectId: "project-1",
    projectDisplayName: "acme/app",
    projectRootPath: WORKSPACE_DIRECTORY,
    workspaceDirectory: WORKSPACE_DIRECTORY,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "feature-login",
    status: "running",
    diffStat: null,
    scripts: [],
    statusEnteredAt: null,
    archivingAt: null,
    ...input,
  };
}

interface MockClient {
  botRequest: Fn;
  scheduleList: Fn;
  updateAgent: Fn;
  refreshAgent: Fn;
  closeItems: Fn;
  fetchWorkspaceSetupStatus: Fn;
  fetchWorkspaceSetupSummary: Fn;
}

function makeClient(): MockClient {
  return {
    botRequest: vi.fn(async () => ({ bot: null })),
    scheduleList: vi.fn(async () => ({ schedules: [], error: null })),
    updateAgent: vi.fn(async () => undefined),
    refreshAgent: vi.fn(async () => undefined),
    closeItems: vi.fn(async () => undefined),
    fetchWorkspaceSetupStatus: vi.fn(async () => ({ workspaceId: WORKSPACE_ID, snapshot: null })),
    fetchWorkspaceSetupSummary: vi.fn(async () => ({ workspaceId: WORKSPACE_ID, summary: null })),
  };
}

function fn(name: string): Fn {
  return h.fns[name] as Fn;
}

function toast(): { show: Fn; error: Fn; copied: Fn } {
  return h.toast as { show: Fn; error: Fn; copied: Fn };
}

function runtimeStore(): {
  retryConnection: Fn;
  prepareWorkspaceAgents: Fn;
  prepareWorkspaceRoute: Fn;
  prepareAgentTimeline: Fn;
  fetchAgentTimeline: Fn;
} {
  return h.runtimeStore as ReturnType<typeof runtimeStore>;
}

function terminals(): {
  createMutation: { isPending: boolean };
  createTerminal: Fn;
  handleScriptTerminalStarted: Fn;
  handleViewScriptTerminal: Fn;
  invalidateTerminals: Fn;
  killMutation: { mutateAsync: Fn };
  knownTerminalIds: string[];
  liveTerminalIds: string[];
  pendingCreateInput: unknown;
  query: { isSuccess: boolean; data: unknown };
  queryKey: readonly unknown[];
  removeTerminalFromCache: Fn;
  standaloneTerminalIds: string[];
} {
  return h.terminals as ReturnType<typeof terminals>;
}

function props<T = Record<string, unknown>>(name: string): T {
  const value = h.captured[name];
  if (!value) throw new Error(`Nothing rendered ${name}`);
  return value as T;
}

function layoutState() {
  return useWorkspaceLayoutStore.getState();
}

function layout(): WorkspaceLayout {
  const value = layoutState().layoutByWorkspace[WORKSPACE_KEY];
  if (!value) throw new Error("Workspace has no layout");
  return value;
}

/** Tabs outside the explorer sidebar, which always keeps its own Files and Changes tabs. */
function allTabs(): WorkspaceTab[] {
  const state = layoutState();
  const value = state.layoutByWorkspace[WORKSPACE_KEY];
  if (!value) return [];
  const explorerPaneId = selectExplorerSidebarPaneId(state, WORKSPACE_KEY);
  return collectAllTabs(value.root).filter(
    (tab) => findPaneContainingTab(value.root, tab.tabId)?.id !== explorerPaneId,
  );
}

function explorerTabs(): WorkspaceTab[] {
  const state = layoutState();
  const value = state.layoutByWorkspace[WORKSPACE_KEY];
  const explorerPaneId = selectExplorerSidebarPaneId(state, WORKSPACE_KEY);
  if (!value || !explorerPaneId) return [];
  return collectAllTabs(value.root).filter(
    (tab) => findPaneContainingTab(value.root, tab.tabId)?.id === explorerPaneId,
  );
}

function mainPanes() {
  const explorerPaneId = selectExplorerSidebarPaneId(layoutState(), WORKSPACE_KEY);
  return collectAllPanes(layout().root).filter((pane) => pane.id !== explorerPaneId);
}

function tabKinds(): string[] {
  return allTabs().map((tab) => tab.target.kind);
}

function tabByKind(kind: WorkspaceTabTarget["kind"]): WorkspaceTab {
  const tab = allTabs().find((entry) => entry.target.kind === kind);
  if (!tab) throw new Error(`No ${kind} tab is open`);
  return tab;
}

function focusedPane() {
  const current = layout();
  const pane = collectAllPanes(current.root).find((entry) => entry.id === current.focusedPaneId);
  if (!pane) throw new Error("No focused pane");
  return pane;
}

function activeTab(): WorkspaceTab | null {
  const pane = focusedPane();
  return allTabs().find((tab) => tab.tabId === pane.focusedTabId) ?? null;
}

function paneOf(tabId: string) {
  const pane = findPaneContainingTab(layout().root, tabId);
  if (!pane) throw new Error(`No pane holds ${tabId}`);
  return pane;
}

function descriptorOf(tab: WorkspaceTab): WorkspaceTabDescriptor {
  return { key: tab.tabId, tabId: tab.tabId, kind: tab.target.kind, target: tab.target };
}

function openTab(target: WorkspaceTabTarget, options: { paneId?: string } = {}): string {
  let tabId: string | null = null;
  act(() => {
    tabId = layoutState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target,
      intent: "reveal",
      placement: options.paneId ? { mode: "pane", paneId: options.paneId } : undefined,
    });
  });
  if (!tabId) throw new Error(`Could not open ${target.kind}`);
  return tabId;
}

function seedAgents(agents: Agent[]): void {
  act(() => {
    useSessionStore
      .getState()
      .setAgents(SERVER_ID, new Map(agents.map((agent) => [agent.id, agent])));
  });
}

function seedTerminals(terminalIds: string[]): void {
  const state = terminals();
  state.knownTerminalIds = terminalIds;
  state.liveTerminalIds = terminalIds;
  state.standaloneTerminalIds = terminalIds;
  state.query = {
    isSuccess: true,
    data: { terminals: terminalIds.map((id) => ({ id, name: id })) },
  };
}

function seedSession(
  input: {
    workspace?: WorkspaceDescriptor | null;
    hydratedWorkspaces?: boolean;
    hydratedAgents?: boolean;
    features?: Record<string, boolean>;
    sessionClient?: DaemonClient | null;
  } = {},
): void {
  const store = useSessionStore.getState();
  store.initializeSession(
    SERVER_ID,
    input.sessionClient === undefined ? (h.client as DaemonClient) : input.sessionClient,
  );
  const workspace = input.workspace === undefined ? makeWorkspace() : input.workspace;
  if (workspace) {
    store.setWorkspaces(SERVER_ID, new Map([[workspace.id, workspace]]));
  }
  store.setHasHydratedWorkspaces(SERVER_ID, input.hydratedWorkspaces ?? true);
  store.setHasHydratedAgents(SERVER_ID, input.hydratedAgents ?? true);
  if (input.features) {
    store.updateSessionServerInfo(SERVER_ID, {
      serverId: SERVER_ID,
      hostname: "studio",
      version: "1.0.0",
      features: input.features,
    } as Parameters<typeof store.updateSessionServerInfo>[1]);
  }
}

const modifiedTabIds: string[] = [];

function markModified(tabId: string, suspendPendingSave?: () => () => void): void {
  modifiedTabIds.push(tabId);
  act(() => {
    setPanelInstanceAttributes(
      { serverId: SERVER_ID, workspaceId: WORKSPACE_ID, tabId },
      { modified: true, suspendPendingSave },
    );
  });
}

let dispatcher: ReturnType<typeof useKeyboardActionDispatcher> | null = null;

function DispatcherProbe() {
  dispatcher = useKeyboardActionDispatcher();
  return null;
}

function dispatch(action: Record<string, unknown> & { id: string }): boolean {
  let handled = false;
  act(() => {
    handled =
      dispatcher?.dispatch({ scope: "workspace", ...action } as KeyboardActionDefinition) ?? false;
  });
  return handled;
}

interface ScreenProps {
  serverId?: string;
  workspaceId?: string;
  isRouteFocused?: boolean;
  recoveryRequested?: boolean;
}

function buildTree(queryClient: QueryClient, screenProps: ScreenProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <KeyboardActionDispatcherProvider>
        <DispatcherProbe />
        <WorkspaceScreen
          serverId={screenProps.serverId ?? SERVER_ID}
          workspaceId={screenProps.workspaceId ?? WORKSPACE_ID}
          isRouteFocused={screenProps.isRouteFocused ?? true}
          recoveryRequested={screenProps.recoveryRequested ?? false}
        />
      </KeyboardActionDispatcherProvider>
    </QueryClientProvider>
  );
}

async function renderScreen(screenProps: ScreenProps = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(buildTree(queryClient, screenProps));
  await act(async () => {
    await useWorkspaceLayoutStore.persist.rehydrate();
  });
  return {
    queryClient,
    rerender: (next: ScreenProps = screenProps) => {
      view.rerender(buildTree(queryClient, next));
    },
    unmount: view.unmount,
  };
}

/** Lets promise chains started by a handler settle inside React's act scope. */
async function settle(run: () => unknown): Promise<void> {
  await act(async () => {
    await run();
  });
}

const router = {
  back: vi.fn(),
  canGoBack: vi.fn(() => false),
  navigate: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  setParams: vi.fn(),
};

const initialSetupState = useWorkspaceSetupStore.getState();
const initialPanelState = usePanelStore.getState();
const initialCreateFlowState = useCreateFlowStore.getState();

beforeEach(() => {
  vi.stubGlobal("React", React);
  void i18n;
  for (const key of Object.keys(h.captured)) delete h.captured[key];
  h.paneContexts.clear();
  h.isCompact = false;
  h.supportsSplits = true;
  h.isElectron = false;
  h.hasTrafficLights = false;
  h.hasPullRequest = false;
  h.composerFullscreen = false;
  h.supportsSetupObservation = false;
  h.client = makeClient();
  h.isConnected = true;
  h.snapshot = {
    connectionStatus: "online",
    lastError: null,
    clientGeneration: 1,
    connectionEpoch: 1,
  };
  h.hosts = [{ serverId: SERVER_ID, label: "Studio" }];
  h.settings = {
    openInSidePane: { chatFiles: false, explorerFiles: false, changes: false },
    pullRequestOpenLocation: "explorer",
  };
  h.recovery = { state: { kind: "idle" }, restore: vi.fn(), retryInspection: vi.fn() };
  h.terminals = {
    createMutation: { isPending: false },
    createTerminal: vi.fn(),
    handleScriptTerminalStarted: vi.fn(),
    handleViewScriptTerminal: vi.fn(),
    invalidateTerminals: vi.fn(),
    killMutation: { mutateAsync: vi.fn(async () => ({ success: true })) },
    knownTerminalIds: [],
    liveTerminalIds: [],
    pendingCreateInput: null,
    query: { isSuccess: true, data: { terminals: [] } },
    queryKey: ["terminals", SERVER_ID, WORKSPACE_DIRECTORY, WORKSPACE_ID],
    removeTerminalFromCache: vi.fn((terminalId: string) => {
      seedTerminals(terminals().liveTerminalIds.filter((id) => id !== terminalId));
    }),
    standaloneTerminalIds: [],
  };
  h.checkout = {
    checkoutQuery: { isError: false, data: { isGit: true, currentBranch: "feature/login" } },
    isCheckoutStatusLoading: false,
  };
  h.rename = {
    handleRenameTab: vi.fn(),
    renamingTab: null,
    handleRenameModalSubmit: vi.fn(),
    handleRenameModalClose: vi.fn(),
  };
  h.desktopHost = null;
  h.presentation = { label: "Tab label", titleState: "ready" };
  h.runtimeStore = {
    retryConnection: vi.fn(),
    prepareWorkspaceAgents: vi.fn(async () => true),
    prepareWorkspaceRoute: vi.fn(async () => "missing"),
    prepareAgentTimeline: vi.fn(async () => undefined),
    fetchAgentTimeline: vi.fn(async () => undefined),
  };
  h.toast = { show: vi.fn(), error: vi.fn(), copied: vi.fn() };
  h.pathOpener = { open: vi.fn(async () => undefined), cancel: vi.fn() };
  h.fns = {
    removeResidentBrowserWebview: vi.fn(),
    archiveAgent: vi.fn(async () => undefined),
    navigateToImportedAgent: vi.fn(),
    prefetchProvidersSnapshot: vi.fn(),
    confirmDialog: vi.fn(async () => true),
    setStringAsync: vi.fn(async () => true),
    revealDirectory: vi.fn(async () => undefined),
    traceInstant: vi.fn(),
  };
  vi.mocked(useRouter).mockReturnValue(router as unknown as ReturnType<typeof useRouter>);
  for (const mock of Object.values(router)) mock.mockClear();
  router.canGoBack.mockReturnValue(false);
  document.title = "";
});

afterEach(() => {
  cleanup();
  dispatcher = null;
  useSessionStore.getState().clearSession(SERVER_ID);
  useWorkspaceLayoutStore.setState({
    layoutMode: "split-panes",
    sheetsByWorkspace: {},
    layoutByWorkspace: {},
    splitSizesByWorkspace: {},
    explorerSidebarWidthByWorkspace: {},
    pinnedAgentIdsByWorkspace: {},
    hiddenAgentIdsByWorkspace: {},
    focusRestorationByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    sidePaneIdByWorkspace: {},
    pullRequestTabAutoOpenedByWorkspace: {},
  });
  useWorkspaceSetupStore.setState(initialSetupState, true);
  usePanelStore.setState(initialPanelState, true);
  useCreateFlowStore.setState(initialCreateFlowState, true);
  for (const tabId of modifiedTabIds.splice(0)) {
    setPanelInstanceAttributes(
      { serverId: SERVER_ID, workspaceId: WORKSPACE_ID, tabId },
      { modified: false },
    );
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type PaneModel = { key: string; paneContextValue: PaneContextValue };

interface TabHandlerProps {
  onNavigateTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => Promise<void>;
  onCopyResumeCommand: (agentId: string) => Promise<void>;
  onCopyAgentId: (agentId: string) => Promise<void>;
  onCopyTerminalId: (terminalId: string) => Promise<void>;
  onCopyFilePath: (path: string) => Promise<void>;
  onReloadAgent: (agentId: string) => Promise<void>;
  onRenameTab: (tab: WorkspaceTabDescriptor) => void;
  onCreateNewTab: (input?: { paneId?: string }) => void;
}

type SplitPosition = "left" | "right" | "top" | "bottom";

interface SplitProps extends TabHandlerProps {
  layout: WorkspaceLayout;
  focusModeEnabled: boolean;
  onExitFocusMode: () => void;
  workspaceKey: string;
  isWorkspaceFocused: boolean;
  uiTabs: WorkspaceTab[];
  hoveredCloseTabKey: string | null;
  setHoveredCloseTabKey: (key: string | null) => void;
  closingTabIds: Set<string>;
  onCloseTabsToLeft: (tabId: string, paneTabs: WorkspaceTabDescriptor[]) => Promise<void>;
  onCloseTabsToRight: (tabId: string, paneTabs: WorkspaceTabDescriptor[]) => Promise<void>;
  onCloseOtherTabs: (tabId: string, paneTabs: WorkspaceTabDescriptor[]) => Promise<void>;
  buildPaneContentModel: (input: { paneId: string; tab: WorkspaceTabDescriptor }) => PaneModel;
  onFocusPane: (paneId: string) => void;
  onSplitPane: (input: { tabId: string; targetPaneId: string; position: SplitPosition }) => void;
  onSplitPaneEmpty: (input: { targetPaneId: string; position: SplitPosition }) => void;
  onMoveTabToPane: (tabId: string, toPaneId: string) => void;
  onSelectTabInPane: (paneId: string, tabId: string) => void;
  onResizeSplit: (groupId: string, sizes: number[]) => void;
  onReorderTabsInPane: (paneId: string, tabIds: string[]) => void;
}

interface HeaderMenuProps {
  serverId: string;
  workspaceId: string;
  currentBranchName: string | null;
  showWorkspaceSetup: boolean;
  importAgentDisabled: boolean;
  copyPathDisabled: boolean;
  onOpenImportSheet: () => void;
  onCopyWorkspacePath: () => Promise<void>;
  onCopyBranchName: () => Promise<void>;
  onOpenSetupTab: () => void;
}

function split(): SplitProps {
  return props<SplitProps>("splitContainer");
}

function headerMenu(): HeaderMenuProps {
  return props<HeaderMenuProps>("headerMenuDesktop");
}

function t(key: string, options?: Record<string, unknown>): string {
  return i18n.t(key, options ?? {});
}

function pressButton(label: string): void {
  fireEvent.click(screen.getByText(label));
}

describe("WorkspaceScreen route gate", () => {
  it("shows the workspace header and split layout once the workspace is ready", async () => {
    seedSession();
    await renderScreen();

    expect(screen.getByTestId("split-container")).toBeTruthy();
    expect(screen.getByTestId("workspace-breadcrumb").textContent).toBe("acme/app/feature-login");
    expect(screen.queryByTestId("gate-menu-header")).toBeNull();
    expect(fn("traceInstant")).toHaveBeenCalledWith("paseo.workspace.mount", {
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  it("traces the unmount of the workspace it mounted", async () => {
    seedSession();
    const view = await renderScreen();

    view.unmount();

    expect(fn("traceInstant")).toHaveBeenLastCalledWith("paseo.workspace.unmount", {
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  it("keeps the workspace on screen while its host reconnects", async () => {
    seedSession();
    h.snapshot = { connectionStatus: "connecting", lastError: null };
    await renderScreen();

    expect(screen.getByTestId("split-container")).toBeTruthy();
    expect(screen.queryByTestId("gate-menu-header")).toBeNull();
  });

  it("offers retry and host settings when the host is offline", async () => {
    seedSession({ workspace: null, hydratedWorkspaces: false });
    h.snapshot = { connectionStatus: "offline", lastError: "socket closed" };
    const { buildSettingsHostRoute } = await import("@/utils/host-routes");
    await renderScreen();

    expect(screen.getByTestId("gate-menu-header")).toBeTruthy();
    expect(screen.queryByTestId("split-container")).toBeNull();
    expect(screen.getByText(t("workspace.route.hostOffline", { hostName: "Studio" }))).toBeTruthy();
    expect(screen.getAllByText("socket closed").length).toBeGreaterThan(0);

    pressButton(t("common.actions.retry"));
    expect(runtimeStore().retryConnection).toHaveBeenCalledWith(SERVER_ID);

    pressButton(t("workspace.route.manageHost"));
    expect(router.push).toHaveBeenCalledWith(buildSettingsHostRoute(SERVER_ID));
  });

  it("falls back to the server id as host name and hides retry while connecting", async () => {
    h.hosts = [{ serverId: SERVER_ID, label: "   " }];
    h.snapshot = null;
    await renderScreen();

    expect(screen.getByText(t("workspace.route.connecting"))).toBeTruthy();
    expect(screen.getByText(SERVER_ID)).toBeTruthy();
    expect(screen.queryByText(t("common.actions.retry"))).toBeNull();
  });

  it("ignores host actions when the route carries no server id", async () => {
    h.snapshot = { connectionStatus: "error", lastError: null };
    await renderScreen({ serverId: "   " });

    pressButton(t("common.actions.retry"));
    pressButton(t("workspace.route.manageHost"));

    expect(runtimeStore().retryConnection).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("asks the host for an unlisted workspace and reports it missing", async () => {
    seedSession({ workspace: null, hydratedWorkspaces: false });
    await renderScreen();

    expect(runtimeStore().prepareWorkspaceRoute).toHaveBeenCalledWith(SERVER_ID, WORKSPACE_ID);
    await waitFor(() => {
      expect(screen.getByText(t("workspace.route.recovery.unavailableTitle"))).toBeTruthy();
    });
    expect(props<{ enabled: boolean }>("recoveryInput").enabled).toBe(false);
  });

  it("shows the loading gate until the host answers for the workspace", async () => {
    seedSession({ workspace: null, hydratedWorkspaces: false });
    runtimeStore().prepareWorkspaceRoute.mockReturnValue(new Promise(() => undefined));
    await renderScreen();

    expect(screen.getByText(t("workspace.route.loading"))).toBeTruthy();
    expect(screen.getByText("Studio")).toBeTruthy();
  });

  it("goes back from a missing workspace when history allows it", async () => {
    seedSession({ workspace: null });
    router.canGoBack.mockReturnValue(true);
    await renderScreen();

    pressButton(t("common.actions.back"));

    expect(router.back).toHaveBeenCalledOnce();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("replaces a missing workspace with the host root when there is no history", async () => {
    seedSession({ workspace: null });
    const { buildHostRootRoute } = await import("@/utils/host-routes");
    await renderScreen();

    pressButton(t("common.actions.back"));

    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith(buildHostRootRoute(SERVER_ID));
  });

  it("reports a failed workspace lookup and retries it on demand", async () => {
    seedSession({ workspace: null, hydratedWorkspaces: false });
    runtimeStore().prepareWorkspaceRoute.mockRejectedValue(new Error("lookup exploded"));
    await renderScreen();

    await waitFor(() => {
      expect(screen.getByText("lookup exploded")).toBeTruthy();
    });
    const callsBeforeRetry = runtimeStore().prepareWorkspaceRoute.mock.calls.length;
    await settle(() => pressButton(t("common.actions.retry")));

    expect(runtimeStore().prepareWorkspaceRoute.mock.calls.length).toBe(callsBeforeRetry + 1);
  });

  it("inspects recovery once the host reports the workspace archived", async () => {
    seedSession({ workspace: null, hydratedWorkspaces: false });
    runtimeStore().prepareWorkspaceRoute.mockResolvedValue("archived");
    const restore = vi.fn();
    h.recovery = {
      state: {
        kind: "recoverable",
        phase: "ready",
        error: null,
        recovery: { kind: "recoverable", action: "unarchive", workspaceName: "feature-login" },
      },
      restore,
      retryInspection: vi.fn(),
    };
    await renderScreen();

    await waitFor(() => {
      expect(props<{ enabled: boolean }>("recoveryInput").enabled).toBe(true);
    });
    expect(screen.getByText(t("workspace.route.recovery.archivedTitle"))).toBeTruthy();
    fireEvent.click(screen.getByTestId("workspace-recovery-action"));
    expect(restore).toHaveBeenCalledOnce();
  });

  it("inspects recovery when the route asks for it and the workspace is gone", async () => {
    seedSession({ workspace: null });
    const retryInspection = vi.fn();
    h.recovery = {
      state: { kind: "inspectionFailed", error: "inspection timed out" },
      restore: vi.fn(),
      retryInspection,
    };
    await renderScreen({ recoveryRequested: true });

    expect(props<{ enabled: boolean }>("recoveryInput")).toMatchObject({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      enabled: true,
    });
    expect(screen.getByText("inspection timed out")).toBeTruthy();
    pressButton(t("common.actions.retry"));
    expect(retryInspection).toHaveBeenCalledOnce();
  });

  it("does not inspect recovery for a workspace that is present", async () => {
    seedSession();
    await renderScreen({ recoveryRequested: true });

    expect(props<{ enabled: boolean }>("recoveryInput").enabled).toBe(false);
  });

  it("asks for a host upgrade when the host cannot inspect recovery", async () => {
    seedSession({ workspace: null });
    h.recovery = {
      state: { kind: "needsHostUpgrade" },
      restore: vi.fn(),
      retryInspection: vi.fn(),
    };
    router.canGoBack.mockReturnValue(true);
    await renderScreen({ recoveryRequested: true });

    expect(screen.getByText(t("workspace.route.needsHostUpgrade"))).toBeTruthy();
    expect(screen.getByText("Studio")).toBeTruthy();
    pressButton(t("common.actions.back"));
    expect(router.back).toHaveBeenCalledOnce();
  });

  it.each([
    {
      name: "the host's reason when the workspace cannot be recovered",
      state: {
        kind: "unavailable",
        recovery: { kind: "unavailable", message: "Branch was deleted" },
      },
      message: "Branch was deleted",
    },
    {
      name: "an update hint for a recovery action this client does not know",
      state: { kind: "unsupportedAction", action: "rebuild" },
      message: "Update Ait to recover this workspace.",
    },
  ])("explains $name", async ({ state, message }) => {
    seedSession({ workspace: null });
    h.recovery = { state, restore: vi.fn(), retryInspection: vi.fn() };
    await renderScreen({ recoveryRequested: true });

    expect(screen.getByText(t("workspace.route.recovery.unavailableTitle"))).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByTestId("workspace-recovery-action")).toBeNull();
  });

  it("offers to retry a restore that failed and shows why it failed", async () => {
    seedSession({ workspace: null });
    const restore = vi.fn();
    h.recovery = {
      state: {
        kind: "recoverable",
        phase: "failed",
        error: "worktree is locked",
        recovery: {
          kind: "recoverable",
          action: "restore",
          workspaceName: "feature-login",
          branch: "feature/login",
        },
      },
      restore,
      retryInspection: vi.fn(),
    };
    await renderScreen({ recoveryRequested: true });

    expect(
      screen.getByText(
        t("workspace.route.recovery.restoreDescription", {
          workspaceName: "feature-login",
          branch: "feature/login",
        }),
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("workspace-recovery-error").textContent).toBe("worktree is locked");
    const action = screen.getByTestId("workspace-recovery-action");
    expect(action.textContent).toBe(t("common.actions.retry"));
    fireEvent.click(action);
    expect(restore).toHaveBeenCalledOnce();
  });

  it("names the restore action for a workspace whose worktree must be rebuilt", async () => {
    seedSession({ workspace: null });
    h.recovery = {
      state: {
        kind: "recoverable",
        phase: "ready",
        error: null,
        recovery: {
          kind: "recoverable",
          action: "restore",
          workspaceName: "feature-login",
          branch: "feature/login",
        },
      },
      restore: vi.fn(),
      retryInspection: vi.fn(),
    };
    await renderScreen({ recoveryRequested: true });

    expect(screen.getByTestId("workspace-recovery-action").textContent).toBe(
      t("workspace.route.recovery.restoreAction"),
    );
    expect(screen.queryByTestId("workspace-recovery-error")).toBeNull();
  });
});

describe("WorkspaceScreen header", () => {
  it("shows a title skeleton while the checkout status loads", async () => {
    seedSession({ workspace: null });
    h.snapshot = { connectionStatus: "online", lastError: null };
    h.recovery = {
      state: {
        kind: "recoverable",
        phase: "restoring",
        error: null,
        recovery: { kind: "recoverable", action: "unarchive", workspaceName: "x" },
      },
      restore: vi.fn(),
      retryInspection: vi.fn(),
    };
    await renderScreen();

    // The gate replaces the screen, so the header never renders its breadcrumb.
    expect(screen.queryByTestId("workspace-breadcrumb")).toBeNull();
    expect(screen.getByText(t("workspace.route.recovery.restoringTitle"))).toBeTruthy();
  });

  it("derives branch and git state from the checkout status", async () => {
    seedSession();
    await renderScreen();

    expect(headerMenu()).toMatchObject({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      currentBranchName: "feature/login",
      importAgentDisabled: false,
      copyPathDisabled: false,
      showWorkspaceSetup: false,
    });
    expect(props<{ showChanges: boolean }>("launcher").showChanges).toBe(true);
    expect(props<{ enabled: boolean; cwd: string }>("hasPullRequestInput")).toMatchObject({
      serverId: SERVER_ID,
      cwd: WORKSPACE_DIRECTORY,
      enabled: true,
    });
    expect(props<{ workspaceKey: string; enabled: boolean }>("pullRequestAutoAdd")).toMatchObject({
      workspaceKey: WORKSPACE_KEY,
      enabled: true,
    });
  });

  it("treats a failed checkout status as a non-git workspace without a branch", async () => {
    seedSession();
    h.checkout = {
      checkoutQuery: { isError: true, data: undefined },
      isCheckoutStatusLoading: false,
    };
    await renderScreen();

    expect(headerMenu().currentBranchName).toBeNull();
    expect(props<{ showChanges: boolean }>("launcher").showChanges).toBe(false);
    expect(props<{ enabled: boolean }>("hasPullRequestInput").enabled).toBe(false);
    expect(screen.getByTestId("workspace-breadcrumb")).toBeTruthy();
  });

  it("keeps the branch empty while the checkout status is pending", async () => {
    seedSession();
    h.checkout = {
      checkoutQuery: { isError: false, data: undefined },
      isCheckoutStatusLoading: true,
    };
    await renderScreen();

    expect(headerMenu().currentBranchName).toBeNull();
    expect(props<{ showChanges: boolean }>("launcher").showChanges).toBe(false);
  });

  it("drops the repeated project name when it matches the workspace name", async () => {
    seedSession({ workspace: makeWorkspace({ name: "Acme/App" }) });
    await renderScreen();

    expect(screen.getByTestId("workspace-breadcrumb").getAttribute("data-show-project")).toBe(
      "false",
    );
  });

  it("copies the workspace path and the branch name from the header menu", async () => {
    seedSession();
    await renderScreen();

    await settle(() => headerMenu().onCopyWorkspacePath());
    expect(fn("setStringAsync")).toHaveBeenLastCalledWith(WORKSPACE_DIRECTORY);
    expect(toast().copied).toHaveBeenLastCalledWith(
      t("workspace.header.toasts.workspacePathCopiedLabel"),
    );

    await settle(() => headerMenu().onCopyBranchName());
    expect(fn("setStringAsync")).toHaveBeenLastCalledWith("feature/login");
    expect(toast().copied).toHaveBeenLastCalledWith(
      t("workspace.header.toasts.branchNameCopiedLabel"),
    );
  });

  it("reports a clipboard failure instead of claiming the copy succeeded", async () => {
    seedSession();
    fn("setStringAsync").mockRejectedValue(new Error("denied"));
    await renderScreen();

    await settle(() => headerMenu().onCopyWorkspacePath());

    expect(toast().copied).not.toHaveBeenCalled();
    expect(toast().error).toHaveBeenCalledWith(t("workspace.tabs.toasts.copyFailed"));
  });

  it("explains why the path and branch cannot be copied when they are unknown", async () => {
    seedSession({ workspace: makeWorkspace({ workspaceDirectory: "" }) });
    h.checkout = {
      checkoutQuery: { isError: false, data: { isGit: true, currentBranch: "HEAD" } },
      isCheckoutStatusLoading: false,
    };
    await renderScreen();

    expect(headerMenu()).toMatchObject({ copyPathDisabled: true, importAgentDisabled: true });
    await settle(() => headerMenu().onCopyWorkspacePath());
    expect(toast().error).toHaveBeenLastCalledWith(
      t("workspace.header.toasts.workspacePathUnavailable"),
    );
    await settle(() => headerMenu().onCopyBranchName());
    expect(toast().error).toHaveBeenLastCalledWith(
      t("workspace.header.toasts.branchNameUnavailable"),
    );
    expect(fn("setStringAsync")).not.toHaveBeenCalled();
  });

  it("shows the share status for the session in view and keeps it for other tabs", async () => {
    seedSession();
    seedAgents([makeAgent({ id: "agent-a" })]);
    seedTerminals(["term-1"]);
    await renderScreen();
    openTab({ kind: "agent", agentId: "agent-a" });

    const header = screen.getByTestId("screen-header");
    expect(header.contains(screen.getByTestId("share-status"))).toBe(true);
    expect(props("shareStatus")).toEqual({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      agentId: "agent-a",
    });

    openTab({ kind: "terminal", terminalId: "term-1" });
    expect(props("shareStatus")).toMatchObject({ workspaceId: WORKSPACE_ID, agentId: null });
  });

  it("opens the import sheet from the header menu and closes it again", async () => {
    seedSession();
    await renderScreen();
    expect(screen.getByTestId("import-session-sheet").getAttribute("data-visible")).toBe("false");

    act(() => {
      headerMenu().onOpenImportSheet();
    });
    expect(screen.getByTestId("import-session-sheet").getAttribute("data-visible")).toBe("true");
    expect(props("importSheet")).toMatchObject({
      serverId: SERVER_ID,
      cwd: WORKSPACE_DIRECTORY,
      workspaceId: WORKSPACE_ID,
    });

    act(() => {
      props<{ onClose: () => void }>("importSheet").onClose();
    });
    expect(screen.getByTestId("import-session-sheet").getAttribute("data-visible")).toBe("false");
  });

  it("opens an imported agent as a focused tab in this workspace", async () => {
    seedSession();
    seedAgents([makeAgent({ id: "agent-imported" })]);
    await renderScreen();
    openTab({ kind: "notebook" });

    act(() => {
      props<{ onImportedAgent: (agentId: string) => void }>("importSheet").onImportedAgent(
        "agent-imported",
      );
    });

    expect(activeTab()?.target).toEqual({ kind: "agent", agentId: "agent-imported" });
    expect(props("importSheet").onImported).toBe(fn("navigateToImportedAgent"));
  });

  it("opens the setup tab from the header menu", async () => {
    seedSession();
    await renderScreen();

    act(() => {
      headerMenu().onOpenSetupTab();
    });

    expect(activeTab()?.target).toEqual({ kind: "setup", workspaceId: WORKSPACE_ID });
  });

  it("shows the scripts button only for workspaces that define scripts", async () => {
    seedSession();
    const view = await renderScreen();
    expect(screen.queryByTestId("scripts-button")).toBeNull();

    const scripts = [
      {
        scriptName: "dev",
        type: "script",
        hostname: "dev",
        port: null,
        lifecycle: "stopped",
        health: null,
        exitCode: null,
        terminalId: null,
      },
    ] as WorkspaceDescriptor["scripts"];
    act(() => {
      useSessionStore
        .getState()
        .setWorkspaces(SERVER_ID, new Map([[WORKSPACE_ID, makeWorkspace({ scripts })]]));
    });
    view.rerender();

    expect(screen.getByTestId("scripts-button")).toBeTruthy();
    expect(props("scriptsButton")).toMatchObject({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      scripts,
      onScriptTerminalStarted: terminals().handleScriptTerminalStarted,
      onViewTerminal: terminals().handleViewScriptTerminal,
    });
  });

  it("points the editor button at the active file tab", async () => {
    seedSession();
    await renderScreen();
    expect(props("openInEditor")).toMatchObject({ cwd: WORKSPACE_DIRECTORY, activeFile: null });

    openTab({ kind: "file", path: "/repo/app/src/main.ts", lineStart: 12, lineEnd: 14 });

    expect(props("openInEditor").activeFile).toEqual({
      path: "/repo/app/src/main.ts",
      lineStart: 12,
      lineEnd: 14,
    });
  });

  it("toggles the explorer sidebar from the header button", async () => {
    seedSession();
    await renderScreen();
    const toggle = () => screen.getByTestId("workspace-explorer-toggle");
    expect(toggle().getAttribute("aria-label")).toBe(t("workspace.tabs.explorerSidebar.open"));
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle());

    expect(toggle().getAttribute("aria-label")).toBe(t("workspace.tabs.explorerSidebar.close"));
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("moves the explorer toggle into the sidebar when traffic lights own the corner", async () => {
    seedSession();
    h.hasTrafficLights = true;
    await renderScreen();
    const header = screen.getByTestId("screen-header");
    const sidebarAction = screen.getByTestId("explorer-sidebar-header-action");
    expect(sidebarAction.querySelector("[data-testid='workspace-explorer-toggle']")).toBeTruthy();
    expect(header.querySelector("[data-testid='workspace-explorer-toggle']")).toBeTruthy();

    fireEvent.click(sidebarAction.querySelector("button") as HTMLElement);

    // Once open, only the sidebar's own toggle remains.
    expect(header.querySelector("[data-testid='workspace-explorer-toggle']")).toBeNull();
    expect(
      screen
        .getByTestId("explorer-sidebar-header-action")
        .querySelector("button")
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("hides the screen header in desktop focus mode and lets the split container exit it", async () => {
    seedSession();
    await renderScreen();
    expect(screen.getByTestId("screen-header")).toBeTruthy();

    expect(dispatch({ id: "workspace.focus.toggle" })).toBe(true);

    expect(screen.queryByTestId("screen-header")).toBeNull();
    expect(split().focusModeEnabled).toBe(true);

    act(() => {
      split().onExitFocusMode();
    });
    expect(screen.getByTestId("screen-header")).toBeTruthy();
    expect(split().focusModeEnabled).toBe(false);
  });
});

describe("WorkspaceScreen host synchronisation", () => {
  it("prefetches the provider snapshot for hosts that support it", async () => {
    seedSession({ features: { providersSnapshot: true } });
    await renderScreen();

    expect(fn("prefetchProvidersSnapshot")).toHaveBeenCalledWith(SERVER_ID, h.client, {
      cwd: WORKSPACE_DIRECTORY,
    });
  });

  it("does not prefetch providers for hosts without the snapshot feature", async () => {
    seedSession();
    await renderScreen();

    expect(fn("prefetchProvidersSnapshot")).not.toHaveBeenCalled();
  });

  it("loads the workspace agents itself when the directory has not hydrated them", async () => {
    seedSession({ hydratedAgents: false, features: { workspaceTargetRead: true } });
    await renderScreen();

    await waitFor(() => {
      expect(runtimeStore().prepareWorkspaceAgents).toHaveBeenCalledWith(SERVER_ID, WORKSPACE_ID);
    });
  });

  it("leaves agent loading to the directory once agents are hydrated", async () => {
    seedSession({ features: { workspaceTargetRead: true } });
    await renderScreen();

    expect(runtimeStore().prepareWorkspaceAgents).not.toHaveBeenCalled();
  });

  it("requests the setup snapshot, or only its summary on hosts that push setup progress", async () => {
    seedSession();
    await renderScreen();
    const client = h.client as MockClient;
    expect(client.fetchWorkspaceSetupStatus).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(client.fetchWorkspaceSetupSummary).not.toHaveBeenCalled();
  });

  it("requests only the setup summary on hosts that observe setup", async () => {
    seedSession();
    h.supportsSetupObservation = true;
    await renderScreen();
    const client = h.client as MockClient;

    expect(client.fetchWorkspaceSetupSummary).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(client.fetchWorkspaceSetupStatus).not.toHaveBeenCalled();
  });

  it("surfaces a failed setup once as a background tab", async () => {
    seedSession();
    seedAgents([makeAgent({ id: "agent-a" })]);
    await renderScreen();

    act(() => {
      useWorkspaceSetupStore.getState().upsertSummary({
        serverId: SERVER_ID,
        payload: { workspaceId: WORKSPACE_ID, status: "failed", hasCommands: true },
      });
    });

    expect(tabKinds()).toEqual(["agent", "setup"]);
    expect(activeTab()?.target.kind).toBe("agent");
    expect(headerMenu().showWorkspaceSetup).toBe(true);

    await settle(() => split().onCloseTab(tabByKind("setup").tabId));
    expect(tabKinds()).toEqual(["agent"]);
  });

  it("opens the setup tab on the command-center action only while setup is visible", async () => {
    seedSession();
    await renderScreen();
    expect(dispatch({ id: "workspace.setup.show" })).toBe(false);

    act(() => {
      useWorkspaceSetupStore.getState().upsertSummary({
        serverId: SERVER_ID,
        payload: { workspaceId: WORKSPACE_ID, status: "running", hasCommands: true },
      });
    });

    expect(dispatch({ id: "workspace.setup.show" })).toBe(true);
    expect(activeTab()?.target).toEqual({ kind: "setup", workspaceId: WORKSPACE_ID });
  });

  it("opens a tab for every root agent of the workspace and focuses the session on it", async () => {
    seedSession();
    seedAgents([
      makeAgent({ id: "agent-a" }),
      makeAgent({ id: "agent-elsewhere", workspaceId: "ws-other" }),
    ]);
    await renderScreen();

    expect(allTabs().map((tab) => tab.target)).toEqual([{ kind: "agent", agentId: "agent-a" }]);
    expect(useSessionStore.getState().sessions[SERVER_ID]?.focusedAgentId).toBe("agent-a");
    expect(runtimeStore().prepareAgentTimeline).toHaveBeenCalledWith(SERVER_ID, "agent-a");
  });

  it("tracks the focused terminal and clears focus when the screen unmounts", async () => {
    seedSession();
    seedTerminals(["term-1"]);
    const view = await renderScreen();

    expect(allTabs().map((tab) => tab.target)).toEqual([
      { kind: "terminal", terminalId: "term-1" },
    ]);
    expect(useSessionStore.getState().sessions[SERVER_ID]?.focusedTerminalId).toBe("term-1");
    expect(useSessionStore.getState().sessions[SERVER_ID]?.focusedAgentId).toBeNull();

    view.unmount();
    expect(useSessionStore.getState().sessions[SERVER_ID]?.focusedTerminalId).toBeNull();
  });

  it("does not claim session focus for a background workspace", async () => {
    seedSession();
    seedAgents([makeAgent({ id: "agent-a" })]);
    act(() => {
      layoutState().openTab({
        workspaceKey: WORKSPACE_KEY,
        target: { kind: "agent", agentId: "agent-a" },
        intent: "reveal",
      });
    });
    await renderScreen({ isRouteFocused: false });

    expect(useSessionStore.getState().sessions[SERVER_ID]?.focusedAgentId).toBeNull();
    expect(runtimeStore().prepareAgentTimeline).not.toHaveBeenCalled();
    expect(props<{ visible: boolean }>("importSheet").visible).toBe(false);
  });

  it("publishes the visible agents to timeline sync and withdraws them on unmount", async () => {
    seedSession();
    seedAgents([makeAgent({ id: "agent-a" })]);
    const replaceVisibleAgentIds = vi.fn();
    act(() => {
      useSessionStore.getState().setViewedTimelineSync(SERVER_ID, {
        replaceVisibleAgentIds,
      } as unknown as Parameters<
        ReturnType<typeof useSessionStore.getState>["setViewedTimelineSync"]
      >[1]);
    });
    const view = await renderScreen();

    expect(replaceVisibleAgentIds).toHaveBeenLastCalledWith(WORKSPACE_KEY, ["agent-a"]);

    view.unmount();
    expect(replaceVisibleAgentIds).toHaveBeenLastCalledWith(WORKSPACE_KEY, []);
  });

  it("keeps a draft tab alive while its agent is still being created", async () => {
    seedSession();
    await renderScreen();
    const draftTabId = openTab({ kind: "draft", draftId: "draft-1" });
    act(() => {
      useCreateFlowStore.getState().setPending({
        draftId: "draft-1",
        serverId: SERVER_ID,
        agentId: null,
        clientMessageId: "message-1",
        text: "hello",
        timestamp: 1,
      });
    });

    expect(allTabs().map((tab) => tab.tabId)).toContain(draftTabId);
  });

  it.each([
    { label: "  Fix login  ", titleState: "ready" as const, expected: "Fix login" },
    { label: "   ", titleState: "ready" as const, expected: "workspace.tabs.fallback.workspace" },
    { label: "Fix login", titleState: "loading" as const, expected: "workspace.tabs.loading" },
  ])("names the document after the active tab ($titleState, '$label')", async (input) => {
    seedSession();
    seedAgents([makeAgent({ id: "agent-a" })]);
    h.presentation = { label: input.label, titleState: input.titleState };
    await renderScreen();

    expect(document.title).toBe(
      input.expected.startsWith("workspace.") ? t(input.expected) : input.expected,
    );
  });

  it("falls back to the workspace title while the route names no workspace", async () => {
    document.title = "previous";
    await renderScreen({ workspaceId: "   " });

    expect(document.title).toBe(t("workspace.tabs.fallback.workspace"));
  });

  it("leaves the document title alone for a background workspace", async () => {
    seedSession();
    document.title = "other workspace";
    await renderScreen({ isRouteFocused: false });

    expect(document.title).toBe("other workspace");
  });

  it("tells the desktop host which browser tab the workspace has focused", async () => {
    seedSession();
    h.isElectron = true;
    const setWorkspaceActiveBrowser = vi.fn();
    h.desktopHost = { browser: { setWorkspaceActiveBrowser } };
    await renderScreen();
    expect(setWorkspaceActiveBrowser).toHaveBeenLastCalledWith({
      workspaceId: WORKSPACE_ID,
      browserId: null,
    });

    expect(dispatch({ id: "workspace.browser.new" })).toBe(true);

    const browserTab = tabByKind("browser");
    expect(setWorkspaceActiveBrowser).toHaveBeenLastCalledWith({
      workspaceId: WORKSPACE_ID,
      browserId: (browserTab.target as { browserId: string }).browserId,
    });
  });

  it("never talks to the desktop host outside Electron", async () => {
    seedSession();
    const setWorkspaceActiveBrowser = vi.fn();
    h.desktopHost = { browser: { setWorkspaceActiveBrowser } };
    await renderScreen();

    expect(dispatch({ id: "workspace.browser.new" })).toBe(true);

    expect(setWorkspaceActiveBrowser).not.toHaveBeenCalled();
    expect(tabKinds()).not.toContain("browser");
  });
});

function agentTab(agentId: string): WorkspaceTab {
  const tab = allTabs().find(
    (entry) => entry.target.kind === "agent" && entry.target.agentId === agentId,
  );
  if (!tab) throw new Error(`No tab for ${agentId}`);
  return tab;
}

function focusTab(tabId: string): void {
  act(() => {
    layoutState().focusTab(WORKSPACE_KEY, tabId);
  });
}

function isExplorerVisible(): boolean {
  return selectIsExplorerSidebarVisible(layoutState(), WORKSPACE_KEY);
}

async function renderWithAgents(agentIds: string[], screenProps: ScreenProps = {}) {
  seedSession();
  seedAgents(agentIds.map((id) => makeAgent({ id })));
  return renderScreen(screenProps);
}

describe("WorkspaceScreen keyboard actions", () => {
  it("opens a new agent draft, a terminal and the launcher tab", async () => {
    await renderWithAgents(["agent-a"]);

    expect(dispatch({ id: "workspace.agent.new" })).toBe(true);
    expect(activeTab()?.target.kind).toBe("draft");

    expect(dispatch({ id: "workspace.terminal.new" })).toBe(true);
    expect(terminals().createTerminal).toHaveBeenCalledWith({ destination: { kind: "open" } });

    const paneId = focusedPane().id;
    expect(dispatch({ id: "workspace.tab.menu.open" })).toBe(true);
    expect(activeTab()?.target).toEqual({ kind: "new_tab" });
    expect(paneOf(activeTab()?.tabId ?? "").id).toBe(paneId);
  });

  it("navigates tabs by index and wraps relative navigation", async () => {
    await renderWithAgents(["agent-a", "agent-b", "agent-c"]);
    const order = allTabs().map((tab) => tab.tabId);
    expect(order).toHaveLength(3);

    dispatch({ id: "workspace.tab.navigate-index", index: 3 });
    expect(activeTab()?.tabId).toBe(order[2]);

    dispatch({ id: "workspace.tab.navigate-relative", delta: 1 });
    expect(activeTab()?.tabId).toBe(order[0]);

    dispatch({ id: "workspace.tab.navigate-relative", delta: -1 });
    expect(activeTab()?.tabId).toBe(order[2]);

    // An index past the last tab keeps the current tab.
    expect(dispatch({ id: "workspace.tab.navigate-index", index: 9 })).toBe(true);
    expect(activeTab()?.tabId).toBe(order[2]);
  });

  it("closes the current tab", async () => {
    await renderWithAgents(["agent-a"]);
    const tabId = openTab({ kind: "notebook" });

    await settle(() => dispatch({ id: "workspace.tab.close-current" }));

    expect(allTabs().map((tab) => tab.tabId)).not.toContain(tabId);
  });

  it("opens supporting views in the explorer sidebar", async () => {
    await renderWithAgents(["agent-a"]);
    expect(isExplorerVisible()).toBe(false);

    dispatch({ id: "workspace.tab.open", target: "changes", placement: "supporting" });
    expect(isExplorerVisible()).toBe(true);
    const explorerPaneId = selectExplorerSidebarPaneId(layoutState(), WORKSPACE_KEY) ?? "";
    const explorerFocus = () =>
      explorerTabs().find(
        (tab) =>
          tab.tabId ===
          collectAllPanes(layout().root).find((pane) => pane.id === explorerPaneId)?.focusedTabId,
      )?.target.kind;
    expect(explorerFocus()).toBe("changes_tree");

    dispatch({ id: "workspace.tab.open", target: "files", placement: "supporting" });
    expect(explorerFocus()).toBe("files");

    dispatch({ id: "workspace.tab.open", target: "pull-request", placement: "supporting" });
    expect(explorerFocus()).toBe("pull_request");
    expect(tabKinds()).toEqual(["agent"]);
  });

  it("opens the pull request in the main pane when settings ask for it", async () => {
    h.settings = { ...h.settings, pullRequestOpenLocation: "main" };
    await renderWithAgents(["agent-a"]);

    dispatch({ id: "workspace.tab.open", target: "pull-request", placement: "supporting" });

    expect(activeTab()?.target).toEqual({ kind: "pull_request" });
    expect(isExplorerVisible()).toBe(false);
  });

  it("opens a panel beside the focused pane or inside it", async () => {
    await renderWithAgents(["agent-a"]);
    const mainPaneId = focusedPane().id;

    dispatch({ id: "workspace.tab.open", target: "pull-request", placement: "side-pane" });
    const sidePaneId = layoutState().sidePaneIdByWorkspace[WORKSPACE_KEY];
    expect(sidePaneId).toBeTruthy();
    expect(paneOf(tabByKind("pull_request").tabId).id).toBe(sidePaneId);

    act(() => {
      layoutState().focusPane(WORKSPACE_KEY, mainPaneId);
    });
    await settle(() => split().onCloseTab(tabByKind("pull_request").tabId));
    dispatch({ id: "workspace.tab.open", target: "pull-request", placement: "focused-pane" });
    expect(paneOf(tabByKind("pull_request").tabId).id).toBe(mainPaneId);
  });

  it("acts on the current tab's metadata", async () => {
    await renderWithAgents(["agent-a"]);
    const tab = agentTab("agent-a");

    dispatch({ id: "workspace.tab.rename-current" });
    expect((h.rename as { handleRenameTab: Fn }).handleRenameTab).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: tab.tabId, target: tab.target }),
    );

    await settle(() => dispatch({ id: "workspace.tab.copy-id" }));
    expect(fn("setStringAsync")).toHaveBeenLastCalledWith("agent-a");
    expect(toast().copied).toHaveBeenLastCalledWith(t("workspace.tabs.toasts.agentIdCopiedLabel"));

    await settle(() => dispatch({ id: "workspace.tab.reload-current" }));
    expect((h.client as MockClient).refreshAgent).toHaveBeenCalledWith("agent-a");

    await settle(() => dispatch({ id: "workspace.tab.copy-resume-command" }));
    expect(toast().error).toHaveBeenLastCalledWith(t("workspace.tabs.toasts.resumeIdUnavailable"));
  });

  it("copies the terminal id and file paths of the current tab", async () => {
    seedSession();
    seedTerminals(["term-1"]);
    await renderScreen();

    await settle(() => dispatch({ id: "workspace.tab.copy-id" }));
    expect(fn("setStringAsync")).toHaveBeenLastCalledWith("term-1");
    expect(toast().copied).toHaveBeenLastCalledWith(
      t("workspace.tabs.toasts.terminalIdCopiedLabel"),
    );
    // Reloading and resume commands only apply to agents.
    expect(dispatch({ id: "workspace.tab.reload-current" })).toBe(true);
    expect(dispatch({ id: "workspace.tab.copy-resume-command" })).toBe(true);
    expect((h.client as MockClient).refreshAgent).not.toHaveBeenCalled();

    openTab({ kind: "file", path: "/repo/app/src/main.ts" });
    await settle(() => dispatch({ id: "workspace.tab.copy-relative-path" }));
    expect(fn("setStringAsync")).toHaveBeenLastCalledWith("src/main.ts");
    await settle(() => dispatch({ id: "workspace.tab.copy-absolute-path" }));
    expect(fn("setStringAsync")).toHaveBeenLastCalledWith("/repo/app/src/main.ts");
    expect(toast().copied).toHaveBeenLastCalledWith(t("workspace.tabs.toasts.filePathCopiedLabel"));
  });

  it("closes tabs around the current one after confirmation", async () => {
    await renderWithAgents(["agent-a", "agent-b", "agent-c"]);
    const [first, second, third] = allTabs();
    focusTab(second.tabId);

    await settle(() => dispatch({ id: "workspace.tab.close-left" }));
    expect(fn("confirmDialog")).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: t("workspace.tabs.confirmations.closeTabsLeftTitle"),
        message: t("workspace.tabs.confirmations.bulk.agents", { agents: 1 }),
        destructive: true,
      }),
    );
    expect(allTabs().map((tab) => tab.tabId)).toEqual([second.tabId, third.tabId]);
    expect((h.client as MockClient).closeItems).toHaveBeenLastCalledWith({
      agentIds: [(first.target as { agentId: string }).agentId],
      terminalIds: [],
    });

    await settle(() => dispatch({ id: "workspace.tab.close-right" }));
    expect(fn("confirmDialog")).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: t("workspace.tabs.confirmations.closeTabsRightTitle") }),
    );
    expect(allTabs().map((tab) => tab.tabId)).toEqual([second.tabId]);
  });

  it("closes every other tab of the pane", async () => {
    await renderWithAgents(["agent-a", "agent-b"]);
    const keep = openTab({ kind: "notebook" });

    await settle(() => dispatch({ id: "workspace.tab.close-others" }));

    expect(fn("confirmDialog")).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: t("workspace.tabs.confirmations.closeOtherTabsTitle") }),
    );
    expect(allTabs().map((tab) => tab.tabId)).toEqual([keep]);
  });

  it("splits, focuses, moves tabs between and closes panes", async () => {
    await renderWithAgents(["agent-a", "agent-b"]);
    const leftPaneId = focusedPane().id;

    expect(dispatch({ id: "workspace.pane.split.right" })).toBe(true);
    expect(mainPanes()).toHaveLength(2);
    const rightPaneId = mainPanes().find((pane) => pane.id !== leftPaneId)?.id ?? "";

    act(() => {
      layoutState().focusPane(WORKSPACE_KEY, leftPaneId);
    });
    dispatch({ id: "workspace.pane.focus.right" });
    expect(layout().focusedPaneId).toBe(rightPaneId);
    dispatch({ id: "workspace.pane.focus.left" });
    expect(layout().focusedPaneId).toBe(leftPaneId);
    // No pane above: focus stays put.
    dispatch({ id: "workspace.pane.focus.up" });
    expect(layout().focusedPaneId).toBe(leftPaneId);

    const movedTabId = activeTab()?.tabId ?? "";
    dispatch({ id: "workspace.pane.move-tab.right" });
    expect(paneOf(movedTabId).id).toBe(rightPaneId);

    act(() => {
      layoutState().focusPane(WORKSPACE_KEY, rightPaneId);
    });
    await settle(() => dispatch({ id: "workspace.pane.close" }));
    expect(fn("confirmDialog")).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: t("workspace.tabs.confirmations.closePaneTitle") }),
    );
    expect(mainPanes().map((pane) => pane.id)).toEqual([leftPaneId]);
  });

  it("splits downward and keeps the pane when its close is declined", async () => {
    await renderWithAgents(["agent-a"]);
    dispatch({ id: "workspace.pane.split.down" });
    expect(mainPanes()).toHaveLength(2);
    const topPaneId = mainPanes().find((pane) => pane.tabIds.length > 0)?.id ?? "";
    act(() => {
      layoutState().focusPane(WORKSPACE_KEY, topPaneId);
    });
    dispatch({ id: "workspace.pane.focus.down" });
    expect(layout().focusedPaneId).not.toBe(topPaneId);
    dispatch({ id: "workspace.pane.focus.up" });
    expect(layout().focusedPaneId).toBe(topPaneId);

    fn("confirmDialog").mockResolvedValue(false);
    await settle(() => dispatch({ id: "workspace.pane.close" }));

    expect(mainPanes()).toHaveLength(2);
    expect(tabKinds()).toContain("agent");
  });

  it("refuses to close the last visible pane without asking", async () => {
    await renderWithAgents(["agent-a"]);

    await settle(() => dispatch({ id: "workspace.pane.close" }));

    expect(fn("confirmDialog")).not.toHaveBeenCalled();
    expect(tabKinds()).toEqual(["agent"]);
  });

  it("toggles the explorer alone or together with the agent list", async () => {
    await renderWithAgents(["agent-a"]);

    dispatch({ id: "sidebar.toggle.right" });
    expect(isExplorerVisible()).toBe(true);

    // Something is showing, so toggling both collapses everything.
    dispatch({ id: "sidebar.toggle.both" });
    expect(isExplorerVisible()).toBe(false);
    expect(usePanelStore.getState().desktop.agentListOpen).toBe(false);

    dispatch({ id: "sidebar.toggle.both" });
    expect(isExplorerVisible()).toBe(true);
    expect(usePanelStore.getState().desktop.agentListOpen).toBe(true);
  });

  it("opens launcher targets directly from their shortcuts", async () => {
    h.isElectron = true;
    await renderWithAgents(["agent-a"]);
    const paneId = focusedPane().id;

    dispatch({ id: "workspace.tab.target.agent" });
    expect(activeTab()?.target.kind).toBe("draft");
    dispatch({ id: "workspace.tab.target.browser" });
    expect(activeTab()?.target.kind).toBe("browser");
    expect(paneOf(activeTab()?.tabId ?? "").id).toBe(paneId);

    dispatch({ id: "workspace.tab.target.files" });
    expect(isExplorerVisible()).toBe(true);
    dispatch({ id: "sidebar.toggle.right" });
    dispatch({ id: "workspace.tab.target.changes" });
    expect(isExplorerVisible()).toBe(true);
  });

  it("does not open Changes for a workspace that is not a git checkout", async () => {
    h.checkout = {
      checkoutQuery: { isError: false, data: { isGit: false, currentBranch: null } },
      isCheckoutStatusLoading: false,
    };
    await renderWithAgents(["agent-a"]);

    expect(dispatch({ id: "workspace.tab.target.changes" })).toBe(true);

    expect(isExplorerVisible()).toBe(false);
  });

  it("ignores workspace shortcuts while the route is in the background", async () => {
    await renderWithAgents(["agent-a"], { isRouteFocused: false });

    expect(dispatch({ id: "workspace.agent.new" })).toBe(false);
    expect(dispatch({ id: "sidebar.toggle.right" })).toBe(false);
  });
});

describe("WorkspaceScreen closing tabs", () => {
  it("archives a root agent when its tab closes", async () => {
    await renderWithAgents(["agent-a", "agent-b"]);
    const tab = agentTab("agent-a");

    await settle(() => split().onCloseTab(tab.tabId));

    expect((h.client as MockClient).scheduleList).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
    });
    expect(fn("confirmDialog")).not.toHaveBeenCalled();
    expect(fn("archiveAgent")).toHaveBeenCalledWith({ serverId: SERVER_ID, agentId: "agent-a" });
    expect(allTabs().map((entry) => entry.target)).toEqual([{ kind: "agent", agentId: "agent-b" }]);
  });

  it("asks before archiving a running agent and keeps it when declined", async () => {
    seedSession();
    seedAgents([makeAgent({ id: "agent-a", status: "running" })]);
    fn("confirmDialog").mockResolvedValue(false);
    await renderScreen();

    await settle(() => split().onCloseTab(agentTab("agent-a").tabId));

    expect(fn("confirmDialog")).toHaveBeenCalledWith(
      expect.objectContaining({
        title: t("workspace.tabs.confirmations.archiveRunningAgentTitle"),
        confirmLabel: t("workspace.tabs.confirmations.archive"),
      }),
    );
    expect(fn("archiveAgent")).not.toHaveBeenCalled();
    expect(tabKinds()).toEqual(["agent"]);

    fn("confirmDialog").mockResolvedValue(true);
    await settle(() => split().onCloseTab(agentTab("agent-a").tabId));
    expect(fn("archiveAgent")).toHaveBeenCalledWith({ serverId: SERVER_ID, agentId: "agent-a" });
  });

  it("refuses to close an agent that a schedule still targets", async () => {
    await renderWithAgents(["agent-a"]);
    (h.client as MockClient).scheduleList.mockResolvedValue({
      error: null,
      schedules: [{ status: "active", target: { type: "agent", agentId: "agent-a" } }],
    });

    await settle(() => split().onCloseTab(agentTab("agent-a").tabId));

    expect(toast().error).toHaveBeenCalledWith(
      t("workspace.tabs.toasts.scheduledAgentCloseBlocked"),
    );
    expect(fn("archiveAgent")).not.toHaveBeenCalled();
    expect(tabKinds()).toEqual(["agent"]);
  });

  it("keeps the agent tab when schedules cannot be checked", async () => {
    await renderWithAgents(["agent-a"]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    (h.client as MockClient).scheduleList.mockResolvedValue({ error: "boom", schedules: [] });

    await settle(() => split().onCloseTab(agentTab("agent-a").tabId));

    expect(toast().error).toHaveBeenCalledWith(
      t("workspace.tabs.toasts.scheduledAgentCheckFailed"),
    );
    expect(fn("archiveAgent")).not.toHaveBeenCalled();
    expect(tabKinds()).toEqual(["agent"]);
  });

  it("keeps the agent tab when the host client is gone", async () => {
    const view = await renderWithAgents(["agent-a"]);
    h.client = null;
    openTab({ kind: "notebook" });
    view.rerender();

    await settle(() => split().onCloseTab(agentTab("agent-a").tabId));

    expect(toast().error).toHaveBeenCalledWith(
      t("workspace.tabs.toasts.scheduledAgentCheckFailed"),
    );
    expect(tabKinds()).toContain("agent");
  });

  it("only detaches a subagent tab instead of archiving the subagent", async () => {
    const { getOpenAgentTabLabel } = await import("@ait/protocol/agent-labels");
    seedSession();
    seedAgents([
      makeAgent({ id: "agent-parent" }),
      makeAgent({ id: "agent-child", parentAgentId: "agent-parent" }),
    ]);
    await renderScreen();
    const childTabId = openTab({ kind: "agent", agentId: "agent-child" });

    await settle(() => split().onCloseTab(childTabId));

    expect((h.client as MockClient).updateAgent).toHaveBeenCalledWith("agent-child", {
      labels: { [getOpenAgentTabLabel("client-1")]: "false" },
    });
    expect((h.client as MockClient).scheduleList).not.toHaveBeenCalled();
    expect(fn("archiveAgent")).not.toHaveBeenCalled();
    expect(allTabs().map((tab) => tab.tabId)).not.toContain(childTabId);
  });

  it("keeps a subagent tab when detaching it fails", async () => {
    seedSession();
    seedAgents([
      makeAgent({ id: "agent-parent" }),
      makeAgent({ id: "agent-child", parentAgentId: "agent-parent" }),
    ]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    (h.client as MockClient).updateAgent.mockRejectedValue(new Error("offline"));
    await renderScreen();
    const childTabId = openTab({ kind: "agent", agentId: "agent-child" });

    await settle(() => split().onCloseTab(childTabId));

    expect(toast().error).toHaveBeenCalledWith(t("workspace.tabs.toasts.failedToCloseAgent"));
    expect(allTabs().map((tab) => tab.tabId)).toContain(childTabId);
  });

  it("reports a missing session client when detaching a subagent", async () => {
    seedSession({ sessionClient: null });
    seedAgents([
      makeAgent({ id: "agent-parent" }),
      makeAgent({ id: "agent-child", parentAgentId: "agent-parent" }),
    ]);
    await renderScreen();
    const childTabId = openTab({ kind: "agent", agentId: "agent-child" });

    await settle(() => split().onCloseTab(childTabId));

    expect(toast().error).toHaveBeenCalledWith(t("common.errors.daemonClientUnavailable"));
    expect(allTabs().map((tab) => tab.tabId)).toContain(childTabId);
  });

  it("kills a terminal only after the user confirms closing its tab", async () => {
    seedSession();
    seedTerminals(["term-1"]);
    fn("confirmDialog").mockResolvedValue(false);
    await renderScreen();
    const tabId = tabByKind("terminal").tabId;

    await settle(() => split().onCloseTab(tabId));
    expect(fn("confirmDialog")).toHaveBeenCalledWith(
      expect.objectContaining({ title: t("workspace.tabs.confirmations.closeTerminalTitle") }),
    );
    expect(terminals().killMutation.mutateAsync).not.toHaveBeenCalled();
    expect(tabKinds()).toEqual(["terminal"]);

    fn("confirmDialog").mockResolvedValue(true);
    await settle(() => split().onCloseTab(tabId));
    expect(terminals().removeTerminalFromCache).toHaveBeenCalledWith("term-1");
    expect(terminals().killMutation.mutateAsync).toHaveBeenCalledWith("term-1");
    expect(tabKinds()).not.toContain("terminal");
    expect(terminals().invalidateTerminals).not.toHaveBeenCalled();
  });

  it("refreshes the terminal list when killing a closed terminal fails", async () => {
    seedSession();
    seedTerminals(["term-1"]);
    terminals().killMutation.mutateAsync.mockRejectedValue(new Error("kill failed"));
    await renderScreen();

    await settle(() => split().onCloseTab(tabByKind("terminal").tabId));

    expect(terminals().invalidateTerminals).toHaveBeenCalledOnce();
  });

  it("runs one close at a time per tab and marks it as closing meanwhile", async () => {
    seedSession();
    seedTerminals(["term-1"]);
    let resolveConfirm: (confirmed: boolean) => void = () => undefined;
    fn("confirmDialog").mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveConfirm = resolve;
      }),
    );
    await renderScreen();
    const tabId = tabByKind("terminal").tabId;

    let firstClose: Promise<void> = Promise.resolve();
    await settle(() => {
      firstClose = split().onCloseTab(tabId);
    });
    await settle(() => split().onCloseTab(tabId));

    expect(fn("confirmDialog")).toHaveBeenCalledOnce();
    expect(split().closingTabIds.has(tabId)).toBe(true);

    await settle(async () => {
      resolveConfirm(false);
      await firstClose;
    });
    expect(split().closingTabIds.has(tabId)).toBe(false);
  });

  it("asks before discarding a modified tab and resumes its save when declined", async () => {
    await renderWithAgents(["agent-a"]);
    const tabId = openTab({ kind: "file", path: "/repo/app/notes.md" });
    const resume = vi.fn();
    const suspendPendingSave = vi.fn(() => resume);
    markModified(tabId, suspendPendingSave);
    fn("confirmDialog").mockResolvedValue(false);

    await settle(() => split().onCloseTab(tabId));

    expect(suspendPendingSave).toHaveBeenCalledOnce();
    expect(fn("confirmDialog")).toHaveBeenCalledWith(
      expect.objectContaining({
        title: t("workspace.tabs.confirmations.unsavedTitle"),
        confirmLabel: t("workspace.tabs.confirmations.closeWithoutSaving"),
      }),
    );
    expect(resume).toHaveBeenCalledOnce();
    expect(allTabs().map((tab) => tab.tabId)).toContain(tabId);

    fn("confirmDialog").mockResolvedValue(true);
    await settle(() => split().onCloseTab(tabId));
    expect(resume).toHaveBeenCalledOnce();
    expect(allTabs().map((tab) => tab.tabId)).not.toContain(tabId);
  });

  it("ignores close requests for tabs that are not open", async () => {
    await renderWithAgents(["agent-a"]);

    await settle(() => split().onCloseTab("tab-that-does-not-exist"));

    expect(fn("confirmDialog")).not.toHaveBeenCalled();
    expect(tabKinds()).toEqual(["agent"]);
  });

  it("unregisters a browser when its tab closes", async () => {
    h.isElectron = true;
    const unregisterWorkspaceBrowser = vi.fn();
    h.desktopHost = { browser: { unregisterWorkspaceBrowser } };
    await renderWithAgents(["agent-a"]);
    dispatch({ id: "workspace.browser.new" });
    const browserTab = tabByKind("browser");
    const { browserId } = browserTab.target as { browserId: string };

    await settle(() => split().onCloseTab(browserTab.tabId));

    expect(fn("removeResidentBrowserWebview")).toHaveBeenCalledWith(browserId);
    expect(unregisterWorkspaceBrowser).toHaveBeenCalledWith(browserId);
    expect(tabKinds()).toEqual(["agent"]);
  });
});

describe("WorkspaceScreen bulk close", () => {
  async function renderMixedPane() {
    seedSession();
    seedTerminals(["term-1"]);
    seedAgents([
      makeAgent({ id: "agent-a" }),
      makeAgent({ id: "agent-child", parentAgentId: "agent-a" }),
    ]);
    const view = await renderScreen();
    const childTabId = openTab({ kind: "agent", agentId: "agent-child" });
    const fileTabId = openTab({ kind: "file", path: "/repo/app/notes.md" });
    const keepTabId = openTab({ kind: "notebook" });
    return { view, childTabId, fileTabId, keepTabId };
  }

  function paneDescriptors(): WorkspaceTabDescriptor[] {
    return allTabs().map(descriptorOf);
  }

  it("closes agents, terminals and plain tabs together after one confirmation", async () => {
    const { getOpenAgentTabLabel } = await import("@ait/protocol/agent-labels");
    const { fileTabId, keepTabId } = await renderMixedPane();
    markModified(fileTabId);

    await settle(() => split().onCloseOtherTabs(keepTabId, paneDescriptors()));

    expect(fn("confirmDialog")).toHaveBeenCalledOnce();
    expect(fn("confirmDialog")).toHaveBeenCalledWith(
      expect.objectContaining({
        title: t("workspace.tabs.confirmations.closeOtherTabsTitle"),
        message: `${t("workspace.tabs.confirmations.bulk.all", {
          agents: 1,
          terminals: 1,
          tabs: 2,
        })}\n\n${t("workspace.tabs.confirmations.bulkUnsaved", { count: 1 })}`,
      }),
    );
    const client = h.client as MockClient;
    expect(client.closeItems).toHaveBeenCalledWith({
      agentIds: ["agent-a"],
      terminalIds: ["term-1"],
    });
    expect(client.updateAgent).toHaveBeenCalledWith("agent-child", {
      labels: { [getOpenAgentTabLabel("client-1")]: "false" },
    });
    expect(terminals().removeTerminalFromCache).toHaveBeenCalledWith("term-1");
    expect(allTabs().map((tab) => tab.tabId)).toEqual([keepTabId]);
  });

  it("closes nothing when the confirmation is declined", async () => {
    const { keepTabId } = await renderMixedPane();
    const before = allTabs().map((tab) => tab.tabId);
    fn("confirmDialog").mockResolvedValue(false);

    await settle(() => split().onCloseOtherTabs(keepTabId, paneDescriptors()));

    expect((h.client as MockClient).closeItems).not.toHaveBeenCalled();
    expect(allTabs().map((tab) => tab.tabId)).toEqual(before);
  });

  it("refuses a bulk close that would archive a scheduled agent", async () => {
    const { keepTabId } = await renderMixedPane();
    (h.client as MockClient).scheduleList.mockResolvedValue({
      error: null,
      schedules: [{ status: "paused", target: { type: "agent", agentId: "agent-a" } }],
    });

    await settle(() => split().onCloseOtherTabs(keepTabId, paneDescriptors()));

    expect(toast().error).toHaveBeenCalledWith(
      t("workspace.tabs.toasts.scheduledAgentCloseBlocked"),
    );
    expect(fn("confirmDialog")).not.toHaveBeenCalled();
    expect(tabKinds()).toContain("terminal");
  });

  it("stops a bulk close when schedules cannot be checked", async () => {
    const { keepTabId } = await renderMixedPane();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    (h.client as MockClient).scheduleList.mockRejectedValue(new Error("offline"));

    await settle(() => split().onCloseOtherTabs(keepTabId, paneDescriptors()));

    expect(fn("confirmDialog")).not.toHaveBeenCalled();
    expect(toast().error).toHaveBeenCalledWith(
      t("workspace.tabs.toasts.scheduledAgentCheckFailed"),
    );
  });

  it("refreshes terminals when the host rejects the bulk close", async () => {
    const { keepTabId } = await renderMixedPane();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    (h.client as MockClient).closeItems.mockRejectedValue(new Error("rejected"));

    await settle(() => split().onCloseOtherTabs(keepTabId, paneDescriptors()));

    expect(terminals().invalidateTerminals).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "[WorkspaceScreen] Failed to bulk close tabs from close other tabs",
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });

  it("closes tabs on either side of a pane tab and ignores unknown anchors", async () => {
    await renderWithAgents(["agent-a"]);
    const notebook = openTab({ kind: "notebook" });
    const schedule = openTab({ kind: "schedule" });
    const descriptors = paneDescriptors();

    await settle(() => split().onCloseTabsToLeft("missing-tab", descriptors));
    await settle(() => split().onCloseTabsToRight("missing-tab", descriptors));
    expect(fn("confirmDialog")).not.toHaveBeenCalled();

    // Nothing sits to the left of the first tab, so nothing is asked.
    await settle(() => split().onCloseTabsToLeft(descriptors[0].tabId, descriptors));
    expect(fn("confirmDialog")).not.toHaveBeenCalled();

    await settle(() => split().onCloseTabsToRight(notebook, descriptors));
    expect(fn("confirmDialog")).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: t("workspace.tabs.confirmations.bulk.tabs", { tabs: 1 }),
      }),
    );
    expect(allTabs().map((tab) => tab.tabId)).not.toContain(schedule);

    await settle(() => split().onCloseTabsToLeft(notebook, paneDescriptors()));
    expect(allTabs().map((tab) => tab.tabId)).toEqual([notebook]);
  });
});

describe("WorkspaceScreen tab actions", () => {
  it("copies the resume command of an agent with a provider session", async () => {
    seedSession();
    seedAgents([
      makeAgent({
        id: "agent-a",
        provider: "claude",
        runtimeInfo: { sessionId: "session-123" } as Agent["runtimeInfo"],
      }),
    ]);
    await renderScreen();

    await settle(() => split().onCopyResumeCommand("agent-a"));

    const command = fn("setStringAsync").mock.calls.at(-1)?.[0] as string;
    expect(command).toContain("session-123");
    expect(toast().copied).toHaveBeenLastCalledWith(
      t("workspace.tabs.toasts.resumeCommandCopiedLabel"),
    );
  });

  it("explains when no resume command exists for the provider", async () => {
    seedSession();
    seedAgents([
      makeAgent({
        id: "agent-a",
        provider: "provider-without-resume" as Agent["provider"],
        persistence: { sessionId: "session-123" } as Agent["persistence"],
      }),
    ]);
    await renderScreen();

    await settle(() => split().onCopyResumeCommand("agent-a"));

    expect(toast().error).toHaveBeenCalledWith(t("workspace.tabs.toasts.resumeCommandUnavailable"));
    expect(fn("setStringAsync")).not.toHaveBeenCalled();
  });

  it("ignores copy requests without an id", async () => {
    await renderWithAgents(["agent-a"]);

    await settle(async () => {
      await split().onCopyAgentId("");
      await split().onCopyTerminalId("");
      await split().onCopyFilePath("");
      await split().onCopyResumeCommand("");
    });

    expect(fn("setStringAsync")).not.toHaveBeenCalled();
    expect(toast().error).not.toHaveBeenCalled();
  });

  it("reloads an agent from its current timeline cursor", async () => {
    await renderWithAgents(["agent-a"]);
    act(() => {
      useSessionStore
        .getState()
        .setAgentTimelineCursor(
          SERVER_ID,
          new Map([["agent-a", { epoch: "epoch-1", startSeq: 1, endSeq: 9 }]]),
        );
    });

    await settle(() => split().onReloadAgent("agent-a"));

    expect(toast().show).toHaveBeenCalledWith(t("workspace.tabs.toasts.reloadingAgent"), {
      durationMs: null,
    });
    expect((h.client as MockClient).refreshAgent).toHaveBeenCalledWith("agent-a");
    expect(runtimeStore().fetchAgentTimeline).toHaveBeenCalledWith(SERVER_ID, "agent-a", {
      direction: "tail",
      projection: "projected",
      cursor: { epoch: "epoch-1", seq: 9 },
    });
    expect(toast().show).toHaveBeenLastCalledWith(t("workspace.tabs.toasts.reloadedAgent"), {
      variant: "success",
    });
  });

  it("reports a failed reload with the host's reason", async () => {
    await renderWithAgents(["agent-a"]);
    (h.client as MockClient).refreshAgent.mockRejectedValueOnce(new Error("agent is busy"));
    await settle(() => split().onReloadAgent("agent-a"));
    expect(toast().error).toHaveBeenLastCalledWith("agent is busy");

    (h.client as MockClient).refreshAgent.mockRejectedValueOnce("unexpected");
    await settle(() => split().onReloadAgent("agent-a"));
    expect(toast().error).toHaveBeenLastCalledWith(t("workspace.tabs.toasts.failedToReloadAgent"));
    expect(runtimeStore().fetchAgentTimeline).not.toHaveBeenCalled();
  });

  it("does not reload while the host is disconnected", async () => {
    h.isConnected = false;
    await renderWithAgents(["agent-a"]);

    await settle(() => split().onReloadAgent("agent-a"));

    expect(toast().error).toHaveBeenCalledWith(t("workspace.terminal.hostDisconnected"));
    expect((h.client as MockClient).refreshAgent).not.toHaveBeenCalled();
  });

  it("forwards pane layout edits from the split container to the layout", async () => {
    await renderWithAgents(["agent-a", "agent-b"]);
    const [first, second] = allTabs();
    const leftPaneId = focusedPane().id;

    act(() => {
      split().onNavigateTab(first.tabId);
    });
    expect(activeTab()?.tabId).toBe(first.tabId);

    act(() => {
      split().onReorderTabsInPane(leftPaneId, [second.tabId, first.tabId]);
    });
    expect(focusedPane().tabIds).toEqual([second.tabId, first.tabId]);

    act(() => {
      split().onSplitPane({ tabId: second.tabId, targetPaneId: leftPaneId, position: "right" });
    });
    const rightPaneId = paneOf(second.tabId).id;
    expect(rightPaneId).not.toBe(leftPaneId);

    act(() => {
      split().onFocusPane(leftPaneId);
    });
    expect(layout().focusedPaneId).toBe(leftPaneId);

    act(() => {
      split().onMoveTabToPane(first.tabId, rightPaneId);
    });
    expect(paneOf(first.tabId).id).toBe(rightPaneId);

    act(() => {
      split().onSelectTabInPane(rightPaneId, second.tabId);
    });
    expect(paneOf(second.tabId).focusedTabId).toBe(second.tabId);

    act(() => {
      split().onSplitPaneEmpty({ targetPaneId: rightPaneId, position: "bottom" });
    });
    expect(mainPanes().length).toBeGreaterThanOrEqual(2);

    act(() => {
      split().onResizeSplit("group-1", [0.3, 0.7]);
    });
    expect(layoutState().splitSizesByWorkspace[WORKSPACE_KEY]?.["group-1"]).toEqual([0.3, 0.7]);

    act(() => {
      split().onCreateNewTab({ paneId: rightPaneId });
    });
    expect(paneOf(tabByKind("new_tab").tabId).id).toBe(rightPaneId);
  });

  it("tracks which close button is hovered for the split container", async () => {
    await renderWithAgents(["agent-a"]);
    const tab = openTab({ kind: "notebook" });

    act(() => {
      split().setHoveredCloseTabKey(tab);
    });
    expect(split().hoveredCloseTabKey).toBe(tab);

    await settle(() => split().onCloseTab(tab));
    expect(split().hoveredCloseTabKey).toBeNull();
  });
});

function sheets() {
  return layoutState().sheetsByWorkspace[WORKSPACE_KEY] ?? [];
}

function tabById(tabId: string): WorkspaceTab {
  const tab = collectAllTabs(layout().root).find((entry) => entry.tabId === tabId);
  if (!tab) throw new Error(`No tab ${tabId}`);
  return tab;
}

function paneContext(tabId: string): PaneContextValue {
  const entry = h.paneContexts.get(tabId);
  if (!entry) throw new Error(`Panel ${tabId} never rendered`);
  return entry.pane as PaneContextValue;
}

function paneFocus(tabId: string): { isPaneFocused: boolean } {
  const entry = h.paneContexts.get(tabId);
  if (!entry) throw new Error(`Panel ${tabId} never rendered`);
  return entry.focus as { isPaneFocused: boolean };
}

function desktopPaneContext(tabId: string, paneId = paneOf(tabId).id): PaneContextValue {
  return split().buildPaneContentModel({ paneId, tab: descriptorOf(tabById(tabId)) })
    .paneContextValue;
}

describe("WorkspaceScreen pane content", () => {
  it("opens child tabs in the pane the request came from", async () => {
    await renderWithAgents(["agent-a"]);
    const agent = agentTab("agent-a");
    act(() => {
      split().onSplitPaneEmpty({ targetPaneId: paneOf(agent.tabId).id, position: "right" });
    });
    const agentPaneId = paneOf(agent.tabId).id;
    expect(layout().focusedPaneId).not.toBe(agentPaneId);
    const context = desktopPaneContext(agent.tabId);
    expect(context).toMatchObject({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      host: "main",
      tabId: agent.tabId,
      fileNavigationRevision: 0,
    });
    expect(context.openTargetToSide).toBeUndefined();

    act(() => {
      context.openTab({ kind: "notebook" });
    });

    const notebook = tabByKind("notebook");
    expect(paneOf(notebook.tabId).id).toBe(agentPaneId);
    expect(activeTab()?.tabId).toBe(notebook.tabId);
  });

  it("reuses the preview tab for tree selections and counts each navigation", async () => {
    await renderWithAgents(["agent-a"]);
    const context = desktopPaneContext(agentTab("agent-a").tabId);

    act(() => {
      context.openPreferredTarget({ kind: "file", path: "/repo/app/a.ts" }, "explorerFiles");
    });
    const previewTabId = tabByKind("file").tabId;
    expect(desktopPaneContext(previewTabId).fileNavigationRevision).toBe(1);

    act(() => {
      desktopPaneContext(agentTab("agent-a").tabId).openPreferredTarget(
        { kind: "file", path: "/repo/app/b.ts" },
        "explorerFiles",
      );
    });
    expect(allTabs().filter((tab) => tab.target.kind === "file")).toHaveLength(1);
    expect(tabById(previewTabId).target).toEqual({ kind: "file", path: "/repo/app/b.ts" });
    expect(desktopPaneContext(previewTabId).fileNavigationRevision).toBe(2);

    act(() => {
      desktopPaneContext(agentTab("agent-a").tabId).openPreferredTarget(
        { kind: "working_diff" },
        "diffs",
      );
    });
    expect(activeTab()?.target.kind).toBe("working_diff");
  });

  it("lets explorer panels open a target beside the main pane", async () => {
    await renderWithAgents(["agent-a"]);
    dispatch({ id: "sidebar.toggle.right" });
    const explorerPaneId = selectExplorerSidebarPaneId(layoutState(), WORKSPACE_KEY) ?? "";
    const filesTab = explorerTabs().find((tab) => tab.target.kind === "files");
    const context = desktopPaneContext(filesTab?.tabId ?? "", explorerPaneId);
    expect(context.host).toBe("explorer");

    act(() => {
      context.openTargetToSide?.({ kind: "file", path: "/repo/app/a.ts" });
    });

    const fileTab = tabByKind("file");
    expect(paneOf(fileTab.tabId).id).toBe(layoutState().sidePaneIdByWorkspace[WORKSPACE_KEY]);
    expect(desktopPaneContext(fileTab.tabId).fileNavigationRevision).toBe(1);

    act(() => {
      context.openTargetToSide?.({ kind: "notebook" });
    });
    expect(paneOf(tabByKind("notebook").tabId).id).toBe(
      layoutState().sidePaneIdByWorkspace[WORKSPACE_KEY],
    );
  });

  it("retargets, annotates and closes the tab a panel lives in", async () => {
    await renderWithAgents(["agent-a"]);
    const tabId = openTab({ kind: "draft", draftId: "draft-1" });

    act(() => {
      desktopPaneContext(tabId).setCurrentTabState({ scrollTop: 12 });
    });
    expect(tabById(tabId).state).toEqual({ scrollTop: 12 });

    act(() => {
      desktopPaneContext(tabId).retargetCurrentTab({ kind: "notebook" });
    });
    expect(tabKinds()).toEqual(["agent", "notebook"]);
    const retargetedTabId = tabByKind("notebook").tabId;
    expect(activeTab()?.tabId).toBe(retargetedTabId);

    act(() => {
      desktopPaneContext(retargetedTabId).openImportSheet();
    });
    expect(props<{ visible: boolean }>("importSheet").visible).toBe(true);

    await settle(() => desktopPaneContext(retargetedTabId).closeCurrentTab());
    expect(tabKinds()).toEqual(["agent"]);
  });

  it("opens files requested by a panel according to their disposition", async () => {
    await renderWithAgents(["agent-a"]);
    const agent = agentTab("agent-a");
    act(() => {
      split().onSplitPaneEmpty({ targetPaneId: paneOf(agent.tabId).id, position: "right" });
    });
    const agentPaneId = paneOf(agent.tabId).id;
    expect(layout().focusedPaneId).not.toBe(agentPaneId);

    act(() => {
      desktopPaneContext(agent.tabId).openFileInWorkspace({
        location: { path: " /repo/app/main.ts ", lineStart: 3 },
        disposition: "main",
      });
    });
    // The requesting pane takes focus first, so the file lands next to its parent.
    const mainFile = tabByKind("file");
    expect(mainFile.target).toEqual({ kind: "file", path: "/repo/app/main.ts", lineStart: 3 });
    expect(paneOf(mainFile.tabId).id).toBe(agentPaneId);
    expect(desktopPaneContext(mainFile.tabId).fileNavigationRevision).toBe(1);

    act(() => {
      desktopPaneContext(agent.tabId).openFileInWorkspace({
        location: { path: "/repo/app/preferred.ts" },
        disposition: "preferred",
      });
    });
    const preferred = allTabs().find(
      (tab) => tab.target.kind === "file" && tab.target.path === "/repo/app/preferred.ts",
    );
    expect(paneOf(preferred?.tabId ?? "").id).toBe(agentPaneId);

    act(() => {
      desktopPaneContext(agent.tabId).openFileInWorkspace({
        location: { path: "/repo/app/side.ts" },
        disposition: "side",
      });
    });
    const side = allTabs().find(
      (tab) => tab.target.kind === "file" && tab.target.path === "/repo/app/side.ts",
    );
    expect(paneOf(side?.tabId ?? "").id).toBe(layoutState().sidePaneIdByWorkspace[WORKSPACE_KEY]);

    const before = allTabs().length;
    act(() => {
      const context = desktopPaneContext(agent.tabId);
      context.openFileInWorkspace({ location: { path: "   " }, disposition: "main" });
      context.openFileInWorkspace({ location: { path: "   " }, disposition: "preferred" });
      context.openFileInWorkspace({ location: { path: "   " }, disposition: "side" });
    });
    expect(allTabs()).toHaveLength(before);
  });

  it("honours the side-pane preference for files opened from chat", async () => {
    h.settings = {
      ...h.settings,
      openInSidePane: { ...(h.settings.openInSidePane as object), chatFiles: true },
    };
    await renderWithAgents(["agent-a"]);

    act(() => {
      desktopPaneContext(agentTab("agent-a").tabId).openFileInWorkspace({
        location: { path: "/repo/app/main.ts" },
        disposition: "preferred",
      });
    });

    expect(paneOf(tabByKind("file").tabId).id).toBe(
      layoutState().sidePaneIdByWorkspace[WORKSPACE_KEY],
    );
  });
});

describe("WorkspaceScreen terminals, launcher and links", () => {
  interface TerminalCallbacks {
    onTerminalCreated: (input: {
      terminalId: string;
      destination: { kind: "open"; paneId?: string } | { kind: "replace"; tabId: string };
    }) => void;
    onScriptTerminalSelected: (terminalId: string) => void;
    onWorkspacePathUnavailable: () => void;
    onTerminalCreateQueued: () => void;
    onTerminalCreateFailed: (reason: string) => void;
  }

  interface Launcher {
    showBot: boolean;
    showBrowser: boolean;
    showPullRequest: boolean;
    terminalDisabled: boolean;
    launch: (
      selection: Record<string, unknown>,
      destination: { kind: "open"; paneId?: string } | { kind: "replace"; tabId: string },
    ) => void;
  }

  function knowTerminals(ids: string[]): void {
    // Script terminals are known to the workspace without getting a tab of their own.
    terminals().knownTerminalIds = ids;
  }

  it("shows a created terminal in the requested pane or in place of the launcher tab", async () => {
    await renderWithAgents(["agent-a"]);
    knowTerminals(["term-1", "term-2"]);
    const callbacks = () => props<TerminalCallbacks>("terminalsInput");
    expect(props("terminalsInput")).toMatchObject({
      normalizedServerId: SERVER_ID,
      normalizedWorkspaceId: WORKSPACE_ID,
      workspaceDirectory: WORKSPACE_DIRECTORY,
      isMissingWorkspaceDirectory: false,
    });
    const paneId = focusedPane().id;

    act(() => {
      callbacks().onTerminalCreated({
        terminalId: "term-1",
        destination: { kind: "open", paneId },
      });
    });
    expect(activeTab()?.target).toEqual({ kind: "terminal", terminalId: "term-1" });

    dispatch({ id: "workspace.tab.menu.open" });
    const launcherTabId = tabByKind("new_tab").tabId;
    act(() => {
      callbacks().onTerminalCreated({
        terminalId: "term-2",
        destination: { kind: "replace", tabId: launcherTabId },
      });
    });
    expect(tabById(launcherTabId).target).toEqual({ kind: "terminal", terminalId: "term-2" });

    focusTab(agentTab("agent-a").tabId);
    act(() => {
      callbacks().onScriptTerminalSelected("term-1");
    });
    expect(activeTab()?.target).toEqual({ kind: "terminal", terminalId: "term-1" });
  });

  it("reports terminal creation problems as toasts", async () => {
    await renderWithAgents(["agent-a"]);
    const callbacks = props<TerminalCallbacks>("terminalsInput");

    act(() => {
      callbacks.onWorkspacePathUnavailable();
    });
    expect(toast().error).toHaveBeenLastCalledWith(
      t("workspace.header.toasts.workspacePathUnavailable"),
    );
    act(() => {
      callbacks.onTerminalCreateQueued();
    });
    expect(toast().show).toHaveBeenLastCalledWith(t("workspace.header.toasts.terminalQueued"));
    act(() => {
      callbacks.onTerminalCreateFailed("zsh: command not found");
    });
    expect(toast().error).toHaveBeenLastCalledWith("zsh: command not found");
  });

  it("closes a background Bot tab on pause and rejects stale launcher actions until resumed", async () => {
    h.settings.experimentalFeatures = true;
    const active = { state: { kind: "active" } };
    (h.client as MockClient).botRequest.mockResolvedValue({ bot: active });
    const { queryClient } = await renderWithAgents(["agent-a"]);
    const launcher = () => props<Launcher>("launcher");
    await waitFor(() => expect(launcher().showBot).toBe(true));
    const launch = launcher().launch;
    const createBot = () => launch({ kind: "target", target: { kind: "bot" } }, { kind: "open" });
    act(createBot);
    expect(tabKinds()).toContain("bot");
    openTab({ kind: "settings" });
    const key = ["bot", SERVER_ID, WORKSPACE_ID];
    act(() => {
      queryClient.setQueryData(key, { state: { kind: "paused", reason: "user" } });
    });
    await waitFor(() => expect(tabKinds()).not.toContain("bot"));
    expect(launcher().showBot).toBe(false);
    expect(activeTab()?.target.kind).toBe("settings");
    act(createBot);
    expect(tabKinds()).not.toContain("bot");
    act(() => {
      queryClient.setQueryData(key, active);
    });
    await waitFor(() => expect(launcher().showBot).toBe(true));
    act(createBot);
    expect(tabKinds()).toContain("bot");
    act(() => {
      queryClient.setQueryData(key, null);
    });
    await waitFor(() => expect(tabKinds()).not.toContain("bot"));
    expect(launcher().showBot).toBe(false);
    openTab({ kind: "bot" });
    expect(tabKinds()).not.toContain("bot");
  });

  it("launches every kind of new-tab selection", async () => {
    h.isElectron = true;
    h.hasPullRequest = true;
    await renderWithAgents(["agent-a"]);
    const launcher = () => props<Launcher>("launcher");
    expect(launcher()).toMatchObject({
      showBrowser: true,
      showPullRequest: true,
      terminalDisabled: false,
    });
    const paneId = focusedPane().id;

    act(() => {
      launcher().launch({ kind: "target", target: { kind: "notebook" } }, { kind: "open", paneId });
    });
    expect(activeTab()?.target).toEqual({ kind: "notebook" });

    dispatch({ id: "workspace.tab.menu.open" });
    const launcherTabId = tabByKind("new_tab").tabId;
    act(() => {
      launcher().launch({ kind: "agent" }, { kind: "replace", tabId: launcherTabId });
    });
    expect(tabById(launcherTabId).target.kind).toBe("draft");

    const profile = { id: "zsh", name: "zsh", command: "zsh" };
    act(() => {
      launcher().launch({ kind: "terminal", profile }, { kind: "open", paneId });
    });
    expect(terminals().createTerminal).toHaveBeenLastCalledWith({
      profile,
      destination: { kind: "open", paneId },
    });

    act(() => {
      launcher().launch({ kind: "browser" }, { kind: "open" });
    });
    expect(activeTab()?.target.kind).toBe("browser");
  });

  it("disables terminal launches while one is being created", async () => {
    seedSession();
    terminals().pendingCreateInput = { destination: { kind: "open" } };
    await renderScreen();

    expect(props<Launcher>("launcher").terminalDisabled).toBe(true);
  });

  it("opens links from the desktop browser in a new browser tab", async () => {
    const { getBrowserRecord } = await import("@/desktop/browser/store");
    h.isElectron = true;
    await renderWithAgents(["agent-a"]);
    const requests = props<{ enabled: boolean; openUrl: (url: string) => void }>(
      "browserNewTabRequests",
    );
    expect(requests.enabled).toBe(true);

    act(() => {
      requests.openUrl("https://example.com/docs");
    });

    const { browserId } = tabByKind("browser").target as { browserId: string };
    expect(activeTab()?.target).toEqual({ kind: "browser", browserId });
    expect(JSON.stringify(getBrowserRecord(browserId))).toContain("https://example.com/docs");
  });

  it("ignores browser link requests outside Electron", async () => {
    await renderWithAgents(["agent-a"]);

    act(() => {
      props<{ openUrl: (url: string) => void }>("browserNewTabRequests").openUrl(
        "https://example.com",
      );
    });

    expect(tabKinds()).toEqual(["agent"]);
  });

  it("resolves inline paths against the workspace and opens them", async () => {
    await renderWithAgents(["agent-a"]);
    const opener = props<{
      workspaceRoot: string;
      client: unknown;
      openFile: (location: { path: string }) => void;
      openDirectory: (path: string) => void;
    }>("pathOpenerInput");
    expect(opener).toMatchObject({ workspaceRoot: WORKSPACE_DIRECTORY, client: h.client });
    expect(props("fileExplorerActionsInput")).toEqual({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      workspaceRoot: WORKSPACE_DIRECTORY,
    });

    act(() => {
      opener.openFile({ path: "/repo/app/README.md" });
    });
    expect(activeTab()?.target).toEqual({ kind: "file", path: "/repo/app/README.md" });

    act(() => {
      opener.openDirectory("/repo/app/src");
    });
    expect(fn("revealDirectory")).toHaveBeenCalledWith("/repo/app/src");
    expect(isExplorerVisible()).toBe(true);
  });

  it("opens assistant file links only for the focused route and cancels pending ones", async () => {
    const view = await renderWithAgents(["agent-a"]);
    const opener = h.pathOpener as { open: Fn; cancel: Fn };
    const link = () =>
      props<{ onOpenWorkspaceFile: (target: unknown, disposition: string) => void }>(
        "fileLinkProvider",
      );
    const target = { kind: "path", path: "src/main.ts" };

    act(() => {
      link().onOpenWorkspaceFile(target, "main");
    });
    expect(opener.open).toHaveBeenCalledWith(target, "main");

    view.rerender({ isRouteFocused: false });
    expect(opener.cancel).toHaveBeenCalled();
    act(() => {
      link().onOpenWorkspaceFile(target, "side");
    });
    expect(opener.open).toHaveBeenCalledOnce();
  });
});

describe("WorkspaceScreen compact layout", () => {
  interface CompactHeaderProps {
    isLoading: boolean;
    title: string;
    subtitle: string;
    serverId: string;
    onToggleExplorer: () => void;
    explorerToggleLabel: string;
    explorerToggleAccessibilityState: { expanded: boolean };
  }

  interface SwitcherProps extends Omit<TabHandlerProps, "onCreateNewTab" | "onNavigateTab"> {
    tabs: WorkspaceTabDescriptor[];
    activeTabKey: string;
    createTerminalDisabled: boolean;
    onSelectSwitcherTab: (tabId: string) => void;
    onCreateDraftTab: (input?: { paneId?: string }) => void;
    onCreateTerminal: (input?: { paneId?: string }) => void;
    onCreateTerminalWithProfile: (profile: Record<string, unknown>) => void;
    onCloseTabsAbove: (tabId: string) => Promise<void>;
    onCloseTabsBelow: (tabId: string) => Promise<void>;
    onCloseOtherTabs: (tabId: string) => Promise<void>;
  }

  interface MobileMenuProps extends HeaderMenuProps {
    onCreateSchedule: () => void;
    onCreateBrowser: () => void;
    showCreateBrowserTab: boolean;
    scripts: Record<string, unknown>;
  }

  beforeEach(() => {
    h.isCompact = true;
    useWorkspaceLayoutStore.setState({ layoutMode: "compact" });
  });

  it("renders the compact header, the tab switcher and the active panel", async () => {
    await renderWithAgents(["agent-a", "agent-b"]);
    const active = activeTab();

    expect(screen.queryByTestId("split-container")).toBeNull();
    expect(screen.queryByTestId("screen-header")).toBeNull();
    expect(props<CompactHeaderProps>("compactHeader")).toMatchObject({
      isLoading: false,
      title: "feature-login",
      subtitle: "acme/app",
      serverId: SERVER_ID,
      explorerToggleLabel: t("workspace.tabs.explorerSidebar.open"),
      explorerToggleAccessibilityState: { expanded: false },
    });
    const switcher = props<SwitcherProps>("tabSwitcher");
    expect(switcher.tabs.map((tab) => tab.tabId)).toEqual(allTabs().map((tab) => tab.tabId));
    expect(switcher.activeTabKey).toBe(active?.tabId);
    expect(screen.getByTestId(`panel-${active?.tabId}`).getAttribute("data-kind")).toBe("agent");
    expect(paneContext(active?.tabId ?? "").host).toBe("main");
    expect(screen.getByTestId("stream-top-overlay").getAttribute("data-inset")).toBe("48");
    // Pull request detection belongs to desktop split layouts.
    expect(props<{ enabled: boolean }>("hasPullRequestInput").enabled).toBe(false);
    expect(props("sheetTabs")).toMatchObject({
      workspaceKey: WORKSPACE_KEY,
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      isWorkspaceFocused: true,
    });
    expect(props("editingSessions")).toMatchObject({ workspaceKey: WORKSPACE_KEY });
  });

  it("floats the header over agent tabs only and drops it for a fullscreen composer", async () => {
    const view = await renderWithAgents(["agent-a"]);
    const floating = () =>
      screen.getByTestId("floating-header-layout").getAttribute("data-floating");
    expect(floating()).toBe("true");
    expect(screen.getByTestId("compact-workspace-header")).toBeTruthy();

    openTab({ kind: "notebook" });
    expect(floating()).toBe("false");

    h.composerFullscreen = true;
    openTab({ kind: "schedule" });
    view.rerender();
    expect(floating()).toBe("false");
    expect(screen.queryByTestId("compact-workspace-header")).toBeNull();
  });

  it("keeps only the active tab visible and switches with the tab switcher", async () => {
    await renderWithAgents(["agent-a", "agent-b"]);
    const [first, second] = allTabs();
    const visibility = (tabId: string) =>
      screen
        .getByTestId(`panel-${tabId}`)
        .closest("[data-testid='retained-panel']")
        ?.getAttribute("data-active");

    act(() => {
      props<SwitcherProps>("tabSwitcher").onSelectSwitcherTab(first.tabId);
    });
    expect(visibility(first.tabId)).toBe("true");

    act(() => {
      props<SwitcherProps>("tabSwitcher").onSelectSwitcherTab(second.tabId);
    });
    expect(visibility(second.tabId)).toBe("true");
    expect(visibility(first.tabId)).toBe("false");
    expect(paneFocus(second.tabId).isPaneFocused).toBe(true);
    expect(paneFocus(first.tabId).isPaneFocused).toBe(false);
  });

  it("creates tabs and terminals from the switcher and the mobile menu", async () => {
    h.isElectron = true;
    await renderWithAgents(["agent-a"]);
    const switcher = () => props<SwitcherProps>("tabSwitcher");
    const menu = () => props<MobileMenuProps>("headerMenuMobile");
    expect(menu()).toMatchObject({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      showCreateBrowserTab: true,
      currentBranchName: "feature/login",
    });
    expect(menu().scripts).toMatchObject({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      scripts: [],
      onScriptTerminalStarted: terminals().handleScriptTerminalStarted,
    });

    act(() => {
      switcher().onCreateDraftTab();
    });
    expect(activeTab()?.target.kind).toBe("draft");

    act(() => {
      switcher().onCreateTerminal({ paneId: "pane-x" });
    });
    expect(terminals().createTerminal).toHaveBeenLastCalledWith({
      destination: { kind: "open", paneId: "pane-x" },
    });

    const profile = { id: "fish", name: "fish", command: "fish" };
    act(() => {
      switcher().onCreateTerminalWithProfile(profile);
    });
    expect(terminals().createTerminal).toHaveBeenLastCalledWith({
      profile,
      destination: { kind: "open" },
    });

    act(() => {
      menu().onCreateSchedule();
    });
    expect(activeTab()?.target.kind).toBe("schedule");

    act(() => {
      menu().onCreateBrowser();
    });
    expect(activeTab()?.target.kind).toBe("browser");
  });

  it("closes tabs above, below and around a tab from the switcher", async () => {
    await renderWithAgents(["agent-a"]);
    const notebook = openTab({ kind: "notebook" });
    const schedule = openTab({ kind: "schedule" });
    const bot = openTab({ kind: "bot" });
    const switcher = () => props<SwitcherProps>("tabSwitcher");

    await settle(() => switcher().onCloseTabsBelow(schedule));
    expect(allTabs().map((tab) => tab.tabId)).not.toContain(bot);

    await settle(() => switcher().onCloseTabsAbove(schedule));
    expect(allTabs().map((tab) => tab.tabId)).toEqual([schedule]);
    expect(allTabs().map((tab) => tab.tabId)).not.toContain(notebook);

    const draft = openTab({ kind: "draft", draftId: "draft-9" });
    await settle(() => switcher().onCloseOtherTabs(draft));
    expect(allTabs().map((tab) => tab.tabId)).toEqual([draft]);

    await settle(() => switcher().onCloseTab(draft));
    expect(allTabs().map((tab) => tab.tabId)).not.toContain(draft);
  });

  it("toggles the compact explorer from the header", async () => {
    await renderWithAgents(["agent-a"]);

    act(() => {
      props<CompactHeaderProps>("compactHeader").onToggleExplorer();
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    expect(props<CompactHeaderProps>("compactHeader")).toMatchObject({
      explorerToggleLabel: t("workspace.tabs.explorerSidebar.close"),
      explorerToggleAccessibilityState: { expanded: true },
    });
  });

  it("opens chat files in a sheet, returns to the agent and closes the sheet on request", async () => {
    await renderWithAgents(["agent-a"]);
    const agent = agentTab("agent-a");
    act(() => {
      props<CompactHeaderProps>("compactHeader").onToggleExplorer();
    });

    act(() => {
      paneContext(agent.tabId).openFileInWorkspace({
        location: { path: "/repo/app/main.ts" },
        disposition: "main",
      });
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
    expect(sheets().map((sheet) => sheet.tab.target)).toEqual([
      { kind: "file", path: "/repo/app/main.ts" },
    ]);
    const sheetTab = sheets()[0].tab;
    const sheetProps = props<{
      buildContent: (tab: WorkspaceTabDescriptor) => PaneModel;
      onCloseTab: (tabId: string) => Promise<void>;
    }>("sheetTabs");
    expect(sheetProps.buildContent(descriptorOf(sheetTab)).paneContextValue).toMatchObject({
      host: "sheet",
      tabId: sheetTab.tabId,
    });
    expect(props<{ tabIds: string[] }>("editingSessions").tabIds).toContain(sheetTab.tabId);

    markModified(sheetTab.tabId);
    fn("confirmDialog").mockResolvedValue(false);
    await settle(() => sheetProps.onCloseTab(sheetTab.tabId));
    expect(sheets()).toHaveLength(1);

    fn("confirmDialog").mockResolvedValue(true);
    await settle(() => props<typeof sheetProps>("sheetTabs").onCloseTab(sheetTab.tabId));
    expect(sheets()).toHaveLength(0);
  });

  it("returns to the agent view for preferred chat files too", async () => {
    await renderWithAgents(["agent-a"]);
    act(() => {
      props<CompactHeaderProps>("compactHeader").onToggleExplorer();
    });

    act(() => {
      paneContext(agentTab("agent-a").tabId).openFileInWorkspace({
        location: { path: "/repo/app/main.ts" },
        disposition: "preferred",
      });
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
    expect(sheets().map((sheet) => sheet.tab.target.kind)).toEqual(["file"]);
  });

  it("explains a workspace whose directory is gone", async () => {
    seedSession({ workspace: makeWorkspace({ workspaceDirectory: "" }) });
    await renderScreen();

    expect(screen.getByText(t("workspace.tabs.empty.missingDirectory"))).toBeTruthy();
    expect(props("terminalsInput")).toMatchObject({
      workspaceDirectory: null,
      isMissingWorkspaceDirectory: true,
    });
  });

  it("shows a spinner for a background workspace that is still loading", async () => {
    seedSession({ hydratedAgents: false });
    await renderScreen({ isRouteFocused: false });

    expect(screen.getByTestId("loading-spinner")).toBeTruthy();
    expect(screen.queryByText(t("workspace.tabs.empty.noTabs"))).toBeNull();
  });

  it("says a loaded background workspace has no tabs yet", async () => {
    seedSession();
    await renderScreen({ isRouteFocused: false });

    expect(screen.getByText(t("workspace.tabs.empty.noTabs"))).toBeTruthy();
    expect(screen.queryByTestId("loading-spinner")).toBeNull();
  });
});

describe("WorkspaceScreen single-pane desktop layout", () => {
  interface TabsRowProps {
    paneId: string | undefined;
    isFocused: boolean;
    tabs: Array<{
      tab: WorkspaceTabDescriptor;
      isActive: boolean;
      isCloseHovered: boolean;
      isClosingTab: boolean;
    }>;
    setHoveredCloseTabKey: (key: string | null) => void;
    onReorderTabs: (tabs: WorkspaceTabDescriptor[]) => void;
    onCloseTabsToLeft: (tabId: string) => Promise<void>;
    focusModeEnabled: boolean;
  }

  beforeEach(() => {
    h.supportsSplits = false;
    useWorkspaceLayoutStore.setState({ layoutMode: "single-pane" });
  });

  it("renders the header, a tabs row and the active panel without split panes", async () => {
    await renderWithAgents(["agent-a", "agent-b"]);
    const row = () => props<TabsRowProps>("desktopTabsRow");

    expect(screen.queryByTestId("split-container")).toBeNull();
    expect(screen.getByTestId("screen-header")).toBeTruthy();
    expect(screen.getByTestId("desktop-tabs-row")).toBeTruthy();
    expect(row().paneId).toBe(focusedPane().id);
    expect(row().isFocused).toBe(true);
    expect(row().tabs.map((item) => [item.tab.tabId, item.isActive])).toEqual(
      allTabs().map((tab) => [tab.tabId, tab.tabId === activeTab()?.tabId]),
    );
    expect(screen.getByTestId(`panel-${activeTab()?.tabId}`)).toBeTruthy();
    expect(props<{ enabled: boolean }>("hasPullRequestInput").enabled).toBe(false);
  });

  it("reorders tabs, tracks close hover and closes tabs to the left from the row", async () => {
    await renderWithAgents(["agent-a", "agent-b"]);
    const row = () => props<TabsRowProps>("desktopTabsRow");
    const [first, second] = row().tabs.map((item) => item.tab);

    act(() => {
      row().onReorderTabs([second, first]);
    });
    expect(row().tabs.map((item) => item.tab.tabId)).toEqual([second.tabId, first.tabId]);

    act(() => {
      row().setHoveredCloseTabKey(first.key);
    });
    expect(row().tabs.find((item) => item.tab.tabId === first.tabId)?.isCloseHovered).toBe(true);

    await settle(() => row().onCloseTabsToLeft(first.tabId));
    expect(row().tabs.map((item) => item.tab.tabId)).toEqual([first.tabId]);
  });
});
