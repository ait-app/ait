/**
 * @vitest-environment jsdom
 */
import type { AgentPermissionRequest } from "@ait/protocol/agent-types";
import React, { act, createRef, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import type { TurnPresentation } from "@/timeline/turn-liveness";
import type { PendingPermission } from "@/types/shared";
import type { StreamItem, ToolCallItem } from "@/types/stream";
import type { StreamRenderInput, StreamStrategy } from "./strategy";
import { AgentStreamView, type AgentStreamViewHandle, type AgentStreamViewProps } from "./view";

type StubProps = Record<string, unknown>;

const h = vi.hoisted(() => ({
  settings: {
    autoExpandReasoning: false,
    toolCallDetailLevel: "detailed" as "detailed" | "overview",
    chatOutlineEnabled: true,
    contentMaxWidth: 820,
    openInSidePane: { diffs: false },
  },
  session: null as Record<string, unknown> | null,
  compact: false,
  // A stub renders one element and leaves its current props on it, so a test reads the
  // props of what is mounted now rather than of every render that ever happened.
  createStub:
    (
      // React's own `createElement`, passed in because a hoisted block cannot import it.
      createElement: unknown,
      name: string,
      renderChildren?: (props: Record<string, unknown>) => unknown,
    ) =>
    (props: Record<string, unknown>) =>
      (createElement as (type: string, props: object, children?: unknown) => never)(
        "div",
        {
          "data-stub": name,
          ref: (node: unknown) => {
            if (node) (node as { stubProps?: unknown }).stubProps = props;
          },
        },
        renderChildren ? renderChildren(props) : props.children,
      ),
  renderInputs: [] as unknown[],
  renderViewport: null as ((input: unknown) => unknown) | null,
  forkAgent: vi.fn(),
  requestDirectoryListing: vi.fn(),
  remoteHistory: {
    isLoadingOlder: false,
    hasOlder: false,
    progressKey: null as string | null,
    loadOlder: vi.fn(),
  },
  navigateToWorkspace: vi.fn(),
  openWorkspaceTargetAtLocation: vi.fn(),
  openExplorerSidebarView: vi.fn(),
  fetchAgentTimeline: vi.fn(),
  chatOutlineInputs: [] as Record<string, unknown>[],
  chatOutline: {
    prompts: [{ seq: 1, preview: "First prompt" }],
    activePrompt: { subscribe: () => () => {}, getActiveSeq: () => null },
    jumpToPrompt: vi.fn(),
    reportReadingPosition: vi.fn(),
  },
  recordRenderProfileReasons: vi.fn(),
}));

vi.mock("@/components/message", async () => {
  const { createElement } = await import("react");
  const stub = (name: string) => h.createStub(createElement, name);
  return {
    AssistantMessage: stub("AssistantMessage"),
    AssistantTurnFooter: stub("AssistantTurnFooter"),
    CompactionMarker: stub("CompactionMarker"),
    LiveElapsed: stub("LiveElapsed"),
    Notification: stub("Notification"),
    SpeakMessage: stub("SpeakMessage"),
    TodoListCard: stub("TodoListCard"),
    ToolCall: stub("ToolCall"),
    UserMessage: h.createStub(
      createElement,
      "UserMessage",
      (props) => props.attribution as ReactNode,
    ),
    MessageOuterSpacingProvider: ({ children }: { children: ReactNode }) => children,
    STREAM_METADATA_FONT_SIZE: 12,
    ExpandableBadge: h.createStub(createElement, "ExpandableBadge", (props) => {
      const renderDetails = props.renderDetails as (() => ReactNode) | undefined;
      return props.isExpanded && renderDetails ? renderDetails() : null;
    }),
  };
});

vi.mock("@/components/voice-timeline-entry", async () => {
  const { createElement } = await import("react");
  return { VoiceTimelineEntry: h.createStub(createElement, "VoiceTimelineEntry") };
});
vi.mock("@/components/permission-request-card", async () => {
  const { createElement } = await import("react");
  return { PermissionRequestCard: h.createStub(createElement, "PermissionRequestCard") };
});
vi.mock("@/components/assistant-fork-menu", async () => {
  const { createElement } = await import("react");
  return { AssistantForkMenu: h.createStub(createElement, "AssistantForkMenu") };
});
vi.mock("@/components/synced-loader", () => ({ SyncedLoader: () => null }));
vi.mock("@/components/tool-call-sheet", () => ({
  ToolCallSheetProvider: ({ children }: { children: ReactNode }) => children,
  ToolCallSheetModal: ({ children }: { children: ReactNode }) => children,
  useToolCallSheetContextBridge: () => null,
}));
vi.mock("@/agent-stream/chat-find", async () => {
  const { createElement } = await import("react");
  return {
    ChatFind: h.createStub(createElement, "ChatFind"),
    ChatFindExpansion: ({ children }: { children: (full: boolean) => ReactNode }) =>
      children(false),
  };
});
vi.mock("@/agent-stream/chat-outline/rail", async () => {
  const { createElement } = await import("react");
  return { ChatOutlineRail: h.createStub(createElement, "ChatOutlineRail") };
});
vi.mock("@/agent-stream/chat-outline/use-chat-outline", () => ({
  useChatOutline: (input: Record<string, unknown>) => {
    h.chatOutlineInputs.push(input);
    return h.chatOutline;
  },
}));
vi.mock("@/assistant-file-links", async () => {
  const { createElement } = await import("react");
  const { normalizeInlinePathTarget } = await import("@/assistant-file-links/parse");
  return {
    normalizeInlinePathTarget,
    AssistantFileLinkResolverProvider: h.createStub(
      createElement,
      "AssistantFileLinkResolverProvider",
    ),
  };
});
vi.mock("@/assistant-selection-copy/surface", () => ({
  AssistantSelectionCopySurface: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/chat-quote/surface", async () => {
  const { createElement } = await import("react");
  return { ChatQuoteSurface: h.createStub(createElement, "ChatQuoteSurface") };
});
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/hooks/use-file-explorer-actions", () => ({
  useFileExplorerActions: () => ({ requestDirectoryListing: h.requestDirectoryListing }),
}));
vi.mock("@/hooks/use-fork-agent", () => ({ useForkAgent: () => h.forkAgent }));
vi.mock("@/hooks/use-load-older-agent-history", () => ({
  useLoadOlderAgentHistory: () => h.remoteHistory,
}));
vi.mock("@/hooks/use-revealed-text", () => ({ useRevealedText: (text: string) => text }));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: (selector: (settings: typeof h.settings) => unknown) => selector(h.settings),
  resolveContentMaxWidth: (settings: typeof h.settings) => settings.contentMaxWidth,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ fetchAgentTimeline: h.fetchAgentTimeline }),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: h.navigateToWorkspace,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({ sessions: h.session ? { "server-1": h.session } : {} }),
}));
vi.mock("@/utils/render-profiler", () => ({
  recordRenderProfileReasons: h.recordRenderProfileReasons,
}));
vi.mock("@/workspace-tabs/explorer-sidebar", () => ({
  openExplorerSidebarView: h.openExplorerSidebarView,
}));
vi.mock("@/workspace-tabs/open-beside", () => ({
  openWorkspaceTargetAtLocation: h.openWorkspaceTargetAtLocation,
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "div" },
  FadeIn: { duration: () => undefined },
  FadeOut: { duration: () => undefined },
}));
// The view's own decisions are under test, so rows are laid out by a plain list that
// calls the renderers the view hands to its viewport.
vi.mock("./strategy-resolver", async () => {
  const { createStreamStrategy } = await import("./strategy");
  const strategies = new Map<boolean, StreamStrategy>();
  return {
    resolveStreamRenderStrategy: (input: { isMobileBreakpoint: boolean }) => {
      let strategy = strategies.get(input.isMobileBreakpoint);
      if (!strategy) {
        strategy = createStreamStrategy({
          render: (renderInput) => h.renderViewport?.(renderInput) as ReactNode,
          orderTailReverse: false,
          orderHeadReverse: false,
          assistantTurnTraversalStep: -1,
          historyLiveBoundaryEdge: "last",
          liveHeadHistoryBoundaryEdge: "first",
          frameChildOrder: "content-then-footer",
          flatListInverted: false,
          bottomAnchorTransportBehavior: {
            verificationDelayFrames: 0,
            verificationRetryMode: "rescroll",
          },
          isNearBottom: () => true,
        });
        strategies.set(input.isMobileBreakpoint, strategy);
      }
      return strategy;
    },
  };
});

