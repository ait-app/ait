// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DaemonClient } from "@ait/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@ait/protocol/messages";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useWorkspaceSetupStore } from "@/stores/workspace-setup-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import {
  createViewedTimelineOwner,
  type ViewedTimelineOwner,
  type ViewedTimelineOwnerPorts,
} from "@/timeline/viewed-timeline-sync";
import { getInitDeferred, getInitKey } from "@/utils/agent-initialization";
import type { VoiceRuntime } from "@/voice/voice-runtime";
import type { AudioEngine } from "@/voice/audio-engine-types";
import { SessionProvider } from "./session-context";

const host = vi.hoisted(() => ({
  connected: true,
  fetchAgentTimeline: vi.fn(),
  createViewedTimelineOwner: vi.fn(),
  applyAgentTurnLiveness: vi.fn(),
}));
const harness = vi.hoisted(() => ({
  voiceRuntime: null as unknown,
  voiceEngine: null as unknown,
  toastError: vi.fn(),
  activelyVisible: true,
  sendOsNotification: vi.fn(async (_payload: unknown) => true),
  invalidateAgentCommands: vi.fn(),
  applyCheckoutStatusUpdateFromEvent: vi.fn(),
  resyncProviderSubagents: vi.fn(),
  applyProviderSubagentUpdate: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => host.connected,
  getHostRuntimeStore: () => host,
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => null }));
vi.mock("@/hooks/use-client-activity", () => ({ useClientActivity: () => {} }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));
vi.mock("@/push-notifications", () => ({ startPushNotifications: () => () => {} }));
vi.mock("@/contexts/voice-context", () => ({
  useVoiceRuntimeOptional: () => harness.voiceRuntime,
  useVoiceAudioEngineOptional: () => harness.voiceEngine,
}));
const stableToast = { error: (message: string) => harness.toastError(message) };
vi.mock("@/contexts/toast-context", () => ({ useToast: () => stableToast }));
vi.mock("@/stores/workspace-layout-store", () => ({
  observeOpenWorkspaceAgentIds: () => () => {},
}));
vi.mock("@/utils/app-visibility", () => ({
  getIsAppVisible: () => true,
  getIsAppActivelyVisible: () => harness.activelyVisible,
}));
vi.mock("@/utils/os-notifications", () => ({
  sendOsNotification: (payload: unknown) => harness.sendOsNotification(payload),
}));
vi.mock("@/data/agent-commands-query", () => ({
  invalidateAgentCommands: (...args: unknown[]) => harness.invalidateAgentCommands(...args),
}));
vi.mock("@/git/checkout-status-cache", () => ({
  applyCheckoutStatusUpdateFromEvent: (input: unknown) =>
    harness.applyCheckoutStatusUpdateFromEvent(input),
}));
vi.mock("@/subagents/provider-store", () => ({
  resyncProviderSubagents: (...args: unknown[]) => harness.resyncProviderSubagents(...args),
  useProviderSubagentStore: {
    getState: () => ({
      applyUpdate: (...args: unknown[]) => harness.applyProviderSubagentUpdate(...args),
    }),
  },
}));

const serverId = "server";
const agentId = "agent";

function clientFixture() {
  const client = new DaemonClient({ url: "ws://unused", clientId: "test" });
  type Observation = ReturnType<DaemonClient["observeTimeline"]>;
  let listener: Parameters<Observation["subscribe"]>[0] | undefined;
  const observation = {
    subscriptionId: "timeline",
    ready: Promise.resolve({
      requestId: "subscribe",
      subscriptionId: "timeline",
      agentIds: [agentId],
    }),
    subscribe: vi.fn((observer: Parameters<Observation["subscribe"]>[0]) => {
      listener = observer;
      return () => {
        listener = undefined;
      };
    }),
    release: vi.fn(async () => {}),
  };
  vi.spyOn(client, "observeEvents").mockReturnValue({
    ...observation,
    subscribe: () => () => {},
  });
  vi.spyOn(client, "observeTimeline").mockReturnValue(observation);
  return {
    client,
    observation,
    emit: (message: SessionOutboundMessage) => listener?.update(message),
  };
}

