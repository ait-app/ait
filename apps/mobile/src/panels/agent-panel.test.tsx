/** @vitest-environment jsdom */
import React, { forwardRef, useImperativeHandle, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import {
  PaneFocusProvider,
  PaneProvider,
  createPaneFocusContextValue,
  type PaneContextValue,
} from "@/panels/pane-context";
import type { PanelDescriptor } from "@/panels/panel-registry";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { PendingPermission } from "@/types/shared";
import { createInitDeferred, getInitKey, resolveInitDeferred } from "@/utils/agent-initialization";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

const SERVER = "host-a";
const AGENT = "agent-1";
const WORKSPACE = "workspace-a";

type TimelineStatus = "ready" | "pending" | "error" | "retrying";

interface StreamProps {
  agentId: string;
  serverId: string;
  context: { id: string; status: string; cwd: string };
  readOnly: boolean;
  streamItems: unknown[];
  pendingPermissions: Map<string, PendingPermission>;
  routeBottomAnchorRequest: { reason: string; agentId: string; requestKey: string } | null;
  isAuthoritativeHistoryReady: boolean;
  bottomOverlayTailClearance: number;
  bottomOverlayControlOffset: number;
}

interface ComposerProps {
  agentId: string;
  serverId: string;
  workspaceId: string;
  cwd: string;
  isPaneFocused: boolean;
  isCompactLayout: boolean;
  attachmentScopeKeys: string[];
  autoFocusKey: string;
  onComposerHeightChange: (height: number) => void;
  onMessageSent: () => void;
  onAttentionInputFocus: () => void;
  onAttentionPromptSend: () => void;
  onOpenWorkspaceAttachment: (attachment: { kind: string }) => void;
  onClientSlashCommand: (command: { kind: string }) => Promise<void>;
}

interface DraftTabProps {
  serverId: string;
  workspaceId: string;
  tabId: string;
  draftId: string;
  initialSetup: unknown;
  isPaneFocused: boolean;
  onCreated: (snapshot: unknown) => void;
  onOpenImportSheet: () => void;
}

const h = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
  client: null as unknown,
  isConnected: true,
  connectionStatus: "online" as string,
  lastError: null as string | null,
  acceptAgentSnapshot: null as unknown as (serverId: string, agent: unknown) => void,
  paneVisible: true,
  compact: false,
  hasDiffStat: false,
  fullscreen: false,
  connectionRecovering: false,
  facts: null as string | null,
  goal: null as unknown,
  subagentRows: [] as unknown[],
  archiving: false,
  archiveAgent: null as unknown as (input: unknown) => Promise<void>,
  attention: null as unknown as {
    clearOnAgentBlur: () => void;
    clearOnInputFocus: () => void;
    clearOnPromptSend: () => void;
  },
  layout: null as unknown as {
    closeTab: (key: string, tabId: string) => void;
    hideAgent: (key: string, agentId: string) => void;
    unpinAgent: (key: string, agentId: string) => void;
  },
  openWorkspaceChanges: null as unknown as (input: unknown) => void,
  streamHandle: null as unknown as {
    prepareForViewportChange: () => void;
    scrollToBottom: (reason: string) => void;
  },
  stream: null as unknown,
  quoteTarget: null as null | {
    canQuote: () => boolean;
    quote: (passage: { text: string; preview: string }) => void;
  },
  onQuote: null as unknown as (passage: { text: string; preview: string }) => void,
  composer: null as unknown,
  draftTab: null as unknown,
  tracks: null as unknown,
  rewind: null as unknown,
  timelineSyncStatus: null as unknown,
  dropZoneDisabled: null as boolean | null,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("@/composer/editing-session", () => ({
  useComposerEditingSession: (kind: string) => ({ kind }),
  useComposerFullscreen: () => h.fullscreen,
}));
vi.mock("@/composer/workspace-diff-stat", () => ({
  useWorkspaceHasDiffStat: () => h.hasDiffStat,
}));
vi.mock("@/agent-stream/view", async () => {
  const { useChatQuoteTarget } = await import("@/chat-quote/target");
  return {
    AgentStreamView: forwardRef(function AgentStreamView(props: unknown, ref) {
      h.stream = props;
      h.quoteTarget = useChatQuoteTarget();
      useImperativeHandle(ref, () => h.streamHandle);
      return <div data-testid="agent-stream" />;
    }),
  };
});
vi.mock("@/attachments/workspace-attachments-store", () => ({
  buildAgentAttachmentScopeKey: (input: { serverId: string; agentId: string }) =>
    `${input.serverId}|agent|${input.agentId}`,
  useWorkspaceAttachmentScopeKey: (input: { serverId: string; cwd: string; workspaceId: string }) =>
    `${input.serverId}|${input.cwd}|${input.workspaceId}`,
}));
vi.mock("@/client-slash-commands", () => ({
  buildDraftAgentSetup: (agent: { id: string; provider: string }) => ({
    from: agent.id,
    provider: agent.provider,
  }),
}));
vi.mock("@/components/archived-agent-callout", () => ({
  ArchivedAgentCallout: (props: { agentId: string }) => (
    <div data-testid="archived-callout">{props.agentId}</div>
  ),
}));
vi.mock("@/components/file-drop/file-drop-zone", () => ({
  FileDropZone: (props: { children: ReactNode; disabled: boolean }) => {
    h.dropZoneDisabled = props.disabled;
    return <div data-testid="file-drop-zone">{props.children}</div>;
  },
}));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (provider: string) => {
    const Icon = () => null;
    Icon.displayName = `icon:${provider}`;
    return Icon;
  },
}));
vi.mock("@/hooks/use-retained-panel-active", () => ({
  useRetainedPanelActive: () => h.paneVisible,
}));
vi.mock("@/components/rewind/composer-restore", () => ({
  RewindComposerRestoreProvider: (props: { children: ReactNode }) => {
    h.rewind = props;
    return <>{props.children}</>;
  },
}));
vi.mock("@/components/toast-host", () => ({
  useToastHost: () => ({ api: { show: () => {} }, toast: null, dismiss: () => {} }),
}));
vi.mock("./quota-resume", () => ({
  QuotaResume: ({ focused, agentId }: { focused: boolean; agentId: string }) =>
    focused ? <div data-testid="quota-offer">{agentId}</div> : null,
}));
vi.mock("@/components/ui/button", () => ({
  Button: (props: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button
      type="button"
      data-testid={props.testID}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));
vi.mock("@/composer", async () => {
  const { useChatQuoteHandler } = await import("@/chat-quote/target");
  return {
    Composer: (props: unknown) => {
      h.composer = props;
      useChatQuoteHandler(h.onQuote);
      return <div data-testid="composer" />;
    },
  };
});
vi.mock("@/composer/dock", () => ({
  ComposerDock: (props: { children: ReactNode; fullscreen: boolean }) => (
    <div data-testid="composer-dock" data-fullscreen={String(props.fullscreen)}>
      {props.children}
    </div>
  ),
}));
vi.mock("@/composer/draft/input-draft", () => {
  const draft = {
    textSource: { id: "text-source" },
    editText: () => {},
    replaceText: () => {},
    textReplacement: null,
    attachments: [],
    setAttachments: () => {},
    clear: () => {},
    isHydrated: true,
    attachmentFocusRequestId: 7,
    composerState: null,
  };
  return { useAgentInputDraft: () => draft };
});
vi.mock("@/composer/draft/workspace-tab", () => ({
  WorkspaceDraftAgentTab: (props: unknown) => {
    h.draftTab = props;
    return <div data-testid="draft-tab" />;
  },
}));
vi.mock("@/composer/pill-styles", () => ({
  resolveComposerTrackTailClearance: (compact: boolean) => (compact ? 31 : 41),
  resolveComposerTrackControlOffset: (compact: boolean) => (compact ? 32 : 42),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/hooks/use-agent-attention-clear", () => ({
  useAgentAttentionClear: () => h.attention,
}));
vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({
    isArchivingAgent: () => h.archiving,
    archiveAgent: (input: unknown) => h.archiveAgent(input),
  }),
}));
vi.mock("@/hooks/use-container-width", () => ({
  useContainerWidthBelow: (_width: number, options: { initialIsBelow: boolean }) => ({
    onLayout: () => {},
    isBelow: options.initialIsBelow,
  }),
}));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: (selector: (settings: { openInSidePane: string }) => unknown) =>
    selector({ openInSidePane: "side-pane-preferences" }),
}));
vi.mock("@/panels/agent-tracks", () => ({
  AgentTracks: (props: unknown) => {
    h.tracks = props;
    return <div data-testid="agent-tracks" />;
  },
  hasAgentTracks: (input: { hasGoal: boolean; subagentRows: unknown[] }) =>
    input.hasGoal || input.subagentRows.length > 0,
}));
vi.mock("@/composer/goal", () => ({ useAgentGoal: () => h.goal }));
vi.mock("@/composer/vibe", () => ({ useAgentVibe: () => null }));
vi.mock("@/panels/agent-facts-line", () => ({ useAgentFactsLine: () => h.facts }));
vi.mock("@/panels/pane-subtitle", () => ({
  PaneSubtitle: (props: { text: string; testID: string }) => (
    <div data-testid={props.testID}>{props.text}</div>
  ),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    acceptAgentSnapshot: (serverId: string, agent: unknown) =>
      h.acceptAgentSnapshot(serverId, agent),
  }),
  useHostRuntimeClient: () => h.client,
  useHostRuntimeIsConnected: () => h.isConnected,
  useHostRuntimeConnectionStatus: () => h.connectionStatus,
  useHostRuntimeLastError: () => h.lastError,
  useHosts: () => h.hosts,
}));
vi.mock("@/stores/draft-keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/draft-keys")>()),
  generateDraftId: () => "draft-generated",
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: (selector: (state: typeof h.layout) => unknown) => selector(h.layout),
}));
vi.mock("@/subagents", () => ({
  useSubagentsForParent: () => h.subagentRows,
  useArchiveFinishedSubagents: () => ({ status: "idle", archiveFinished: () => {} }),
}));
vi.mock("@/components/timeline-sync-status", () => ({
  TimelineSyncStatus: (props: { sync: unknown }) => {
    h.timelineSyncStatus = props.sync;
    return null;
  },
}));
vi.mock("@/runtime/hub-service-store", () => ({
  useHubServices: (selector: (state: { connectionRecovering: boolean }) => unknown) =>
    selector({ connectionRecovering: h.connectionRecovering }),
}));
vi.mock("@/utils/render-profiler", () => ({
  RenderProfile: (props: { children: ReactNode }) => <>{props.children}</>,
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({
  openWorkspaceChanges: (input: unknown) => h.openWorkspaceChanges(input),
}));

const { AgentConversationPanel, agentPanelRegistration, useDraftPanelDescriptor } =
  await import("./agent-panel");

interface FakeTimelineSync {
  status: TimelineStatus;
  error: string | null;
  retryVisibleAgentTimeline: ReturnType<typeof vi.fn>;
  set(status: TimelineStatus, error?: string | null): void;
  bridge: unknown;
}

function createTimelineSync(status: TimelineStatus, error: string | null = null): FakeTimelineSync {
  const listeners = new Set<() => void>();
  const sync: FakeTimelineSync = {
    status,
    error,
    retryVisibleAgentTimeline: vi.fn(),
    set(next, nextError = null) {
      sync.status = next;
      sync.error = nextError;
      for (const listener of listeners) listener();
    },
    bridge: null,
  };
  sync.bridge = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getAgentTimelineStatus: () => sync.status,
    getAgentTimelineError: () => sync.error,
    retryVisibleAgentTimeline: sync.retryVisibleAgentTimeline,
  };
  return sync;
}

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: AGENT,
    serverId: SERVER,
    provider: "claude",
    status: "idle",
    cwd: "/repo",
    workspaceId: WORKSPACE,
    title: "Fix the build",
    pendingPermissions: [],
    archivedAt: null,
    requiresAttention: false,
    attentionReason: null,
    ...overrides,
  } as unknown as Agent;
}