const viewport = {
  focus: vi.fn(),
  scrollToBottom: vi.fn(),
  prepareForViewportChange: vi.fn(),
};

function HarnessViewport({ input }: { input: StreamRenderInput }) {
  h.renderInputs.push(input);
  const { viewportRef } = input;
  useEffect(() => {
    viewportRef.current = viewport;
    return () => {
      viewportRef.current = null;
    };
  }, [viewportRef]);
  const history = [...input.segments.historyVirtualized, ...input.segments.historyMounted];
  return (
    <div data-testid="harness-viewport">
      {history.map((item, index) => (
        <div key={item.id} data-row={item.id}>
          {input.renderers.renderHistoryMountedRow(item, index, history)}
        </div>
      ))}
      {input.segments.liveHead.map((item, index) => (
        <div key={item.id} data-live-row={item.id}>
          {input.renderers.renderLiveHeadRow(item, index, input.segments.liveHead)}
        </div>
      ))}
      <div data-testid="live-auxiliary">{input.renderers.renderLiveAuxiliary()}</div>
      {input.listEmptyComponent}
    </div>
  );
}
h.renderViewport = (input) => <HarnessViewport input={input as StreamRenderInput} />;

const AGENT_ID = "agent-1";
const IDLE_TURN: TurnPresentation = {
  isActive: false,
  isCancelling: false,
  startedAt: null,
  turnId: null,
};
const RUNNING_TURN: TurnPresentation = {
  isActive: true,
  isCancelling: false,
  startedAt: new Date("2026-04-20T00:01:00.000Z"),
  turnId: "turn-live",
};

function at(second: number): Date {
  return new Date(Date.UTC(2026, 3, 20, 0, 0, second));
}

function userMessage(id: string, second: number, extra: Partial<StreamItem> = {}): StreamItem {
  return {
    kind: "user_message",
    id,
    text: `Prompt ${id}`,
    timestamp: at(second),
    ...extra,
  } as StreamItem;
}

function assistantMessage(id: string, second: number, extra: Partial<StreamItem> = {}): StreamItem {
  return {
    kind: "assistant_message",
    id,
    messageId: id,
    text: `Answer ${id}`,
    timestamp: at(second),
    ...extra,
  } as StreamItem;
}

function shellCall(id: string, second: number, status = "completed"): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at(second),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name: "shell",
        status,
        error: null,
        detail: { type: "shell", command: `run ${id}` },
      },
    },
  } as ToolCallItem;
}

function writeCall(id: string, second: number, filePath: string, content: string): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at(second),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name: "write",
        status: "completed",
        error: null,
        detail: { type: "write", filePath, content },
      },
    },
  } as ToolCallItem;
}

function createSession(overrides: Record<string, unknown> = {}) {
  return {
    client: null,
    agents: new Map<string, unknown>(),
    agentDetails: new Map<string, unknown>(),
    agentStreamHead: new Map<string, StreamItem[]>(),
    serverInfo: { features: {} },
    agentTimelineCursor: new Map<string, { epoch: string }>(),
    agentTimelineHasNewer: new Map<string, boolean>(),
    ...overrides,
  };
}

function createContext(overrides: Partial<AgentScreenAgent> = {}): AgentScreenAgent {
  return {
    serverId: "server-1",
    id: AGENT_ID,
    status: "idle",
    cwd: "/repo",
    workspaceId: "workspace-1",
    ...overrides,
  };
}

const NO_PERMISSIONS = new Map<string, PendingPermission>();

function createProps(overrides: Partial<AgentStreamViewProps> = {}): AgentStreamViewProps {
  return {
    agentId: AGENT_ID,
    serverId: "server-1",
    context: createContext(),
    streamItems: [],
    pendingPermissions: NO_PERMISSIONS,
    turnPresentation: IDLE_TURN,
    ...overrides,
  };
}

function propsOf<T = StubProps>(name: string): T[] {
  return Array.from(container?.querySelectorAll(`[data-stub="${name}"]`) ?? []).map(
    (node) => (node as unknown as { stubProps: T }).stubProps,
  );
}

function lastProps<T = StubProps>(name: string): T {
  const last = propsOf<T>(name).at(-1);
  if (!last) throw new Error(`${name} was not rendered`);
  return last;
}

