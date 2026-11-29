// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { afterEach, expect, test, vi } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useProviderSubagentStore } from "./provider-store";
import { useSubagentsForParent } from "./select";
import { markObservedSubagentsStale, refreshUnifiedSubagents } from "./unified";

vi.mock("@/hooks/use-archive-agent", () => ({
  usePendingArchiveAgentIds: () => new Set(),
  usePendingArchiveAgents: () => ({}),
}));
vi.mock("./unified", () => ({
  refreshUnifiedSubagents: vi.fn(async () => undefined),
  markObservedSubagentsStale: vi.fn(),
}));

const serverId = "opencode-subagent-poll";
const parentAgentId = "parent";

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(serverId);
  useProviderSubagentStore.setState({
    descriptors: new Map(),
    timelines: new Map(),
    hiddenFromTrack: new Set(),
    trackedParents: new Set(),
  });
  vi.useRealTimers();
  vi.clearAllMocks();
});

test("refreshes a running observed child despite updates and stops after completion", async () => {
  vi.useFakeTimers();
  const client = {
    isConnected: true,
    subscribeConnectionStatus: vi.fn(() => () => undefined),
  } as unknown as DaemonClient;
  const child = {
    id: "child",
    parentAgentId,
    provider: "opencode",
    status: "running",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    capabilities: {},
    observation: { rootAgentId: parentAgentId },
  } as unknown as Agent;
  const store = useSessionStore.getState();
  store.initializeSession(serverId, client);
  store.setAgents(serverId, new Map([[child.id, child]]));
  useSessionStore.setState((state) => {
    const session = state.sessions[serverId];
    if (!session) return state;
    return {
      sessions: {
        ...state.sessions,
        [serverId]: {
          ...session,
          serverInfo: {
            serverId,
            hostname: "test",
            version: "test",
            features: { unifiedSubagentAgents: true },
          } as typeof session.serverInfo,
        },
      },
    };
  });
  renderHook(() => useSubagentsForParent({ serverId, parentAgentId }));

  await act(async () => vi.advanceTimersByTime(10_000));
  act(() =>
    store.setAgents(
      serverId,
      new Map([
        [
          child.id,
          {
            ...child,
            observation: { rootAgentId: parentAgentId, observedAt: "streaming" },
          } as unknown as Agent,
        ],
      ]),
    ),
  );
  await act(async () => vi.advanceTimersByTime(5_000));
  expect(refreshUnifiedSubagents).toHaveBeenCalledOnce();

  act(() => store.setAgents(serverId, new Map([[child.id, { ...child, status: "idle" }]])));
  await act(async () => vi.advanceTimersByTime(30_000));
  expect(refreshUnifiedSubagents).toHaveBeenCalledOnce();
});

function startSession(client: DaemonClient, features: Record<string, boolean>, agents: Agent[]) {
  const store = useSessionStore.getState();
  store.initializeSession(serverId, client);
  store.setAgents(serverId, new Map(agents.map((agent) => [agent.id, agent])));
  useSessionStore.setState((state) => {
    const session = state.sessions[serverId];
    if (!session) return state;
    return {
      sessions: {
        ...state.sessions,
        [serverId]: {
          ...session,
          serverInfo: {
            serverId,
            hostname: "test",
            version: "test",
            features,
          } as typeof session.serverInfo,
        },
      },
    };
  });
}

function managedChild(overrides: Record<string, unknown> = {}): Agent {
  return {
    id: "child",
    parentAgentId,
    provider: "opencode",
    status: "running",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date("2026-07-12T10:00:05.000Z"),
    capabilities: {},
    ...overrides,
  } as unknown as Agent;
}

test("rediscovers children on reconnect and marks observed ones stale on disconnect", () => {
  type StatusListener = (event: { status: string }) => void;
  let notify: StatusListener = () => undefined;
  const unsubscribe = vi.fn();
  const client = {
    isConnected: true,
    subscribeConnectionStatus: vi.fn((listener: StatusListener) => {
      notify = listener;
      return unsubscribe;
    }),
  } as unknown as DaemonClient;
  startSession(client, { unifiedSubagentAgents: true }, []);
  const { unmount } = renderHook(() => useSubagentsForParent({ serverId, parentAgentId }));

  notify({ status: "connected" });
  expect(refreshUnifiedSubagents).toHaveBeenCalledWith(client, serverId, parentAgentId);
  expect(markObservedSubagentsStale).not.toHaveBeenCalled();

  notify({ status: "disconnected" });
  expect(markObservedSubagentsStale).toHaveBeenCalledWith(serverId, parentAgentId);
  expect(refreshUnifiedSubagents).toHaveBeenCalledOnce();

  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test("does not poll an observed child while the client is disconnected", async () => {
  vi.useFakeTimers();
  const client = {
    isConnected: false,
    subscribeConnectionStatus: vi.fn(() => () => undefined),
  } as unknown as DaemonClient;
  startSession(client, { unifiedSubagentAgents: true }, [
    managedChild({ observation: { rootAgentId: parentAgentId } }),
  ]);
  const { result } = renderHook(() => useSubagentsForParent({ serverId, parentAgentId }));
  expect(result.current.map((row) => [row.id, row.status])).toEqual([["child", "running"]]);
  // The poll is scheduled; it is the tick that declines to ask a disconnected client.
  expect(vi.getTimerCount()).toBe(1);

  await act(async () => vi.advanceTimersByTime(30_000));

  expect(refreshUnifiedSubagents).not.toHaveBeenCalled();
});

test("lists provider-native children on hosts without unified agents, in creation order", async () => {
  const listProviderSubagents = vi.fn(async () => ({
    subagents: [
      {
        id: "native-late",
        parentAgentId,
        provider: "codex",
        title: "Explore",
        description: "Second task",
        status: "running",
        createdAt: "2026-07-12T10:00:09.000Z",
        updatedAt: "2026-07-12T10:00:09.000Z",
        toolCallId: "call-2",
      },
      {
        id: "native-early",
        parentAgentId,
        provider: "codex",
        title: "Explore",
        description: "First task",
        status: "completed",
        createdAt: "2026-07-12T10:00:01.000Z",
        updatedAt: "2026-07-12T10:00:01.000Z",
        toolCallId: "call-1",
      },
    ],
  }));
  const client = {
    isConnected: true,
    subscribeConnectionStatus: vi.fn(() => () => undefined),
    listProviderSubagents,
  } as unknown as DaemonClient;
  startSession(client, { providerSubagents: true }, [managedChild()]);
  const { result } = renderHook(() => useSubagentsForParent({ serverId, parentAgentId }));

  expect(listProviderSubagents).toHaveBeenCalledWith(parentAgentId);
  expect(client.subscribeConnectionStatus).not.toHaveBeenCalled();
  expect(result.current.map((row) => row.id)).toEqual(["child"]);

  await act(async () => {
    await listProviderSubagents.mock.results[0]?.value;
  });

  expect(result.current.map((row) => `${row.kind}:${row.id}`)).toEqual([
    "provider:native-early",
    "paseo:child",
    "provider:native-late",
  ]);
});