afterEach(() => {
  cleanup();
  useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test("a replacement client catches up and streams while the host stays connected", async () => {
  host.connected = true;
  useSessionStore.getState().initializeSession(serverId, null);
  host.createViewedTimelineOwner.mockImplementation((id: string, ports: ViewedTimelineOwnerPorts) =>
    createViewedTimelineOwner({
      serverId: id,
      ports,
      replica: {
        prepare: async () => {},
        readCursor: () => undefined,
        readRange: () => undefined,
        timelineUpdated: () => {},
      },
      replaceDemandedAgentIds: () => {},
      drainQueuedAgentMessage: () => {},
    }),
  );
  host.fetchAgentTimeline.mockResolvedValue({ hasNewer: false, endCursor: null });
  const first = clientFixture();
  const next = clientFixture();
  const view = render(
    <SessionProvider serverId={serverId} client={first.client}>
      {null}
    </SessionProvider>,
  );
  const owner = () => useSessionStore.getState().sessions[serverId]!.viewedTimelineSync!;
  act(() => owner().replaceVisibleAgentIds("chat", [agentId]));
  await waitFor(() => expect(owner().getAgentTimelineStatus(agentId)).toBe("ready"));
  expect(host.fetchAgentTimeline).toHaveBeenCalledTimes(1);
  const previousOwner = owner();

  view.rerender(
    <SessionProvider serverId={serverId} client={next.client}>
      {null}
    </SessionProvider>,
  );
  expect(owner()).not.toBe(previousOwner);
  act(() => owner().replaceVisibleAgentIds("chat", [agentId]));

  await waitFor(() => expect(next.client.observeTimeline).toHaveBeenCalledWith([agentId]));
  await waitFor(() => expect(host.fetchAgentTimeline).toHaveBeenCalledTimes(2));
  expect(first.observation.release).toHaveBeenCalled();
  expect(owner().getAgentTimelineStatus(agentId)).toBe("ready");

  act(() => {
    next.emit({
      type: "agent.stream",
      payload: {
        agentId,
        epoch: "epoch",
        seq: 1,
        timestamp: "2026-10-30T16:00:00Z",
        event: {
          type: "timeline",
          provider: "codex",
          item: { type: "assistant_message", text: "New reply after connection switch" },
        },
      },
    });
    owner().flushStreamAgent(agentId);
  });
  expect(useSessionStore.getState().sessions[serverId]!.agentStreamHead.get(agentId)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "assistant_message",
        text: "New reply after connection switch",
      }),
    ]),
  );

  const currentOwner = owner();
  view.rerender(
    <SessionProvider serverId={serverId} client={next.client}>
      <span>Unrelated render</span>
    </SessionProvider>,
  );
  expect(owner()).toBe(currentOwner);
  expect(next.client.observeTimeline).toHaveBeenCalledTimes(1);
  expect(host.fetchAgentTimeline).toHaveBeenCalledTimes(2);

  host.connected = false;
  view.rerender(
    <SessionProvider serverId={serverId} client={next.client}>
      {null}
    </SessionProvider>,
  );
  expect(owner().getAgentTimelineStatus(agentId)).toBe("pending");
  expect(next.client.observeTimeline).toHaveBeenCalledTimes(1);
  host.connected = true;
  view.rerender(
    <SessionProvider serverId={serverId} client={next.client}>
      {null}
    </SessionProvider>,
  );
  await waitFor(() => expect(owner().getAgentTimelineStatus(agentId)).toBe("ready"));
  expect(next.client.observeTimeline).toHaveBeenCalledTimes(2);
  expect(host.fetchAgentTimeline).toHaveBeenCalledTimes(3);
});

type FeedObserver = {
  snapshot: () => void;
  update: (message: SessionOutboundMessage) => void;
};
type FeedSelector = (info: { features?: Record<string, boolean> } | null) => string[];

function message(type: string, payload: unknown): SessionOutboundMessage {
  return { type, payload } as unknown as SessionOutboundMessage;
}