function lastRenderInput(): StreamRenderInput {
  const input = h.renderInputs.at(-1) as StreamRenderInput | undefined;
  if (!input) throw new Error("The viewport was not rendered");
  return input;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(
  props: AgentStreamViewProps,
  options: { active?: boolean; ref?: React.Ref<AgentStreamViewHandle> } = {},
) {
  if (!root) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  act(() =>
    root?.render(
      <RetainedPanelActiveContext.Provider value={options.active ?? true}>
        <AgentStreamView {...props} ref={options.ref} />
      </RetainedPanelActiveContext.Provider>,
    ),
  );
}

beforeEach(() => {
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
  });
  h.session = createSession();
  h.compact = false;
  h.settings.autoExpandReasoning = false;
  h.settings.toolCallDetailLevel = "detailed";
  h.settings.chatOutlineEnabled = true;
  h.settings.openInSidePane.diffs = false;
  h.remoteHistory.isLoadingOlder = false;
  h.remoteHistory.hasOlder = false;
  h.remoteHistory.progressKey = null;
  h.remoteHistory.loadOlder.mockReturnValue(true);
  h.forkAgent.mockResolvedValue(undefined);
  h.requestDirectoryListing.mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  h.renderInputs.length = 0;
  h.chatOutlineInputs.length = 0;
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("AgentStreamView rows", () => {
  it("preserves the duplicate set for history rows across normal appends and only changes it for a new collision", () => {
    const guest = (id: string, second: number) =>
      userMessage(id, second, {
        author: { kind: "guest", displayName: "Alex", userId: id, shareId: "team" },
      });
    const first = guest("first", 1);
    const second = guest("second", 2);
    const ordinary = userMessage("ordinary", 3);
    const duplicates = (items: StreamItem[]) => {
      render(createProps({ streamItems: items }));
      const line = propsOf<{
        attribution: React.ReactElement<{ duplicates: ReadonlySet<string> }>;
      }>("UserMessage")[0].attribution;
      return line.props.duplicates;
    };
    const empty = duplicates([first]);
    expect(empty.size).toBe(0);
    expect(duplicates([first, ordinary])).toBe(empty);
    const collision = duplicates([first, second]);
    expect([...collision]).toEqual(["Alex"]);
    expect(duplicates([first, second, ordinary])).toBe(collision);
    expect(duplicates([first])).toBe(empty);
  });
  it("keeps local owner bubbles plain, labels agent handoffs and identifies the owner to guests", () => {
    const streamItems = [
      userMessage("own", 1, { author: { kind: "owner" } }),
      userMessage("peer", 2, { author: { kind: "agent", shortId: "af13d075" } }),
    ];
    render(createProps({ streamItems }));
    const [own, peer] = propsOf("UserMessage");
    expect(own.attribution).toBeNull();
    expect(own.guest).toBe(false);
    expect(peer.guest).toBe(false);
    expect(container?.textContent).not.toContain("Owner");
    expect(container?.textContent).toContain("Agent · af13d075");

    render(createProps({ streamItems, serverId: "shared:team" }));
    expect(container?.textContent).toContain("Owner");
  });

  it("shows verified attribution and leaves imported messages unattributed", () => {
    const item = userMessage("u1", 1, {
      author: {
        kind: "guest",
        userId: "3e27d140-1111",
        shareId: "team",
        displayName: "Alex",
        groupName: "Engineering",
        deviceName: "Phone",
      },
    });
    render(createProps({ streamItems: [item, userMessage("u2", 2)] }));
    expect(container?.textContent).toContain("Alex");
    expect(container?.textContent).toContain("Engineering · Phone");
    expect(container?.textContent).toContain("Guest");
    expect(container?.textContent).not.toContain("3e27d140");
    expect(container?.textContent).not.toContain("Owner");
  });
  it("shows the empty state only while there is nothing to show", () => {
    render(createProps());
    expect(container?.textContent).toContain("Start chatting with this agent...");

    render(createProps({ streamItems: [userMessage("u1", 1)] }));
    expect(container?.textContent).not.toContain("Start chatting with this agent...");
  });

  it("puts the transcript where a selection in it can be quoted", () => {
    render(createProps({ streamItems: [userMessage("u1", 1), assistantMessage("a1", 2)] }));

    const surface = container?.querySelector('[data-stub="ChatQuoteSurface"]');
    expect(surface?.querySelector('[data-stub="UserMessage"]')).toBeTruthy();
    expect(surface?.querySelector('[data-stub="AssistantMessage"]')).toBeTruthy();
  });

  it("renders a user message with its identity and marks a submission still in flight", () => {
    const sent = userMessage("u1", 1, { clientMessageId: "client-1", messageId: "m1" });
    const pending = userMessage("u2", 2, { clientMessageId: "client-2" });
    render(
      createProps({
        context: createContext({ capabilities: { supportsStreaming: true } as never }),
        streamItems: [sent, pending],
        pendingMessageSubmissions: [{ clientMessageId: "client-2" }] as never,
      }),
    );

    const [first, second] = propsOf("UserMessage");
    expect(first).toMatchObject({
      serverId: "server-1",
      agentId: AGENT_ID,
      messageId: "m1",
      message: "Prompt u1",
      timestamp: at(1).getTime(),
      capabilities: { supportsStreaming: true },
      isPending: false,
    });
    expect(second).toMatchObject({ message: "Prompt u2", isPending: true });
  });

  it("keeps an old host's untracked optimistic command visible and idle through acceptance", () => {
    // Ait v1 advertises canonical prompts exactly when it implements send.
    // Earlier hosts could accept the command without tracking a submission.
    h.session = createSession({ serverInfo: { features: {} } });
    const prompt = "/goal clear";
    const command = userMessage("u1", 1, { text: prompt, clientMessageId: "untracked" });
    const expectIdleRow = () => {
      expect(propsOf("UserMessage")).toMatchObject([{ message: prompt, isPending: false }]);
      expect(container?.querySelector('[data-testid="turn-working-indicator"]')).toBeNull();
    };
    render(createProps({ streamItems: [command] }));
    expectIdleRow();
    render(
      createProps({ streamItems: [command, assistantMessage("a1", 2, { text: "Goal cleared." })] }),
    );
    expectIdleRow();
    expect(propsOf("AssistantMessage")).toMatchObject([{ message: "Goal cleared." }]);
  });

  it("renders an assistant message with the workspace it resolves images and links in", () => {
    render(createProps({ streamItems: [userMessage("u1", 1), assistantMessage("a1", 2)] }));

    expect(lastProps("AssistantMessage")).toMatchObject({
      message: "Answer a1",
      workspaceRoot: "/repo",
      serverId: "server-1",
      renderFullContent: false,
    });
    expect(String(lastProps("AssistantMessage").occurrenceKey)).toContain(AGENT_ID);
    expect(lastProps("AssistantFileLinkResolverProvider")).toMatchObject({
      serverId: "server-1",
      workspaceRoot: "/repo",
    });
  });

  it("renders reasoning as a thinking tool call that follows the auto-expand setting", () => {
    const thought = (id: string, status: string) =>
      ({ kind: "thought", id, text: `Thinking ${id}`, status, timestamp: at(2) }) as StreamItem;
    h.settings.autoExpandReasoning = true;
    render(createProps({ streamItems: [userMessage("u1", 1), thought("t1", "ready")] }));

    expect(lastProps("ToolCall")).toMatchObject({
      toolName: "thinking",
      args: "Thinking t1",
      status: "completed",
      isLastInSequence: true,
      defaultExpanded: true,
      forceInline: true,
    });

    h.settings.autoExpandReasoning = false;
    render(
      createProps({
        agentId: "agent-2",
        streamItems: [userMessage("u1", 1), thought("t2", "loading")],
        turnPresentation: RUNNING_TURN,
      }),
    );

    expect(lastProps("ToolCall")).toMatchObject({
      args: "Thinking t2",
      status: "executing",
      defaultExpanded: false,
      forceInline: false,
    });
  });

  it("renders agent and orchestrator tool calls with their own payload fields", () => {
    const orchestratorCall = {
      kind: "tool_call",
      id: "tool-2",
      timestamp: at(3),
      payload: {
        source: "orchestrator",
        data: {
          toolCallId: "tool-2",
          toolName: "create_agent",
          arguments: { title: "child" },
          result: { ok: true },
          status: "completed",
        },
      },
    } as StreamItem;
    render(
      createProps({
        streamItems: [userMessage("u1", 1), shellCall("tool-1", 2), orchestratorCall],
      }),
    );

    const [agentCall, orchestrator] = propsOf("ToolCall");
    expect(agentCall).toMatchObject({
      serverId: "server-1",
      toolName: "shell",
      status: "completed",
      detail: { type: "shell", command: "run tool-1" },
      cwd: "/repo",
      isLastInSequence: false,
    });
    expect(orchestrator).toMatchObject({
      toolName: "create_agent",
      args: { title: "child" },
      result: { ok: true },
      isLastInSequence: true,
    });
  });

  it("renders a speak call as spoken text, and as a tool call when it has nothing to say", () => {
    const speak = (id: string, input: unknown, second: number) =>
      ({
        kind: "tool_call",
        id,
        timestamp: at(second),
        payload: {
          source: "agent",
          data: {
            provider: "claude",
            callId: id,
            name: "speak",
            status: "completed",
            error: null,
            detail: { type: "unknown", input, output: null },
          },
        },
      }) as StreamItem;
    render(
      createProps({
        streamItems: [userMessage("u1", 1), speak("s1", "Hello there", 2), speak("s2", "  ", 3)],
      }),
    );

    expect(propsOf("SpeakMessage")).toEqual([{ message: "Hello there" }]);
    expect(propsOf("ToolCall").map((props) => props.toolName)).toEqual(["speak"]);
  });

  it("renders notifications, todo lists, compaction markers and voice entries", () => {
    const voicePayload = { type: "voice", id: "v1" };
    render(
      createProps({
        streamItems: [
          {
            kind: "notification",
            sourceType: "error",
            id: "n1",
            timestamp: at(1),
            level: "error",
            message: "Rate limited",
          },
          {
            kind: "todo_list",
            id: "todo-1",
            timestamp: at(2),
            provider: "claude",
            items: [{ text: "Write tests", completed: false }],
            activity: "idle",
          },
          {
            kind: "compaction",
            id: "c1",
            timestamp: at(3),
            status: "completed",
            compactionId: "c1",
            trigger: "auto",
            preTokens: 1200,
          },
          { kind: "voice", id: "v1", timestamp: at(4), payload: voicePayload },
        ] as unknown as StreamItem[],
      }),
    );

    expect(lastProps("Notification")).toEqual({
      level: "error",
      message: "Rate limited",
      isLastInSequence: false,
    });
    expect(lastProps("TodoListCard")).toEqual({
      items: [{ text: "Write tests", completed: false }],
      activity: "idle",
    });
    expect(lastProps("CompactionMarker")).toEqual({
      status: "completed",
      trigger: "auto",
      preTokens: 1200,
    });
    expect(lastProps("VoiceTimelineEntry")).toEqual({ item: voicePayload });
  });

  it("gives a plugin item no row content of its own", () => {
    const plugin = {
      kind: "plugin",
      id: "p1",
      timestamp: at(2),
      pluginId: "plugin",
      pluginItemId: "p1",
      itemKind: "card",
      version: 1,
      data: null,
    } as StreamItem;
    render(createProps({ streamItems: [userMessage("u1", 1), plugin] }));

    expect(container?.querySelector('[data-row="u1"]')?.childElementCount).toBe(1);
    expect(container?.querySelector('[data-row="p1"]')?.childElementCount).toBe(0);
  });

  it("reads the live head from the session when none is passed in", () => {
    h.session = createSession({
      agentStreamHead: new Map([[AGENT_ID, [assistantMessage("live", 5)]]]),
    });
    render(createProps({ streamItems: [userMessage("u1", 1)], turnPresentation: RUNNING_TURN }));

    expect(lastProps("AssistantMessage")).toMatchObject({ message: "Answer live" });

    render(
      createProps({
        streamItems: [userMessage("u1", 1)],
        streamHead: [assistantMessage("given", 6)],
        turnPresentation: RUNNING_TURN,
      }),
    );
    expect(lastProps("AssistantMessage")).toMatchObject({ message: "Answer given" });
  });

  it("settles a visualization block when a new paragraph starts and keeps its row at turn completion", () => {
    const marker = '\uE200visualize\uE202{"path":"/repo/scene.html"}\uE201';
    const first = assistantMessage("viz", 1, { text: marker });
    const next = assistantMessage("viz", 1, { text: marker + "\n\nConclusion" });
    render(createProps({ streamHead: [first], turnPresentation: RUNNING_TURN }));
    expect(lastProps("AssistantMessage")).toMatchObject({ message: marker, phase: "streaming" });

    render(createProps({ streamHead: [next], turnPresentation: RUNNING_TURN }));
    expect(propsOf("AssistantMessage")).toMatchObject([
      { message: marker, phase: "complete" },
      { message: "Conclusion", phase: "streaming" },
    ]);
    const previewRow = '[data-row="viz:block:0"] [data-stub="AssistantMessage"]';
    const settled = container?.querySelector(previewRow);
    expect(settled).toBeTruthy();

    render(createProps({ streamItems: [next], streamHead: [], turnPresentation: IDLE_TURN }));
    expect(container?.querySelector(previewRow)).toBe(settled);
  });

  it("keeps showing the last active stream while its panel is hidden", () => {
    const first = [userMessage("u1", 1)];
    render(createProps({ streamItems: first }));

    render(createProps({ streamItems: [...first, userMessage("u2", 2)] }), { active: false });
    expect(lastRenderInput().segments.historyMounted.map((item) => item.id)).toEqual(["u1"]);

    render(createProps({ streamItems: [...first, userMessage("u2", 2)] }), { active: true });
    expect(lastRenderInput().segments.historyMounted.map((item) => item.id)).toEqual(["u1", "u2"]);
  });
});

describe("AgentStreamView tool call groups", () => {
  const groupedItems = [
    userMessage("u1", 1),
    shellCall("tool-1", 2),
    shellCall("tool-2", 3),
    assistantMessage("a1", 4),
  ];

  it("collapses a run of tool calls into one summary at the overview detail level", () => {
    h.settings.toolCallDetailLevel = "overview";
    render(createProps({ streamItems: groupedItems }));

    expect(propsOf("ExpandableBadge").length).toBe(1);
    expect(lastProps("ExpandableBadge")).toMatchObject({
      testID: "tool-call-group",
      isExpanded: false,
      isLoading: false,
    });
    expect(lastProps("ExpandableBadge").label).toBe("Ran 2 commands");
    expect(propsOf("ToolCall")).toEqual([]);
  });

  it("lists the grouped calls with a capped detail height once the group is expanded", () => {
    h.settings.toolCallDetailLevel = "overview";
    render(createProps({ streamItems: groupedItems }));

    act(() => (lastProps("ExpandableBadge").onToggle as () => void)());

    expect(lastProps("ExpandableBadge")).toMatchObject({ isExpanded: true });
    const calls = propsOf("ToolCall").slice(-2);
    expect(calls.map((props) => props.detail)).toEqual([
      { type: "shell", command: "run tool-1" },
      { type: "shell", command: "run tool-2" },
    ]);
    expect(calls.map((props) => props.maxDetailHeight)).toEqual([200, 200]);
    expect(calls.map((props) => props.isLastInSequence)).toEqual([false, true]);
    // An expanded group is display state the viewport has to revise the host row for.
    const expandedGroupIds = () =>
      lastRenderInput().historyRowRevision?.displayStateById as unknown as Set<string>;
    expect(expandedGroupIds().size).toBe(1);
    expect(lastRenderInput().liveHeadRowRevision).toBe(expandedGroupIds());

    act(() => (lastProps("ExpandableBadge").onToggle as () => void)());
    expect(lastProps("ExpandableBadge")).toMatchObject({ isExpanded: false });
    expect(expandedGroupIds().size).toBe(0);
  });

  it("collapses expanded groups again when the view moves to another agent", () => {
    h.settings.toolCallDetailLevel = "overview";
    render(createProps({ streamItems: groupedItems }));
    act(() => (lastProps("ExpandableBadge").onToggle as () => void)());
    expect(lastProps("ExpandableBadge")).toMatchObject({ isExpanded: true });

    render(createProps({ agentId: "agent-2", streamItems: groupedItems }));

    expect(lastProps("ExpandableBadge")).toMatchObject({ isExpanded: false });
  });

  it("renders every call on its own at the detailed level", () => {
    render(createProps({ streamItems: groupedItems }));

    expect(propsOf("ExpandableBadge").length).toBe(0);
    expect(propsOf("ToolCall").map((props) => props.maxDetailHeight)).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("AgentStreamView permissions and tail spacing", () => {
  function permission(agentId: string, id: string): PendingPermission {
    return {
      key: `${agentId}:${id}`,
      agentId,
      request: { id, kind: "tool" } as unknown as AgentPermissionRequest,
    };
  }

  it("shows only this agent's pending permissions", () => {
    const pendingPermissions = new Map([
      ["a", permission(AGENT_ID, "perm-1")],
      ["b", permission("other-agent", "perm-2")],
    ]);
    render(createProps({ streamItems: [userMessage("u1", 1)], pendingPermissions }));

    expect(propsOf("PermissionRequestCard").map((props) => props.permission)).toEqual([
      { key: `${AGENT_ID}:perm-1`, agentId: AGENT_ID, request: { id: "perm-1", kind: "tool" } },
    ]);
    expect(container?.textContent).not.toContain("Start chatting with this agent...");
  });

  it("keeps a permission whose response the daemon has not confirmed yet", () => {
    const unconfirmed = { id: "perm-9", kind: "tool" } as unknown as AgentPermissionRequest;
    const client = {
      permissionResponses: {
        subscribe: () => () => {},
        version: 1,
        unconfirmed: (agentId: string) => (agentId === AGENT_ID ? [unconfirmed] : []),
      },
    };
    h.session = createSession({ client });
    render(createProps({ streamItems: [userMessage("u1", 1)] }));

    expect(lastProps("PermissionRequestCard")).toMatchObject({
      client,
      permission: { key: `${AGENT_ID}:perm-9`, request: unconfirmed },
    });
  });

  it("reserves tail space for a bottom overlay beyond what the turn footer already leaves", () => {
    const auxiliaryHeights = () =>
      Array.from(
        container?.querySelectorAll<HTMLElement>('[data-testid="live-auxiliary"] > div') ?? [],
      )
        .map((node) => node.style.height)
        .filter(Boolean);

    render(createProps({ bottomOverlayTailClearance: 120 }));
    expect(auxiliaryHeights()).toEqual(["120px"]);

    // A completed turn's footer already leaves its own bottom spacing.
    render(
      createProps({
        streamItems: [userMessage("u1", 1), assistantMessage("a1", 2)],
        bottomOverlayTailClearance: 120,
      }),
    );
    const [remaining] = auxiliaryHeights();
    expect(Number.parseFloat(remaining ?? "")).toBeGreaterThan(0);
    expect(Number.parseFloat(remaining ?? "")).toBeLessThan(120);
  });
});

describe("AgentStreamView turn footers", () => {
  const twoTurns = [
    userMessage("u1", 1),
    assistantMessage("a1", 2, { timelineCursor: { epoch: "e1", seq: 2 } }),
    userMessage("u2", 3),
    assistantMessage("a2", 4, { timelineCursor: { epoch: "e1", seq: 4 } }),
  ];

  it("puts a footer under each completed response that copies that response's text", () => {
    render(createProps({ streamItems: twoTurns }));

    const footers = propsOf<{ getContent: () => string }>("AssistantTurnFooter");
    expect(footers.map((footer) => footer.getContent()).toSorted()).toEqual([
      "Answer a1",
      "Answer a2",
    ]);
    // The earlier response carries its footer in its row; the latest sits in the tail.
    expect(
      container?.querySelector('[data-row="a1:block:0"] [data-stub="AssistantTurnFooter"]'),
    ).not.toBeNull();
    expect(
      container?.querySelector('[data-testid="live-auxiliary"] [data-stub="AssistantTurnFooter"]'),
    ).not.toBeNull();
  });

  it("forks a completed turn at its message when the host has no timeline cursors", async () => {
    render(createProps({ streamItems: twoTurns }));
    const footer = propsOf<{ getContent: () => string; onFork: (target: string) => unknown }>(
      "AssistantTurnFooter",
    ).find((props) => props.getContent() === "Answer a1");

    await act(async () => {
      await footer?.onFork("new-tab");
    });

    expect(h.forkAgent).toHaveBeenCalledWith({
      agentId: AGENT_ID,
      agent: expect.objectContaining({ id: AGENT_ID }),
      workspaceId: "workspace-1",
      target: "new-tab",
      boundary: { boundaryMessageId: "a1" },
    });
  });

  it("forks at the timeline cursor when the host supports it", async () => {
    h.session = createSession({ serverInfo: { features: { agentForkContextCursor: true } } });
    render(createProps({ streamItems: twoTurns }));
    const footer = propsOf<{ getContent: () => string; onFork: (target: string) => unknown }>(
      "AssistantTurnFooter",
    ).find((props) => props.getContent() === "Answer a2");

    await act(async () => {
      await footer?.onFork("new-tab");
    });

    expect(h.forkAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        boundary: { boundaryCursor: { epoch: "e1", seq: 4 }, boundaryMessageId: "a2" },
      }),
    );
  });

  it("shows the working indicator while a turn runs and forks it with no boundary", async () => {
    render(createProps({ streamItems: [userMessage("u1", 1)], turnPresentation: RUNNING_TURN }));

    expect(container?.querySelector('[data-testid="turn-working-indicator"]')).not.toBeNull();
    expect(lastProps("LiveElapsed")).toMatchObject({ active: true });
    expect(lastProps("LiveElapsed").startedAt).toBeInstanceOf(Date);

    await act(async () => {
      await (lastProps("AssistantForkMenu").onFork as (target: string) => unknown)("new-tab");
    });

    expect(h.forkAgent).toHaveBeenCalledTimes(1);
    expect(h.forkAgent.mock.calls[0]![0]).toEqual({
      agentId: AGENT_ID,
      agent: expect.objectContaining({ id: AGENT_ID }),
      workspaceId: "workspace-1",
      target: "new-tab",
    });
  });

  it("offers no fork actions in a read-only view", () => {
    render(createProps({ streamItems: twoTurns, readOnly: true }));
    expect(propsOf("AssistantTurnFooter").map((props) => props.onFork)).toEqual([
      undefined,
      undefined,
    ]);

    render(
      createProps({
        streamItems: [userMessage("u1", 1)],
        turnPresentation: RUNNING_TURN,
        readOnly: true,
      }),
    );
    expect(container?.querySelector('[data-testid="turn-working-indicator"]')).not.toBeNull();
    expect(propsOf("AssistantForkMenu")).toEqual([]);
  });

  it("shows the waiting background task status in the running footer and hides it when disconnected", () => {
    const waitingAgent = {
      id: AGENT_ID,
      runtimeInfo: {
        provider: "antigravity",
        sessionId: "native-1",
        extra: {
          backgroundTasks: {
            waiting: true,
            tasks: [{ id: "task-1", kind: "schedule", summary: "60m check", isDaemon: false }],
          },
        },
      },
    };
    h.session = createSession({
      agents: new Map([[AGENT_ID, waitingAgent]]),
      client: { isConnected: true },
    });
    render(createProps({ streamItems: [userMessage("u1", 1)], turnPresentation: RUNNING_TURN }));
    expect(
      container?.querySelector('[data-testid="turn-working-waiting-status"]')?.textContent,
    ).toBe("Waiting on 60m check");

    h.session = createSession({
      agents: new Map([[AGENT_ID, waitingAgent]]),
      client: { isConnected: false },
    });
    render(createProps({ streamItems: [userMessage("u1", 1)], turnPresentation: RUNNING_TURN }));
    expect(container?.querySelector('[data-testid="turn-working-waiting-status"]')).toBeNull();
  });
});

describe("AgentStreamView turn changes", () => {
  const cards = () =>
    Array.from(container?.querySelectorAll('[data-testid="turn-changes-card"]') ?? []);
  const press = (element: Element | null | undefined) => {
    if (!(element instanceof HTMLElement)) throw new Error("Nothing to press");
    act(() => element.click());
  };
  const pressHeader = (scope: string) =>
    press(container?.querySelector(`${scope} [data-testid="turn-changes-header"]`));
  const pressFile = (index: number) =>
    press(container?.querySelectorAll('[data-testid="turn-changes-file"]')[index]);
  const twoTurns = [
    userMessage("u1", 1),
    writeCall("w1", 2, "/repo/src/a.ts", "one\ntwo\n"),
    writeCall("w2", 3, "/tmp/outside.txt", "x"),
    assistantMessage("a1", 4),
    userMessage("u2", 5),
    assistantMessage("a2", 6),
  ];

  it.each(["detailed", "overview"] as const)(
    "adds the files a completed turn changed to its footer at the %s level",
    (level) => {
      h.settings.toolCallDetailLevel = level;
      render(createProps({ streamItems: twoTurns }));

      expect(cards()).toHaveLength(1);
      expect(
        container?.querySelector('[data-row="a1:block:0"] [data-testid="turn-changes-card"]'),
      ).not.toBeNull();
      // Two lines from one file and one from the other, collapsed.
      expect(cards()[0]?.textContent).toContain("+3-0");
      expect(container?.querySelector('[data-testid="turn-changes-file"]')).toBeNull();
    },
  );

  it("keeps the completed footer on the assistant when the snapshot is the last row", () => {
    const snapshot: StreamItem = {
      kind: "plugin",
      id: "ait/s",
      pluginId: "ait",
      pluginItemId: "s",
      itemKind: "turn-changes",
      timestamp: at(4),
      version: 1,
      data: {
        files: [{ path: "generated.ts", added: true, deleted: false, additions: 19, deletions: 0 }],
      },
    };
    render(
      createProps({ streamItems: [assistantMessage("a1", 3), snapshot, userMessage("u2", 5)] }),
    );
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.textContent).toContain("+19-0");
    pressHeader('[data-row="a1:block:0"]');
    pressFile(0);
    expect(h.openWorkspaceTargetAtLocation).toHaveBeenCalledWith(
      expect.objectContaining({
        target: {
          kind: "turn_file_diff",
          agentId: AGENT_ID,
          path: "/repo/generated.ts",
          anchorCallId: "ait/s",
        },
      }),
    );
  });

  it("updates the running turn's card as its calls arrive", () => {
    const tail = [userMessage("u1", 1), writeCall("w1", 2, "/repo/a.ts", "a")];
    render(createProps({ streamItems: tail, turnPresentation: RUNNING_TURN }));
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.textContent).toContain("+1-0");

    pressHeader('[data-testid="live-auxiliary"]');
    render(
      createProps({
        streamItems: [...tail, writeCall("w2", 3, "/repo/b.ts", "b")],
        turnPresentation: RUNNING_TURN,
      }),
    );

    expect(cards()[0]?.textContent).toContain("+2-0");
    expect(container?.querySelectorAll('[data-testid="turn-changes-file"]')).toHaveLength(2);
  });

  it.each([
    { diffsBeside: false, location: "main" },
    { diffsBeside: true, location: "side" },
  ])(
    "opens the recorded turn diff on desktop (diffs beside: $diffsBeside)",
    ({ diffsBeside, location }) => {
      h.settings.openInSidePane.diffs = diffsBeside;
      render(createProps({ streamItems: twoTurns }));
      pressHeader('[data-row="a1:block:0"]');
      pressFile(0);

      // Without the setting the diff is a new tab; it must not split the workspace.
      expect(h.openWorkspaceTargetAtLocation).toHaveBeenCalledWith(
        expect.objectContaining({
          target: {
            kind: "turn_file_diff",
            path: "/repo/src/a.ts",
            agentId: AGENT_ID,
            anchorCallId: "w1",
          },
          location,
        }),
      );
    },
  );

  it("navigates to the recorded turn diff on a compact layout", () => {
    h.compact = true;
    render(createProps({ streamItems: twoTurns }));
    pressHeader('[data-row="a1:block:0"]');
    pressFile(0);

    expect(h.navigateToWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        target: {
          kind: "turn_file_diff",
          path: "/repo/src/a.ts",
          agentId: AGENT_ID,
          anchorCallId: "w1",
        },
      }),
    );
  });

  it.each([false, true])("opens an external file's recorded diff (compact: %s)", (compact) => {
    h.compact = compact;
    render(createProps({ streamItems: twoTurns }));
    pressHeader('[data-row="a1:block:0"]');
    pressFile(1);

    const target = {
      kind: "turn_file_diff",
      path: "/tmp/outside.txt",
      agentId: AGENT_ID,
      anchorCallId: "w2",
    };
    if (compact) {
      expect(h.navigateToWorkspace).toHaveBeenCalledWith(expect.objectContaining({ target }));
    } else {
      expect(h.openWorkspaceTargetAtLocation).toHaveBeenCalledWith(
        expect.objectContaining({ target, location: "main" }),
      );
    }
  });

  it("does not look up a provided subagent timeline in the parent agent", () => {
    render(createProps({ streamItems: twoTurns, streamHead: [] }));
    pressHeader('[data-row="a1:block:0"]');
    pressFile(1);

    expect(h.openWorkspaceTargetAtLocation).not.toHaveBeenCalled();
    expect(h.navigateToWorkspace.mock.calls[0]![0]).toMatchObject({
      target: { kind: "file" },
    });
  });
});