function patchSession(patch: Record<string, unknown>): void {
  act(() => {
    useSessionStore.setState((previous) => ({
      sessions: {
        ...previous.sessions,
        [SERVER]: { ...previous.sessions[SERVER]!, ...patch },
      },
    }));
  });
}

/** Puts an agent whose history is already authoritative into the session. */
function seedReadyAgent(overrides: Partial<Agent> = {}): void {
  patchSession({
    agents: new Map([[AGENT, agent(overrides)]]),
    agentAuthoritativeHistoryApplied: new Map([[AGENT, true]]),
    agentHistorySyncGeneration: new Map([[AGENT, 0]]),
  });
}

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: AGENT,
    provider: "claude",
    status: "idle",
    cwd: "/repo",
    workspaceId: WORKSPACE,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    title: "Fetched agent",
    pendingPermissions: [],
    labels: {},
    ...overrides,
  };
}

let pane: PaneContextValue;

function paneValue(
  target: WorkspaceTabTarget,
  overrides: Partial<PaneContextValue> = {},
): PaneContextValue {
  return {
    serverId: SERVER,
    workspaceId: WORKSPACE,
    host: "tab",
    tabId: "tab-1",
    target,
    openTab: vi.fn(),
    openPreferredTarget: vi.fn(),
    closeCurrentTab: vi.fn(),
    retargetCurrentTab: vi.fn(),
    setCurrentTabState: vi.fn(),
    openFileInWorkspace: vi.fn(),
    openImportSheet: vi.fn(),
    ...overrides,
  } as PaneContextValue;
}