function fakeClient(serverInfo: Record<string, unknown> | null = null) {
  let handshakeInfo = serverInfo;
  const statusListeners = new Set<(state: { status: string }) => void>();
  const feedObservers = new Set<FeedObserver>();
  const handlers = new Map<string, Set<(message: SessionOutboundMessage) => unknown>>();
  const feedRelease = vi.fn(async () => {});
  const timeline = {
    ready: Promise.resolve({}),
    subscribe: vi.fn((observer: FeedObserver) => {
      timeline.observer = observer;
      return () => {};
    }),
    release: vi.fn(async () => {}),
    observer: undefined as FeedObserver | undefined,
  };
  const raw = {
    getLastServerInfoMessage: vi.fn(() => handshakeInfo),
    subscribeConnectionStatus: vi.fn((listener: (state: { status: string }) => void) => {
      statusListeners.add(listener);
      listener({ status: handshakeInfo ? "connected" : "connecting" });
      return () => statusListeners.delete(listener);
    }),
    observeEvents: vi.fn((_selector: FeedSelector) => ({
      subscribe: (observer: FeedObserver) => {
        feedObservers.add(observer);
        return () => feedObservers.delete(observer);
      },
      release: feedRelease,
    })),
    observeTimeline: vi.fn(() => timeline),
    on: vi.fn((type: string, handler: (message: SessionOutboundMessage) => unknown) => {
      const set = handlers.get(type) ?? new Set();
      set.add(handler);
      handlers.set(type, set);
      return () => set.delete(handler);
    }),
    setVoiceMode: vi.fn(async () => {}),
    sendVoiceAudioChunk: vi.fn(async () => {}),
    audioPlayed: vi.fn(async (_chunkId: string) => {}),
    abortRequest: vi.fn(async () => {}),
  };
  return {
    raw,
    client: raw as unknown as DaemonClient,
    timeline,
    feedRelease,
    feedSelector: () => raw.observeEvents.mock.calls[0]![0],
    snapshotFeeds: () => {
      for (const observer of feedObservers) observer.snapshot();
    },
    /** This same client drops any connection it had and completes a handshake reporting `next`. */
    connect: (next: Record<string, unknown>) => {
      handshakeInfo = null;
      for (const listener of statusListeners) listener({ status: "disconnected" });
      handshakeInfo = next;
      for (const listener of statusListeners) listener({ status: "connected" });
      for (const observer of feedObservers) observer.snapshot();
    },
    emitFeed: (next: SessionOutboundMessage) => {
      for (const observer of feedObservers) observer.update(next);
    },
    emit: async (type: string, payload: unknown) => {
      await Promise.all([...(handlers.get(type) ?? [])].map((h) => h(message(type, payload))));
    },
    feedObserverCount: () => feedObservers.size,
    statusListenerCount: () => statusListeners.size,
    handlerCount: () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

function fakeOwner() {
  let ports: ViewedTimelineOwnerPorts | undefined;
  const owner = {
    enqueueStreamEvent: vi.fn(),
    setActive: vi.fn(),
    setConnected: vi.fn(),
    replaceOpenTabAgentIds: vi.fn(),
    dispose: vi.fn(),
  };
  host.createViewedTimelineOwner.mockImplementation(
    (_id: string, nextPorts: ViewedTimelineOwnerPorts) => {
      ports = nextPorts;
      return owner as unknown as ViewedTimelineOwner;
    },
  );
  return { owner, ports: () => ports! };
}

function voiceRuntimeFixture() {
  const unregister = vi.fn();
  const runtime = {
    registerSession: vi.fn((_adapter: unknown) => unregister),
    updateSessionConnection: vi.fn(),
    handleAudioOutput: vi.fn(),
    onSessionClosed: vi.fn(),
    shouldPlayVoiceAudio: vi.fn(() => true),
    onAssistantAudioStarted: vi.fn(),
    onAssistantAudioFinished: vi.fn(),
    onTranscriptionResult: vi.fn(),
    onServerSpeechStateChanged: vi.fn(),
    onTurnEvent: vi.fn(),
  };
  return { runtime, unregister, asRuntime: runtime as unknown as VoiceRuntime };
}

function setAgent(agent: Partial<Agent> & { id: string }) {
  useSessionStore.getState().setAgents(serverId, (prev) => {
    const next = new Map(prev);
    next.set(agent.id, {
      status: "idle",
      turn: { phase: "idle", cancellationRequestId: null },
      pendingPermissions: [],
      ...agent,
    } as unknown as Agent);
    return next;
  });
}

function renderProvider(client: DaemonClient) {
  return render(
    <SessionProvider serverId={serverId} client={client}>
      {null}
    </SessionProvider>,
  );
}

describe("SessionProvider daemon events", () => {
  afterEach(() => {
    host.connected = true;
    harness.voiceRuntime = null;
    harness.voiceEngine = null;
    harness.activelyVisible = true;
    harness.toastError.mockReset();
    harness.sendOsNotification.mockReset();
    harness.sendOsNotification.mockImplementation(async () => true);
    host.createViewedTimelineOwner.mockReset();
    host.fetchAgentTimeline.mockReset();
    host.applyAgentTurnLiveness.mockReset();
    useWorkspaceSetupStore.setState({ snapshots: {}, summaries: {} });
  });

  test("seeds server info from the client and from status events", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const fixture = fakeClient({
      serverId: "daemon-1",
      hostname: "studio",
      version: "1.2.3",
      desktopManaged: true,
      capabilities: { voice: true },
      features: { workspaceSetupObservation: true },
    });
    renderProvider(fixture.client);

    expect(useSessionStore.getState().sessions[serverId]!.serverInfo).toEqual({
      serverId: "daemon-1",
      hostname: "studio",
      version: "1.2.3",
      desktopManaged: true,
      capabilities: { voice: true },
      features: { workspaceSetupObservation: true },
    });

    act(() =>
      fixture.emitFeed(
        message("status", { status: "server_info", serverId: "daemon-2", hostname: "laptop" }),
      ),
    );
    expect(useSessionStore.getState().sessions[serverId]!.serverInfo).toEqual(
      expect.objectContaining({ serverId: "daemon-2", hostname: "laptop" }),
    );

    act(() => fixture.emitFeed(message("status", { status: "something_else" })));
    expect(useSessionStore.getState().sessions[serverId]!.serverInfo?.serverId).toBe("daemon-2");
  });

  test("reads the daemon's version and features from every handshake of one client", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const fixture = fakeClient();
    const view = renderProvider(fixture.client);
    const serverInfo = () => useSessionStore.getState().sessions[serverId]!.serverInfo;
    expect(serverInfo()).toBeNull();

    const daemon = { serverId: "daemon-1", hostname: "studio" };
    act(() => fixture.connect({ ...daemon, version: "0.3.23", features: { forgeSearch: false } }));
    expect(serverInfo()).toEqual({
      ...daemon,
      version: "0.3.23",
      features: { forgeSearch: false },
    });

    // The daemon restarts on a newer build.
    act(() => fixture.connect({ ...daemon, version: "0.3.24", features: { forgeSearch: true } }));
    expect(serverInfo()).toEqual({ ...daemon, version: "0.3.24", features: { forgeSearch: true } });

    view.unmount();
    expect(fixture.statusListenerCount()).toBe(0);
  });

  test("requests feeds that match the daemon's features", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const fixture = fakeClient();
    renderProvider(fixture.client);
    const select = fixture.feedSelector();

    const legacy = select(null);
    expect(legacy).toContain("agent.provider_subagents.update");
    expect(legacy).toContain("workspace.setup.progress");
    expect(legacy).not.toContain("workspace_setup_status");

    const modern = select({
      features: { unifiedSubagentAgents: true, workspaceSetupObservation: true },
    });
    expect(modern).not.toContain("agent.provider_subagents.update");
    expect(modern).toContain("workspace_setup_status");
    expect(fixture.raw.observeEvents).toHaveBeenCalledWith(expect.any(Function), {
      notifications: true,
      supportedOnly: true,
    });
  });

  test("tracks pending permission requests until the daemon resolves them", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const fixture = fakeClient();
    renderProvider(fixture.client);
    const pending = () => useSessionStore.getState().sessions[serverId]!.pendingPermissions;
    const request = { id: "req-1", provider: "codex", name: "shell", kind: "tool" };

    act(() => fixture.emitFeed(message("agent.permission.request", { agentId, request })));
    expect([...pending().values()]).toEqual([
      expect.objectContaining({ agentId, request: expect.objectContaining({ id: "req-1" }) }),
    ]);

    act(() =>
      fixture.emitFeed(message("agent.permission.resolved", { agentId, requestId: "req-1" })),
    );
    expect(pending().size).toBe(0);

    act(() =>
      useSessionStore
        .getState()
        .setPendingPermissions(
          serverId,
          new Map([["custom-key", { key: "custom-key", agentId, request: request as never }]]),
        ),
    );
    act(() =>
      fixture.emitFeed(message("agent.permission.resolved", { agentId, requestId: "other" })),
    );
    expect(pending().size).toBe(1);
    act(() =>
      fixture.emitFeed(message("agent.permission.resolved", { agentId, requestId: "req-1" })),
    );
    expect(pending().size).toBe(0);
  });

  test("routes subagent, checkout and workspace setup events to their stores", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const fixture = fakeClient();
    renderProvider(fixture.client);
    const setupKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId: "ws-1" })!;
    const setup = () => useWorkspaceSetupStore.getState();

    act(() => fixture.snapshotFeeds());
    expect(harness.resyncProviderSubagents).toHaveBeenCalledWith(fixture.client, serverId);

    const subagents = { agentId, subagents: [] };
    act(() => fixture.emitFeed(message("agent.provider_subagents.update", subagents)));
    expect(harness.applyProviderSubagentUpdate).toHaveBeenCalledWith(serverId, subagents);

    const checkout = message("checkout.status.update", { cwd: "/repo" });
    act(() => fixture.emitFeed(checkout));
    expect(harness.applyCheckoutStatusUpdateFromEvent).toHaveBeenCalledWith({
      queryClient: null,
      serverId,
      message: checkout,
    });

    const summary = { workspaceId: "ws-1", status: "running" };
    act(() => fixture.emitFeed(message("workspace_setup_status", summary)));
    expect(setup().summaries[setupKey]).toEqual(summary);

    const progress = {
      workspaceId: "ws-1",
      status: "running",
      revision: 1,
      detail: { commands: [], log: "" },
    };
    act(() => fixture.emitFeed(message("workspace.setup.progress", progress)));
    expect(setup().snapshots[setupKey]).toMatchObject(progress);
    expect(setup().summaries[setupKey]).toMatchObject({ status: "running", revision: 1 });

    // A fresh snapshot of the feeds starts the host's setup state over.
    act(() => fixture.snapshotFeeds());
    expect(setup().summaries[setupKey]).toBeUndefined();
    expect(setup().snapshots[setupKey]).toBeUndefined();
  });

  test("skips the subagent resync when the daemon projects subagents as agents", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const fixture = fakeClient({ serverId: "d", features: { unifiedSubagentAgents: true } });
    renderProvider(fixture.client);
    act(() => fixture.snapshotFeeds());
    expect(harness.resyncProviderSubagents).not.toHaveBeenCalled();
  });

  // Attention notifications are de-duplicated for a day in a module-level map
  // (`utils/attention-notification-dedup.ts`) that no test resets. Give every attention event in
  // this file its own timestamp or body, or an expected "not notified" could come from the
  // de-duplication rather than the behaviour under test.
  test("notifies about an agent that finished while the user looks elsewhere", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    setAgent({ id: agentId, workspaceId: "ws-1" });
    useSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [serverId]: {
          ...state.sessions[serverId]!,
          agentStreamHead: new Map([
            [agentId, [{ kind: "assistant_message", text: "All **done** here" } as never]],
          ]),
        },
      },
    }));
    harness.activelyVisible = false;
    const fixture = fakeClient();
    renderProvider(fixture.client);
    const attention = {
      agentId,
      reason: "finished",
      timestamp: "2026-11-01T10:00:00.000Z",
      shouldNotify: true,
    };

    act(() => fixture.emitFeed(message("agent.attention.required", attention)));
    expect(harness.sendOsNotification).toHaveBeenCalledTimes(1);
    expect(harness.sendOsNotification).toHaveBeenCalledWith({
      title: "Agent finished",
      body: "All done here",
      data: {
        serverId,
        workspaceId: "ws-1",
        agentId,
        reason: "finished",
        attentionKey: JSON.stringify([serverId, "agent", agentId, attention.timestamp]),
      },
    });

    // The same or an older attention event never notifies twice.
    act(() => fixture.emitFeed(message("agent.attention.required", attention)));
    act(() =>
      fixture.emitFeed(
        message("agent.attention.required", { ...attention, timestamp: "2026-11-01T09:00:00Z" }),
      ),
    );
    act(() =>
      fixture.emitFeed(
        message("agent.attention.required", {
          ...attention,
          timestamp: "2026-11-01T11:00:00Z",
          shouldNotify: false,
        }),
      ),
    );
    expect(harness.sendOsNotification).toHaveBeenCalledTimes(1);
  });

  test("describes the latest pending permission in a permission notification", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    setAgent({
      id: agentId,
      workspaceId: "ws-1",
      pendingPermissions: [
        { id: "p0", provider: "codex", name: "old", kind: "tool", title: "Old request" },
        { id: "p1", provider: "codex", name: "edit", kind: "tool", title: "Edit main.rs" },
      ] as never,
    });
    harness.activelyVisible = false;
    const fixture = fakeClient();
    renderProvider(fixture.client);

    act(() =>
      fixture.emitFeed(
        message("agent.attention.required", {
          agentId,
          reason: "permission",
          timestamp: "2026-11-02T10:00:00.000Z",
          shouldNotify: true,
        }),
      ),
    );
    expect(harness.sendOsNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Agent needs permission", body: "Edit main.rs" }),
    );

    act(() =>
      useSessionStore.getState().setPendingPermissions(
        serverId,
        new Map([
          [
            "k",
            {
              key: "k",
              agentId,
              request: {
                id: "p2",
                provider: "codex",
                name: "run",
                kind: "tool",
                title: "Run tests",
              },
            } as never,
          ],
          [
            "other",
            {
              key: "other",
              agentId: "someone-else",
              request: { id: "p3", provider: "codex", name: "x", kind: "tool", title: "Other" },
            } as never,
          ],
        ]),
      ),
    );
    act(() =>
      fixture.emitFeed(
        message("agent.attention.required", {
          agentId,
          reason: "permission",
          timestamp: "2026-11-02T11:00:00.000Z",
          shouldNotify: true,
        }),
      ),
    );
    expect(harness.sendOsNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: "Run tests" }),
    );
  });

  test("uses the daemon's notification and skips ones without a workspace", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    harness.activelyVisible = false;
    const fixture = fakeClient();
    renderProvider(fixture.client);
    const send = (timestamp: string, extra: Record<string, unknown>) =>
      act(() =>
        fixture.emitFeed(
          message("agent.attention.required", {
            agentId,
            reason: "error",
            timestamp,
            shouldNotify: true,
            ...extra,
          }),
        ),
      );

    // No workspace on the agent and no daemon notification: nothing to route a tap to.
    send("2026-11-03T10:00:00.000Z", {});
    send("2026-11-03T11:00:00.000Z", {
      notification: { title: "T", body: "B", data: { serverId, agentId, reason: "error" } },
    });
    expect(harness.sendOsNotification).not.toHaveBeenCalled();

    send("2026-11-03T12:00:00.000Z", {
      notification: {
        title: "Daemon title",
        body: "Daemon body",
        data: { serverId, agentId, reason: "error", workspaceId: "ws-9" },
      },
    });
    expect(harness.sendOsNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Daemon title",
        body: "Daemon body",
        data: expect.objectContaining({ workspaceId: "ws-9" }),
      }),
    );
  });

  test("two connections to one host deliver a daemon notification only once", () => {
    fakeOwner();
    harness.activelyVisible = false;
    const direct = fakeClient();
    const relayed = fakeClient();
    renderProvider(direct.client);
    renderProvider(relayed.client);
    const attention = message("agent.attention.required", {
      agentId,
      reason: "finished",
      timestamp: "2026-11-03T13:00:00.000Z",
      shouldNotify: true,
      notification: {
        title: "Done",
        body: "Shared",
        data: { serverId, agentId, reason: "finished", workspaceId: "ws-1" },
      },
    });

    act(() => direct.emitFeed(attention));
    act(() => relayed.emitFeed(attention));
    expect(harness.sendOsNotification).toHaveBeenCalledTimes(1);
  });

  test("does not notify about the agent the user is looking at", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().setFocusedAgentId(serverId, agentId);
    setAgent({ id: agentId, workspaceId: "ws-1" });
    fakeOwner();
    harness.activelyVisible = true;
    const fixture = fakeClient();
    renderProvider(fixture.client);

    act(() =>
      fixture.emitFeed(
        message("agent.attention.required", {
          agentId,
          reason: "finished",
          timestamp: "2026-11-04T10:00:00.000Z",
          shouldNotify: true,
        }),
      ),
    );
    expect(harness.sendOsNotification).not.toHaveBeenCalled();
  });

  test("notifies terminal attention once and routes it to the terminal", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const fixture = fakeClient();
    renderProvider(fixture.client);
    const payload = {
      terminalId: "term-1",
      cwd: "/repo",
      workspaceId: "ws-1",
      reason: "needs_input",
      title: "Terminal waiting",
      body: "Unique body for term-1",
      shouldNotify: true,
    };

    act(() => fixture.emitFeed(message("terminal.attention.required", payload)));
    act(() => fixture.emitFeed(message("terminal.attention.required", payload)));
    act(() =>
      fixture.emitFeed(
        message("terminal.attention.required", { ...payload, body: "quiet", shouldNotify: false }),
      ),
    );

    expect(harness.sendOsNotification).toHaveBeenCalledTimes(1);
    expect(harness.sendOsNotification).toHaveBeenCalledWith({
      title: "Terminal waiting",
      body: "Unique body for term-1",
      data: {
        serverId,
        attentionKey: JSON.stringify([
          serverId,
          "terminal",
          "term-1",
          "Terminal waiting",
          "Unique body for term-1",
        ]),
        terminalId: "term-1",
        cwd: "/repo",
        workspaceId: "ws-1",
      },
    });

    act(() =>
      fixture.emitFeed(
        message("terminal.attention.required", {
          ...payload,
          serverId: "daemon-server",
          workspaceId: undefined,
          body: "Second body",
        }),
      ),
    );
    expect(harness.sendOsNotification).toHaveBeenLastCalledWith({
      title: "Terminal waiting",
      body: "Second body",
      data: expect.not.objectContaining({ workspaceId: expect.anything() }),
    });
    expect(harness.sendOsNotification.mock.lastCall![0]).toEqual(
      expect.objectContaining({ data: expect.objectContaining({ serverId: "daemon-server" }) }),
    );
  });

  test("surfaces voice abort failures and voice errors as toasts", async () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const voice = voiceRuntimeFixture();
    harness.voiceRuntime = voice.asRuntime;
    const fixture = fakeClient();
    renderProvider(fixture.client);

    act(() =>
      fixture.emitFeed(
        message("activity.log", {
          type: "error",
          content: "Could not stop the voice turn",
          metadata: { voiceAbortFailed: true },
        }),
      ),
    );
    act(() => fixture.emitFeed(message("activity.log", { type: "error", content: "ignored" })));
    expect(harness.toastError).toHaveBeenCalledTimes(1);
    expect(harness.toastError).toHaveBeenCalledWith("Could not stop the voice turn");

    await fixture.emit("voice.error", { error: "Mic busy" });
    expect(harness.toastError).toHaveBeenLastCalledWith("Mic busy");
    expect(voice.runtime.onSessionClosed).not.toHaveBeenCalled();
    await fixture.emit("voice.error", {
      error: "Realtime died",
      reasonCode: "native_realtime_failed",
    });
    expect(voice.runtime.onSessionClosed).toHaveBeenCalledWith(serverId);
  });

  test("forwards voice session events to the voice runtime", async () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const voice = voiceRuntimeFixture();
    harness.voiceRuntime = voice.asRuntime;
    const fixture = fakeClient();
    const view = renderProvider(fixture.client);

    expect(voice.runtime.updateSessionConnection).toHaveBeenCalledWith(serverId, true);
    await fixture.emit("voice.transcription.result", { text: "  hello there  " });
    expect(voice.runtime.onTranscriptionResult).toHaveBeenCalledWith(serverId, "hello there");
    await fixture.emit("voice.input.state", { isSpeaking: true });
    expect(voice.runtime.onServerSpeechStateChanged).toHaveBeenCalledWith(serverId, true);
    await fixture.emit("voice.session.closed", {});
    expect(voice.runtime.onSessionClosed).toHaveBeenCalledWith(serverId);

    const adapter = voice.runtime.registerSession.mock.calls[0]![0] as unknown as {
      serverId: string;
      setVoiceMode: (enabled: boolean, agentId?: string) => Promise<unknown>;
      sendVoiceAudioChunk: (audio: string, mimeType: string) => Promise<void>;
      audioPlayed: (chunkId: string) => Promise<void>;
      abortRequest: () => Promise<void>;
    };
    expect(adapter.serverId).toBe(serverId);
    await adapter.setVoiceMode(true, agentId);
    await adapter.sendVoiceAudioChunk("AAAA", "audio/pcm");
    await adapter.audioPlayed("chunk-1");
    await adapter.abortRequest();
    expect(fixture.raw.setVoiceMode).toHaveBeenCalledWith(true, agentId);
    expect(fixture.raw.sendVoiceAudioChunk).toHaveBeenCalledWith("AAAA", "audio/pcm");
    expect(fixture.raw.audioPlayed).toHaveBeenCalledWith("chunk-1");
    expect(fixture.raw.abortRequest).toHaveBeenCalled();

    view.unmount();
    expect(voice.unregister).toHaveBeenCalled();
    expect(fixture.feedRelease).toHaveBeenCalled();
    expect(fixture.feedObserverCount()).toBe(0);
    expect(fixture.handlerCount()).toBe(0);
  });

  test("logs a failed feed release on unmount", async () => {
    useSessionStore.getState().initializeSession(serverId, null);
    fakeOwner();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fixture = fakeClient();
    const failure = new Error("socket gone");
    fixture.feedRelease.mockRejectedValueOnce(failure);
    const view = renderProvider(fixture.client);
    view.unmount();
    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith("[Session] Failed to release feeds", failure),
    );
  });

  describe("audio output", () => {
    function engineFixture() {
      const played: { type: string; bytes: number[] }[] = [];
      const engine = {
        play: vi.fn(async (source: { type: string; arrayBuffer(): Promise<ArrayBuffer> }) => {
          played.push({
            type: source.type,
            bytes: [...new Uint8Array(await source.arrayBuffer())],
          });
          return 0;
        }),
      };
      harness.voiceEngine = engine as unknown as AudioEngine;
      return { engine, played };
    }

    const b64 = (...bytes: number[]) => Buffer.from(bytes).toString("base64");

    test("ignores audio without an audio engine", async () => {
      useSessionStore.getState().initializeSession(serverId, null);
      fakeOwner();
      const fixture = fakeClient();
      renderProvider(fixture.client);
      await fixture.emit("voice.audio.output", {
        audio: b64(1),
        format: "mp3",
        id: "a",
        isVoiceMode: false,
      });
      expect(fixture.raw.audioPlayed).not.toHaveBeenCalled();
    });

    test("assembles chunks in order, plays them and confirms every chunk", async () => {
      useSessionStore.getState().initializeSession(serverId, null);
      fakeOwner();
      const { played } = engineFixture();
      const fixture = fakeClient();
      renderProvider(fixture.client);

      await fixture.emit("voice.audio.output", {
        audio: b64(3, 4),
        format: "pcm",
        id: "c2",
        groupId: "g",
        chunkIndex: 1,
        isLastChunk: true,
        isVoiceMode: false,
      });
      expect(played).toEqual([{ type: "audio/pcm;rate=24000;bits=16", bytes: [3, 4] }]);

      await fixture.emit("voice.audio.output", {
        audio: b64(3, 4),
        format: "mp3",
        id: "c2",
        groupId: "g2",
        chunkIndex: 1,
        isLastChunk: false,
        isVoiceMode: false,
      });
      expect(played).toHaveLength(1);
      await fixture.emit("voice.audio.output", {
        audio: b64(1, 2),
        format: "mp3",
        id: "c1",
        groupId: "g2",
        chunkIndex: 0,
        isLastChunk: true,
        isVoiceMode: false,
      });
      expect(played[1]).toEqual({ type: "audio/mpeg", bytes: [1, 2, 3, 4] });
      expect(fixture.raw.audioPlayed.mock.calls.map(([id]) => id)).toEqual(["c2", "c1", "c2"]);

      await fixture.emit("voice.audio.output", {
        audio: b64(9),
        format: "wav",
        id: "w",
        isVoiceMode: false,
      });
      expect(played[2]).toEqual({ type: "audio/wav", bytes: [9] });
    });

    test("hands voice-mode audio to the voice runtime", async () => {
      useSessionStore.getState().initializeSession(serverId, null);
      fakeOwner();
      const { engine } = engineFixture();
      const voice = voiceRuntimeFixture();
      harness.voiceRuntime = voice.asRuntime;
      const fixture = fakeClient();
      renderProvider(fixture.client);
      const payload = { audio: b64(1), format: "pcm", id: "v", isVoiceMode: true };

      await fixture.emit("voice.audio.output", payload);
      expect(voice.runtime.handleAudioOutput).toHaveBeenCalledWith(serverId, payload);
      expect(engine.play).not.toHaveBeenCalled();
    });

    test("confirms voice-mode audio it may not play without a voice runtime", async () => {
      useSessionStore.getState().initializeSession(serverId, null);
      fakeOwner();
      const { engine } = engineFixture();
      const fixture = fakeClient();
      renderProvider(fixture.client);

      await fixture.emit("voice.audio.output", {
        audio: b64(1),
        format: "pcm",
        id: "v",
        isVoiceMode: true,
      });
      expect(engine.play).not.toHaveBeenCalled();
      expect(fixture.raw.audioPlayed).toHaveBeenCalledWith("v");
    });

    test("still confirms playback when the engine fails or confirmation fails", async () => {
      useSessionStore.getState().initializeSession(serverId, null);
      fakeOwner();
      const { engine } = engineFixture();
      engine.play.mockRejectedValueOnce(new Error("device lost"));
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const fixture = fakeClient();
      fixture.raw.audioPlayed.mockRejectedValue(new Error("ack failed"));
      renderProvider(fixture.client);

      await fixture.emit("voice.audio.output", {
        audio: b64(1),
        format: "pcm",
        id: "x",
        isVoiceMode: false,
      });
      expect(error).toHaveBeenCalledWith("[Session] Audio playback error:", expect.any(Error));
      expect(fixture.raw.audioPlayed).toHaveBeenCalledWith("x");
      expect(warn).toHaveBeenCalledWith(
        "[Session] Failed to confirm audio playback:",
        expect.objectContaining({ message: "ack failed" }),
      );
    });
  });

  describe("viewed timeline ports", () => {
    test("streams events into the owner and reports turn liveness", () => {
      useSessionStore.getState().initializeSession(serverId, null);
      const { owner, ports } = fakeOwner();
      const voice = voiceRuntimeFixture();
      harness.voiceRuntime = voice.asRuntime;
      const fixture = fakeClient();
      renderProvider(fixture.client);

      ports().observe([agentId]);
      expect(fixture.raw.observeTimeline).toHaveBeenCalledWith([agentId]);
      const stream = (event: unknown, seq: number) =>
        fixture.timeline.observer!.update(
          message("agent.stream", {
            agentId,
            epoch: "e",
            seq,
            timestamp: "2026-11-05T10:00:00.000Z",
            event,
          }),
        );

      act(() => stream({ type: "turn_started", provider: "codex" }, 1));
      expect(voice.runtime.onTurnEvent).toHaveBeenCalledWith(serverId, agentId, "turn_started");
      expect(host.applyAgentTurnLiveness).toHaveBeenCalledWith(
        serverId,
        agentId,
        expect.any(Array),
      );
      expect(owner.enqueueStreamEvent).toHaveBeenCalledWith(agentId, {
        event: { type: "turn_started", provider: "codex" },
        seq: 1,
        epoch: "e",
        timestamp: new Date("2026-11-05T10:00:00.000Z"),
      });

      act(() => stream({ type: "commands_changed" }, 2));
      expect(harness.invalidateAgentCommands).toHaveBeenCalledWith(null, serverId, agentId);
      expect(owner.enqueueStreamEvent).toHaveBeenCalledTimes(2);
    });

    test("refreshes the timeline on a replacement and logs a failed refresh", async () => {
      useSessionStore.getState().initializeSession(serverId, null);
      const { ports } = fakeOwner();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const fixture = fakeClient();
      renderProvider(fixture.client);
      ports().observe([agentId]);

      const failure = new Error("fetch failed");
      host.fetchAgentTimeline.mockRejectedValueOnce(failure);
      fixture.timeline.observer!.update(message("agent.timeline.replacement", { agentId }));
      await waitFor(() =>
        expect(warn).toHaveBeenCalledWith("[Session] timeline replacement refresh failed", {
          serverId,
          error: failure,
        }),
      );
      expect(host.fetchAgentTimeline).toHaveBeenCalledWith(serverId, agentId, expect.anything());
    });

    test("fetches pages, marking an unsynced agent as initializing", async () => {
      useSessionStore.getState().initializeSession(serverId, null);
      const { ports } = fakeOwner();
      const fixture = fakeClient();
      renderProvider(fixture.client);
      const initializing = () =>
        useSessionStore.getState().sessions[serverId]!.initializingAgents.get(agentId);

      const page = { hasNewer: false, endCursor: null };
      let resolvePage!: (value: unknown) => void;
      host.fetchAgentTimeline.mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
      );
      const pending = ports().fetchPage(agentId, { direction: "tail", limit: 10 } as never);
      expect(initializing()).toBe(true);
      expect(getInitDeferred(getInitKey(serverId, agentId))).toBeDefined();
      resolvePage(page);
      await expect(pending).resolves.toBe(page);
      expect(host.fetchAgentTimeline).toHaveBeenCalledWith(serverId, agentId, {
        direction: "tail",
        limit: 10,
      });

      const failure = new Error("boom");
      host.fetchAgentTimeline.mockRejectedValueOnce(failure);
      const deferred = getInitDeferred(getInitKey(serverId, agentId))!;
      const rejection = expect(deferred.promise).rejects.toBe(failure);
      await expect(ports().fetchPage(agentId, {} as never)).rejects.toBe(failure);
      await rejection;
      expect(initializing()).toBe(false);
      expect(getInitDeferred(getInitKey(serverId, agentId))).toBeUndefined();

      host.fetchAgentTimeline.mockRejectedValueOnce("plain failure");
      await expect(ports().fetchPage(agentId, {} as never)).rejects.toBe("plain failure");
    });

    test("exposes tail fetches, cursors, error reporting and scheduling", () => {
      vi.useFakeTimers();
      try {
        useSessionStore.getState().initializeSession(serverId, null);
        const { owner, ports } = fakeOwner();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const fixture = fakeClient();
        const view = renderProvider(fixture.client);
        expect(owner.setActive).toHaveBeenCalledWith(true);
        expect(owner.setConnected).toHaveBeenCalledWith(true);

        host.fetchAgentTimeline.mockResolvedValue({});
        void ports().fetchLatestTail(agentId);
        expect(host.fetchAgentTimeline).toHaveBeenCalledWith(serverId, agentId, expect.anything());
        expect(ports().readCursor(agentId)).toBeUndefined();

        const error = new Error("sync");
        ports().reportError(error);
        expect(warn).toHaveBeenCalledWith("[Session] viewed timeline synchronization failed", {
          serverId,
          error,
        });

        const task = vi.fn();
        ports().schedule(task, 500);
        vi.advanceTimersByTime(500); // virtual time
        expect(task).toHaveBeenCalledTimes(1);
        const cancelled = vi.fn();
        const cancel = ports().schedule(cancelled, 500);
        cancel();
        vi.advanceTimersByTime(1000); // virtual time
        expect(cancelled).not.toHaveBeenCalled();

        view.unmount();
        expect(owner.dispose).toHaveBeenCalled();
        expect(useSessionStore.getState().sessions[serverId]!.viewedTimelineSync).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