describe("AgentStreamView file links", () => {
  type OpenFile = (target: Record<string, unknown>, disposition: string) => void;
  const items = [userMessage("u1", 1), assistantMessage("a1", 2), shellCall("tool-1", 3)];
  const openFromLink = () =>
    lastProps("AssistantFileLinkResolverProvider").onOpenWorkspaceFile as OpenFile;

  it("hands a file link to the host screen with its line range and disposition", () => {
    const onOpenWorkspaceFile = vi.fn();
    render(createProps({ streamItems: items, onOpenWorkspaceFile }));

    act(() =>
      openFromLink()({ raw: "src/app.ts:12", path: "src/app.ts", lineStart: 12 }, "new-tab"),
    );

    expect(onOpenWorkspaceFile).toHaveBeenCalledTimes(1);
    expect(onOpenWorkspaceFile.mock.calls[0]![0]).toMatchObject({
      location: { path: "src/app.ts", lineStart: 12 },
      disposition: "new-tab",
    });
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
  });

  it("opens a file from a tool call with the preferred disposition", () => {
    const onOpenWorkspaceFile = vi.fn();
    render(createProps({ streamItems: items, onOpenWorkspaceFile }));

    act(() => (lastProps("ToolCall").onOpenFilePath as (path: string) => void)("/repo/README.md"));

    expect(onOpenWorkspaceFile).toHaveBeenCalledWith(
      expect.objectContaining({ disposition: "preferred" }),
    );
  });

  it("navigates to the agent's workspace when no screen handles file opens", () => {
    render(createProps({ streamItems: items }));

    act(() => openFromLink()({ raw: "src/app.ts", path: "src/app.ts" }, "preferred"));

    expect(h.navigateToWorkspace).toHaveBeenCalledTimes(1);
    expect(h.navigateToWorkspace.mock.calls[0]![0]).toMatchObject({
      serverId: "server-1",
      workspaceId: "workspace-1",
      target: { kind: "file" },
    });
  });

  it("does nothing for a file link when the agent has no workspace to open it in", () => {
    render(createProps({ streamItems: items, context: createContext({ workspaceId: undefined }) }));

    act(() => openFromLink()({ raw: "src/app.ts", path: "src/app.ts" }, "preferred"));
    act(() => openFromLink()({ raw: "", path: "" }, "preferred"));

    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
    expect(h.openExplorerSidebarView).not.toHaveBeenCalled();
  });

  it("lists a linked directory and reveals it in the explorer sidebar", () => {
    render(createProps({ streamItems: items }));

    act(() => openFromLink()({ raw: "src/", path: "src/" }, "preferred"));

    expect(h.requestDirectoryListing).toHaveBeenCalledWith("src", {
      recordHistory: false,
      setCurrentPath: false,
    });
    expect(h.openExplorerSidebarView).toHaveBeenCalledWith(
      expect.objectContaining({
        isCompact: false,
        view: "files",
        checkout: { serverId: "server-1", cwd: "/repo", isGit: true },
      }),
    );
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
  });
});