function tree(focused: boolean): React.ReactElement {
  return (
    <PaneProvider value={pane}>
      <PaneFocusProvider
        value={createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: focused })}
      >
        <AgentConversationPanel />
      </PaneFocusProvider>
    </PaneProvider>
  );
}

/** Renders the panel and lets pending lookups settle. */
async function open(
  overrides: Partial<PaneContextValue> = {},
  target: WorkspaceTabTarget = { kind: "agent", agentId: AGENT },
): Promise<ReturnType<typeof render>> {
  pane = paneValue(target, overrides);
  const view = render(tree(true));
  await settle();
  return view;
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

function stream(): StreamProps {
  return h.stream as StreamProps;
}

function composer(): ComposerProps {
  return h.composer as ComposerProps;
}

function fetchAgent(): ReturnType<typeof vi.fn> {
  return (h.client as { fetchAgent: ReturnType<typeof vi.fn> }).fetchAgent;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.hosts = [{ serverId: SERVER, label: "Studio" }];
  h.client = { fetchAgent: vi.fn(async () => null) };
  h.isConnected = true;
  h.connectionStatus = "online";
  h.lastError = null;
  // The runtime store files an accepted snapshot in the live agent directory.
  h.acceptAgentSnapshot = vi.fn((serverId: string, accepted: unknown) => {
    const snapshotAgent = accepted as Agent;
    useSessionStore
      .getState()
      .setAgents(serverId, (previous) => new Map(previous).set(snapshotAgent.id, snapshotAgent));
  });
  h.paneVisible = true;
  h.compact = false;
  h.hasDiffStat = false;
  h.fullscreen = false;
  h.connectionRecovering = false;
  h.facts = null;
  h.goal = null;
  h.subagentRows = [];
  h.archiving = false;
  h.archiveAgent = vi.fn(async () => undefined);
  h.attention = {
    clearOnAgentBlur: vi.fn(),
    clearOnInputFocus: vi.fn(),
    clearOnPromptSend: vi.fn(),
  };
  h.layout = { closeTab: vi.fn(), hideAgent: vi.fn(), unpinAgent: vi.fn() };
  h.openWorkspaceChanges = vi.fn();
  h.streamHandle = { prepareForViewportChange: vi.fn(), scrollToBottom: vi.fn() };
  h.quoteTarget = null;
  h.onQuote = vi.fn();
  h.stream = null;
  h.composer = null;
  h.draftTab = null;
  h.tracks = null;
  h.rewind = null;
  h.timelineSyncStatus = null;
  h.dropZoneDisabled = null;
  useSessionStore.getState().initializeSession(SERVER, h.client as DaemonClient);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
  useCreateFlowStore.getState().clearAll();
  resolveInitDeferred(getInitKey(SERVER, AGENT));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("agent tab descriptor", () => {
  function describeAgentTab(): PanelDescriptor {
    let descriptor: PanelDescriptor | null = null;
    function Probe() {
      descriptor = agentPanelRegistration.useDescriptor(
        { kind: "agent", agentId: AGENT },
        { serverId: SERVER, workspaceId: WORKSPACE, tabId: "tab-1" },
      );
      return null;
    }
    render(<Probe />);
    return descriptor!;
  }

  it("shows a loading title until the agent is known", () => {
    const descriptor = describeAgentTab();

    expect(descriptor.label).toBe("");
    expect(descriptor.titleState).toBe("loading");
    expect(descriptor.tooltip).toBe(descriptor.subtitle);
    expect(descriptor.statusBucket).toBeNull();
    expect((descriptor.icon as { displayName?: string }).displayName).toBe("icon:codex");
  });

  it("titles the tab after the agent and reports what it is waiting on", () => {
    patchSession({
      agents: new Map([
        [AGENT, agent({ pendingPermissions: [{ id: "permission-1" }] } as unknown as Agent)],
      ]),
    });

    const descriptor = describeAgentTab();

    expect(descriptor).toMatchObject({
      label: "Fix the build",
      tooltip: "Fix the build",
      titleState: "ready",
      subtitle: "Claude agent",
      statusBucket: "needs_input",
    });
    expect((descriptor.icon as { displayName?: string }).displayName).toBe("icon:claude");
  });

  it("reads an agent known only from a detail fetch", () => {
    patchSession({ agentDetails: new Map([[AGENT, agent({ status: "error" })]]) });

    expect(describeAgentTab()).toMatchObject({ label: "Fix the build", statusBucket: "failed" });
  });
});

describe("draft tab descriptor", () => {
  function describeDraftTab(): PanelDescriptor {
    let descriptor: PanelDescriptor | null = null;
    function Probe() {
      descriptor = useDraftPanelDescriptor(
        { kind: "draft", draftId: "draft-1" },
        { serverId: SERVER },
      );
      return null;
    }
    render(<Probe />);
    return descriptor!;
  }

  function startCreate(serverId: string): void {
    useCreateFlowStore.getState().setPending({
      draftId: "draft-1",
      serverId,
      agentId: null,
      clientMessageId: "message-1",
      text: "Build the dashboard",
      timestamp: 1,
    });
  }

  it("is a plain new-agent tab while nothing is being created", () => {
    expect(describeDraftTab()).toMatchObject({ label: "New Agent", statusBucket: null });
  });

  it("takes the prompt as its title while the agent is being created", () => {
    startCreate(SERVER);

    expect(describeDraftTab()).toMatchObject({
      label: "Build the dashboard",
      statusBucket: "running",
    });
  });

  it("ignores a create that belongs to another host", () => {
    startCreate("host-b");

    expect(describeDraftTab()).toMatchObject({ label: "New Agent", statusBucket: null });
  });
});

describe("draft panel registration", () => {
  it("registers the draft tab with the conversation panel and the draft descriptor", async () => {
    const { draftPanelRegistration } = await import("./draft-panel");

    expect(draftPanelRegistration.kind).toBe("draft");
    expect(draftPanelRegistration.component).toBe(AgentConversationPanel);
    expect(draftPanelRegistration.useDescriptor).toBe(useDraftPanelDescriptor);
  });
});

describe("AgentConversationPanel routing", () => {
  it("opens the draft composer for a draft tab and retargets it once the agent exists", async () => {
    const retargetCurrentTab = vi.fn();
    const openImportSheet = vi.fn();
    await open({ retargetCurrentTab, openImportSheet }, {
      kind: "draft",
      draftId: "draft-1",
      setup: { provider: "claude" },
    } as WorkspaceTabTarget);

    const draftTab = h.draftTab as DraftTabProps;
    expect(screen.getByTestId("draft-tab")).toBeTruthy();
    expect(draftTab).toMatchObject({
      serverId: SERVER,
      workspaceId: WORKSPACE,
      tabId: "tab-1",
      draftId: "draft-1",
      initialSetup: { provider: "claude" },
      isPaneFocused: true,
    });
    expect(draftTab.onOpenImportSheet).toBe(openImportSheet);

    act(() => draftTab.onCreated(snapshot({ id: "agent-created" })));

    expect(h.acceptAgentSnapshot).toHaveBeenCalledWith(
      SERVER,
      expect.objectContaining({ id: "agent-created", serverId: SERVER, cwd: "/repo" }),
    );
    expect(retargetCurrentTab).toHaveBeenCalledWith({ kind: "agent", agentId: "agent-created" });
  });

  it("rejects a tab that is neither an agent nor a draft", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    pane = paneValue({ kind: "terminal", terminalId: "terminal-1" } as WorkspaceTabTarget);

    expect(() => render(tree(true))).toThrow(/requires an agent or draft target/);
  });
});

describe("AgentConversationPanel without a usable host session", () => {
  beforeEach(() => {
    h.client = null;
  });

  it("asks for the host to be added when the host is unknown", async () => {
    h.hosts = [];
    h.connectionStatus = "connecting";
    const view = await open();

    expect(view.container.textContent).toContain(
      `agentPanel.unavailable.unknownHost {"serverLabel":"${SERVER}"}`,
    );
    expect(view.container.textContent).toContain("agentPanel.unavailable.addHost");
  });

  it("says it is connecting while the host connects", async () => {
    h.connectionStatus = "connecting";
    const view = await open();

    expect(view.container.textContent).toContain(
      'agentPanel.unavailable.connecting {"serverLabel":"Studio"}',
    );
    expect(view.container.textContent).toContain("agentPanel.unavailable.showWhenOnline");
  });

  it("says the session is being prepared once the host is online", async () => {
    h.connectionStatus = "online";
    const view = await open();

    expect(view.container.textContent).toContain(
      'agentPanel.unavailable.preparingSession {"serverLabel":"Studio"}',
    );
    expect(view.container.textContent).toContain("agentPanel.unavailable.showSoon");
  });

  it("shows the last connection error while the host is offline", async () => {
    h.connectionStatus = "offline";
    h.lastError = "connection refused";
    const view = await open();

    expect(view.container.textContent).toContain(
      'agentPanel.unavailable.reconnectingTo {"serverLabel":"Studio"}',
    );
    expect(view.container.textContent).toContain("connection refused");
  });

  it("falls back to a generic host label when the tab names no host", async () => {
    h.connectionStatus = "offline";
    const view = await open({ serverId: "  " });

    expect(view.container.textContent).toContain(
      'agentPanel.unavailable.reconnectingTo {"serverLabel":"agentPanel.unavailable.selectedHost"}',
    );
  });

  it("keeps showing a cached agent while the host is disconnected", async () => {
    h.isConnected = false;
    seedReadyAgent();
    await open();

    expect(screen.getByTestId("agent-conversation-panel")).toBeTruthy();
    expect(h.timelineSyncStatus).toEqual({ status: "reconnecting" });
  });
});

describe("AgentConversationPanel agent lookup", () => {
  it("reports an agent the host does not know", async () => {
    await open();

    expect(fetchAgent()).toHaveBeenCalledWith({ agentId: AGENT });
    expect(screen.getByTestId("agent-not-found").textContent).toBe("agentPanel.states.notFound");
  });

  it("treats the host's not-found error as a missing agent, not a failure", async () => {
    fetchAgent().mockRejectedValue(new Error(`Agent not found: ${AGENT}`));
    await open();

    expect(screen.getByTestId("agent-not-found")).toBeTruthy();
    expect(screen.queryByTestId("agent-load-error")).toBeNull();
  });

  it("offers a retry when the lookup fails, and retries only when asked", async () => {
    fetchAgent().mockRejectedValue(new Error("socket closed"));
    await open();

    expect(screen.getByTestId("agent-load-error").textContent).toContain("socket closed");
    expect(fetchAgent()).toHaveBeenCalledTimes(1);

    fetchAgent().mockResolvedValue({ agent: snapshot(), project: null });
    fireEvent.click(screen.getByTestId("agent-load-error-retry"));
    await settle();

    expect(fetchAgent()).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("agent-load-error")).toBeNull();
    expect(useSessionStore.getState().sessions[SERVER]?.agentDetails.get(AGENT)?.title).toBe(
      "Fetched agent",
    );
  });

  it("retries a lookup that failed offline once the host reconnects", async () => {
    h.isConnected = false;
    seedReadyAgent();
    const view = await open();
    patchSession({ agents: new Map() });
    h.isConnected = true;
    fetchAgent().mockRejectedValueOnce(new Error("socket closed"));
    view.rerender(tree(true));
    await settle();
    expect(screen.getByTestId("agent-load-error")).toBeTruthy();

    h.isConnected = false;
    view.rerender(tree(true));
    await settle();
    expect(screen.getByTestId("agent-load-error")).toBeTruthy();
    expect(fetchAgent()).toHaveBeenCalledTimes(1);

    h.isConnected = true;
    view.rerender(tree(true));
    await settle();

    expect(fetchAgent()).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("agent-not-found")).toBeTruthy();
  });

  it("stores a fetched agent without a project as a detail and replaces its permissions", async () => {
    const stale: PendingPermission = {
      key: "stale",
      agentId: AGENT,
      request: { id: "old" },
    } as unknown as PendingPermission;
    const other: PendingPermission = {
      key: "other",
      agentId: "agent-2",
      request: { id: "other" },
    } as unknown as PendingPermission;
    patchSession({
      pendingPermissions: new Map([
        ["stale", stale],
        ["other", other],
      ]),
    });
    fetchAgent().mockResolvedValue({
      agent: snapshot({ pendingPermissions: [{ id: "fresh" }] }),
      project: null,
    });
    await open();

    const session = useSessionStore.getState().sessions[SERVER]!;
    expect(session.agentDetails.get(AGENT)).toMatchObject({ id: AGENT, projectPlacement: null });
    expect(h.acceptAgentSnapshot).not.toHaveBeenCalled();
    const pending = [...session.pendingPermissions.values()];
    expect(pending.map((entry) => entry.agentId).toSorted()).toEqual([AGENT, "agent-2"]);
    expect(pending.find((entry) => entry.agentId === AGENT)?.request).toEqual({ id: "fresh" });
    expect(session.pendingPermissions.has("stale")).toBe(false);
  });

  it("hands a fetched agent that has a project to the live agent directory", async () => {
    const project = { projectKey: "project-1", projectName: "Ait", checkout: { cwd: "/repo" } };
    fetchAgent().mockResolvedValue({ agent: snapshot(), project });
    await open();

    expect(h.acceptAgentSnapshot).toHaveBeenCalledWith(
      SERVER,
      expect.objectContaining({ id: AGENT, projectPlacement: project }),
    );
    expect(useSessionStore.getState().sessions[SERVER]?.agentDetails.has(AGENT)).toBe(false);
  });

  it("keeps an archived fetched agent out of the live agent directory", async () => {
    fetchAgent().mockResolvedValue({
      agent: snapshot({ archivedAt: "2026-01-03T00:00:00.000Z" }),
      project: { projectKey: "project-1" },
    });
    await open();

    expect(h.acceptAgentSnapshot).not.toHaveBeenCalled();
    expect(screen.getByTestId("archived-callout").textContent).toBe(AGENT);
  });

  it("stays on the loading view and asks the host nothing for a blank agent id", async () => {
    await open({}, { kind: "agent", agentId: "  " });

    expect(screen.getByTestId("agent-loading")).toBeTruthy();
    expect(fetchAgent()).not.toHaveBeenCalled();
  });

  it("shows an agent that arrives from the host while its lookup is still in flight", async () => {
    let finishLookup: (result: null) => void = () => {};
    fetchAgent().mockReturnValue(
      new Promise<null>((resolve) => {
        finishLookup = resolve;
      }),
    );
    await open();
    expect(screen.getByTestId("agent-loading")).toBeTruthy();

    seedReadyAgent();
    expect(screen.getByTestId("agent-conversation-panel")).toBeTruthy();

    finishLookup(null);
    await settle();

    expect(screen.getByTestId("agent-conversation-panel")).toBeTruthy();
    expect(screen.queryByTestId("agent-not-found")).toBeNull();
  });

  it("ignores the answer to a lookup for an agent the tab no longer shows", async () => {
    let finishFirst: (result: null) => void = () => {};
    let failSecond: (error: Error) => void = () => {};
    fetchAgent()
      .mockReturnValueOnce(
        new Promise<null>((resolve) => {
          finishFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<null>((_resolve, reject) => {
          failSecond = reject;
        }),
      )
      .mockReturnValue(new Promise<null>(() => {}));
    const view = await open();

    pane = paneValue({ kind: "agent", agentId: "agent-2" });
    view.rerender(tree(true));
    await settle();
    finishFirst(null);
    await settle();

    expect(screen.getByTestId("agent-loading")).toBeTruthy();
    expect(fetchAgent()).toHaveBeenLastCalledWith({ agentId: "agent-2" });

    pane = paneValue({ kind: "agent", agentId: "agent-3" });
    view.rerender(tree(true));
    await settle();
    failSecond(new Error("socket closed"));
    await settle();

    expect(screen.getByTestId("agent-loading")).toBeTruthy();
    expect(screen.queryByTestId("agent-load-error")).toBeNull();
    expect(fetchAgent()).toHaveBeenLastCalledWith({ agentId: "agent-3" });
  });

  it("does not look up an agent that is already cached", async () => {
    seedReadyAgent();
    await open();

    expect(fetchAgent()).not.toHaveBeenCalled();
  });
});

describe("AgentConversationPanel conversation", () => {
  it("renders the stream and composer for a ready agent", async () => {
    seedReadyAgent();
    await open();

    expect(screen.getByTestId("agent-conversation-panel")).toBeTruthy();
    expect(stream()).toMatchObject({
      agentId: AGENT,
      serverId: SERVER,
      readOnly: false,
      streamItems: [],
      isAuthoritativeHistoryReady: true,
      bottomOverlayTailClearance: 0,
      bottomOverlayControlOffset: 0,
      routeBottomAnchorRequest: {
        agentId: AGENT,
        reason: "resume",
        requestKey: `${SERVER}:${AGENT}:resume`,
      },
    });
    expect(stream().context).toMatchObject({ id: AGENT, status: "idle", cwd: "/repo" });
    expect(composer()).toMatchObject({
      agentId: AGENT,
      serverId: SERVER,
      workspaceId: WORKSPACE,
      cwd: "/repo",
      isPaneFocused: true,
      isCompactLayout: false,
      attachmentScopeKeys: [`${SERVER}|/repo|${WORKSPACE}`],
      quoteScopeKey: `${SERVER}|agent|${AGENT}`,
      autoFocusKey: "7",
    });
    expect(screen.getByTestId("agent-tracks")).toBeTruthy();
    expect(h.timelineSyncStatus).toEqual({ status: "idle" });
    expect(h.dropZoneDisabled).toBe(false);
    expect(screen.queryByTestId("agent-history-overlay")).toBeNull();
  });

  it("passes the stream only this agent's pending permissions and stream items", async () => {
    const mine = { key: "mine", agentId: AGENT, request: { id: "a" } };
    const theirs = { key: "theirs", agentId: "agent-2", request: { id: "b" } };
    const items = [{ kind: "user_message", id: "item-1" }];
    seedReadyAgent();
    patchSession({
      pendingPermissions: new Map([
        ["mine", mine],
        ["theirs", theirs],
      ]),
      agentStreamTail: new Map([[AGENT, items]]),
    });
    await open();

    expect([...stream().pendingPermissions.keys()]).toEqual(["mine"]);
    expect(stream().streamItems).toBe(items);
  });

  it("clears room above the composer when agent tracks are showing", async () => {
    h.goal = { text: "ship it" };
    h.compact = true;
    seedReadyAgent();
    await open();

    expect(stream().bottomOverlayTailClearance).toBe(31);
    expect(stream().bottomOverlayControlOffset).toBe(32);
    expect(composer().isCompactLayout).toBe(true);
  });

  it("clears the same room when only the workspace diff stat is showing", async () => {
    h.hasDiffStat = true;
    seedReadyAgent();
    await open();

    expect(stream().bottomOverlayTailClearance).toBe(41);
    expect(stream().bottomOverlayControlOffset).toBe(42);
  });

  it("keeps the stream steady when the composer resizes and follows a sent message", async () => {
    seedReadyAgent();
    await open();

    composer().onComposerHeightChange(120);
    expect(h.streamHandle.prepareForViewportChange).toHaveBeenCalledTimes(1);

    composer().onMessageSent();
    expect(h.streamHandle.scrollToBottom).toHaveBeenLastCalledWith("message-sent");

    (h.rewind as { onRewindComplete: () => void }).onRewindComplete();
    expect(h.streamHandle.scrollToBottom).toHaveBeenLastCalledWith("rewind");
  });

  it("wires the composer's attention callbacks to the attention controller", async () => {
    seedReadyAgent();
    await open();

    expect(composer().onAttentionInputFocus).toBe(h.attention.clearOnInputFocus);
    expect(composer().onAttentionPromptSend).toBe(h.attention.clearOnPromptSend);
  });

  it("lays the dock out fullscreen while the composer is fullscreen", async () => {
    h.fullscreen = true;
    seedReadyAgent();
    await open();

    expect(screen.getByTestId("composer-dock").getAttribute("data-fullscreen")).toBe("true");
  });

  it("joins the transcript to the composer so a selection can be quoted into it", async () => {
    seedReadyAgent();
    await open();

    expect(h.quoteTarget?.canQuote()).toBe(true);
    const passage = { text: "the **passage**", preview: "the passage" };
    h.quoteTarget?.quote(passage);

    expect(h.onQuote).toHaveBeenCalledExactlyOnceWith(passage);
  });

  it("has nowhere to quote into where the conversation shows no composer", async () => {
    seedReadyAgent();
    await open({ host: "sheet" });

    expect(h.quoteTarget?.canQuote()).toBe(false);
  });

  it("shows the agent's facts instead of a composer in the workspace sheet", async () => {
    h.facts = "Sonnet · 12% context";
    seedReadyAgent();
    await open({ host: "sheet" });

    expect(screen.queryByTestId("composer")).toBeNull();
    expect(screen.getByTestId("agent-pane-subtitle").textContent).toBe("Sonnet · 12% context");
  });

  it("omits the facts line in the sheet when there is nothing to say", async () => {
    seedReadyAgent();
    await open({ host: "sheet" });

    expect(screen.queryByTestId("agent-pane-subtitle")).toBeNull();
    expect(screen.getByTestId("agent-stream")).toBeTruthy();
  });

  it("makes the conversation read-only for an agent that cannot take messages", async () => {
    seedReadyAgent({
      capabilities: { supportsMessageSend: false },
      labels: { "ait.guest.display-name": "Alice" },
    } as unknown as Partial<Agent>);
    await open();

    expect(screen.queryByTestId("composer")).toBeNull();
    expect(stream().readOnly).toBe(true);
    expect(screen.getByTestId("agent-pane-subtitle").textContent).toBe(
      "taskBoard.readOnly · Alice",
    );
  });

  it("replaces the composer with the archived callout for an archived agent", async () => {
    h.goal = { text: "ship it" };
    seedReadyAgent({ archivedAt: new Date("2026-01-03T00:00:00.000Z") });
    await open();

    expect(screen.getByTestId("archived-callout")).toBeTruthy();
    expect(screen.queryByTestId("composer")).toBeNull();
    expect(screen.queryByTestId("agent-tracks")).toBeNull();
    expect(stream().bottomOverlayTailClearance).toBe(0);
    expect(h.timelineSyncStatus).toEqual({ status: "idle" });
  });

  it("covers the conversation and disables drops while the agent is being archived", async () => {
    h.archiving = true;
    seedReadyAgent();
    await open();

    expect(screen.getByTestId("agent-archiving-overlay").textContent).toContain(
      "agentPanel.states.archivingTitle",
    );
    expect(screen.queryByTestId("composer")).toBeNull();
    expect(screen.queryByTestId("agent-tracks")).toBeNull();
    expect(h.dropZoneDisabled).toBe(true);
  });

  it("clears attention when the pane loses focus and when it closes while focused", async () => {
    seedReadyAgent();
    const view = await open();
    expect(h.attention.clearOnAgentBlur).not.toHaveBeenCalled();

    view.rerender(tree(false));
    expect(h.attention.clearOnAgentBlur).toHaveBeenCalledTimes(1);

    view.rerender(tree(true));
    view.unmount();
    expect(h.attention.clearOnAgentBlur).toHaveBeenCalledTimes(2);
  });

  it("does not clear attention when it closes unfocused", async () => {
    seedReadyAgent();
    pane = paneValue({ kind: "agent", agentId: AGENT });
    const view = render(tree(false));
    await settle();

    view.unmount();

    expect(h.attention.clearOnAgentBlur).not.toHaveBeenCalled();
  });
});

describe("AgentConversationPanel history sync", () => {
  it("holds the first paint until authoritative history arrives", async () => {
    patchSession({ agents: new Map([[AGENT, agent()]]), historySyncGeneration: 1 });
    await open();

    expect(screen.getByTestId("agent-loading")).toBeTruthy();
    expect(screen.queryByTestId("agent-conversation-panel")).toBeNull();
  });

  it("holds the first paint while the agent's history request is in flight", async () => {
    createInitDeferred(getInitKey(SERVER, AGENT), "tail");
    patchSession({
      agents: new Map([[AGENT, agent()]]),
      agentHistorySyncGeneration: new Map([[AGENT, 0]]),
      initializingAgents: new Map([[AGENT, true]]),
    });
    await open();

    expect(screen.getByTestId("agent-loading")).toBeTruthy();
  });

  it("shows a just-created agent right away instead of waiting for history", async () => {
    useCreateFlowStore.getState().setPending({
      draftId: "draft-1",
      serverId: SERVER,
      agentId: AGENT,
      clientMessageId: "message-1",
      text: "Build the dashboard",
      timestamp: 1,
    });
    useCreateFlowStore.getState().markLifecycle({ draftId: "draft-1", lifecycle: "sent" });
    patchSession({ agents: new Map([[AGENT, agent()]]), historySyncGeneration: 1 });
    await open();

    expect(screen.getByTestId("agent-conversation-panel")).toBeTruthy();
    expect(stream().context.status).toBe("running");
    expect(stream().routeBottomAnchorRequest?.reason).toBe("initial-entry");
    expect(h.timelineSyncStatus).toEqual({ status: "catching_up", ui: "silent" });
    expect(screen.queryByTestId("agent-history-overlay")).toBeNull();
  });

  it("reports catch-up while the visible timeline is pending and clears it once synced", async () => {
    const sync = createTimelineSync("pending");
    patchSession({
      agents: new Map([[AGENT, agent()]]),
      agentHistorySyncGeneration: new Map([[AGENT, 0]]),
      viewedTimelineSync: sync.bridge,
    });
    await open();

    expect(screen.getByTestId("agent-conversation-panel")).toBeTruthy();
    expect(h.timelineSyncStatus).toMatchObject({ status: "catching_up" });
    expect(stream().isAuthoritativeHistoryReady).toBe(false);

    patchSession({ agentAuthoritativeHistoryApplied: new Map([[AGENT, true]]) });
    act(() => sync.set("ready"));

    expect(h.timelineSyncStatus).toEqual({ status: "idle" });
    expect(stream().isAuthoritativeHistoryReady).toBe(true);
  });

  it("ignores timeline catch-up while the pane is hidden", async () => {
    h.paneVisible = false;
    const sync = createTimelineSync("pending");
    seedReadyAgent();
    patchSession({ viewedTimelineSync: sync.bridge });
    await open();

    expect(screen.queryByTestId("agent-history-overlay")).toBeNull();
    expect(h.timelineSyncStatus).toBeNull();
  });

  it("fails the first load with the timeline error and retries it on request", async () => {
    const sync = createTimelineSync("error", "history unavailable");
    patchSession({
      agents: new Map([[AGENT, agent()]]),
      agentHistorySyncGeneration: new Map([[AGENT, 0]]),
      viewedTimelineSync: sync.bridge,
    });
    await open();

    expect(screen.getByTestId("agent-load-error").textContent).toContain("history unavailable");

    fireEvent.click(screen.getByTestId("agent-load-error-retry"));

    expect(sync.retryVisibleAgentTimeline).toHaveBeenCalledWith(AGENT);
  });

  it("keeps a loaded conversation up and offers a retry when a later sync fails", async () => {
    const sync = createTimelineSync("ready");
    seedReadyAgent();
    patchSession({ viewedTimelineSync: sync.bridge });
    await open();
    expect(screen.queryByTestId("agent-timeline-sync-error")).toBeNull();

    act(() => sync.set("error", "history unavailable"));

    expect(screen.getByTestId("agent-conversation-panel")).toBeTruthy();
    expect(screen.getByTestId("agent-timeline-sync-error").textContent).toContain(
      "agentPanel.states.timelineSyncFailed",
    );
    const retry = screen.getByTestId("agent-timeline-sync-retry") as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    expect(retry.textContent).toBe("common.actions.retry");

    fireEvent.click(retry);
    expect(sync.retryVisibleAgentTimeline).toHaveBeenCalledWith(AGENT);

    act(() => sync.set("retrying"));
    const retrying = screen.getByTestId("agent-timeline-sync-retry") as HTMLButtonElement;
    expect(retrying.disabled).toBe(true);
    expect(retrying.textContent).toBe("agentPanel.states.timelineSyncRetrying");
  });

  it("hides the sync failure while the connection itself is recovering", async () => {
    h.connectionRecovering = true;
    const sync = createTimelineSync("ready");
    seedReadyAgent();
    patchSession({ viewedTimelineSync: sync.bridge });
    await open();

    act(() => sync.set("error", "history unavailable"));

    expect(screen.queryByTestId("agent-timeline-sync-error")).toBeNull();
    expect(h.timelineSyncStatus).toEqual({ status: "sync_error", isRetrying: false });
  });
});

describe("AgentConversationPanel composer commands", () => {
  const workspaceKey = `${SERVER}:${WORKSPACE}`;

  it("opens the workspace changes for a review attachment only", async () => {
    seedReadyAgent();
    await open();

    composer().onOpenWorkspaceAttachment({ kind: "file" });
    expect(h.openWorkspaceChanges).not.toHaveBeenCalled();

    composer().onOpenWorkspaceAttachment({ kind: "review" });
    expect(h.openWorkspaceChanges).toHaveBeenCalledWith({
      isCompact: false,
      workspaceKey,
      checkout: { serverId: SERVER, cwd: "/repo", isGit: true },
      preferences: "side-pane-preferences",
    });
  });

  it("swaps the agent for a fresh draft with the same setup and archives it", async () => {
    const retargetCurrentTab = vi.fn();
    seedReadyAgent();
    await open({ retargetCurrentTab });

    await act(() => composer().onClientSlashCommand({ kind: "replace-agent-with-draft" }));

    expect(h.layout.unpinAgent).toHaveBeenCalledWith(workspaceKey, AGENT);
    expect(h.layout.hideAgent).toHaveBeenCalledWith(workspaceKey, AGENT);
    expect(retargetCurrentTab).toHaveBeenCalledWith({
      kind: "draft",
      draftId: "draft-generated",
      setup: { from: AGENT, provider: "claude" },
    });
    expect(h.layout.closeTab).not.toHaveBeenCalled();
    expect(h.archiveAgent).toHaveBeenCalledWith({ serverId: SERVER, agentId: AGENT });
  });

  it("closes the tab and archives the agent for any other client command", async () => {
    const retargetCurrentTab = vi.fn();
    seedReadyAgent();
    await open({ retargetCurrentTab });

    await act(() => composer().onClientSlashCommand({ kind: "archive-agent" }));

    expect(h.layout.closeTab).toHaveBeenCalledWith(workspaceKey, "tab-1");
    expect(retargetCurrentTab).not.toHaveBeenCalled();
    expect(h.archiveAgent).toHaveBeenCalledWith({ serverId: SERVER, agentId: AGENT });
  });

  it("refuses a client command once the agent is gone", async () => {
    seedReadyAgent();
    await open();
    const runCommand = composer().onClientSlashCommand;
    useSessionStore.getState().clearSession(SERVER);

    await expect(runCommand({ kind: "archive-agent" })).rejects.toThrow("Agent not found");
    expect(h.archiveAgent).not.toHaveBeenCalled();
  });
});

it("offers scheduled continuation only for the focused failed conversation", async () => {
  const runtimeInfo = {
    provider: "claude" as const,
    sessionId: "native",
    extra: { quotaFailure: { id: "22222222-2222-4222-8222-222222222222" } },
  };
  seedReadyAgent({ status: "error" });
  const view = await open();
  expect(view.queryByTestId("quota-offer")).toBeNull();
  seedReadyAgent({ status: "error", runtimeInfo });
  expect(view.getByTestId("quota-offer").textContent).toBe(AGENT);
  view.rerender(tree(false));
  expect(view.queryByTestId("quota-offer")).toBeNull();
  view.rerender(tree(true));
  seedReadyAgent({ status: "running", runtimeInfo });
  expect(view.queryByTestId("quota-offer")).toBeNull();
});