describe("AgentStreamView viewport controls", () => {
  const scrollButton = () =>
    container?.querySelector<HTMLElement>('[data-testid="scroll-to-bottom-button"]') ?? null;

  it("offers a jump-to-bottom button once the reader scrolls away from the tail", () => {
    render(createProps({ streamItems: [userMessage("u1", 1)], bottomOverlayControlOffset: 72 }));
    expect(scrollButton()).toBeNull();

    act(() => lastRenderInput().onNearBottomChange(false));

    const button = scrollButton();
    expect(button?.getAttribute("aria-label")).toBe("Scroll to bottom");
    expect(button?.parentElement?.parentElement?.style.bottom).toBe("72px");

    act(() => button?.click());
    expect(viewport.scrollToBottom).toHaveBeenCalledWith("jump-to-bottom");
    expect(h.fetchAgentTimeline).not.toHaveBeenCalled();

    act(() => lastRenderInput().onNearBottomChange(true));
    expect(scrollButton()).toBeNull();
  });

  it("refetches the live tail before jumping when the timeline is detached from it", async () => {
    h.session = createSession({ agentTimelineHasNewer: new Map([[AGENT_ID, true]]) });
    h.fetchAgentTimeline.mockResolvedValue(undefined);
    render(createProps({ streamItems: [userMessage("u1", 1)] }));

    // Detached history shows the button even while the viewport rests at its bottom.
    await act(async () => {
      scrollButton()?.click();
    });

    expect(h.fetchAgentTimeline).toHaveBeenCalledTimes(1);
    expect(h.fetchAgentTimeline.mock.calls[0]!.slice(0, 2)).toEqual(["server-1", AGENT_ID]);
    expect(viewport.scrollToBottom).toHaveBeenCalledWith("jump-to-bottom");
  });

  it("reports a failed return to the tail instead of scrolling", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.session = createSession({ agentTimelineHasNewer: new Map([[AGENT_ID, true]]) });
    h.fetchAgentTimeline.mockRejectedValue(new Error("offline"));
    const toast = { error: vi.fn() } as unknown as ToastApi;
    render(createProps({ streamItems: [userMessage("u1", 1)], toast }));

    await act(async () => {
      scrollButton()?.click();
    });

    expect(toast.error).toHaveBeenCalledWith("Couldn't load agent history");
    expect(viewport.scrollToBottom).not.toHaveBeenCalled();
  });

  it("forwards imperative scroll requests to the viewport", () => {
    const ref = createRef<AgentStreamViewHandle>();
    render(createProps({ streamItems: [userMessage("u1", 1)] }), { ref });

    ref.current?.scrollToBottom();
    ref.current?.scrollToBottom("message-sent" as never);
    ref.current?.prepareForViewportChange();

    expect(viewport.scrollToBottom.mock.calls).toEqual([["jump-to-bottom"], ["message-sent"]]);
    expect(viewport.prepareForViewportChange).toHaveBeenCalledTimes(1);
  });

  it("passes the screen's viewport inputs through to the strategy", () => {
    const routeBottomAnchorRequest = { agentId: AGENT_ID, reason: "initial", requestKey: "k" };
    render(
      createProps({
        streamItems: [userMessage("u1", 1)],
        routeBottomAnchorRequest: routeBottomAnchorRequest as never,
        isAuthoritativeHistoryReady: false,
      }),
    );

    expect(lastRenderInput()).toMatchObject({
      agentId: AGENT_ID,
      routeBottomAnchorRequest,
      isAuthoritativeHistoryReady: false,
      contentMaxWidth: 820,
      imageContext: { serverId: "server-1", workspaceRoot: "/repo" },
    });
  });
});

describe("AgentStreamView history paging", () => {
  it("pages older history through the agent's remote loader by default", () => {
    h.remoteHistory.hasOlder = true;
    h.remoteHistory.isLoadingOlder = true;
    h.remoteHistory.progressKey = "cursor-7";
    render(createProps({ streamItems: [userMessage("u1", 1)] }));

    expect(lastRenderInput()).toMatchObject({
      hasOlderHistory: true,
      isLoadingOlderHistory: true,
      olderHistoryProgressKey: "cursor-7:0",
    });

    void lastRenderInput().onNearHistoryStart();
    expect(h.remoteHistory.loadOlder).toHaveBeenCalledTimes(1);
  });

  it("uses the screen's own pagination when one is supplied", () => {
    const onLoadOlder = vi.fn().mockReturnValue(true);
    render(
      createProps({
        streamItems: [userMessage("u1", 1)],
        historyPagination: {
          hasOlder: true,
          isLoadingOlder: false,
          progressKey: null,
          onLoadOlder,
        },
      }),
    );

    expect(lastRenderInput()).toMatchObject({
      hasOlderHistory: true,
      isLoadingOlderHistory: false,
      olderHistoryProgressKey: "local:0",
    });

    void lastRenderInput().onNearHistoryStart();
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
    expect(h.remoteHistory.loadOlder).not.toHaveBeenCalled();
  });
});

describe("AgentStreamView chat outline and find", () => {
  const items = [
    userMessage("u1", 1, { timelineCursor: { epoch: "e1", seq: 7 } }),
    assistantMessage("a1", 2),
  ];

  it("enables the outline only when the host indexes prompts and the setting is on", () => {
    render(createProps({ streamItems: items }));
    expect(h.chatOutlineInputs.at(-1)).toMatchObject({ enabled: false, timelineEpoch: null });

    h.session = createSession({
      serverInfo: { features: { agentTimelinePromptIndex: true } },
      agentTimelineCursor: new Map([[AGENT_ID, { epoch: "e1" }]]),
    });
    render(createProps({ streamItems: items, toast: null }));
    expect(h.chatOutlineInputs.at(-1)).toMatchObject({
      agentId: AGENT_ID,
      serverId: "server-1",
      enabled: true,
      timelineEpoch: "e1",
    });

    h.settings.chatOutlineEnabled = false;
    render(createProps({ streamItems: items, toast: undefined, readOnly: true }));
    expect(h.chatOutlineInputs.at(-1)).toMatchObject({ enabled: false });
  });

  it("feeds the outline rail and reports the prompt the reader is at", () => {
    render(createProps({ streamItems: items }));

    expect(lastProps("ChatOutlineRail")).toMatchObject({
      prompts: h.chatOutline.prompts,
      activePrompt: h.chatOutline.activePrompt,
      onJumpToPrompt: h.chatOutline.jumpToPrompt,
    });

    lastRenderInput().onReadingPositionChange?.("u1");
    lastRenderInput().onReadingPositionChange?.("a1:block:0");
    lastRenderInput().onReadingPositionChange?.(null);
    expect(h.chatOutline.reportReadingPosition.mock.calls).toEqual([[7], [null], [null]]);
  });

  it("tells the outline about a failed jump through the toast", () => {
    const toast = { error: vi.fn() } as unknown as ToastApi;
    render(createProps({ streamItems: items, toast }));

    const outlineInput = h.chatOutlineInputs.at(-1) as { onJumpError: () => void };
    outlineInput.onJumpError();

    expect(toast.error).toHaveBeenCalledWith("Couldn't load agent history");
  });

  it("gives chat find the whole conversation and which messages are mounted", () => {
    const head = [assistantMessage("live", 9)];
    render(createProps({ streamItems: items, streamHead: head, turnPresentation: RUNNING_TURN }));

    const find = lastProps<{
      items: StreamItem[];
      visibleMessageIds: { has: (id: string) => boolean };
      agentId: string;
      serverId: string;
    }>("ChatFind");
    expect(find).toMatchObject({ agentId: AGENT_ID, serverId: "server-1" });
    expect(find.items.map((item) => item.id)).toEqual(["u1", "a1", "live"]);
    expect(find.visibleMessageIds.has("a1")).toBe(true);
    expect(find.visibleMessageIds.has("live")).toBe(true);
    expect(find.visibleMessageIds.has("missing")).toBe(false);
  });
});

describe("AgentStreamView render memoization", () => {
  function renderReasons(next: AgentStreamViewProps): string[] | undefined {
    h.recordRenderProfileReasons.mockClear();
    render(next);
    return h.recordRenderProfileReasons.mock.calls.at(-1)?.[1] as string[] | undefined;
  }

  it("skips a render when only the agent object's identity changed", () => {
    const props = createProps({ streamItems: [userMessage("u1", 1)] });
    render(props);
    const renders = h.renderInputs.length;

    expect(renderReasons({ ...props, context: createContext() })).toEqual([]);
    expect(h.renderInputs.length).toBe(renders);
  });

  it("renders again and names every prop that changed", () => {
    const props = createProps({
      streamItems: [userMessage("u1", 1)],
      routeBottomAnchorRequest: { agentId: AGENT_ID, reason: "initial", requestKey: "a" } as never,
      historyPagination: {
        hasOlder: false,
        isLoadingOlder: false,
        progressKey: null,
        onLoadOlder: () => true,
      },
    });
    render(props);
    const renders = h.renderInputs.length;

    const reasons = renderReasons({
      ...props,
      serverId: undefined,
      context: createContext({
        status: "running",
        cwd: "/other",
        workspaceId: "workspace-2",
        provider: "codex" as never,
        currentModeId: "plan",
        model: "large",
        thinkingOptionId: "high",
        runtimeInfo: { modeId: "plan", model: "large", thinkingOptionId: "high" },
        features: [],
        lastError: "boom",
        capabilities: { supportsStreaming: true } as never,
        projectPlacement: {
          projectKey: "key",
          projectName: "name",
          checkout: { cwd: "/other", isGit: false },
        },
      }),
      streamItems: [userMessage("u1", 1)],
      streamHead: [],
      pendingPermissions: new Map(),
      pendingMessageSubmissions: [],
      turnPresentation: { ...IDLE_TURN },
      routeBottomAnchorRequest: { agentId: AGENT_ID, reason: "initial", requestKey: "b" } as never,
      isAuthoritativeHistoryReady: false,
      toast: { error: vi.fn() } as unknown as ToastApi,
      onOpenWorkspaceFile: vi.fn(),
      readOnly: true,
      historyPagination: {
        hasOlder: true,
        isLoadingOlder: false,
        progressKey: null,
        onLoadOlder: () => true,
      },
    });

    expect(reasons).toEqual([
      "serverId",
      "agent.workspaceId",
      "agent.status",
      "agent.cwd",
      "agent.capabilities",
      "agent.lastError",
      "agent.provider",
      "agent.currentModeId",
      "agent.model",
      "agent.thinkingOptionId",
      "agent.runtimeInfo.modeId",
      "agent.runtimeInfo.model",
      "agent.runtimeInfo.thinkingOptionId",
      "agent.features",
      "agent.projectPlacement.checkout.cwd",
      "agent.projectPlacement.checkout.isGit",
      "agent.projectPlacement.projectName",
      "agent.projectPlacement.projectKey",
      "streamItems",
      "streamHead",
      "pendingPermissions",
      "pendingMessageSubmissions",
      "turnPresentation",
      "routeBottomAnchorRequest",
      "isAuthoritativeHistoryReady",
      "toast",
      "onOpenWorkspaceFile",
      "readOnly",
      "historyPagination",
    ]);
    expect(h.renderInputs.length).toBeGreaterThan(renders);
    expect(h.recordRenderProfileReasons.mock.calls.at(-1)?.[0]).toBe(`AgentStreamView:${AGENT_ID}`);
  });

  it("names a change of agent or host", () => {
    const props = createProps({ streamItems: [userMessage("u1", 1)] });
    render(props);

    expect(
      renderReasons({
        ...props,
        agentId: "agent-2",
        context: createContext({ id: "agent-2", serverId: "server-2" }),
      }),
    ).toEqual(["agentId", "agent.serverId", "agent.id"]);
  });
});
