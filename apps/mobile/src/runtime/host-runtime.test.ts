import "fake-indexeddb/auto";
import { queryClient } from "@/data/query-client";
import { isAgentArchiving, setAgentArchiving } from "@/data/archive-agent-pending";
import { defaultHostAppearance } from "@/hosts/appearance";
import { bindHostRuntimeAppState } from "@/navigation/host-runtime-bootstrap";
import type { DesktopDaemonStatus } from "@/desktop/daemon/desktop-daemon";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  createAccountRelayHostConnection,
  type HostConnection,
  type HostProfile,
} from "@/types/host-connection";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import type {
  ConnectionState,
  DaemonClient,
  FetchAgentsEntry,
  FetchAgentsOptions,
} from "@ait/client/internal/daemon-client";
import type { AgentPermissionRequest } from "@ait/protocol/agent-types";
import type { SessionOutboundMessage, WorkspaceDescriptorPayload } from "@ait/protocol/messages";
import { normalizeWorkspaceDescriptor } from "@/stores/session-store";
import type { ViewedTimelineOwner } from "@/timeline/viewed-timeline-sync";
import type { AppStateStatus } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostRuntimeController,
  HostRuntimeStore,
  isHostRuntimeDirectoryLoading,
  readInitialDaemonConnectionHint,
  type HostRuntimeControllerDeps,
  type HostRuntimeStorage,
} from "./host-runtime";
import type { ReplicaRow, ReplicaRowStore } from "./replica-cache/row-store";

import { subscriptionFixture } from "./subscription-fixture";
import { DaemonStartService } from "./daemon-start-service";

class FakeDaemonClient {
  private state: ConnectionState = { status: "idle" };
  private listeners = new Set<(status: ConnectionState) => void>();
  private error: string | null = null;
  private heartbeatRttMs: number | null = null;
  private latencyMeasurementFailure: Error | null = null;
  private latencyMeasurementsRequested: Array<{ timeoutMs?: number }> = [];
  public connectCalls = 0;
  public ensureConnectedCalls = 0;
  public connectionVerifications = 0;
  public reconnectEnabledChanges: boolean[] = [];
  public fetchAgentsCalls: FetchAgentsOptions[] = [];
  public fetchAgentsResponses: Array<
    Awaited<ReturnType<DaemonClient["fetchAgents"]>> | ReturnType<DaemonClient["fetchAgents"]>
  > = [];
  public sentAgentMessages: Array<Parameters<DaemonClient["sendAgentMessage"]>> = [];
  public sendAgentMessageFailures: Error[] = [];
  public sendAgentMessageResponses: Promise<void>[] = [];
  private agentUpdateListeners = new Set<
    (message: Extract<SessionOutboundMessage, { type: "agent.update" }>) => void
  >();
  private fetchWaiters = new Set<() => void>();
  private agentListenerWaiters = new Set<() => void>();
  private sentMessageWaiters = new Set<() => void>();

  on(
    type: "agent.update",
    listener: (message: Extract<SessionOutboundMessage, { type: "agent.update" }>) => void,
  ): () => void {
    if (type === "agent.update") this.agentUpdateListeners.add(listener);
    for (const waiter of this.agentListenerWaiters) waiter();
    return () => this.agentUpdateListeners.delete(listener);
  }

  observeAgents(options: Parameters<DaemonClient["observeAgents"]>[0]) {
    return subscriptionFixture(this.fetchAgents({ ...options, subscribe: {} }), (receive) =>
      this.on("agent.update", receive),
    );
  }

  observeEvents() {
    return subscriptionFixture(Promise.resolve({}), () => () => {});
  }

  async waitForAgentUpdates(): Promise<void> {
    if (this.agentUpdateListeners.size > 0) return;
    await new Promise<void>((resolve) => {
      const waiter = () => {
        if (this.agentUpdateListeners.size === 0) return;
        this.agentListenerWaiters.delete(waiter);
        resolve();
      };
      this.agentListenerWaiters.add(waiter);
    });
  }

  agentUpdate(payload: Extract<SessionOutboundMessage, { type: "agent.update" }>["payload"]): void {
    for (const listener of this.agentUpdateListeners) {
      listener({ type: "agent.update", payload });
    }
  }

  async connect(): Promise<void> {
    this.connectCalls += 1;
    this.setConnectionState({ status: "connected" });
  }

  async close(): Promise<void> {
    this.setConnectionState({ status: "disconnected", reason: "client_closed" });
  }

  async sendAgentMessage(
    ...args: Parameters<DaemonClient["sendAgentMessage"]>
  ): ReturnType<DaemonClient["sendAgentMessage"]> {
    this.sentAgentMessages.push(args);
    for (const waiter of this.sentMessageWaiters) waiter();
    const response = this.sendAgentMessageResponses.shift();
    if (response) await response;
    const failure = this.sendAgentMessageFailures.shift();
    if (failure) throw failure;
  }

  async waitForSentMessages(count: number): Promise<void> {
    if (this.sentAgentMessages.length >= count) return;
    await new Promise<void>((resolve) => {
      const waiter = () => {
        if (this.sentAgentMessages.length < count) return;
        this.sentMessageWaiters.delete(waiter);
        resolve();
      };
      this.sentMessageWaiters.add(waiter);
    });
  }

  ensureConnected(options?: { verify?: boolean }): void {
    this.ensureConnectedCalls += 1;
    if (options?.verify) this.connectionVerifications += 1;
    if (this.state.status !== "connected") {
      this.setConnectionState({ status: "connected" });
    }
  }

  getConnectionState(): ConnectionState {
    return this.state;
  }

  public ownedSubscriptions = true;

  getLastServerInfoMessage(): ReturnType<DaemonClient["getLastServerInfoMessage"]> {
    return {
      status: "server_info",
      serverId: "srv_test",
      hostname: "test",
      version: "0.8.0",
      features: { ownedSubscriptions: this.ownedSubscriptions },
    };
  }

  subscribeConnectionStatus(listener: (status: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get lastError(): string | null {
    return this.error;
  }

  async fetchAgents(
    options?: FetchAgentsOptions,
  ): Promise<Awaited<ReturnType<DaemonClient["fetchAgents"]>>> {
    this.fetchAgentsCalls.push(options ?? {});
    for (const waiter of this.fetchWaiters) waiter();
    const queued = this.fetchAgentsResponses.shift();
    if (queued) {
      return await queued;
    }
    return makeFetchAgentsPayload({
      entries: [],
      subscriptionId: options?.subscribe?.subscriptionId ?? undefined,
    });
  }

  async waitForFetches(count: number): Promise<void> {
    if (this.fetchAgentsCalls.length >= count) return;
    await new Promise<void>((resolve) => {
      const waiter = () => {
        if (this.fetchAgentsCalls.length < count) return;
        this.fetchWaiters.delete(waiter);
        resolve();
      };
      this.fetchWaiters.add(waiter);
    });
  }

  async ping(): Promise<{ rttMs: number }> {
    return { rttMs: 0 };
  }

  async measureLatency(params?: { timeoutMs?: number }): Promise<number> {
    this.latencyMeasurementsRequested.push(params ?? {});
    if (this.latencyMeasurementFailure) {
      throw this.latencyMeasurementFailure;
    }
    const result = await this.ping();
    return result.rttMs;
  }

  setReconnectEnabled(enabled: boolean): void {
    this.reconnectEnabledChanges.push(enabled);
  }

  getLastLivenessRttMs(): number | null {
    return this.heartbeatRttMs;
  }

  heartbeatReportsRtt(rttMs: number | null): void {
    this.heartbeatRttMs = rttMs;
  }

  latencyMeasurementsFailWith(message: string): void {
    this.latencyMeasurementFailure = new Error(message);
  }

  latencyMeasurements(): Array<{ timeoutMs?: number }> {
    return this.latencyMeasurementsRequested;
  }

  clearLatencyMeasurements(): void {
    this.latencyMeasurementsRequested = [];
  }

  isDisposed(): boolean {
    return this.state.status === "disconnected" && this.state.reason === "client_closed";
  }

  setConnectionState(next: ConnectionState): void {
    this.state = next;
    if (next.status === "disconnected") {
      this.error = next.reason ?? this.error;
    }
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__;
  delete (globalThis as { window?: unknown }).window;
});

function useHostRuntimeClock(): void {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
}

function makeFetchAgentsPayload(input: {
  entries: FetchAgentsEntry[];
  hasMore?: boolean;
  nextCursor?: string | null;
  subscriptionId?: string;
}): Awaited<ReturnType<DaemonClient["fetchAgents"]>> {
  return {
    entries: input.entries,
    pageInfo: {
      nextCursor: input.nextCursor ?? null,
      prevCursor: null,
      hasMore: input.hasMore ?? false,
    } as Awaited<ReturnType<DaemonClient["fetchAgents"]>>["pageInfo"],
    ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}),
    requestId: "req_test",
  };
}

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise!: (value: T) => void;
  private rejectPromise!: (error: Error) => void;

  constructor() {
    this.promise = new Promise((resolve, reject) => {
      this.resolvePromise = resolve;
      this.rejectPromise = reject;
    });
  }

  resolve(value: T): void {
    this.resolvePromise(value);
  }

  reject(error: Error): void {
    this.rejectPromise(error);
  }
}

async function waitForHostOnline(store: HostRuntimeStore, serverId: string): Promise<void> {
  if (store.getSnapshot(serverId)?.connectionStatus === "online") return;
  await new Promise<void>((resolve) => {
    const unsubscribe = store.subscribe(serverId, () => {
      if (store.getSnapshot(serverId)?.connectionStatus !== "online") return;
      unsubscribe();
      resolve();
    });
  });
}

function makeFetchAgentsEntry(input: {
  id: string;
  cwd: string;
  updatedAt: string;
  title?: string | null;
  requiresAttention?: boolean;
  attentionReason?: "permission" | "error" | null;
  archivedAt?: string | null;
}): FetchAgentsEntry {
  return {
    agent: {
      id: input.id,
      provider: "codex",
      status: "idle",
      createdAt: input.updatedAt,
      updatedAt: input.updatedAt,
      lastUserMessageAt: null,
      lastError: undefined,
      runtimeInfo: {
        provider: "codex",
        sessionId: null,
      },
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
      title: input.title ?? null,
      cwd: input.cwd,
      model: null,
      thinkingOptionId: null,
      requiresAttention: input.requiresAttention ?? false,
      attentionReason: input.attentionReason ?? null,
      attentionTimestamp: input.requiresAttention && input.attentionReason ? input.updatedAt : null,
      archivedAt: input.archivedAt ?? null,
      labels: {},
    },
    project: {
      projectKey: input.cwd,
      projectName: "workspace",
      checkout: {
        cwd: input.cwd,
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    },
  };
}

function replicaAgent(snapshot: FetchAgentsEntry["agent"], serverId: string): Agent {
  return { ...normalizeAgentSnapshot(snapshot, serverId), projectPlacement: null };
}

function agentPermission(id: string): AgentPermissionRequest {
  return { id, provider: "codex", name: id, kind: "tool", title: id };
}

function makeHost(input?: Partial<HostProfile>): HostProfile {
  const direct: HostConnection = {
    id: "direct:lan:6767",
    type: "directTcp",
    endpoint: "lan:6767",
  };
  // Retain this historical relay-shaped fixture for generic connection scheduling tests.
  // Its original address and labels record its source. Injected FakeDaemonClient and
  // connectToDaemon implementations exercise probes, switching and directory state;
  // they do not connect to this endpoint or implement the retired relay protocol.
  const relay: HostConnection = {
    id: "relay:relay.paseo.sh:443",
    type: "directTcp",
    endpoint: "relay.paseo.sh:443",
    password: "pk_test",
  };

  return {
    serverId: input?.serverId ?? "srv_test",
    label: input?.label ?? "test host",
    appearance: input?.appearance ?? defaultHostAppearance(),
    lifecycle: input?.lifecycle ?? {},
    connections: input?.connections ?? [direct, relay],
    preferredConnectionId: input?.preferredConnectionId ?? direct.id,
    createdAt: input?.createdAt ?? new Date(0).toISOString(),
    updatedAt: input?.updatedAt ?? new Date(0).toISOString(),
  };
}

function makeDeps(
  latencyByConnectionId: Record<string, number | Error>,
  createdClients: FakeDaemonClient[],
): HostRuntimeControllerDeps {
  return {
    createClient: () => {
      const client = new FakeDaemonClient();
      createdClients.push(client);
      return client as unknown as DaemonClient;
    },
    connectToDaemon: async ({ host, connection }) => {
      const readLatency = (): number => {
        const value = latencyByConnectionId[connection.id];
        if (value instanceof Error) {
          throw value;
        }
        if (typeof value !== "number") {
          throw new Error(`missing latency for ${connection.id}`);
        }
        return value;
      };
      readLatency();
      const client = new FakeDaemonClient();
      client.connectCalls = 1;
      client.setConnectionState({ status: "connected" });
      client.ping = async () => ({ rttMs: readLatency() });
      createdClients.push(client);
      return {
        client: client as unknown as DaemonClient,
        serverId: host.serverId,
        hostname: host.label ?? null,
      };
    },
    getClientId: async () => "cid_test_runtime",
  };
}

function createDeferred<T>() {
  let resolve: ((value: T | PromiseLike<T>) => void) | null = null;
  let reject: ((reason?: unknown) => void) | null = null;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    promise,
    resolve: (value: T | PromiseLike<T>) => resolve?.(value),
    reject: (reason?: unknown) => reject?.(reason),
  };
}

function makeConnectedProbeClient(latencyMs: number): FakeDaemonClient {
  const client = new FakeDaemonClient();
  client.connectCalls = 1;
  client.setConnectionState({ status: "connected" });
  client.ping = async () => ({ rttMs: latencyMs });
  return client;
}

function createMemoryHostRuntimeStorage(entries: Record<string, string> = {}): HostRuntimeStorage {
  const values = new Map(Object.entries(entries));
  return {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  };
}

function createMemoryReplicaRowStore(): ReplicaRowStore {
  const rows = new Map<string, ReplicaRow>();
  const keyOf = (row: Pick<ReplicaRow, "serverId" | "kind" | "id">) =>
    `${row.serverId}:${row.kind}:${row.id}`;
  return {
    open: async () => undefined,
    read: async (serverId, kinds, ids) => {
      const acceptedKinds = new Set(kinds);
      const acceptedIds = ids ? new Set(ids) : null;
      return [...rows.values()].filter(
        (row) =>
          row.serverId === serverId &&
          acceptedKinds.has(row.kind) &&
          (!acceptedIds || acceptedIds.has(row.id)),
      );
    },
    readAll: async () => {
      const hosts = new Map<string, ReplicaRow[]>();
      for (const row of rows.values()) {
        const hostRows = hosts.get(row.serverId) ?? [];
        hostRows.push(row);
        hosts.set(row.serverId, hostRows);
      }
      return [...hosts].map(([serverId, hostRows]) => ({ serverId, rows: hostRows }));
    },
    apply: async (changes) => {
      for (const key of changes.deletes) rows.delete(keyOf(key));
      for (const row of changes.upserts) rows.set(keyOf(row), row);
    },
    deleteHost: async (serverId) => {
      for (const [key, row] of rows) if (row.serverId === serverId) rows.delete(key);
    },
    renameHost: async (oldServerId, newServerId) => {
      for (const [key, row] of rows) {
        if (row.serverId !== oldServerId) continue;
        rows.delete(key);
        const renamed = { ...row, serverId: newServerId };
        rows.set(keyOf(renamed), renamed);
      }
    },
    clear: async () => rows.clear(),
  };
}

function createAppearanceStore(storage: HostRuntimeStorage): HostRuntimeStore {
  return new HostRuntimeStore({
    storage,
    deps: {
      createClient: () => {
        throw new Error("createClient should not be called");
      },
      connectToDaemon: async () => {
        throw new Error("connectToDaemon should not be called");
      },
      getClientId: async () => "cid_test_appearance",
    },
  });
}

function onceHostListMatches(store: HostRuntimeStore, predicate: () => boolean): Promise<void> {
  if (predicate()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let unsubscribe = (): void => {};
    unsubscribe = store.subscribeHostList(() => {
      if (!predicate()) {
        return;
      }
      unsubscribe();
      resolve();
    });
  });
}

class BrowserClientLifecycle {
  public active: Array<{ serverId: string; connectionId: string }> = [];

  mount(input: { host: HostProfile; connection: HostConnection }): () => void {
    const entry = { serverId: input.host.serverId, connectionId: input.connection.id };
    this.active.push(entry);
    return () => {
      this.active = this.active.filter((current) => current !== entry);
    };
  }
}

describe("HostRuntimeController", () => {
  it.each([
    makeHost().connections[0]!,
    createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center: "https://center.test/api",
    }),
  ])("leaves the startup spinner after the initial $type connection fails", async (connection) => {
    useHostRuntimeClock();
    const latencies: Record<string, number | Error> = {
      [connection.id]: new Error("Connection timed out"),
    };
    const controller = new HostRuntimeController({
      host: makeHost({ connections: [connection] }),
      deps: makeDeps(latencies, []),
    });
    try {
      await controller.start();
      expect(controller.getSnapshot().probeByConnectionId.get(connection.id)?.status).toBe(
        "unavailable",
      );
      expect(controller.getSnapshot()).toMatchObject({
        connectionStatus: "error",
        lastError: "Connection timed out",
      });
      latencies[connection.id] = 20;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(controller.getSnapshot()).toMatchObject({
        connectionStatus: "online",
        lastError: null,
      });
    } finally {
      await controller.stop();
    }
  });

  it("stays stopped when stop() lands during the first startup probe", async () => {
    useHostRuntimeClock();
    const connection = makeHost().connections[0]!;
    const host = makeHost({ connections: [connection] });
    const firstProbe =
      createDeferred<Awaited<ReturnType<HostRuntimeControllerDeps["connectToDaemon"]>>>();
    const clients: FakeDaemonClient[] = [];
    const connectToDaemon = vi.fn().mockReturnValueOnce(firstProbe.promise);
    const controller = new HostRuntimeController({
      host,
      deps: { ...makeDeps({}, clients), connectToDaemon },
    });
    const starting = controller.start();
    await vi.waitFor(() => expect(connectToDaemon).toHaveBeenCalledTimes(1));
    await controller.stop();
    const probeClient = makeConnectedProbeClient(20);
    firstProbe.resolve({
      client: probeClient as unknown as DaemonClient,
      serverId: host.serverId,
      hostname: null,
    });
    await starting;
    await vi.advanceTimersByTimeAsync(10_000);
    await controller.activateConnection({ connectionId: connection.id });

    expect(connectToDaemon).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(0);
    expect(probeClient.isDisposed()).toBe(true);
    expect(controller.getClient()).toBeNull();
    expect(controller.getSnapshot().connectionStatus).not.toBe("online");
  });

  it.each([true, false])(
    "keeps a successful startup connection when another probe fails (failure first: %s)",
    async (failureFirst) => {
      const host = makeHost();
      const successful =
        createDeferred<Awaited<ReturnType<HostRuntimeControllerDeps["connectToDaemon"]>>>();
      const failed =
        createDeferred<Awaited<ReturnType<HostRuntimeControllerDeps["connectToDaemon"]>>>();
      const controller = new HostRuntimeController({
        host,
        deps: {
          ...makeDeps({}, []),
          connectToDaemon: ({ connection }) =>
            connection.id === host.connections[0]!.id ? failed.promise : successful.promise,
        },
      });
      const starting = controller.start({ autoProbe: false });
      try {
        if (failureFirst) {
          failed.reject(new Error("Connection timed out"));
          await vi.waitFor(() =>
            expect(
              controller.getSnapshot().probeByConnectionId.get(host.connections[0]!.id)?.status,
            ).toBe("unavailable"),
          );
          expect(controller.getSnapshot().connectionStatus).toBe("connecting");
        }
        successful.resolve({
          client: makeConnectedProbeClient(20) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        });
        await vi.waitFor(() => expect(controller.getSnapshot().connectionStatus).toBe("online"));
        if (!failureFirst) failed.reject(new Error("Connection timed out"));
        await starting;
        expect(controller.getSnapshot()).toMatchObject({
          connectionStatus: "online",
          lastError: null,
        });
      } finally {
        failed.reject(new Error("test cleanup"));
        successful.reject(new Error("test cleanup"));
        await controller.stop();
        await starting;
      }
    },
  );

  it("replaces a rejected active client with a fresh probe on recovery", async () => {
    const connection = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center: "https://center.test/api",
    });
    const clients: FakeDaemonClient[] = [];
    const mountClientHandlers = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("handshake rejected");
      })
      .mockReturnValue(() => {});
    const controller = new HostRuntimeController({
      host: makeHost({ connections: [connection] }),
      deps: { ...makeDeps({ [connection.id]: 20 }, clients), mountClientHandlers },
    });
    await controller.start({ autoProbe: false });
    expect(controller.getClient()).toBeNull();
    expect(clients[0]?.isDisposed()).toBe(true);
    controller.ensureConnected();
    await controller.runProbeCycleNow();
    expect(clients).toHaveLength(2);
    expect(controller.getClient()).toBe(clients[1]);
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    await controller.stop();
  });

  it("warms a failed initial relay immediately and shares repeated recovery signals", async () => {
    const connection = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center: "https://center.test/api",
    });
    const host = makeHost({ connections: [connection] });
    const client = makeConnectedProbeClient(20);
    const ready = createDeferred<{ client: DaemonClient; serverId: string; hostname: null }>();
    const connectToDaemon = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockReturnValueOnce(ready.promise);
    const controller = new HostRuntimeController({
      host,
      deps: { ...makeDeps({}, []), connectToDaemon },
    });
    await controller.start({ autoProbe: false });
    expect(connectToDaemon).toHaveBeenCalledTimes(1);
    controller.ensureConnected();
    controller.ensureConnected();
    expect(connectToDaemon).toHaveBeenCalledTimes(2);
    ready.resolve({
      client: client as unknown as DaemonClient,
      serverId: host.serverId,
      hostname: null,
    });
    await controller.runProbeCycleNow();
    expect(controller.getClient()).toBe(client);
    expect(client.connectCalls).toBe(1);
    const unsubscribe = controller.subscribe(() => {});
    unsubscribe();
    controller.subscribe(() => {})();
    controller.ensureConnected({ verify: true });
    await controller.updateHost({ ...host, label: "Renamed" });
    expect(controller.getClient()).toBe(client);
    expect(connectToDaemon).toHaveBeenCalledTimes(2);
    expect(client.isDisposed()).toBe(false);
    await controller.stop();
    controller.ensureConnected();
    expect(connectToDaemon).toHaveBeenCalledTimes(2);
  });

  it("retries unchanged pending endpoints when another connection invalidates their cycle", async () => {
    const host = makeHost();
    const pending =
      createDeferred<Awaited<ReturnType<HostRuntimeControllerDeps["connectToDaemon"]>>>();
    const fresh = makeConnectedProbeClient(1);
    const probed: HostConnection[] = [];
    const controller = new HostRuntimeController({
      host,
      deps: {
        ...makeDeps({}, []),
        connectToDaemon: async ({ connection }) => {
          probed.push(connection);
          return probed.length <= 2
            ? pending.promise
            : {
                client: fresh as unknown as DaemonClient,
                serverId: host.serverId,
                hostname: null,
              };
        },
      },
    });
    const starting = controller.start({ autoProbe: false });
    await controller.updateHost({ ...host, connections: [host.connections[0]!] });
    expect(probed).toEqual([...host.connections, host.connections[0]]);
    expect(controller.getSnapshot().client).toBe(fresh);
    pending.reject(new Error("superseded probe"));
    await starting;
    expect(controller.getSnapshot().client).toBe(fresh);
    await controller.stop();
  });

  it("probes a replacement endpoint without waiting for the old in-flight probe", async () => {
    const oldConnection: HostConnection = {
      id: "desktop-managed-srv_test",
      type: "directTcp",
      endpoint: "localhost:1234",
    };
    const nextConnection = { ...oldConnection, endpoint: "localhost:5678" };
    const host = makeHost({ connections: [oldConnection] });
    const oldProbe =
      createDeferred<Awaited<ReturnType<HostRuntimeControllerDeps["connectToDaemon"]>>>();
    const oldClient = makeConnectedProbeClient(1);
    const newClient = makeConnectedProbeClient(2);
    const probed: HostConnection[] = [];
    const controller = new HostRuntimeController({
      host,
      deps: {
        ...makeDeps({}, []),
        connectToDaemon: async ({ connection }) => {
          probed.push(connection);
          return connection === oldConnection
            ? oldProbe.promise
            : {
                client: newClient as unknown as DaemonClient,
                serverId: host.serverId,
                hostname: null,
              };
        },
      },
    });
    const starting = controller.start({ autoProbe: false });
    await controller.updateHost({ ...host, connections: [nextConnection] });
    expect(probed).toEqual([oldConnection, nextConnection]);
    expect(controller.getSnapshot().client).toBe(newClient);
    oldProbe.resolve({
      client: oldClient as unknown as DaemonClient,
      serverId: host.serverId,
      hostname: null,
    });
    await starting;
    expect(oldClient.isDisposed()).toBe(true);
    expect(controller.getSnapshot().client).toBe(newClient);
    await controller.stop();
  });

  it("publishes an old host and mounts observations through the client interface", async () => {
    const host = makeHost();
    const client = new FakeDaemonClient();
    client.ownedSubscriptions = false;
    let mounts = 0;
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => client as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: client as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "app-version-gate",
        mountClientHandlers: () => {
          mounts++;
          return () => {};
        },
      },
    });
    const publishedClients: Array<DaemonClient | null> = [];
    const stop = controller.subscribe(() => publishedClients.push(controller.getSnapshot().client));
    await controller.activateConnection({ connectionId: host.connections[0]!.id });
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "online",
      client,
      lastError: null,
    });
    expect(mounts).toBe(1);
    expect(publishedClients).toContain(client);
    expect(client.fetchAgentsCalls).toEqual([]);
    stop();
    await controller.stop();
  });

  it("keeps known hosts in connecting when a created client reports idle during connect", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const idleClient = new FakeDaemonClient();
    const deps: HostRuntimeControllerDeps = {
      createClient: () => idleClient as unknown as DaemonClient,
      connectToDaemon: async () => {
        throw new Error("probe unavailable");
      },
      getClientId: async () => "cid_test_runtime",
    };
    const controller = new HostRuntimeController({
      host,
      deps,
    });

    idleClient.connect = async () => {
      idleClient.connectCalls += 1;
      // Intentionally do not emit a connected state; stay in idle.
    };

    await controller.activateConnection({ connectionId: "direct:lan:6767" });

    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    expect(controller.getSnapshot().connectionStatus).toBe("connecting");
    expect(controller.getSnapshot().agentDirectoryStatus).toBe("initial_loading");
  });

  it("passes resolved client id into created active clients", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const seenClientIds: string[] = [];
    const fakeClient = new FakeDaemonClient();
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: ({ clientId }) => {
          seenClientIds.push(clientId);
          return fakeClient as unknown as DaemonClient;
        },
        connectToDaemon: async () => {
          throw new Error("probe unavailable");
        },
        getClientId: async () => "cid_runtime_stable",
      },
    });

    await controller.activateConnection({ connectionId: "direct:lan:6767" });

    expect(seenClientIds).toEqual(["cid_runtime_stable"]);
    expect(controller.getSnapshot().connectionStatus).toBe("online");
  });

  it("retries client id resolution after a transient storage failure", async () => {
    const host = makeHost({
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const getClientId = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("storage unavailable"))
      .mockResolvedValue("cid_after_retry");
    const seenClientIds: string[] = [];
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: ({ clientId }) => {
          seenClientIds.push(clientId);
          return new FakeDaemonClient() as unknown as DaemonClient;
        },
        connectToDaemon: async () => {
          throw new Error("probe unavailable");
        },
        getClientId,
      },
    });

    await controller.activateConnection({ connectionId: "direct:lan:6767" });
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "error",
      lastError: "Failed to resolve client id: storage unavailable",
    });

    await controller.activateConnection({ connectionId: "direct:lan:6767" });
    expect(getClientId).toHaveBeenCalledTimes(2);
    expect(seenClientIds).toEqual(["cid_after_retry"]);
    expect(controller.getSnapshot().connectionStatus).toBe("online");
  });

  it("keeps browser client lifecycle tied to the active host runtime client", async () => {
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const fakeClient = makeConnectedProbeClient(12);
    const lifecycle = new BrowserClientLifecycle();
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile, connection }) => ({
          client: makeConnectedProbeClient(10) as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: connection.id,
        }),
        getClientId: async () => "cid_runtime_stable",
        mountClientHandlers: (input) => lifecycle.mount(input),
      },
    });

    await controller.start({
      autoProbe: false,
      initialConnection: {
        connectionId: "direct:lan:6767",
        existingClient: fakeClient as unknown as DaemonClient,
      },
    });

    expect(lifecycle.active).toEqual([{ serverId: "srv_test", connectionId: "direct:lan:6767" }]);

    await controller.stop();

    expect(lifecycle.active).toEqual([]);
  });

  it("adopts the first successful probe on startup", async () => {
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 82,
      "relay:relay.paseo.sh:443": 18,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    const snapshot = controller.getSnapshot();
    expect(snapshot.activeConnectionId).toBe("direct:lan:6767");
    expect(snapshot.connectionStatus).toBe("online");
    expect(clients).toHaveLength(2);
    expect(snapshot.client).toBe(clients[0] as unknown as DaemonClient);
    expect(clients[0]?.connectCalls).toBe(1);
    expect(clients[1]?.isDisposed()).toBe(true);
  });

  it("activates the first successful probe without waiting for slower probes", async () => {
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const slowPing = createDeferred<number>();
    const clients: FakeDaemonClient[] = [];

    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("should adopt the probe client");
        },
        connectToDaemon: async ({ host: hostProfile, connection }) => {
          const client = makeConnectedProbeClient(connection.id === "direct:lan:6767" ? 12 : 30);
          if (connection.id === "relay:relay.paseo.sh:443") {
            client.ping = async () => ({ rttMs: await slowPing.promise });
          }
          clients.push(client);
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    const probeCycle = controller.runProbeCycleNow();

    const timeoutAt = Date.now() + 200;
    while (Date.now() < timeoutAt) {
      const snapshot = controller.getSnapshot();
      if (
        snapshot.activeConnectionId === "direct:lan:6767" &&
        snapshot.connectionStatus === "online"
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    expect(controller.getSnapshot().connectionStatus).toBe("online");

    slowPing.resolve(30);
    await probeCycle;
  });

  it("ranks the live connection by its heartbeat RTT without pinging it again", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const probeAttempts: string[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("should adopt probe clients");
        },
        connectToDaemon: async ({ host: hostProfile, connection }) => {
          probeAttempts.push(connection.id);
          const value = latencies[connection.id];
          if (value instanceof Error) {
            throw value;
          }
          if (typeof value !== "number") {
            throw new Error(`missing latency for ${connection.id}`);
          }
          return {
            client: makeConnectedProbeClient(value) as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    probeAttempts.length = 0;
    const activeClient = controller.getSnapshot().client as unknown as FakeDaemonClient;
    activeClient.heartbeatReportsRtt(42);
    activeClient.clearLatencyMeasurements();
    activeClient.ping = async () => ({ rttMs: 9 });
    await vi.advanceTimersByTimeAsync(10_000);
    await controller.runProbeCycleNow();

    expect(probeAttempts).toEqual([]);
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    expect(controller.getSnapshot().probeByConnectionId.get("direct:lan:6767")).toEqual({
      status: "available",
      latencyMs: 42,
    });
    expect(activeClient.latencyMeasurements()).toEqual([]);
  });

  it("does not create a probe client for the selected connection while it reconnects", async () => {
    useHostRuntimeClock();
    // Preserve the original fixture: this tests reuse of an injected reconnecting client.
    const relay: HostConnection = {
      id: "relay:relay.paseo.sh:443",
      type: "directTcp",
      endpoint: "relay.paseo.sh:443",
      password: "pk_test",
    };
    const host = makeHost({ connections: [relay], preferredConnectionId: relay.id });
    const activeClient = new FakeDaemonClient();
    activeClient.setConnectionState({ status: "connected" });
    const probeAttempts: string[] = [];
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("the existing client owns the selected connection");
        },
        connectToDaemon: async ({ connection }) => {
          probeAttempts.push(connection.id);
          return {
            client: makeConnectedProbeClient(10) as unknown as DaemonClient,
            serverId: host.serverId,
            hostname: host.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    await controller.start({
      autoProbe: false,
      initialConnection: {
        connectionId: relay.id,
        existingClient: activeClient as unknown as DaemonClient,
      },
    });
    activeClient.setConnectionState({ status: "disconnected", reason: "network lost" });
    await vi.advanceTimersByTimeAsync(10_000);

    await controller.runProbeCycleNow();

    expect(probeAttempts).toEqual([]);
    expect(controller.getSnapshot().client).toBe(activeClient as unknown as DaemonClient);
  });

  it("rejects probes that resolve to a different server id", async () => {
    const host = makeHost({
      serverId: "srv_old",
      connections: [
        {
          id: "direct:localhost:6767",
          type: "directTcp",
          endpoint: "localhost:6767",
        },
      ],
    });
    const mismatchedClient = makeConnectedProbeClient(8);
    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          throw new Error("should not create active client");
        },
        connectToDaemon: async () => ({
          client: mismatchedClient as unknown as DaemonClient,
          serverId: "srv_current",
          hostname: "current host",
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    await controller.start({ autoProbe: false });

    expect(controller.getSnapshot().connectionStatus).toBe("error");
    expect(controller.getSnapshot().lastError).toBe(
      "Connection resolved to srv_current, expected srv_old.",
    );
    expect(controller.getSnapshot().activeConnectionId).toBeNull();
    expect(controller.getSnapshot().probeByConnectionId.get("direct:localhost:6767")).toEqual({
      status: "unavailable",
      latencyMs: null,
    });
    expect(mismatchedClient.isDisposed()).toBe(true);
  });

  it("keeps the live connection when one probe cycle looks slow", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 15,
      "relay:relay.paseo.sh:443": 55,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    const initialClient = controller.getSnapshot().client;
    expect(initialClient).toBeTruthy();

    const activeClient = initialClient as unknown as FakeDaemonClient;
    activeClient.heartbeatReportsRtt(200);
    activeClient.latencyMeasurementsFailWith("active measurement failed");
    latencies["relay:relay.paseo.sh:443"] = 42;
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();

    const snapshot = controller.getSnapshot();
    expect(snapshot.activeConnectionId).toBe("direct:lan:6767");
    expect(snapshot.connectionStatus).toBe("online");
    expect(snapshot.client).toBe(initialClient);
    expect(activeClient.isDisposed()).toBe(false);
  });

  it("does not mark the live connection unavailable before its first heartbeat resolves", async () => {
    useHostRuntimeClock();
    const direct: HostConnection = {
      id: "direct:lan:6767",
      type: "directTcp",
      endpoint: "lan:6767",
    };
    const host = makeHost({
      connections: [direct],
      preferredConnectionId: direct.id,
    });
    const activeClient = new FakeDaemonClient();
    activeClient.setConnectionState({ status: "connected" });
    activeClient.latencyMeasurementsFailWith("heartbeat has not resolved");
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps({ [direct.id]: 12 }, []),
    });

    await controller.start({
      autoProbe: false,
      initialConnection: {
        connectionId: direct.id,
        existingClient: activeClient as unknown as DaemonClient,
      },
    });

    const snapshot = controller.getSnapshot();
    expect(snapshot.activeConnectionId).toBe(direct.id);
    expect(snapshot.connectionStatus).toBe("online");
    expect(snapshot.probeByConnectionId.get(direct.id)).toEqual({
      status: "pending",
      latencyMs: null,
    });
  });

  it("keeps relay available until the managed local endpoint can connect", async () => {
    useHostRuntimeClock();
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center: "https://center.test/api",
    });
    const managed: HostConnection = {
      id: "desktop-managed-srv_test",
      type: "directTcp",
      endpoint: "localhost:6767",
    };
    const host = makeHost({ connections: [relay], preferredConnectionId: relay.id });
    const latencies: Record<string, number | Error> = {
      [relay.id]: 25,
      [managed.id]: new Error("Local daemon is not reachable"),
    };
    const controller = new HostRuntimeController({ host, deps: makeDeps(latencies, []) });
    try {
      await controller.start({ autoProbe: false });
      const relayClient = controller.getSnapshot().client;
      await controller.updateHost({ ...host, connections: [relay, managed] });
      expect(controller.getSnapshot().activeConnectionId).toBe(relay.id);
      expect(controller.getSnapshot().client).toBe(relayClient);
      expect(controller.getSnapshot().probeByConnectionId.get(managed.id)?.status).toBe(
        "unavailable",
      );

      latencies[managed.id] = 1;
      await vi.advanceTimersByTimeAsync(120_000);
      await controller.runProbeCycleNow();
      expect(controller.getSnapshot().activeConnectionId).toBe(managed.id);
      expect(controller.getSnapshot().connectionStatus).toBe("online");
    } finally {
      await controller.stop();
    }
  });

  it("backs off inactive connection probes while a host is online", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 10,
      "relay:relay.paseo.sh:443": 50,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    const activeClient = controller.getSnapshot().client as unknown as FakeDaemonClient;
    const initialClientCount = clients.length;
    const initialRelayProbe = controller
      .getSnapshot()
      .probeByConnectionId.get("relay:relay.paseo.sh:443");

    latencies["direct:lan:6767"] = 12;
    latencies["relay:relay.paseo.sh:443"] = 25;
    activeClient.heartbeatReportsRtt(12);
    await vi.advanceTimersByTimeAsync(60_000);

    await controller.runProbeCycleNow();

    const snapshot = controller.getSnapshot();
    expect(clients.length).toBe(initialClientCount);
    expect(snapshot.probeByConnectionId.get("direct:lan:6767")).toEqual({
      status: "available",
      latencyMs: 12,
    });
    expect(snapshot.probeByConnectionId.get("relay:relay.paseo.sh:443")).toEqual(initialRelayProbe);
  });

  it("switches only after the faster alternative wins consecutive probes", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 15,
      "relay:relay.paseo.sh:443": 60,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    const activeClient = controller.getSnapshot().client as unknown as FakeDaemonClient;

    latencies["direct:lan:6767"] = 95;
    latencies["relay:relay.paseo.sh:443"] = 30;
    activeClient.heartbeatReportsRtt(95);
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    let switched = controller.getSnapshot().activeConnectionId === "relay:relay.paseo.sh:443";
    for (let index = 0; index < 6 && !switched; index += 1) {
      await vi.advanceTimersByTimeAsync(120_000);
      await controller.runProbeCycleNow();
      switched = controller.getSnapshot().activeConnectionId === "relay:relay.paseo.sh:443";
    }
    expect(switched).toBe(true);
    expect(controller.getSnapshot().client).not.toBeNull();
  });

  it("does not switch on a transient latency spike", async () => {
    useHostRuntimeClock();
    const host = makeHost({ preferredConnectionId: "direct:lan:6767" });
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 15,
      "relay:relay.paseo.sh:443": 80,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");
    const activeClient = controller.getSnapshot().client as unknown as FakeDaemonClient;

    latencies["direct:lan:6767"] = 100;
    latencies["relay:relay.paseo.sh:443"] = 20;
    activeClient.heartbeatReportsRtt(100);
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    latencies["direct:lan:6767"] = 20;
    latencies["relay:relay.paseo.sh:443"] = 90;
    activeClient.heartbeatReportsRtt(20);
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    latencies["direct:lan:6767"] = 100;
    latencies["relay:relay.paseo.sh:443"] = 20;
    activeClient.heartbeatReportsRtt(100);
    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    await vi.advanceTimersByTimeAsync(120_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().activeConnectionId).toBe("direct:lan:6767");

    let switched = controller.getSnapshot().activeConnectionId === "relay:relay.paseo.sh:443";
    for (let index = 0; index < 6 && !switched; index += 1) {
      await vi.advanceTimersByTimeAsync(120_000);
      await controller.runProbeCycleNow();
      switched = controller.getSnapshot().activeConnectionId === "relay:relay.paseo.sh:443";
    }
    expect(switched).toBe(true);
  });

  it("exposes one snapshot with active connection and status from same source", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    const observed = new Array<ReturnType<typeof controller.getSnapshot>>();
    const unsubscribe = controller.subscribe(() => {
      observed.push(controller.getSnapshot());
    });

    await controller.start({ autoProbe: false });

    clients[0]?.setConnectionState({
      status: "disconnected",
      reason: "transport closed",
    });

    const latest = observed[observed.length - 1];
    expect(latest?.activeConnectionId).toBe("direct:lan:6767");
    expect(latest?.connectionStatus).toBe("error");
    expect(latest?.lastError).toBe("transport closed");
    unsubscribe();
  });

  it("preserves transport disconnect reasons on the runtime snapshot", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const clients: FakeDaemonClient[] = [];
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(
        {
          "direct:lan:6767": 12,
        },
        clients,
      ),
    });

    await controller.start({ autoProbe: false });
    clients[0]?.setConnectionState({
      status: "disconnected",
      reason: "transport closed",
    });

    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "error",
      lastError: "transport closed",
    });
  });

  it("does not emit legacy typed reason-code transition logs", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const host = makeHost({
        connections: [
          {
            id: "direct:lan:6767",
            type: "directTcp",
            endpoint: "lan:6767",
          },
        ],
      });
      const clients: FakeDaemonClient[] = [];
      const controller = new HostRuntimeController({
        host,
        deps: makeDeps(
          {
            "direct:lan:6767": 12,
          },
          clients,
        ),
      });

      await controller.start({ autoProbe: false });
      clients[0]?.setConnectionState({
        status: "disconnected",
        reason: "transport closed",
      });

      const transitionPayloads = infoSpy.mock.calls
        .filter((call) => call[0] === "[HostRuntimeTransition]")
        .map((call) => call[1] as { reasonCode?: string | null });
      const lastTransition = transitionPayloads[transitionPayloads.length - 1] ?? null;

      expect(lastTransition?.reasonCode).toBeUndefined();
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("marks directory loading on first connection before any directory sync succeeds", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });

    const snapshot = controller.getSnapshot();
    expect(snapshot.connectionStatus).toBe("online");
    expect(snapshot.hasEverLoadedAgentDirectory).toBe(false);
    expect(snapshot.agentDirectoryStatus).toBe("initial_loading");
  });

  it("keeps directory ready through reconnects after the first successful directory load", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    const firstEpoch = controller.getSnapshot().connectionEpoch;
    controller.markAgentDirectorySyncReady();
    expect(controller.getSnapshot().agentDirectoryStatus).toBe("ready");
    expect(controller.getSnapshot().hasEverLoadedAgentDirectory).toBe(true);

    clients[0]?.setConnectionState({
      status: "disconnected",
      reason: "client_closed",
    });
    expect(controller.getSnapshot().connectionStatus).toBe("offline");
    expect(controller.getSnapshot().agentDirectoryStatus).toBe("ready");

    clients[0]?.setConnectionState({ status: "connected" });
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    expect(controller.getSnapshot().agentDirectoryStatus).toBe("ready");
    expect(controller.getSnapshot().connectionEpoch).toBe(firstEpoch + 1);
  });

  it("stores directory sync errors as non-blocking after a successful directory load", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    await controller.start({ autoProbe: false });
    controller.markAgentDirectorySyncReady();
    controller.markAgentDirectorySyncError("bootstrap failed");

    const snapshot = controller.getSnapshot();
    expect(snapshot.agentDirectoryStatus).toBe("error_after_ready");
    expect(snapshot.agentDirectoryError).toBe("bootstrap failed");
    expect(snapshot.hasEverLoadedAgentDirectory).toBe(true);
  });

  it("keeps online snapshots coupled to a live client reference", async () => {
    const host = makeHost();
    const clients: FakeDaemonClient[] = [];
    const latencies: Record<string, number | Error> = {
      "direct:lan:6767": 12,
      "relay:relay.paseo.sh:443": 65,
    };
    const controller = new HostRuntimeController({
      host,
      deps: makeDeps(latencies, clients),
    });

    const observed = new Array<ReturnType<typeof controller.getSnapshot>>();
    const unsubscribe = controller.subscribe(() => {
      observed.push(controller.getSnapshot());
    });

    await controller.start({ autoProbe: false });

    for (const snapshot of observed) {
      if (snapshot.connectionStatus === "online") {
        expect(snapshot.client).toBeTruthy();
      }
    }
    expect(controller.getSnapshot().connectionStatus).toBe("online");
    expect(controller.getSnapshot().client).toBeTruthy();
    unsubscribe();
  });

  it("ignores stale switch failures after a newer connection is already online", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
        {
          id: "relay:relay.paseo.sh:443",
          type: "directTcp",
          endpoint: "relay.paseo.sh:443",
          password: "pk_test",
        },
      ],
    });
    const firstConnectGate = createDeferred<void>();
    const createdClients: FakeDaemonClient[] = [];
    const deps: HostRuntimeControllerDeps = {
      createClient: ({ connection }) => {
        const client = new FakeDaemonClient();
        if (connection.id === "direct:lan:6767") {
          client.connect = async () => {
            client.connectCalls += 1;
            await firstConnectGate.promise;
            throw new Error("stale direct connect failed");
          };
        }
        createdClients.push(client);
        return client as unknown as DaemonClient;
      },
      connectToDaemon: async ({ host: hostProfile }) => ({
        client: makeConnectedProbeClient(10) as unknown as DaemonClient,
        serverId: hostProfile.serverId,
        hostname: hostProfile.label ?? null,
      }),
      getClientId: async () => "cid_test_runtime",
    };
    const controller = new HostRuntimeController({
      host,
      deps,
    });

    const waitUntil = async (predicate: () => boolean, timeoutMs = 200): Promise<void> => {
      const timeoutAt = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() >= timeoutAt) {
          throw new Error("timed out waiting for predicate");
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    };

    const switchDirect = controller.activateConnection({ connectionId: "direct:lan:6767" });
    await waitUntil(() => {
      const snapshot = controller.getSnapshot();
      return (
        createdClients.length === 1 &&
        snapshot.activeConnectionId === "direct:lan:6767" &&
        snapshot.connectionStatus === "connecting"
      );
    });

    const switchRelay = controller.activateConnection({
      connectionId: "relay:relay.paseo.sh:443",
    });
    await waitUntil(() => {
      const snapshot = controller.getSnapshot();
      return (
        snapshot.activeConnectionId === "relay:relay.paseo.sh:443" &&
        snapshot.connectionStatus === "online"
      );
    });

    firstConnectGate.resolve();
    await Promise.allSettled([switchDirect, switchRelay]);

    const snapshot = controller.getSnapshot();
    expect(snapshot.activeConnectionId).toBe("relay:relay.paseo.sh:443");
    expect(snapshot.connectionStatus).toBe("online");
    expect(snapshot.lastError).toBeNull();
    expect(createdClients).toHaveLength(2);
    expect(createdClients[0]?.isDisposed()).toBe(true);
  });

  it("coalesces overlapping probe cycles instead of invalidating the in-flight result", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const slowProbe = createDeferred<number>();
    let probeCalls = 0;

    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => {
          probeCalls += 1;
          const client = new FakeDaemonClient();
          client.connectCalls = 1;
          client.setConnectionState({ status: "connected" });
          client.ping = async () => {
            if (probeCalls === 1) {
              return { rttMs: await slowProbe.promise };
            }
            throw new Error("unexpected probe call");
          };
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    const first = controller.runProbeCycleNow();
    const second = controller.runProbeCycleNow();
    expect(probeCalls).toBe(1);

    slowProbe.resolve(900);
    await Promise.all([first, second]);
    const probeAfterCycle = controller.getSnapshot().probeByConnectionId.get("direct:lan:6767");
    expect(probeAfterCycle).toEqual({
      status: "available",
      latencyMs: 900,
    });
  });

  it("keeps active client generation stable during background probe cycles", async () => {
    useHostRuntimeClock();
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const createdClients: FakeDaemonClient[] = [];

    const controller = new HostRuntimeController({
      host,
      deps: {
        createClient: () => {
          const client = new FakeDaemonClient();
          createdClients.push(client);
          return client as unknown as DaemonClient;
        },
        connectToDaemon: async ({ host: hostProfile }) => {
          const client = makeConnectedProbeClient(10);
          return {
            client: client as unknown as DaemonClient,
            serverId: hostProfile.serverId,
            hostname: hostProfile.label ?? null,
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    await controller.start({ autoProbe: false });
    const activeClientBeforeProbes = controller.getSnapshot().client;
    const generationBeforeProbes = controller.getSnapshot().clientGeneration;

    await vi.advanceTimersByTimeAsync(10_000);
    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().client).toBe(activeClientBeforeProbes);
    expect(controller.getSnapshot().clientGeneration).toBe(generationBeforeProbes);
    expect(createdClients).toHaveLength(0);
  });
});

describe("HostRuntimeStore", () => {
  it("keeps shared resources that arrive while the saved Host registry is loading", async () => {
    useHostRuntimeClock();
    const registry = createDeferred<string | null>();
    const storage: HostRuntimeStorage = {
      getItem: (key) =>
        key === "@paseo:daemon-registry" ? registry.promise : Promise.resolve(null),
      setItem: async () => undefined,
      removeItem: async () => undefined,
    };
    const store = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });
    const loading = store.loadRegistry();
    store.setSharedAccountRelayResources(
      [
        {
          shareId: "22222222-2222-4222-8222-222222222222",
          groupId: "44444444-4444-4444-8444-444444444444",
          groupName: "Design",
          hostId: "11111111-1111-4111-8111-111111111111",
          nodeId: "serve-node",
          hostName: "Alice workstation",
          owner: { userId: "alice", displayName: "Alice", username: "alice" },
          resourceKind: "node",
          resourceKey: "serve-node",
          displayName: "Alice workstation",
          projectName: null,
          permission: "operate",
          state: "online",
        },
      ],
      "https://center.test/api",
    );

    registry.resolve("[]");
    await loading;

    expect(store.getHosts().map((host) => host.serverId)).toEqual([
      "shared:22222222-2222-4222-8222-222222222222",
    ]);
    expect(store.getHosts()[0]?.connections[0]).toMatchObject({ shareResourceKind: "node" });
    store.syncHosts([]);
  });

  it("keeps runtimes for shared resources that arrive while saved availability is restoring", async () => {
    useHostRuntimeClock();
    const lastAvailable = createDeferred<string | null>();
    let lastAvailableRequested: () => void = () => undefined;
    const lastAvailableRead = new Promise<void>((resolve) => {
      lastAvailableRequested = resolve;
    });
    const storage: HostRuntimeStorage = {
      getItem: (key) => {
        if (key === "@paseo:daemon-registry") return Promise.resolve("[]");
        if (key === "@ait:account-relay-last-available-v1") {
          lastAvailableRequested();
          return lastAvailable.promise;
        }
        return Promise.resolve(null);
      },
      setItem: async () => undefined,
      removeItem: async () => undefined,
    };
    const store = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });
    const loading = store.loadRegistry();
    await lastAvailableRead;
    store.setSharedAccountRelayResources(
      [
        {
          shareId: "22222222-2222-4222-8222-222222222222",
          groupId: "44444444-4444-4444-8444-444444444444",
          groupName: "Design",
          hostId: "11111111-1111-4111-8111-111111111111",
          nodeId: "serve-node",
          hostName: "Alice workstation",
          owner: { userId: "alice", displayName: "Alice", username: "alice" },
          resourceKind: "node",
          resourceKey: "serve-node",
          displayName: "Alice workstation",
          projectName: null,
          permission: "operate",
          state: "online",
        },
      ],
      "https://center.test/api",
    );

    lastAvailable.resolve(null);
    await loading;

    const sharedServerId = "shared:22222222-2222-4222-8222-222222222222";
    expect(store.getHosts().map((host) => host.serverId)).toEqual([sharedServerId]);
    expect(store.getSnapshot(sharedServerId)).not.toBeNull();
    store.syncHosts([]);
  });

  it("keeps simultaneous resource shares ephemeral and isolated from the owned Host registry", async () => {
    useHostRuntimeClock();
    const center = "https://center.test/api";
    const storage = createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" });
    const store = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });
    const common = {
      groupId: "44444444-4444-4444-8444-444444444444",
      groupName: "Design",
      hostId: "11111111-1111-4111-8111-111111111111",
      nodeId: "serve-node",
      hostName: "Alice workstation",
      owner: { userId: "alice", displayName: "Alice", username: "alice" },
      resourceKind: "workspace" as const,
      displayName: "Checkout",
      projectName: "Storefront",
      permission: "operate",
      state: "online" as const,
    };
    try {
      await store.boot();
      store.setAccountRelayCenter(center);
      store.setSharedAccountRelayResources(
        [
          {
            ...common,
            shareId: "22222222-2222-4222-8222-222222222222",
            resourceKey: "workspace-a",
          },
          {
            ...common,
            shareId: "33333333-3333-4333-8333-333333333333",
            resourceKey: "workspace-b",
          },
        ],
        center,
      );
      expect(store.getHosts().map((host) => host.serverId)).toEqual([
        "shared:22222222-2222-4222-8222-222222222222",
        "shared:33333333-3333-4333-8333-333333333333",
      ]);
      expect(store.getAvailableHosts()).toHaveLength(2);
      expect(store.getHosts()[0]?.connections[0]?.id).not.toBe(
        store.getHosts()[1]?.connections[0]?.id,
      );
      expect(await storage.getItem("@paseo:daemon-registry")).toBeNull();

      await store.addDiscoveredAccountRelayHosts([], center, undefined, {
        accountId: "visitor",
        retainedHostIds: new Set(),
      });
      expect(store.getHosts()).toHaveLength(2);

      const sharedHost = store.getHosts()[0]!;
      await expect(store.removeHost(sharedHost.serverId)).rejects.toThrow("sharing owner");
      await expect(
        store.removeConnection(sharedHost.serverId, sharedHost.connections[0]!.id),
      ).rejects.toThrow("sharing owner");
      expect(store.getHosts()).toHaveLength(2);
      store.setSharedAccountRelayResources(
        [
          {
            ...common,
            shareId: "22222222-2222-4222-8222-222222222222",
            resourceKey: "workspace-a",
          },
          {
            ...common,
            shareId: "33333333-3333-4333-8333-333333333333",
            resourceKey: "workspace-b",
          },
        ],
        center,
      );
      expect(store.getHosts()).toHaveLength(2);

      store.setSharedAccountRelayResources([], center);
      expect(store.getHosts()).toEqual([]);
    } finally {
      store.syncHosts([]);
    }
  });

  it.each(["relay-first", "local-first"])(
    "uses the managed local connection regardless of discovery order: %s",
    async (order) => {
      useHostRuntimeClock();
      const center = "https://center.test/api";
      const discovered = {
        host_id: "11111111-1111-4111-8111-111111111111",
        server_id: "srv_test",
        name: "Local workstation",
      };
      const relay = createAccountRelayHostConnection({ hostId: discovered.host_id, center });
      const managedId = "desktop-managed-srv_test";
      const latencies = { [relay.id]: 25, [managedId]: 1 };
      const deps = makeDeps(latencies, []);
      const connect = deps.connectToDaemon;
      deps.connectToDaemon = async (input) => {
        const result = await connect(input);
        (result.client as unknown as FakeDaemonClient).heartbeatReportsRtt(
          latencies[input.connection.id]!,
        );
        return result;
      };
      const store = new HostRuntimeStore({
        storage: createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" }),
        deps,
        revokePushNotifications: vi.fn(async () => {}),
      });
      const readiness = new Deferred<DesktopDaemonStatus>();
      const startDesktopDaemon = vi.fn(() => readiness.promise);
      const service = new DaemonStartService({ store, startDesktopDaemon });
      try {
        await store.boot();
        store.setAccountRelayCenter(center);
        store.setAvailableAccountRelayHosts([discovered.server_id]);
        const starting = service.start();
        if (order === "relay-first") {
          await store.addDiscoveredAccountRelayHosts([discovered], center);
          await waitForHostOnline(store, discovered.server_id);
          expect(store.getSnapshot(discovered.server_id)?.activeConnectionId).toBe(relay.id);
          expect(service.isRunning()).toBe(true);
        }
        readiness.resolve({
          serverId: discovered.server_id,
          status: "running",
          listen: "127.0.0.1:6767",
          hostname: "Local workstation",
          pid: 1234,
          home: "/test",
          version: "0.0.0",
          desktopManaged: true,
          ownedByDesktop: true,
          startedAt: "2026-10-19T00:00:00.000Z",
          error: null,
        });
        expect(await starting).toEqual({ ok: true });
        if (order === "local-first") {
          await waitForHostOnline(store, discovered.server_id);
          await store.addDiscoveredAccountRelayHosts([discovered], center);
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(startDesktopDaemon).toHaveBeenCalledOnce();
        expect(store.getHosts()).toHaveLength(1);
        // Admitting the managed daemon reveals the local server id: its relay route is dropped.
        expect(store.getHosts()[0]?.connections.map((connection) => connection.id)).toEqual([
          managedId,
        ]);
        expect(store.getSnapshot(discovered.server_id)?.activeConnectionId).toBe(managedId);

        // A later latency spike must not send the local daemon back through relay.
        latencies[managedId] = 100;
        (store.getClient(discovered.server_id) as unknown as FakeDaemonClient).heartbeatReportsRtt(
          100,
        );
        await vi.advanceTimersByTimeAsync(360_000);
        expect(store.getSnapshot(discovered.server_id)?.activeConnectionId).toBe(managedId);
      } finally {
        store.syncHosts([]);
      }
    },
  );

  it("immediately retries a failed startup connection without waiting for the probe interval", async () => {
    useHostRuntimeClock();
    const connection = makeHost().connections[0]!;
    const host = makeHost({ connections: [connection] });
    const latencies: Record<string, number | Error> = {
      [connection.id]: new Error("Connection timed out"),
    };
    const deps = makeDeps(latencies, []);
    const connectToDaemon = vi.fn(deps.connectToDaemon);
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([host]),
        "@paseo:e2e": "1",
      }),
      deps: { ...deps, connectToDaemon },
    });
    try {
      await store.boot();
      await store.runProbeCycleNow(host.serverId);
      expect(connectToDaemon).toHaveBeenCalledTimes(1);
      latencies[connection.id] = 20;
      store.retryConnection(host.serverId);
      store.retryConnection(host.serverId);
      expect(connectToDaemon).toHaveBeenCalledTimes(2);
      await store.runProbeCycleNow(host.serverId);
      expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("online");
    } finally {
      store.syncHosts([]);
    }
  });

  it("hides a host from the available list once it settles offline and shows it when online", async () => {
    useHostRuntimeClock();
    const connection = makeHost().connections[0]!;
    const down = makeHost({ serverId: "down", connections: [connection] });
    const upConnection = { ...connection, id: "direct:up:6767", endpoint: "up:6767" };
    const up = makeHost({
      serverId: "up",
      connections: [upConnection],
      preferredConnectionId: upConnection.id,
    });
    const latencies: Record<string, number | Error> = {
      [connection.id]: new Error("Connection timed out"),
      [upConnection.id]: 20,
    };
    const clients: FakeDaemonClient[] = [];
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([down, up]),
        "@paseo:e2e": "1",
      }),
      deps: makeDeps(latencies, clients),
    });
    try {
      await store.boot();
      await store.runProbeCycleNow(down.serverId);
      await waitForHostOnline(store, up.serverId);
      expect(store.getSnapshot(down.serverId)?.connectionStatus).toBe("error");
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["up"]);
      // Settings still manages the saved offline host.
      expect(store.getRoutableHosts().map((host) => host.serverId)).toEqual(["down", "up"]);

      latencies[connection.id] = 20;
      store.retryConnection(down.serverId);
      await store.runProbeCycleNow(down.serverId);
      await waitForHostOnline(store, down.serverId);
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["down", "up"]);

      const upClient = store.getClient(up.serverId) as unknown as FakeDaemonClient;
      upClient.setConnectionState({ status: "disconnected", reason: "network lost" });
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["down"]);
    } finally {
      store.syncHosts([]);
    }
  });

  it("removes online account relay hosts from every host list as soon as the account signs out", async () => {
    useHostRuntimeClock();
    const center = "https://center.test/api";
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const remote = makeHost({ serverId: "remote", connections: [relay] });
    const direct = makeHost({ serverId: "direct", connections: [makeHost().connections[0]!] });
    const deps = makeDeps({ [relay.id]: 1, [direct.connections[0]!.id]: 5 }, []);
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([remote, direct]),
        "@paseo:e2e": "1",
      }),
      deps,
    });
    try {
      await store.boot();
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([remote.serverId]);
      await waitForHostOnline(store, remote.serverId);
      await waitForHostOnline(store, direct.serverId);
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["remote", "direct"]);

      const listener = vi.fn();
      const unsubscribe = store.subscribeHostList(listener);
      store.setAccountRelayCenter(null);
      expect(listener).toHaveBeenCalled();
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["direct"]);
      expect(store.getRoutableHosts().map((host) => host.serverId)).toEqual(["direct"]);
      // The saved record is kept for the next sign-in.
      expect(store.getHosts()).toHaveLength(2);
      unsubscribe();
    } finally {
      store.syncHosts([]);
    }
  });

  it("manual retry reconnects an existing disconnected client", async () => {
    useHostRuntimeClock();
    const connection = makeHost().connections[0]!;
    const host = makeHost({ connections: [connection] });
    const clients: FakeDaemonClient[] = [];
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([host]),
        "@paseo:e2e": "1",
      }),
      deps: makeDeps({ [connection.id]: 20 }, clients),
    });
    try {
      await store.boot();
      await waitForHostOnline(store, host.serverId);
      const client = clients[0]!;
      client.setConnectionState({ status: "disconnected", reason: "network lost" });
      store.retryConnection(host.serverId);
      expect(client.ensureConnectedCalls).toBe(1);
      expect(client.connectionVerifications).toBe(1);
      expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("online");
      expect(clients).toHaveLength(1);
    } finally {
      store.syncHosts([]);
    }
  });

  it("warms recovered account hosts once and retains their connection across presence refreshes", async () => {
    const center = "https://center.test/api";
    const host = makeHost({
      connections: [
        createAccountRelayHostConnection({
          hostId: "11111111-1111-4111-8111-111111111111",
          center,
        }),
      ],
    });
    const clients: FakeDaemonClient[] = [];
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([host]),
        "@paseo:e2e": "1",
      }),
      deps: makeDeps({ [host.connections[0]!.id]: 20 }, clients),
    });
    try {
      await store.boot();
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([host.serverId]);
      await waitForHostOnline(store, host.serverId);
      const client = clients[0]!;
      store.setAvailableAccountRelayHosts([], []);
      store.setAvailableAccountRelayHosts([host.serverId]);
      expect(client.ensureConnectedCalls).toBe(0);
      store.setAvailableAccountRelayHosts([host.serverId]);
      expect(client.ensureConnectedCalls).toBe(0);
      store.setAvailableAccountRelayHosts([], []);
      expect(client.isDisposed()).toBe(false);
      store.setAvailableAccountRelayHosts([host.serverId]);
      expect(client.ensureConnectedCalls).toBe(0);
      expect(store.getClient(host.serverId)).toBe(client);
      expect(clients).toHaveLength(1);
      store.setAccountRelayCenter(null);
      store.setAvailableAccountRelayHosts([host.serverId]);
      expect(client.ensureConnectedCalls).toBe(0);
    } finally {
      store.syncHosts([]);
    }
  });

  it("filters cached offline relay hosts and stops probes until presence returns", async () => {
    useHostRuntimeClock();
    const center = "https://center.test/api";
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const remote = makeHost({ serverId: "remote", connections: [relay] });
    const direct = makeHost({ serverId: "direct" });
    const mixed = makeHost({ serverId: "mixed", connections: [...direct.connections, relay] });
    const clients: FakeDaemonClient[] = [];
    const deps = makeDeps(
      { [relay.id]: 1, ...Object.fromEntries(direct.connections.map((c) => [c.id, 5])) },
      clients,
    );
    const probe = vi.fn(deps.connectToDaemon);
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([remote, direct, mixed]),
      "@paseo:e2e": "1",
    });
    const store = new HostRuntimeStore({ storage, deps: { ...deps, connectToDaemon: probe } });
    const relayAttempts = () =>
      probe.mock.calls.filter(([input]) => input.connection.type === "accountRelay");
    try {
      await store.boot();
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([]);
      store.ensureConnectedAll({ verify: true });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(relayAttempts()).toHaveLength(0);
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["direct", "mixed"]);
      expect(store.getHosts()).toHaveLength(3);
      expect(JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)).toHaveLength(3);

      const listener = vi.fn();
      const remove = store.subscribeHostList(listener);
      store.setAvailableAccountRelayHosts([remote.serverId]);
      await waitForHostOnline(store, remote.serverId);
      expect(listener).toHaveBeenCalled();
      expect(store.getAvailableHosts()).toEqual(store.getHosts());
      const available = store.getAvailableHosts();
      listener.mockClear();
      store.setAvailableAccountRelayHosts([remote.serverId]);
      expect(store.getAvailableHosts()).toBe(available);
      expect(listener).not.toHaveBeenCalled();

      const client = store.getClient(remote.serverId)!;
      const close = vi.spyOn(client, "close");
      store.setAvailableAccountRelayHosts([], [remote.serverId]);
      await vi.waitFor(() => expect(store.getClient(remote.serverId)).toBeNull());
      expect(close).toHaveBeenCalled();
      const attempts = relayAttempts().length;
      store.retryConnection(remote.serverId);
      store.setAppVisible(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(relayAttempts()).toHaveLength(attempts);
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["direct", "mixed"]);
      store.setAvailableAccountRelayHosts([remote.serverId]);
      await waitForHostOnline(store, remote.serverId);
      expect(relayAttempts()).toHaveLength(attempts + 1);
      remove();
    } finally {
      store.syncHosts([]);
    }
  });

  it("shows a saved account host as connecting until the account reports its availability", async () => {
    useHostRuntimeClock();
    const center = "https://center.test/api";
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const remote = makeHost({ serverId: "remote", connections: [relay] });
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([remote]),
        "@paseo:e2e": "1",
      }),
      deps: makeDeps({ [relay.id]: 1 }, []),
    });
    try {
      await store.boot();
      await store.runProbeCycleNow(remote.serverId);
      expect(store.getSnapshot(remote.serverId)?.connectionStatus).toBe("connecting");
      // A stale channel update is not an answer about this host.
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([], []);
      await store.runProbeCycleNow(remote.serverId);
      expect(store.getSnapshot(remote.serverId)?.connectionStatus).toBe("connecting");
      store.setAvailableAccountRelayHosts([]);
      await vi.waitFor(() =>
        expect(store.getSnapshot(remote.serverId)?.connectionStatus).toBe("offline"),
      );
    } finally {
      store.syncHosts([]);
    }
  });

  it("stops showing saved account hosts as connecting when the account never reports", async () => {
    useHostRuntimeClock();
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center: "https://center.test/api",
    });
    const remote = makeHost({ serverId: "remote", connections: [relay] });
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([remote]),
        "@paseo:e2e": "1",
      }),
      deps: makeDeps({ [relay.id]: 1 }, []),
    });
    try {
      await store.boot();
      await vi.advanceTimersByTimeAsync(14_000);
      expect(store.getSnapshot(remote.serverId)?.connectionStatus).toBe("connecting");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.getSnapshot(remote.serverId)?.connectionStatus).toBe("offline");
    } finally {
      store.syncHosts([]);
    }
  });

  it("reconnects hosts from the last fresh host list before the account reports again", async () => {
    useHostRuntimeClock();
    const center = "https://center.test/api";
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const remote = makeHost({ serverId: "remote", connections: [relay] });
    const clients: FakeDaemonClient[] = [];
    const deps = makeDeps({ [relay.id]: 1 }, clients);
    const probe = vi.fn(deps.connectToDaemon);
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([remote]),
        "@paseo:e2e": "1",
        "@ait:account-relay-last-available-v1": JSON.stringify({
          center,
          serverIds: ["remote", "removed-host"],
        }),
      }),
      deps: { ...deps, connectToDaemon: probe },
    });
    try {
      await store.boot();
      await waitForHostOnline(store, remote.serverId);
      expect(probe).toHaveBeenCalledWith(expect.objectContaining({ connection: relay }));
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["remote"]);
      // Startup snapshots before the fresh list keep the attempt.
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([], []);
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["remote"]);
      // The fresh list is authoritative: a host that went offline is dropped.
      const client = store.getClient(remote.serverId)!;
      const close = vi.spyOn(client, "close");
      store.setAvailableAccountRelayHosts([]);
      await vi.waitFor(() => expect(close).toHaveBeenCalled());
      expect(store.getAvailableHosts()).toEqual([]);
    } finally {
      store.syncHosts([]);
    }
  });

  it("keeps a restored host listed through stale snapshots until the fresh list arrives", async () => {
    useHostRuntimeClock();
    const center = "https://center.test/api";
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const remote = makeHost({ serverId: "remote", connections: [relay] });
    const pending = createDeferred<never>();
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([remote]),
        "@paseo:e2e": "1",
        "@ait:account-relay-last-available-v1": JSON.stringify({ center, serverIds: ["remote"] }),
      }),
      deps: { ...makeDeps({}, []), connectToDaemon: () => pending.promise },
    });
    try {
      await store.boot();
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([], []);
      expect(store.getAvailableHosts().map((host) => host.serverId)).toEqual(["remote"]);
      expect(store.getSnapshot(remote.serverId)?.connectionStatus).toBe("connecting");
    } finally {
      store.syncHosts([]);
    }
  });

  it("saves each changed fresh host list and forgets it on sign-out", async () => {
    const center = "https://center.test/api";
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const remote = makeHost({ serverId: "remote", connections: [relay] });
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([remote]),
      "@paseo:e2e": "1",
    });
    const setItem = vi.spyOn(storage, "setItem");
    const key = "@ait:account-relay-last-available-v1";
    const store = new HostRuntimeStore({ storage, deps: makeDeps({ [relay.id]: 1 }, []) });
    try {
      await store.boot();
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts(["remote"]);
      await vi.waitFor(async () =>
        expect(JSON.parse((await storage.getItem(key))!)).toEqual({
          center,
          serverIds: ["remote"],
        }),
      );
      const writes = setItem.mock.calls.filter(([written]) => written === key).length;
      store.setAvailableAccountRelayHosts(["remote"]);
      store.setAvailableAccountRelayHosts([], ["remote"]);
      expect(setItem.mock.calls.filter(([written]) => written === key)).toHaveLength(writes);
      store.setAccountRelayCenter(null);
      await vi.waitFor(async () => expect(await storage.getItem(key)).toBeNull());
    } finally {
      store.syncHosts([]);
    }
  });

  it("loads the registry for account discovery without waiting for the localhost probe", async () => {
    const probe = createDeferred<never>();
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: () => probe.promise,
        getClientId: async () => "cid_test_runtime",
        readInitialConnectionHint: () => null,
      },
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([makeHost()]),
      }),
    });
    let booted = false;
    void store.boot().then(() => {
      booted = true;
    });
    await store.loadRegistry();
    expect(store.isHostRegistryLoaded()).toBe(true);
    expect(store.getHosts()).toHaveLength(1);
    expect(booted).toBe(false);
    probe.reject(new Error("connection refused"));
    await vi.waitFor(() => expect(booted).toBe(true));
    store.syncHosts([]);
  });

  it("automatically connects and persists every discovered account host independently", async () => {
    useHostRuntimeClock();
    const center = "https://center.test/api";
    const discovered = [
      { host_id: "11111111-1111-4111-8111-111111111111", server_id: "first-server", name: "First" },
      {
        host_id: "22222222-2222-4222-8222-222222222222",
        server_id: "second-server",
        name: "Second",
      },
    ];
    const connections = discovered.map((host) =>
      createAccountRelayHostConnection({ hostId: host.host_id, center }),
    );
    const clients: FakeDaemonClient[] = [];
    const storage = createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" });
    const store = new HostRuntimeStore({
      storage,
      deps: makeDeps(
        Object.fromEntries(connections.map((connection, index) => [connection.id, index + 1])),
        clients,
      ),
    });
    try {
      await store.boot();
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts(discovered.map((host) => host.server_id));
      await store.addDiscoveredAccountRelayHosts(discovered, center);
      await Promise.all(discovered.map((host) => waitForHostOnline(store, host.server_id)));
      expect(store.getClient("first-server")).not.toBe(store.getClient("second-server"));
      expect(clients).toHaveLength(2);
      const saved = JSON.parse((await storage.getItem("@paseo:daemon-registry"))!);
      expect(saved).toHaveLength(2);
      await store.addDiscoveredAccountRelayHosts(discovered, center);
      expect(clients).toHaveLength(2);
    } finally {
      store.syncHosts([]);
    }
  });

  it("drops another account's saved hosts and hosts missing from a fresh list", async () => {
    useHostRuntimeClock();
    const center = "https://center.test/api";
    const first = {
      host_id: "11111111-1111-4111-8111-111111111111",
      server_id: "first-server",
      name: "First",
    };
    const second = {
      host_id: "22222222-2222-4222-8222-222222222222",
      server_id: "second-server",
      name: "Second",
    };
    const storage = createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" });
    const store = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });
    const serverIds = () => store.getHosts().map((host) => host.serverId);
    try {
      await store.boot();
      await store.addDiscoveredAccountRelayHosts([first, second], center, undefined, {
        accountId: "alice",
      });
      expect(serverIds()).toEqual(["first-server", "second-server"]);
      // The same account keeps its hosts until a complete list omits one.
      await store.addDiscoveredAccountRelayHosts([], center, undefined, { accountId: "alice" });
      expect(serverIds()).toEqual(["first-server", "second-server"]);
      await store.addDiscoveredAccountRelayHosts([first], center, undefined, {
        accountId: "alice",
        retainedHostIds: new Set([first.host_id]),
      });
      expect(serverIds()).toEqual(["first-server"]);
      // A different account never inherits the previous account's hosts.
      await store.addDiscoveredAccountRelayHosts([second], center, undefined, {
        accountId: "bob",
      });
      expect(serverIds()).toEqual(["second-server"]);
      expect(JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)).toHaveLength(1);
      expect(JSON.parse((await storage.getItem("@ait:account-relay-owners-v1"))!)).toEqual({
        [center]: "bob",
      });
    } finally {
      store.syncHosts([]);
    }
  });

  it("retains valid saved hosts when one online-service record is corrupt", async () => {
    useHostRuntimeClock();
    const host = makeHost({
      connections: [
        createAccountRelayHostConnection({
          hostId: "11111111-1111-4111-8111-111111111111",
          center: "https://custom.test/api",
        }),
      ],
    });
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([
        { serverId: "broken", connections: [{ type: "accountRelay", hostId: 42 }] },
        host,
        {
          serverId: "legacy",
          connections: [
            { type: "accountRelay", hostId: "invalid", center: "https://custom.test/api" },
          ],
        },
      ]),
      "@paseo:e2e": "1",
    });
    const store = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });
    try {
      await store.boot();
      expect(store.getHosts().map((host) => host.serverId)).toEqual([host.serverId]);
      await vi.waitFor(async () =>
        expect(JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)).toHaveLength(1),
      );
    } finally {
      store.syncHosts([]);
    }
  });
  it("persists multiple explicitly added online-service hosts across restart and sign-out", async () => {
    useHostRuntimeClock();
    const storage = createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" });
    const deps = makeDeps({}, []);
    const first = {
      host_id: "11111111-1111-4111-8111-111111111111",
      server_id: "srv_a",
      name: "A",
    };
    const second = {
      host_id: "22222222-2222-4222-8222-222222222222",
      server_id: "srv_b",
      name: "B",
    };
    const center = "https://custom.test:9443/ait/api";
    const store = new HostRuntimeStore({ storage, deps });
    const restarted = new HostRuntimeStore({ storage, deps });
    try {
      await store.boot();
      await store.addAccountRelayHost(first, center);
      await store.addAccountRelayHost(second, center);
      await store.renameHost(first.server_id, "My workstation");
      await store.setHostColor(first.server_id, "teal");
      await store.addAccountRelayHost(first, center);
      store.setAccountRelayCenter(null);
      const saved = JSON.parse((await storage.getItem("@paseo:daemon-registry"))!);
      expect(saved).toHaveLength(2);
      expect(saved[0]).toMatchObject({
        label: "My workstation",
        appearance: { color: "teal" },
        connections: [{ type: "accountRelay", hostId: first.host_id, center }],
      });
      store.syncHosts([]);
      await restarted.boot();
      expect(restarted.getHosts()).toEqual(store.getHosts());
      expect(restarted.getSnapshot(first.server_id)?.client).toBeNull();
      expect(restarted.getSnapshot(second.server_id)?.client).toBeNull();
    } finally {
      store.syncHosts([]);
      restarted.syncHosts([]);
    }
  });

  it("reconnects saved relay hosts only after the matching account service is restored", async () => {
    useHostRuntimeClock();
    const center = "https://custom.test/api";
    const connection = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const host = makeHost({ connections: [connection], preferredConnectionId: connection.id });
    const clients: FakeDaemonClient[] = [];
    const deps = makeDeps({ [connection.id]: 1 }, clients);
    const probe = vi.fn(deps.connectToDaemon);
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([host]),
      "@paseo:e2e": "1",
    });
    const store = new HostRuntimeStore({ storage, deps: { ...deps, connectToDaemon: probe } });
    try {
      await store.boot();
      store.setAccountRelayCenter("https://other.test/api");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(probe).not.toHaveBeenCalled();
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([host.serverId]);
      await waitForHostOnline(store, host.serverId);
      expect(probe).toHaveBeenCalledWith(expect.objectContaining({ connection }));
      const client = store.getClient(host.serverId);
      expect(client).not.toBeNull();
      const close = vi.spyOn(client!, "close");
      store.setAccountRelayCenter(null);
      await vi.waitFor(() => expect(store.getClient(host.serverId)).toBeNull());
      expect(close).toHaveBeenCalled();
      expect(store.getHosts()).toHaveLength(1);
      expect(JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)).toHaveLength(1);
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([host.serverId]);
      await waitForHostOnline(store, host.serverId);
    } finally {
      store.syncHosts([]);
    }
  });

  it("merges a saved online-service connection with existing host settings and direct access", async () => {
    useHostRuntimeClock();
    const host = makeHost({
      connections: [{ ...makeHost().connections[0]!, useTls: false } as HostConnection],
      label: "My workstation",
      appearance: { color: "teal", badgeDisplay: "icon" },
    });
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([host]),
      "@paseo:e2e": "1",
    });
    const store = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });
    try {
      await store.boot();
      await store.addAccountRelayHost(
        {
          host_id: "11111111-1111-4111-8111-111111111111",
          server_id: host.serverId,
          name: "Remote",
        },
        "https://custom.test/api",
      );
      expect(store.getHosts()[0]).toMatchObject({
        label: host.label,
        appearance: host.appearance,
        createdAt: host.createdAt,
        preferredConnectionId: host.preferredConnectionId,
        connections: [
          host.connections[0],
          { type: "accountRelay", center: "https://custom.test/api" },
        ],
      });
      const relay = store.getHosts()[0]!.connections[1]!;
      await store.removeConnection(host.serverId, relay.id);
      expect(store.getHosts()[0]!.connections).toEqual(host.connections);
      expect(JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)[0].connections).toEqual(
        host.connections,
      );
    } finally {
      store.syncHosts([]);
    }
  });

  it("permanently removes a saved online-service host without affecting the other hosts", async () => {
    useHostRuntimeClock();
    const storage = createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" });
    const revoke = vi.fn(async () => {});
    const store = new HostRuntimeStore({
      storage,
      deps: makeDeps({}, []),
      revokePushNotifications: revoke,
    });
    const restarted = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });
    try {
      await store.boot();
      for (const [host_id, server_id] of [
        ["11111111-1111-4111-8111-111111111111", "srv_a"],
        ["22222222-2222-4222-8222-222222222222", "srv_b"],
      ]) {
        await store.addAccountRelayHost(
          { host_id: host_id!, server_id: server_id!, name: server_id! },
          "https://custom.test/api",
        );
      }
      await store.removeHost("srv_a");
      store.syncHosts([]);
      await restarted.boot();
      expect(restarted.getHosts().map((host) => host.serverId)).toEqual(["srv_b"]);
      expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ serverId: "srv_a" }));
    } finally {
      store.syncHosts([]);
      restarted.syncHosts([]);
    }
  });

  it("reports a failed registry write before claiming an online-service host was added", async () => {
    useHostRuntimeClock();
    const storage = createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" });
    const store = new HostRuntimeStore({ storage, deps: makeDeps({}, []) });
    await store.boot();
    vi.spyOn(storage, "setItem").mockRejectedValueOnce(new Error("Disk full"));
    const host = { host_id: "11111111-1111-4111-8111-111111111111", server_id: "srv_a", name: "A" };
    await expect(store.addAccountRelayHost(host, "https://custom.test/api")).rejects.toThrow(
      "Disk full",
    );
    expect(store.getHosts()).toEqual([]);
    expect(await storage.getItem("@paseo:daemon-registry")).toBeNull();
    try {
      await store.addAccountRelayHost(host, "https://custom.test/api");
      expect(JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)).toHaveLength(1);
      vi.spyOn(storage, "setItem").mockRejectedValueOnce(new Error("Disk full"));
      await expect(store.removeHost(host.server_id)).rejects.toThrow("Disk full");
      expect(store.getHosts()).toHaveLength(1);
      expect(JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)).toHaveLength(1);
      await store.removeHost(host.server_id);
      expect(JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)).toEqual([]);
    } finally {
      store.syncHosts([]);
    }
  });

  it.each(["localhost:1234", "localhost:5678"])(
    "waits for managed readiness, then immediately connects to %s",
    async (listenAddress) => {
      useHostRuntimeClock();
      (globalThis as { window?: unknown }).window = { paseoDesktop: {} };
      const managed: HostConnection = {
        id: "desktop-managed-srv_test",
        type: "directTcp",
        endpoint: "localhost:1234",
      };
      const host = makeHost({ connections: [managed], preferredConnectionId: managed.id });
      const probed: HostConnection[] = [];
      const deps = makeDeps({ [managed.id]: 1 }, []);
      const connect = deps.connectToDaemon;
      deps.connectToDaemon = async (input) => {
        probed.push(input.connection);
        return connect(input);
      };
      const store = new HostRuntimeStore({
        deps,
        storage: createMemoryHostRuntimeStorage({
          "@paseo:daemon-registry": JSON.stringify([host]),
        }),
      });
      try {
        await store.boot();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(probed).toEqual([]);
        expect(store.getHosts()[0]?.connections).toMatchObject([managed]);
        await store.upsertConnectionFromListen({
          serverId: host.serverId,
          listenAddress,
          hostname: null,
          desktopManaged: true,
        });
        await waitForHostOnline(store, host.serverId);
        expect(probed).toHaveLength(1);
        expect(probed[0]).toMatchObject({ id: managed.id, endpoint: listenAddress });
      } finally {
        store.syncHosts([]);
      }
    },
  );

  it("keeps remote hosts available while the saved managed daemon waits for readiness", async () => {
    (globalThis as { window?: unknown }).window = { paseoDesktop: {} };
    const managed = makeHost({
      connections: [
        { id: "desktop-managed-srv_test", type: "directTcp", endpoint: "localhost:1234" },
      ],
    });
    const remote = makeHost({
      serverId: "srv_remote",
      connections: [makeHost().connections[0]!],
    });
    const probed: string[] = [];
    const deps = makeDeps({ [remote.connections[0]!.id]: 1 }, []);
    const connect = deps.connectToDaemon;
    deps.connectToDaemon = async (input) => {
      probed.push(input.host.serverId);
      return connect(input);
    };
    const store = new HostRuntimeStore({
      deps,
      storage: createMemoryHostRuntimeStorage({
        "@paseo:daemon-registry": JSON.stringify([managed, remote]),
      }),
    });
    try {
      await store.boot();
      await waitForHostOnline(store, remote.serverId);
      expect(probed).toEqual([remote.serverId]);
      expect(store.getSnapshot(managed.serverId)?.client).toBeNull();
    } finally {
      store.syncHosts([]);
    }
  });

  it("never routes the local desktop daemon through its saved account relay", async () => {
    useHostRuntimeClock();
    (globalThis as { window?: unknown }).window = { paseoDesktop: {} };
    const center = "https://center.test/api";
    const managed: HostConnection = {
      id: "desktop-managed-srv_test",
      type: "directTcp",
      endpoint: "localhost:1234",
    };
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const host = makeHost({ connections: [managed, relay], preferredConnectionId: managed.id });
    const probed: string[] = [];
    const deps = makeDeps({ [managed.id]: 1, [relay.id]: 1 }, []);
    const connect = deps.connectToDaemon;
    deps.connectToDaemon = async (input) => {
      probed.push(input.connection.id);
      return connect(input);
    };
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([host]),
    });
    const store = new HostRuntimeStore({ deps, storage });
    try {
      await store.boot();
      // The saved self-relay is pruned from the registry and from storage.
      expect(store.getHosts()[0]?.connections.map((connection) => connection.id)).toEqual([
        managed.id,
      ]);
      await vi.advanceTimersByTimeAsync(0);
      expect(
        JSON.parse((await storage.getItem("@paseo:daemon-registry"))!)[0].connections.map(
          (connection: HostConnection) => connection.id,
        ),
      ).toEqual([managed.id]);
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([host.serverId]);
      // Discovery and manual selection cannot add it back.
      await store.addDiscoveredAccountRelayHosts(
        [{ host_id: relay.hostId, server_id: host.serverId, name: "Local" }],
        center,
      );
      await store.addAccountRelayHost(
        { host_id: relay.hostId, server_id: host.serverId, name: "Local" },
        center,
      );
      expect(store.getHosts()[0]?.connections.map((connection) => connection.id)).toEqual([
        managed.id,
      ]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(probed).toEqual([]);
      expect(store.getSnapshot(host.serverId)?.connectionStatus).toBe("connecting");
      await store.upsertConnectionFromListen({
        serverId: host.serverId,
        listenAddress: "localhost:1234",
        hostname: null,
        desktopManaged: true,
      });
      await waitForHostOnline(store, host.serverId);
      await vi.advanceTimersByTimeAsync(360_000);
      expect(new Set(probed)).toEqual(new Set([managed.id]));
      expect(store.getSnapshot(host.serverId)?.activeConnectionId).toBe(managed.id);
    } finally {
      store.syncHosts([]);
    }
  });

  it("keeps account relay for a Host without a managed daemon connection", async () => {
    const center = "https://center.test/api";
    const relay = createAccountRelayHostConnection({
      hostId: "11111111-1111-4111-8111-111111111111",
      center,
    });
    const host = makeHost({ connections: [relay], preferredConnectionId: relay.id });
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([host]),
      "@paseo:e2e": "1",
    });
    const store = new HostRuntimeStore({ deps: makeDeps({ [relay.id]: 1 }, []), storage });
    try {
      await store.boot();
      store.setAccountRelayCenter(center);
      store.setAvailableAccountRelayHosts([host.serverId]);
      await waitForHostOnline(store, host.serverId);
      expect(store.getSnapshot(host.serverId)?.activeConnectionId).toBe(relay.id);
      expect(store.getHosts()[0]?.connections).toEqual([relay]);
    } finally {
      store.syncHosts([]);
    }
  });

  it.each(["active", "inactive", "background"] as const)(
    "keeps reconnect enabled through inactive/background and resumes immediately (mounted %s)",
    async (currentState) => {
      // Preserve the original fixtures for AppState reconnect coverage across two hosts.
      // Both clients are supplied below; attempting to create a connection fails the test.
      const relay = (suffix: string): HostConnection => ({
        id: `relay:relay-${suffix}.paseo.sh:443`,
        type: "directTcp",
        endpoint: `relay-${suffix}.paseo.sh:443`,
        password: `pk_${suffix}`,
      });
      const hostAConnection = relay("a");
      const hostBConnection = relay("b");
      const hostA = makeHost({
        serverId: "srv_a",
        connections: [hostAConnection],
        preferredConnectionId: hostAConnection.id,
      });
      const hostB = makeHost({
        serverId: "srv_b",
        connections: [hostBConnection],
        preferredConnectionId: hostBConnection.id,
      });
      const clientA = new FakeDaemonClient();
      const clientB = new FakeDaemonClient();
      clientA.setConnectionState({ status: "connected" });
      clientB.setConnectionState({ status: "connected" });
      const store = new HostRuntimeStore({
        storage: createMemoryHostRuntimeStorage(),
        deps: {
          createClient: () => {
            throw new Error("initial clients are supplied");
          },
          connectToDaemon: async () => {
            throw new Error("single-connection hosts reuse their active clients");
          },
          getClientId: async () => "cid_test_runtime",
        },
      });

      let changeAppState: (state: AppStateStatus) => void = () => {
        throw new Error("AppState listener not registered");
      };
      const unbind = bindHostRuntimeAppState(store, {
        currentState,
        addEventListener: (_event, listener) => {
          changeAppState = listener;
          return { remove: () => {} };
        },
      });
      store.syncHosts([hostA, hostB], {
        initialConnectionByServerId: new Map([
          [
            hostA.serverId,
            {
              connectionId: hostAConnection.id,
              existingClient: clientA as unknown as DaemonClient,
            },
          ],
          [
            hostB.serverId,
            {
              connectionId: hostBConnection.id,
              existingClient: clientB as unknown as DaemonClient,
            },
          ],
        ]),
      });
      await waitForHostOnline(store, hostA.serverId);
      await waitForHostOnline(store, hostB.serverId);
      expect(clientA.reconnectEnabledChanges.at(-1)).toBe(true);
      expect(clientB.reconnectEnabledChanges.at(-1)).toBe(true);
      changeAppState("inactive");
      expect(clientA.reconnectEnabledChanges.at(-1)).toBe(true);
      expect(clientB.reconnectEnabledChanges.at(-1)).toBe(true);
      changeAppState("background");
      expect(clientA.reconnectEnabledChanges.at(-1)).toBe(true);
      expect(clientB.reconnectEnabledChanges.at(-1)).toBe(true);
      expect(clientA.getConnectionState()).toEqual({ status: "connected" });
      expect(clientB.getConnectionState()).toEqual({ status: "connected" });
      expect(clientA.ensureConnectedCalls).toBe(0);
      expect(clientB.ensureConnectedCalls).toBe(0);
      clientA.setConnectionState({ status: "disconnected", reason: "backgrounded" });
      clientB.setConnectionState({ status: "disconnected", reason: "backgrounded" });

      changeAppState("active");
      expect(clientA.reconnectEnabledChanges.at(-1)).toBe(true);
      expect(clientB.reconnectEnabledChanges.at(-1)).toBe(true);
      expect(clientA.ensureConnectedCalls).toBe(1);
      expect(clientA.connectionVerifications).toBe(1);
      expect(clientB.connectionVerifications).toBe(1);
      expect(clientB.ensureConnectedCalls).toBe(1);
      expect(store.getSnapshot(hostA.serverId)?.connectionStatus).toBe("online");
      expect(store.getSnapshot(hostB.serverId)?.connectionStatus).toBe("online");

      unbind();
      store.syncHosts([]);
    },
  );

  it("revokes push notifications before removing a host", async () => {
    const host = makeHost({ connections: [makeHost().connections[0]!] });
    const revocation = createDeferred<void>();
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([host]),
      "@paseo:e2e": "1",
    });
    const store = new HostRuntimeStore({
      storage,
      deps: makeDeps({}, []),
      revokePushNotifications: async ({ serverId }) => {
        expect(serverId).toBe(host.serverId);
        expect(store.getHosts().map((candidate) => candidate.serverId)).toEqual([host.serverId]);
        await revocation.promise;
      },
    });
    await store.boot();

    const removal = store.removeHost(host.serverId);
    expect(store.getHosts().map((candidate) => candidate.serverId)).toEqual([host.serverId]);
    revocation.resolve();
    await removal;

    expect(store.getHosts()).toEqual([]);
  });

  it("revokes push notifications when removing a host's final connection", async () => {
    const host = makeHost({ connections: [makeHost().connections[0]!] });
    const revokedServerIds: string[] = [];
    const storage = createMemoryHostRuntimeStorage({
      "@paseo:daemon-registry": JSON.stringify([host]),
      "@paseo:e2e": "1",
    });
    const store = new HostRuntimeStore({
      storage,
      deps: makeDeps({}, []),
      revokePushNotifications: async ({ serverId }) => {
        revokedServerIds.push(serverId);
      },
    });
    await store.boot();

    await store.removeConnection(host.serverId, host.connections[0]!.id);

    expect(revokedServerIds).toEqual([host.serverId]);
    expect(store.getHosts()).toEqual([]);
  });

  it("loads the host registry and restores its cached directory", async () => {
    const host = makeHost();
    const storage = createMemoryHostRuntimeStorage();
    let fullScans = 0;
    const backingStore = createMemoryReplicaRowStore();
    const replicaRowStore: ReplicaRowStore = {
      ...backingStore,
      read: async (...args) => {
        fullScans += 1;
        return backingStore.read(...args);
      },
    };
    await storage.setItem("@paseo:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@paseo:e2e", "1");
    const session = useSessionStore.getState();

    const store = new HostRuntimeStore({
      storage,
      replicaRowStore,
      deps: {
        createClient: () => {
          throw new Error("createClient should not be called");
        },
        connectToDaemon: async () => {
          throw new Error("connectToDaemon should not be called");
        },
        getClientId: async () => "cid_test_runtime",
      },
    });
    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    await vi.waitFor(() => expect(fullScans).toBe(1));
    expect(useSessionStore.getState().sessions[host.serverId]).toMatchObject({
      client: null,
      hasHydratedAgents: false,
      hasHydratedWorkspaces: false,
    });
    expect(useSessionStore.getState().sessions[host.serverId]?.agents.size).toBe(0);
    expect(useSessionStore.getState().sessions[host.serverId]?.workspaces.size).toBe(0);

    store.syncHosts([]);
    session.clearSession(host.serverId);
  });

  it("marks the host registry loaded after boot reads storage", async () => {
    const previousOverride = process.env.EXPO_PUBLIC_LOCAL_DAEMON;
    process.env.EXPO_PUBLIC_LOCAL_DAEMON = "not-an-endpoint";
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => {
          throw new Error("createClient should not be called");
        },
        connectToDaemon: async () => {
          throw new Error("connectToDaemon should not be called");
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    try {
      let hostListNotifications = 0;
      let unsubscribeHostList = () => {};
      const registryLoaded = new Promise<void>((resolve) => {
        unsubscribeHostList = store.subscribeHostList(() => {
          hostListNotifications += 1;
          if (store.isHostRegistryLoaded()) {
            unsubscribeHostList();
            resolve();
          }
        });
      });

      store.boot();
      await registryLoaded;

      expect(store.isHostRegistryLoaded()).toBe(true);
      expect(hostListNotifications).toBe(2);
    } finally {
      if (previousOverride === undefined) {
        delete process.env.EXPO_PUBLIC_LOCAL_DAEMON;
      } else {
        process.env.EXPO_PUBLIC_LOCAL_DAEMON = previousOverride;
      }
    }
  });

  it("exposes the default appearance for a host stored before the field existed", async () => {
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem(
      "@paseo:daemon-registry",
      JSON.stringify([
        {
          serverId: "srv_legacy",
          label: "Legacy",
          connections: [
            {
              id: "socket:/tmp/legacy.sock",
              type: "directSocket",
              path: "/tmp/legacy.sock",
            },
          ],
          preferredConnectionId: "socket:/tmp/legacy.sock",
        },
      ]),
    );
    await storage.setItem("@paseo:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    expect(store.getHosts()[0]?.appearance).toEqual({ color: "none", badgeDisplay: null });

    store.syncHosts([]);
  });

  it("records a chosen host color and writes it through to storage", async () => {
    const host = makeHost({ serverId: "srv_appearance", updatedAt: new Date(0).toISOString() });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@paseo:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@paseo:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    const hostListChanged = onceHostListMatches(
      store,
      () => store.getHosts()[0]?.appearance.color === "teal",
    );
    await store.setHostColor("srv_appearance", "teal");
    await hostListChanged;

    const updated = store.getHosts()[0];
    expect(updated?.appearance).toEqual({ color: "teal", badgeDisplay: null });
    expect(updated?.updatedAt).not.toBe(host.updatedAt);

    const persisted = await storage.getItem("@paseo:daemon-registry");
    expect(JSON.parse(persisted ?? "[]")[0].appearance).toEqual({
      color: "teal",
      badgeDisplay: null,
    });

    store.syncHosts([]);
  });

  it("records a chosen badge display without disturbing the color", async () => {
    const host = makeHost({
      serverId: "srv_appearance",
      appearance: { color: "amber", badgeDisplay: null },
    });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@paseo:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@paseo:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    const hostListChanged = onceHostListMatches(
      store,
      () => store.getHosts()[0]?.appearance.badgeDisplay === "icon",
    );
    await store.setHostBadgeDisplay("srv_appearance", "icon");
    await hostListChanged;

    expect(store.getHosts()[0]?.appearance).toEqual({ color: "amber", badgeDisplay: "icon" });

    const persisted = await storage.getItem("@paseo:daemon-registry");
    expect(JSON.parse(persisted ?? "[]")[0].appearance).toEqual({
      color: "amber",
      badgeDisplay: "icon",
    });

    store.syncHosts([]);
  });

  it("keeps host appearance unchanged when persistence fails", async () => {
    const host = makeHost({ serverId: "srv_appearance" });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@paseo:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@paseo:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    storage.setItem = async () => {
      throw new Error("disk full");
    };

    await expect(store.setHostColor("srv_appearance", "teal")).rejects.toThrow("disk full");
    expect(store.getHosts()[0]?.appearance).toEqual(defaultHostAppearance());

    store.syncHosts([]);
  });

  it("serializes overlapping host appearance writes", async () => {
    const host = makeHost({ serverId: "srv_appearance" });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@paseo:daemon-registry", JSON.stringify([host]));
    await storage.setItem("@paseo:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    const firstWrite = createDeferred<void>();
    let writeCount = 0;
    const setItem = storage.setItem.bind(storage);
    storage.setItem = async (key, value) => {
      writeCount += 1;
      if (writeCount === 1) await firstWrite.promise;
      await setItem(key, value);
    };

    const color = store.setHostColor("srv_appearance", "teal");
    const display = store.setHostBadgeDisplay("srv_appearance", "icon");
    await vi.waitFor(() => expect(writeCount).toBe(1));

    firstWrite.resolve();
    await Promise.all([color, display]);

    expect(store.getHosts()[0]?.appearance).toEqual({ color: "teal", badgeDisplay: "icon" });
    const persistedHosts = JSON.parse((await storage.getItem("@paseo:daemon-registry")) ?? "[]");
    expect(persistedHosts[0]?.appearance).toEqual({ color: "teal", badgeDisplay: "icon" });
    store.syncHosts([]);
  });

  it.each([
    [
      "color change",
      (store: HostRuntimeStore) => store.setHostColor("srv_appearance", "teal"),
      { serverIds: ["srv_appearance", "srv_other"], color: "teal" },
    ],
    [
      "host removal",
      (store: HostRuntimeStore) => store.removeHost("srv_other"),
      { serverIds: ["srv_appearance"], color: "none" },
    ],
    [
      "connection removal",
      (store: HostRuntimeStore) => store.removeConnection("srv_appearance", "direct:lan:6767"),
      { serverIds: ["srv_appearance", "srv_other"], color: "none" },
    ],
    [
      "account host addition",
      (store: HostRuntimeStore) =>
        store.addAccountRelayHost(
          { host_id: "33333333-3333-4333-8333-333333333333", server_id: "srv_new", name: "New" },
          "https://center.test/api",
        ),
      { serverIds: ["srv_appearance", "srv_other", "srv_new"], color: "none" },
    ],
  ])("keeps a rename made while a %s is being persisted", async (_, mutate, expected) => {
    const host = makeHost({ serverId: "srv_appearance" });
    const other = makeHost({ serverId: "srv_other" });
    const storage = createMemoryHostRuntimeStorage();
    await storage.setItem("@paseo:daemon-registry", JSON.stringify([host, other]));
    await storage.setItem("@paseo:e2e", "1");
    const store = createAppearanceStore(storage);

    const registryLoaded = onceHostListMatches(store, () => store.isHostRegistryLoaded());
    store.boot();
    await registryLoaded;

    const firstWrite = createDeferred<void>();
    let writeCount = 0;
    const setItem = storage.setItem.bind(storage);
    storage.setItem = async (key, value) => {
      if (key === "@paseo:daemon-registry") {
        writeCount += 1;
        if (writeCount === 1) await firstWrite.promise;
      }
      await setItem(key, value);
    };

    const mutation = mutate(store);
    await vi.waitFor(() => expect(writeCount).toBe(1));
    const rename = store.renameHost("srv_appearance", "Renamed");
    firstWrite.resolve();
    await Promise.all([mutation, rename]);

    const expectHosts = (hosts: HostProfile[]) => {
      expect(hosts.map((entry) => entry.serverId)).toEqual(expected.serverIds);
      expect(hosts[0]).toMatchObject({
        label: "Renamed",
        appearance: { color: expected.color },
      });
    };
    expectHosts(store.getHosts());
    expectHosts(JSON.parse((await storage.getItem("@paseo:daemon-registry")) ?? "[]"));
    store.syncHosts([]);
  });

  it("loads an agent directory only after a consumer requests it", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    useSessionStore.getState().updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: false },
    });
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    expect(fakeClient.fetchAgentsCalls).toHaveLength(0);
    const releaseDemand = store.acquireDirectoryDemand(host.serverId);
    await fakeClient.waitForFetches(1);
    await vi.waitFor(() => {
      expect(store.getSnapshot(host.serverId)?.agentDirectoryStatus).toBe("ready");
    });

    expect(fakeClient.fetchAgentsCalls).toHaveLength(1);
    expect(fakeClient.fetchAgentsCalls[0]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      subscribe: {},
      page: { limit: 200 },
    });

    const snapshot = store.getSnapshot(host.serverId);
    expect(snapshot?.agentDirectoryStatus).toBe("ready");
    expect(snapshot?.hasEverLoadedAgentDirectory).toBe(true);

    fakeClient.setConnectionState({ status: "disconnected", reason: "transport closed" });
    fakeClient.setConnectionState({ status: "connected" });
    await fakeClient.waitForFetches(2);
    expect(fakeClient.fetchAgentsCalls[1]).toMatchObject({ subscribe: {} });

    await store.refreshAgentDirectory({ serverId: host.serverId });
    expect(fakeClient.fetchAgentsCalls[2]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200 },
    });

    releaseDemand();
    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("owns the session replica for the registered host lifecycle", async () => {
    const host = makeHost({
      serverId: "srv_no_session",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    const load = store.refreshAgentDirectory({
      serverId: host.serverId,
      subscribe: {},
      page: { limit: 200 },
    });
    await fakeClient.waitForFetches(1);
    await load;

    const session = useSessionStore.getState().sessions[host.serverId];
    expect(session?.client).toBe(fakeClient);
    expect(session?.clientGeneration).toBe(1);
    expect(fakeClient.fetchAgentsCalls).toHaveLength(1);
    expect(fakeClient.fetchAgentsCalls[0]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      subscribe: {},
      page: { limit: 200 },
    });

    store.syncHosts([]);
    expect(useSessionStore.getState().sessions[host.serverId]).toBeUndefined();
  });

  it("drains snapshot and buffered running transitions exactly once", async () => {
    const host = makeHost({
      serverId: "srv_legacy_transitions",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const pageTwo = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    const snapshotAgent = makeFetchAgentsEntry({
      id: "legacy-snapshot",
      cwd: "/legacy/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    const bufferedAgent = makeFetchAgentsEntry({
      id: "legacy-buffered",
      cwd: "/legacy/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [
          { ...snapshotAgent, agent: { ...snapshotAgent.agent, status: "idle" } },
          { ...bufferedAgent, agent: { ...bufferedAgent.agent, status: "running" } },
        ],
        hasMore: true,
        nextCursor: "legacy-page-two",
      }),
      pageTwo.promise,
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_legacy_transitions",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: "0.1.96",
    });
    sessionStore.setAgents(
      host.serverId,
      new Map([
        [
          "legacy-snapshot",
          {
            ...replicaAgent(snapshotAgent.agent, host.serverId),
            turn: {
              phase: "open",
              turnId: null,
              startedAt: null,
              cancellationRequestId: null,
            },
          },
        ],
        [
          "legacy-buffered",
          {
            ...replicaAgent(bufferedAgent.agent, host.serverId),
            turn: {
              phase: "open",
              turnId: null,
              startedAt: null,
              cancellationRequestId: null,
            },
          },
        ],
      ]),
    );
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        ["legacy-snapshot", [{ id: "legacy-snapshot-message", text: "snapshot", attachments: [] }]],
        ["legacy-buffered", [{ id: "legacy-buffered-message", text: "buffered", attachments: [] }]],
      ]),
    );
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    const load = store.refreshAgentDirectory({
      serverId: host.serverId,
      subscribe: {},
      page: { limit: 200 },
    });
    await fakeClient.waitForFetches(2);
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...bufferedAgent.agent, status: "idle" },
      project: bufferedAgent.project,
    });
    pageTwo.resolve(makeFetchAgentsPayload({ entries: [] }));
    await load;
    await fakeClient.waitForSentMessages(2);

    expect(fakeClient.sentAgentMessages.map(([agentId, text]) => [agentId, text])).toEqual([
      ["legacy-snapshot", "snapshot"],
      ["legacy-buffered", "buffered"],
    ]);
    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.agents.values() ?? []).map(
        ({ id, status, workspaceId }) => [id, status, workspaceId],
      ),
    ).toEqual([
      ["legacy-snapshot", "idle", snapshotAgent.agent.workspaceId],
      ["legacy-buffered", "idle", bufferedAgent.agent.workspaceId],
    ]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("fetches all pages during bootstrap within the active agent scope", async () => {
    const host = makeHost({
      serverId: "srv_paged",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "agent-recent",
            cwd: "/workspaces/paseo",
            updatedAt: "2026-03-04T12:00:00.000Z",
            title: "Recent agent",
          }),
        ],
        hasMore: true,
        nextCursor: "cursor-page-2",
        subscriptionId: "app:srv_paged",
      }),
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "agent-stale-attention",
            cwd: "/workspaces/paseo-pr67-review",
            updatedAt: "2026-02-20T08:00:00.000Z",
            title: "Needs triage",
            requiresAttention: true,
            attentionReason: "error",
          }),
        ],
        hasMore: false,
      }),
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    const load = store.refreshAgentDirectory({
      serverId: host.serverId,
      subscribe: {},
      page: { limit: 200 },
    });
    await fakeClient.waitForFetches(2);
    await load;

    expect(fakeClient.fetchAgentsCalls).toHaveLength(2);
    expect(fakeClient.fetchAgentsCalls[0]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      subscribe: {},
      page: { limit: 200 },
    });
    expect(fakeClient.fetchAgentsCalls[1]).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200, cursor: "cursor-page-2" },
    });

    const staleAgent =
      useSessionStore.getState().sessions[host.serverId]?.agents?.get("agent-stale-attention") ??
      null;
    expect(staleAgent?.requiresAttention).toBe(true);
    expect(staleAgent?.attentionReason).toBe("error");

    const snapshot = store.getSnapshot(host.serverId);
    expect(snapshot?.agentDirectoryStatus).toBe("ready");
    expect(snapshot?.hasEverLoadedAgentDirectory).toBe(true);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("replays agent updates received while a later bootstrap page is loading", async () => {
    const host = makeHost({
      serverId: "srv_paged_delta",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    let finishPageTwo!: (payload: Awaited<ReturnType<DaemonClient["fetchAgents"]>>) => void;
    const pageTwo = new Promise<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>((resolve) => {
      finishPageTwo = resolve;
    });
    const pageOneAgent = makeFetchAgentsEntry({
      id: "agent-a",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
      title: "snapshot",
    });
    const recoveredAgent = makeFetchAgentsEntry({
      id: "agent-recovered",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
      title: "before refresh",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [pageOneAgent],
        hasMore: true,
        nextCursor: "page-two",
        subscriptionId: "app:srv_paged_delta",
      }),
      pageTwo,
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_paged_delta",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setAgents(
      host.serverId,
      new Map([[recoveredAgent.agent.id, replicaAgent(recoveredAgent.agent, host.serverId)]]),
    );
    sessionStore.setAgentTimelineCursor(
      host.serverId,
      new Map([[recoveredAgent.agent.id, { epoch: "epoch", startSeq: 10, endSeq: 20 }]]),
    );
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    const load = store.refreshAgentDirectory({
      serverId: host.serverId,
      subscribe: {},
      page: { limit: 200 },
    });
    await fakeClient.waitForFetches(2);

    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...pageOneAgent.agent, title: "live" },
      project: pageOneAgent.project,
    });
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...recoveredAgent.agent, title: "recovered by delta" },
      project: recoveredAgent.project,
    });
    finishPageTwo(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "agent-b",
            cwd: "/repo",
            updatedAt: "2026-07-12T09:00:00.000Z",
          }),
        ],
      }),
    );
    await load;

    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.agents.values() ?? []).map(
        (agent) => [agent.id, agent.title],
      ),
    ).toEqual([
      ["agent-a", "live"],
      ["agent-b", null],
      ["agent-recovered", "recovered by delta"],
    ]);
    expect(
      useSessionStore
        .getState()
        .sessions[host.serverId]?.agentTimelineCursor.get(recoveredAgent.agent.id),
    ).toEqual({ epoch: "epoch", startSeq: 10, endSeq: 20 });

    const agentB = makeFetchAgentsEntry({
      id: "agent-b",
      cwd: "/repo",
      updatedAt: "2026-07-12T11:00:00.000Z",
      title: "immediate",
    });
    fakeClient.agentUpdate({ kind: "upsert", agent: agentB.agent, project: agentB.project });
    expect(useSessionStore.getState().sessions[host.serverId]?.agents.get("agent-b")?.title).toBe(
      "immediate",
    );
    fakeClient.agentUpdate({ kind: "remove", agentId: "agent-b" });
    expect(useSessionStore.getState().sessions[host.serverId]?.agents.has("agent-b")).toBe(false);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("applies agent updates received during initial directory bootstrap", async () => {
    const host = makeHost({
      serverId: "srv_pre_session",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const snapshotEntry = makeFetchAgentsEntry({
      id: "agent-pre-session",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
      title: "snapshot",
    });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [snapshotEntry] }));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_pre_session",
      },
    });

    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    const load = store.refreshAgentDirectory({
      serverId: host.serverId,
      subscribe: {},
      page: { limit: 200 },
    });
    await fakeClient.waitForAgentUpdates();
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...snapshotEntry.agent, title: "before-session" },
      project: snapshotEntry.project,
    });
    useSessionStore.getState().updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: "test",
    });
    await fakeClient.waitForFetches(1);
    await load;

    expect(
      useSessionStore.getState().sessions[host.serverId]?.agents.get("agent-pre-session")?.title,
    ).toBe("before-session");

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("rejects a superseded refresh without overwriting the newer replica", async () => {
    const host = makeHost({
      serverId: "srv_overlap",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [] }));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_overlap",
      },
    });
    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    await store.refreshAgentDirectory({ serverId: host.serverId, subscribe: {} });
    const olderPage = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    fakeClient.fetchAgentsResponses.push(olderPage.promise);
    const olderRefresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(2);
    const newerEntry = makeFetchAgentsEntry({
      id: "newer",
      cwd: "/repo",
      updatedAt: "2026-07-12T11:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [newerEntry] }));

    const newerRefresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(3);
    await newerRefresh;
    olderPage.resolve(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "older",
            cwd: "/repo",
            updatedAt: "2026-07-12T09:00:00.000Z",
          }),
        ],
      }),
    );
    await expect(olderRefresh).rejects.toThrow();

    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...newerEntry.agent, title: "after cleanup" },
      project: newerEntry.project,
    });

    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.agents.values() ?? []).map(
        ({ id, title }) => [id, title],
      ),
    ).toEqual([["newer", "after cleanup"]]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("replays inherited deltas when a superseding refresh fails", async () => {
    const host = makeHost({
      serverId: "srv_overlap_failure",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [] }));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_overlap_failure",
      },
    });
    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    await store.refreshAgentDirectory({ serverId: host.serverId, subscribe: {} });

    const olderPage = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    fakeClient.fetchAgentsResponses.push(olderPage.promise);
    const olderRefresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(2);
    const liveEntry = makeFetchAgentsEntry({
      id: "live-delta",
      cwd: "/repo",
      updatedAt: "2026-07-17T10:00:00.000Z",
      title: "preserved",
    });
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: liveEntry.agent,
      project: liveEntry.project,
    });

    const newerPage = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    fakeClient.fetchAgentsResponses.push(newerPage.promise);
    const newerRefresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(3);
    newerPage.reject(new Error("newer refresh failed"));
    await expect(newerRefresh).rejects.toThrow("newer refresh failed");

    expect(
      useSessionStore.getState().sessions[host.serverId]?.agents.get("live-delta")?.title,
    ).toBe("preserved");

    olderPage.resolve(makeFetchAgentsPayload({ entries: [] }));
    await expect(olderRefresh).rejects.toThrow();
    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("rejects a refresh when the session generation changes before commit", async () => {
    const host = makeHost({
      serverId: "srv_stale_generation",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const existingEntry = makeFetchAgentsEntry({
      id: "existing",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(makeFetchAgentsPayload({ entries: [existingEntry] }));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_stale_generation",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    await store.refreshAgentDirectory({ serverId: host.serverId });
    const stalePage = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    fakeClient.fetchAgentsResponses.push(stalePage.promise);

    const refresh = store.refreshAgentDirectory({ serverId: host.serverId });
    await fakeClient.waitForFetches(2);
    sessionStore.updateSessionClient(host.serverId, fakeClient as unknown as DaemonClient, 2);
    stalePage.resolve(
      makeFetchAgentsPayload({
        entries: [
          makeFetchAgentsEntry({
            id: "stale",
            cwd: "/repo",
            updatedAt: "2026-07-12T11:00:00.000Z",
          }),
        ],
      }),
    );

    await expect(refresh).rejects.toThrow();
    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.agents.keys() ?? []),
    ).toEqual(["existing"]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("drains queued messages once for snapshot and buffered running transitions", async () => {
    const host = makeHost({
      serverId: "srv_queued_transitions",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const pageTwo = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    const snapshotAgent = makeFetchAgentsEntry({
      id: "snapshot-transition",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    const bufferedAgent = makeFetchAgentsEntry({
      id: "buffered-transition",
      cwd: "/repo",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [
          { ...snapshotAgent, agent: { ...snapshotAgent.agent, status: "idle" } },
          { ...bufferedAgent, agent: { ...bufferedAgent.agent, status: "running" } },
        ],
        hasMore: true,
        nextCursor: "page-two",
      }),
      pageTwo.promise,
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_queued_transitions",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setAgents(
      host.serverId,
      new Map([
        [
          "snapshot-transition",
          {
            ...replicaAgent(snapshotAgent.agent, host.serverId),
            turn: {
              phase: "open",
              turnId: null,
              startedAt: null,
              cancellationRequestId: null,
            },
          },
        ],
        [
          "buffered-transition",
          {
            ...replicaAgent(bufferedAgent.agent, host.serverId),
            turn: {
              phase: "open",
              turnId: null,
              startedAt: null,
              cancellationRequestId: null,
            },
          },
        ],
      ]),
    );
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "snapshot-transition",
          [{ id: "message-snapshot", text: "snapshot queued", attachments: [] }],
        ],
        [
          "buffered-transition",
          [{ id: "message-buffered", text: "buffered queued", attachments: [] }],
        ],
      ]),
    );
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    const load = store.refreshAgentDirectory({ serverId: host.serverId, subscribe: {} });
    await fakeClient.waitForFetches(2);
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: { ...bufferedAgent.agent, status: "idle" },
      project: bufferedAgent.project,
    });
    pageTwo.resolve(makeFetchAgentsPayload({ entries: [] }));
    await load;
    await fakeClient.waitForSentMessages(2);

    expect(fakeClient.sentAgentMessages.map(([agentId, text]) => [agentId, text])).toEqual([
      ["snapshot-transition", "snapshot queued"],
      ["buffered-transition", "buffered queued"],
    ]);
    expect(
      Array.from(useSessionStore.getState().sessions[host.serverId]?.queuedMessages.values() ?? []),
    ).toEqual([[], []]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("submits an automatically drained message through the submission producer", async () => {
    const host = makeHost({ serverId: "srv_drain_submission" });
    const fakeClient = new FakeDaemonClient();
    const send = new Deferred<void>();
    fakeClient.sendAgentMessageResponses.push(send.promise);
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_drain_submission",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: null,
      features: { canonicalSubmittedPrompts: true },
    });
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "agent",
          [
            {
              id: "queued-with-attachment",
              text: "read this file",
              attachments: [
                {
                  kind: "workspace_file" as const,
                  path: "src/main.ts",
                  selection: { kind: "whole_file" as const },
                },
              ],
            },
          ],
        ],
      ]),
    );

    store.drainQueuedAgentMessage(host.serverId, "agent");
    await fakeClient.waitForSentMessages(1);

    // The row and the pending submission must exist while the RPC is still in flight —
    // the user sees their message and the working footer immediately, exactly as when
    // they press send.
    const session = useSessionStore.getState().sessions[host.serverId];
    const tail = session?.agentStreamTail.get("agent") ?? [];
    expect(tail).toHaveLength(1);
    expect(tail[0]).toMatchObject({
      kind: "user_message",
      text: "read this file",
      attachments: [{ type: "text", title: "main.ts", text: "Workspace file: src/main.ts" }],
    });
    expect(session?.messageSubmissions.get("agent")).toBeDefined();

    send.resolve();
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("restores an automatically drained message when sending fails", async () => {
    const host = makeHost({ serverId: "srv_failed_queue_drain" });
    const fakeClient = new FakeDaemonClient();
    fakeClient.sendAgentMessageFailures.push(new Error("connection lost"));
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_failed_queue_drain",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "agent",
          [
            { id: "first", text: "retry me", attachments: [] },
            { id: "second", text: "keep me behind", attachments: [] },
          ],
        ],
      ]),
    );

    store.drainQueuedAgentMessage(host.serverId, "agent");

    await vi.waitFor(() => {
      expect(fakeClient.sentAgentMessages).toHaveLength(1);
      expect(
        useSessionStore.getState().sessions[host.serverId]?.queuedMessages.get("agent"),
      ).toEqual([
        { id: "first", text: "retry me", attachments: [] },
        { id: "second", text: "keep me behind", attachments: [] },
      ]);
    });

    useSessionStore.getState().clearSession(host.serverId);
  });

  it("serializes queued-message drains for the same agent", async () => {
    const host = makeHost({ serverId: "srv_serialized_queue_drain" });
    const fakeClient = new FakeDaemonClient();
    const send = new Deferred<void>();
    fakeClient.sendAgentMessageResponses.push(send.promise);
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_serialized_queue_drain",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([["agent", [{ id: "first", text: "send once", attachments: [] }]]]),
    );

    store.drainQueuedAgentMessage(host.serverId, "agent");
    store.drainQueuedAgentMessage(host.serverId, "agent");
    await fakeClient.waitForSentMessages(1);
    expect(fakeClient.sentAgentMessages).toHaveLength(1);

    send.resolve();
    await vi.waitFor(() => {
      expect(
        useSessionStore.getState().sessions[host.serverId]?.queuedMessages.get("agent"),
      ).toEqual([]);
    });
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("uses legacy GitHub attachments when draining a queue for an old daemon", async () => {
    const host = makeHost({ serverId: "srv_legacy_queue_attachment" });
    const fakeClient = new FakeDaemonClient();
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_legacy_queue_attachment",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.updateSessionServerInfo(host.serverId, {
      serverId: host.serverId,
      hostname: null,
      version: "0.1.105",
      features: { forgeSearch: false },
    });
    sessionStore.setQueuedMessages(
      host.serverId,
      new Map([
        [
          "agent",
          [
            {
              id: "queued-legacy-attachment",
              text: "review this",
              attachments: [
                {
                  kind: "github_pr" as const,
                  item: {
                    kind: "change_request" as const,
                    number: 42,
                    title: "Compatibility fix",
                    url: "https://github.com/acme/repo/pull/42",
                    state: "open" as const,
                    body: "Details",
                    labels: [],
                    baseRefName: "main",
                    headRefName: "fix",
                  },
                },
              ],
            },
          ],
        ],
      ]),
    );

    store.drainQueuedAgentMessage(host.serverId, "agent");
    await fakeClient.waitForSentMessages(1);

    expect(fakeClient.sentAgentMessages[0]?.[2]?.attachments).toEqual([
      {
        type: "github_pr",
        mimeType: "application/github-pr",
        number: 42,
        title: "Compatibility fix",
        url: "https://github.com/acme/repo/pull/42",
        body: "Details",
        baseRefName: "main",
        headRefName: "fix",
      },
    ]);
    sessionStore.clearSession(host.serverId);
  });

  it("applies buffered stale side effects from the accepted page agent", async () => {
    const host = makeHost({
      serverId: "srv_buffered_stale_side_effects",
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const pageTwo = new Deferred<Awaited<ReturnType<DaemonClient["fetchAgents"]>>>();
    const base = makeFetchAgentsEntry({
      id: "stale-side-effects",
      cwd: "/repo",
      updatedAt: "2026-07-12T12:00:00.000Z",
      title: "newer page",
    });
    const pageAgent = {
      ...base.agent,
      status: "running" as const,
      lastUsage: { inputTokens: 10, outputTokens: 5 },
      pendingPermissions: [agentPermission("current-permission")],
    };
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [{ ...base, agent: pageAgent }],
        hasMore: true,
        nextCursor: "page-two",
      }),
      pageTwo.promise,
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: null,
        }),
        getClientId: async () => "cid_buffered_stale_side_effects",
      },
    });
    const sessionStore = useSessionStore.getState();
    sessionStore.initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    sessionStore.setAgents(
      host.serverId,
      new Map([
        [
          pageAgent.id,
          replicaAgent({ ...pageAgent, updatedAt: "2026-07-12T10:00:00.000Z" }, host.serverId),
        ],
      ]),
    );
    sessionStore.setAgentLastActivity(pageAgent.id, new Date("2026-07-12T12:00:00.000Z"));
    sessionStore.flushAgentLastActivity();
    setAgentArchiving({
      queryClient,
      serverId: host.serverId,
      agentId: pageAgent.id,
      isArchiving: true,
    });
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    const load = store.refreshAgentDirectory({ serverId: host.serverId, subscribe: {} });
    await fakeClient.waitForFetches(2);
    fakeClient.agentUpdate({
      kind: "upsert",
      agent: {
        ...pageAgent,
        status: "idle",
        title: "stale live",
        updatedAt: "2026-07-12T11:00:00.000Z",
        lastUsage: { inputTokens: 20, outputTokens: 8 },
        pendingPermissions: [agentPermission("stale-permission")],
        archivedAt: "2026-07-12T11:00:00.000Z",
      },
      project: base.project,
    });
    pageTwo.resolve(makeFetchAgentsPayload({ entries: [] }));
    await load;
    sessionStore.flushAgentLastActivity();

    const state = useSessionStore.getState();
    const agent = state.sessions[host.serverId]?.agents.get(pageAgent.id);
    expect({
      title: agent?.title,
      status: agent?.status,
      usage: agent?.lastUsage,
      permissions: Array.from(state.sessions[host.serverId]?.pendingPermissions.values() ?? []).map(
        ({ request }) => request.id,
      ),
      archivePending: isAgentArchiving({
        queryClient,
        serverId: host.serverId,
        agentId: pageAgent.id,
      }),
      activity: state.agentLastActivity.get(pageAgent.id)?.toISOString(),
      sentMessages: fakeClient.sentAgentMessages.length,
    }).toEqual({
      title: "newer page",
      status: "running",
      usage: { inputTokens: 20, outputTokens: 8 },
      permissions: ["current-permission"],
      archivePending: true,
      activity: "2026-07-12T12:00:00.000Z",
      sentMessages: 0,
    });

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("re-subscribes agent directory updates when the surface requests after reconnect", async () => {
    const host = makeHost({
      serverId: "srv_resubscribe",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    await store.refreshAgentDirectory({
      serverId: host.serverId,
      subscribe: {},
      page: { limit: 200 },
    });
    await fakeClient.waitForFetches(1);

    fakeClient.setConnectionState({ status: "connected" });
    await Promise.resolve();
    await Promise.resolve();
    expect(fakeClient.fetchAgentsCalls).toHaveLength(1);

    fakeClient.setConnectionState({
      status: "disconnected",
      reason: "client_closed",
    });
    fakeClient.setConnectionState({ status: "connected" });
    await waitForHostOnline(store, host.serverId);
    await store.refreshAgentDirectory({
      serverId: host.serverId,
      subscribe: {},
      page: { limit: 200 },
    });
    await fakeClient.waitForFetches(2);

    expect(fakeClient.fetchAgentsCalls).toEqual([
      {
        scope: "active",
        sort: [{ key: "updated_at", direction: "desc" }],
        subscribe: {},
        page: { limit: 200 },
      },
      {
        scope: "active",
        sort: [{ key: "updated_at", direction: "desc" }],
        subscribe: {},
        page: { limit: 200 },
      },
    ]);

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("replaces stale active session state when active bootstrap omits an agent", async () => {
    const host = makeHost({
      serverId: "srv_archived_rehydrate",
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    fakeClient.fetchAgentsResponses.push(
      makeFetchAgentsPayload({
        entries: [],
        subscriptionId: "app:srv_archived_rehydrate",
      }),
    );
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    useSessionStore
      .getState()
      .initializeSession(host.serverId, fakeClient as unknown as DaemonClient, 1);
    useSessionStore.getState().setAgents(host.serverId, () => {
      const stale = makeFetchAgentsEntry({
        id: "agent-archived",
        cwd: "/workspaces/paseo",
        updatedAt: "2026-03-30T15:29:00.000Z",
        archivedAt: null,
        title: "Stale active copy",
      }).agent;
      const staleAgent: Agent = {
        ...stale,
        turn: stale.activeTurn
          ? {
              phase: "open",
              turnId: stale.activeTurn.turnId,
              startedAt: stale.activeTurn.startedAt ? new Date(stale.activeTurn.startedAt) : null,
              cancellationRequestId: null,
            }
          : { phase: "idle", cancellationRequestId: null },
        serverId: host.serverId,
        createdAt: new Date(stale.createdAt),
        updatedAt: new Date(stale.updatedAt),
        lastUserMessageAt: null,
        lastActivityAt: new Date(stale.updatedAt),
        archivedAt: stale.archivedAt ? new Date(stale.archivedAt) : null,
        attentionTimestamp: stale.attentionTimestamp ? new Date(stale.attentionTimestamp) : null,
        parentAgentId: null,
      };
      return new Map([[stale.id, staleAgent]]);
    });

    store.syncHosts([host]);
    await waitForHostOnline(store, host.serverId);
    await store.refreshAgentDirectory({
      serverId: host.serverId,
      subscribe: {},
      page: { limit: 200 },
    });
    await fakeClient.waitForFetches(1);

    expect(useSessionStore.getState().sessions[host.serverId]?.agents.has("agent-archived")).toBe(
      false,
    );

    store.syncHosts([]);
    useSessionStore.getState().clearSession(host.serverId);
  });

  it("records unavailable startup probes when no connection can be established", async () => {
    const host = makeHost({
      connections: [
        {
          id: "direct:lan:6767",
          type: "directTcp",
          endpoint: "lan:6767",
        },
      ],
    });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => {
          throw new Error("create client failed");
        },
        connectToDaemon: async () => {
          throw new Error("probe unavailable");
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    store.syncHosts([host]);
    try {
      await store.runProbeCycleNow(host.serverId);
      const snapshot = store.getSnapshot(host.serverId);
      expect(snapshot?.connectionStatus).toBe("error");
      expect(snapshot?.lastError).toBe("probe unavailable");
      expect(snapshot?.probeByConnectionId.get("direct:lan:6767")).toEqual({
        status: "unavailable",
        latencyMs: null,
      });
    } finally {
      store.syncHosts([]);
    }
  });

  it("renameHost updates label in memory", async () => {
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: host.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    // upsertDirectConnection goes through setHostsAndSync, which both sets
    // this.hosts and syncs controllers — matching the real init path.
    await store.upsertDirectConnection({
      serverId: "srv_rename",
      endpoint: "lan:6767",
      label: "old name",
    });
    expect(store.getHosts().find((h) => h.serverId === "srv_rename")?.label).toBe("old name");

    // persistHosts may throw in test env (no AsyncStorage/window), but the
    // in-memory state should still be updated by setHostsAndSync.
    await store.renameHost("srv_rename", "new name").catch(() => undefined);

    const renamed = store.getHosts().find((h) => h.serverId === "srv_rename");
    expect(renamed?.label).toBe("new name");

    store.syncHosts([]);
  });

  it("preserves a manual host rename when desktop status re-advertises the daemon hostname", async () => {
    const advertisedHostname = "macbook-pro.local";
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: advertisedHostname,
        }),
        getClientId: async () => "cid_test_runtime",
      },
      storage: createMemoryHostRuntimeStorage(),
    });

    try {
      await store.upsertConnectionFromListen({
        listenAddress: "127.0.0.1:6767",
        serverId: "srv_desktop",
        hostname: advertisedHostname,
      });
      await store.renameHost("srv_desktop", "mac-dev");

      await store.upsertConnectionFromListen({
        listenAddress: "127.0.0.1:6767",
        serverId: "srv_desktop",
        hostname: advertisedHostname,
      });

      expect(store.getHosts().find((h) => h.serverId === "srv_desktop")?.label).toBe("mac-dev");
    } finally {
      store.syncHosts([]);
    }
  });

  it("upsertDirectConnection stores SSL and password settings", async () => {
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host }) => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: host.serverId,
          hostname: host.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });

    await store.upsertDirectConnection({
      serverId: "srv_tls_password",
      endpoint: "example.paseo.test:7443",
      useTls: true,
      password: "shared-secret",
      label: "tls host",
    });

    const host = store.getHosts().find((entry) => entry.serverId === "srv_tls_password");
    expect(host?.connections).toEqual([
      {
        id: "direct:example.paseo.test:7443",
        type: "directTcp",
        endpoint: "example.paseo.test:7443",
        useTls: true,
        password: "shared-secret",
      },
    ]);

    store.syncHosts([]);
  });

  it("probeAndUpsertConnection learns the real server id before storing a direct host", async () => {
    const connection: HostConnection = {
      id: "direct:lan:6767",
      type: "directTcp",
      endpoint: "lan:6767",
    };
    const probeClient = makeConnectedProbeClient(5);
    const seenProbeHosts: string[] = [];
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ host, connection: probedConnection }) => {
          seenProbeHosts.push(host.serverId);
          expect(probedConnection).toEqual(connection);
          return {
            client: probeClient as unknown as DaemonClient,
            serverId: "srv_real_direct",
            hostname: "mbp",
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });

    const result = await store.probeAndUpsertConnection({ connection });

    expect(result.serverId).toBe("srv_real_direct");
    expect(result.hostname).toBe("mbp");
    expect(seenProbeHosts).toEqual([""]);
    expect(probeClient.isDisposed()).toBe(false);
    expect(store.getHosts()).toMatchObject([
      {
        serverId: "srv_real_direct",
        label: "mbp",
        connections: [connection],
      },
    ]);

    store.syncHosts([]);
  });

  it.each([
    {
      label: "direct host with TLS and a trimmed password",
      add: (store: HostRuntimeStore) =>
        store.probeAndUpsertDirectConnection({
          endpoint: "lan:7000",
          useTls: true,
          password: "  secret  ",
          label: "Studio",
        }),
      connection: {
        id: "direct:lan:7000",
        type: "directTcp",
        endpoint: "lan:7000",
        useTls: true,
        password: "secret",
      },
    },
    {
      label: "direct host without a password",
      add: (store: HostRuntimeStore) =>
        store.probeAndUpsertDirectConnection({ endpoint: "lan:7001", password: "   " }),
      connection: { id: "direct:lan:7001", type: "directTcp", endpoint: "lan:7001", useTls: false },
    },
    {
      label: "remote SSH host",
      add: (store: HostRuntimeStore) =>
        store.probeAndUpsertRemoteSshConnection({ host: "box.local", sshPort: 2222, label: "Box" }),
      connection: {
        id: "ssh:box.local:2222:",
        type: "remoteSsh",
        host: "box.local",
        sshPort: 2222,
      },
    },
  ] satisfies {
    label: string;
    add: (store: HostRuntimeStore) => Promise<unknown>;
    connection: HostConnection;
  }[])("probes and stores a $label", async ({ add, connection }) => {
    const probed: HostConnection[] = [];
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage(),
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ connection: probedConnection }) => {
          probed.push(probedConnection);
          return {
            client: makeConnectedProbeClient(5) as unknown as DaemonClient,
            serverId: "srv_probed",
            hostname: "probed",
          };
        },
        getClientId: async () => "cid_test_runtime",
      },
    });
    try {
      await expect(add(store)).resolves.toMatchObject({ serverId: "srv_probed" });
      expect(probed).toEqual([connection]);
      expect(store.getHosts()).toMatchObject([
        { serverId: "srv_probed", connections: [connection] },
      ]);
    } finally {
      store.syncHosts([]);
    }
  });

  it("probeAndUpsertConnection replaces a matching placeholder host with the real server id", async () => {
    const connection: HostConnection = {
      id: "direct:lan:6767",
      type: "directTcp",
      endpoint: "lan:6767",
    };
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async () => ({
          client: makeConnectedProbeClient(5) as unknown as DaemonClient,
          serverId: "srv_real_direct",
          hostname: "mbp",
        }),
        getClientId: async () => "cid_test_runtime",
      },
    });
    (
      store as unknown as {
        hosts: HostProfile[];
      }
    ).hosts = [
      makeHost({
        serverId: "local:lan:6767",
        label: "local:lan:6767",
        connections: [connection],
        preferredConnectionId: connection.id,
      }),
    ];

    await store.probeAndUpsertConnection({ connection });

    expect(store.getHosts().map((host) => host.serverId)).toEqual(["srv_real_direct"]);
    expect(store.getHosts()[0]?.label).toBe("mbp");

    store.syncHosts([]);
  });

  it("moves a host saved under a placeholder id to the server id its daemon reports", async () => {
    useHostRuntimeClock();
    const connection = makeHost().connections[0]!;
    const placeholderId = "local:lan:6767";
    const realId = "srv_real_reconciled";
    const deps = makeDeps({ [connection.id]: 5 }, []);
    const connect = deps.connectToDaemon;
    deps.connectToDaemon = async (input) => ({ ...(await connect(input)), serverId: realId });
    const storage = createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" });
    const store = new HostRuntimeStore({ storage, deps });
    try {
      await store.boot();
      const placeholderListener = vi.fn();
      store.subscribe(placeholderId, placeholderListener);
      await store.upsertDirectConnection({ serverId: placeholderId, endpoint: "lan:6767" });

      await waitForHostOnline(store, realId);

      expect(store.getHosts().map((host) => host.serverId)).toEqual([realId]);
      expect(store.getSnapshot(placeholderId)).toBeNull();
      expect(store.getSnapshot(realId)).toMatchObject({
        serverId: realId,
        connectionStatus: "online",
        activeConnectionId: connection.id,
      });
      // The live session moves with the host instead of staying under the placeholder.
      expect(useSessionStore.getState().sessions[placeholderId]).toBeUndefined();
      expect(useSessionStore.getState().sessions[realId]?.client).toBe(
        store.getSnapshot(realId)?.client,
      );

      // A subscriber that registered under the placeholder keeps receiving the host's updates.
      placeholderListener.mockClear();
      store.retryConnection(realId);
      await store.runProbeCycleNow(realId);
      expect(placeholderListener).toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(0);
      const saved = JSON.parse((await storage.getItem("@paseo:daemon-registry"))!) as HostProfile[];
      expect(saved.map((host) => host.serverId)).toEqual([realId]);
    } finally {
      store.syncHosts([]);
    }
  });

  it("refuses to merge a placeholder host into a server id that is already registered", async () => {
    useHostRuntimeClock();
    const store = new HostRuntimeStore({
      storage: createMemoryHostRuntimeStorage({ "@paseo:e2e": "1" }),
      deps: makeDeps({ "direct:lan:6767": 5, "direct:other:1": 5 }, []),
    });
    try {
      await store.boot();
      await store.upsertDirectConnection({ serverId: "srv_existing", endpoint: "lan:6767" });
      await store.upsertDirectConnection({ serverId: "local:other:1", endpoint: "other:1" });
      await waitForHostOnline(store, "srv_existing");
      await waitForHostOnline(store, "local:other:1");

      store.reconcileServerId("local:other:1", "srv_existing");
      store.reconcileServerId("local:missing", "srv_new");
      store.reconcileServerId("srv_existing", "srv_existing");

      expect(store.getHosts().map((host) => host.serverId)).toEqual([
        "srv_existing",
        "local:other:1",
      ]);
      expect(store.getSnapshot("srv_new")).toBeNull();
      expect(store.getSnapshot("local:other:1")?.connectionStatus).toBe("online");
    } finally {
      store.syncHosts([]);
    }
  });
});

describe("readInitialDaemonConnectionHint", () => {
  it("returns null when no hint is present", () => {
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toBeNull();
  });

  it("parses a valid listen-only hint", () => {
    (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__ = {
      listen: "localhost:6767",
    };
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toEqual({
      listen: "localhost:6767",
      useTls: false,
    });
  });

  it("preserves useTls when explicitly true", () => {
    (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__ = {
      listen: "paseo.example.com:443",
      useTls: true,
    };
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toEqual({
      listen: "paseo.example.com:443",
      useTls: true,
    });
  });

  it("ignores invalid shapes", () => {
    (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__ = "localhost:6767";
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toBeNull();

    (globalThis as Record<string, unknown>).__PASEO_INITIAL_DAEMON_CONNECTION__ = {
      useTls: true,
    };
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toBeNull();
  });
});

describe("HostRuntimeStore initial connection hint bootstrap", () => {
  it("does not probe localhost or add a default host on Windows desktop", async () => {
    vi.stubGlobal("window", { paseoDesktop: { platform: "win32" } });
    const connectToDaemon = vi.fn();
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon,
        getClientId: async () => "cid_windows",
      },
      storage: createMemoryHostRuntimeStorage(),
    });
    try {
      await store.boot();
      expect(connectToDaemon).not.toHaveBeenCalled();
      expect(store.getHosts()).toEqual([]);
      expect(store.getHostRegistryStatus()).toBe("ready");
    } finally {
      store.syncHosts([]);
      vi.unstubAllGlobals();
    }
  });

  it("attempts the explicit initial connection hint before default localhost bootstrap", async () => {
    const seenProbes: { endpoint: string; useTls?: boolean }[] = [];
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ connection }) => {
          if (connection.type === "directTcp") {
            seenProbes.push({
              endpoint: connection.endpoint,
              useTls: connection.useTls,
            });
          }
          return {
            client: makeConnectedProbeClient(5) as unknown as DaemonClient,
            serverId: "srv_hint",
            hostname: "hint host",
          };
        },
        getClientId: async () => "cid_test_runtime",
        readInitialConnectionHint: () => ({
          listen: "daemon-origin:6767",
          useTls: true,
        }),
      },
      storage: createMemoryHostRuntimeStorage(),
    });

    const hostAdded = onceHostListMatches(store, () => store.getHosts().length > 0);
    store.boot();
    await hostAdded;

    expect(seenProbes).toContainEqual({ endpoint: "daemon-origin:6767", useTls: true });
    const host = store.getHosts()[0];
    expect(host?.serverId).toBe("srv_hint");
    expect(host?.connections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ endpoint: "daemon-origin:6767", useTls: true }),
      ]),
    );

    store.syncHosts([]);
  });

  it("does not infer window.location.host when no explicit hint is present", async () => {
    const seenProbes: { endpoint: string; useTls?: boolean }[] = [];
    const firstProbe = createDeferred<void>();
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => new FakeDaemonClient() as unknown as DaemonClient,
        connectToDaemon: async ({ connection }) => {
          if (connection.type === "directTcp") {
            seenProbes.push({
              endpoint: connection.endpoint,
              useTls: connection.useTls,
            });
          }
          firstProbe.resolve();
          throw new Error("probe unavailable");
        },
        getClientId: async () => "cid_test_runtime",
        readInitialConnectionHint: () => null,
      },
      storage: createMemoryHostRuntimeStorage(),
    });

    (globalThis as { window?: unknown }).window = {
      location: { host: "metro-host:8081", protocol: "http:" },
    };
    store.boot();
    await firstProbe.promise;

    expect(seenProbes).not.toContainEqual(expect.objectContaining({ endpoint: "metro-host:8081" }));
    expect(store.getHosts()).toHaveLength(0);
  });
});

describe("isHostRuntimeDirectoryLoading", () => {
  const snapshot = (
    patch: Partial<NonNullable<ReturnType<HostRuntimeStore["getSnapshot"]>>>,
  ): NonNullable<ReturnType<HostRuntimeStore["getSnapshot"]>> =>
    ({
      agentDirectoryStatus: "ready",
      hasEverLoadedAgentDirectory: true,
      connectionStatus: "online",
      ...patch,
    }) as NonNullable<ReturnType<HostRuntimeStore["getSnapshot"]>>;

  it("treats an unknown host and in-flight loads as loading", () => {
    expect(isHostRuntimeDirectoryLoading(null)).toBe(true);
    expect(
      isHostRuntimeDirectoryLoading(snapshot({ agentDirectoryStatus: "initial_loading" })),
    ).toBe(true);
    expect(isHostRuntimeDirectoryLoading(snapshot({ agentDirectoryStatus: "revalidating" }))).toBe(
      true,
    );
  });

  it("is loading only while a never-loaded directory can still arrive", () => {
    expect(isHostRuntimeDirectoryLoading(snapshot({}))).toBe(false);
    const neverLoaded = {
      agentDirectoryStatus: "idle",
      hasEverLoadedAgentDirectory: false,
    } as const;
    expect(
      isHostRuntimeDirectoryLoading(snapshot({ ...neverLoaded, connectionStatus: "online" })),
    ).toBe(true);
    expect(
      isHostRuntimeDirectoryLoading(snapshot({ ...neverLoaded, connectionStatus: "connecting" })),
    ).toBe(true);
    expect(
      isHostRuntimeDirectoryLoading(snapshot({ ...neverLoaded, connectionStatus: "offline" })),
    ).toBe(false);
  });
});

describe("HostRuntimeStore directory facade", () => {
  function workspacePayload(id: string): WorkspaceDescriptorPayload {
    return {
      id,
      projectId: "project",
      projectDisplayName: "project",
      projectRootPath: "/repo/project",
      workspaceDirectory: `/repo/project/${id}`,
      projectKind: "git",
      workspaceKind: "worktree",
      name: id,
      title: id,
      status: "done",
      activityAt: null,
      statusEnteredAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    };
  }

  async function onlineStore(serverId: string, options: { viaRegistry?: boolean } = {}) {
    const host = makeHost({
      serverId,
      connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    });
    const fakeClient = new FakeDaemonClient();
    fakeClient.setConnectionState({ status: "connected" });
    const store = new HostRuntimeStore({
      deps: {
        createClient: () => fakeClient as unknown as DaemonClient,
        connectToDaemon: async ({ host: hostProfile }) => ({
          client: fakeClient as unknown as DaemonClient,
          serverId: hostProfile.serverId,
          hostname: hostProfile.label ?? null,
        }),
        getClientId: async () => "cid_test_runtime",
      },
      replicaRowStore: createMemoryReplicaRowStore(),
      storage: createMemoryHostRuntimeStorage(),
    });
    if (options.viaRegistry) await store.upsertDirectConnection({ serverId, endpoint: "lan:6767" });
    else store.syncHosts([host]);
    await waitForHostOnline(store, serverId);
    return { store, host, fakeClient };
  }

  it("rejects directory work for a host it does not run", async () => {
    const store = createAppearanceStore(createMemoryHostRuntimeStorage());
    const unknown = "Unknown host runtime for serverId srv_missing";
    const agent = replicaAgent(
      makeFetchAgentsEntry({ id: "a", cwd: "/repo", updatedAt: "2026-01-01T00:00:00.000Z" }).agent,
      "srv_missing",
    );

    expect(() => store.acceptAgentSnapshot("srv_missing", agent)).toThrow(unknown);
    expect(() => store.archiveAgentSnapshot("srv_missing", "a", "2026-01-01")).toThrow(unknown);
    expect(() => store.restoreAgentSnapshot("srv_missing", "a", undefined)).toThrow(unknown);
    expect(() => store.acceptWorkspaceSnapshots("srv_missing", [])).toThrow(unknown);
    expect(() => store.removeWorkspaceSnapshot("srv_missing", "w")).toThrow(unknown);
    expect(() =>
      store.createViewedTimelineOwner(
        "srv_missing",
        {} as Parameters<HostRuntimeStore["createViewedTimelineOwner"]>[1],
      ),
    ).toThrow(unknown);
    await expect(store.refreshDirectories("srv_missing")).rejects.toThrow(unknown);
    await expect(store.prepareAgentRoute("srv_missing", "a")).rejects.toThrow(unknown);
    await expect(store.refreshAgentSnapshot("srv_missing", "a")).rejects.toThrow(unknown);
    await expect(store.prepareWorkspaceRoute("srv_missing", "w")).rejects.toThrow(unknown);
    await expect(store.prepareWorkspaceAgents("srv_missing", "w")).rejects.toThrow(unknown);
    await expect(store.prepareAgentTimeline("srv_missing", "a")).rejects.toThrow(unknown);
    await expect(store.fetchAgentTimeline("srv_missing", "a", {})).rejects.toThrow(unknown);

    // Work that only observes a host is a no-op for an unknown one.
    store.acquireDirectoryDemand("srv_missing")();
    store.applyAgentTurnLiveness("srv_missing", "a", { type: "destructive_close" });
    store.retryConnection("srv_missing");
    await expect(store.runProbeCycleNow("srv_missing")).resolves.toBeUndefined();
    expect(store.getSnapshot("srv_missing")).toBeNull();
    expect(store.getClient("srv_missing")).toBeNull();
    expect(store.getEarliestOnlineHostServerId()).toBeNull();
  });

  it("applies agent snapshots, archives, restores and cancellations to the host session", async () => {
    const serverId = "srv_facade_agents";
    const { store } = await onlineStore(serverId);
    try {
      const agents = () => useSessionStore.getState().sessions[serverId]!.agents;
      const agent = replicaAgent(
        makeFetchAgentsEntry({
          id: "agent-1",
          cwd: "/repo",
          updatedAt: "2026-01-01T00:00:00.000Z",
          title: "First",
        }).agent,
        serverId,
      );

      const accepted = store.acceptAgentSnapshot(serverId, agent);
      expect(accepted.id).toBe("agent-1");
      expect(agents().get("agent-1")?.title).toBe("First");

      const requestId = store.beginAgentCancellation(serverId, "agent-1");
      expect(agents().get("agent-1")?.turn.cancellationRequestId).toBe(requestId);
      store.settleAgentCancellation(serverId, "agent-1", requestId);
      expect(agents().get("agent-1")?.turn.cancellationRequestId).toBeNull();
      expect(store.beginAgentCancellation(serverId, "agent-1")).toBeGreaterThan(requestId);

      store.archiveAgentSnapshot(serverId, "agent-1", "2026-01-02T00:00:00.000Z");
      expect(agents().get("agent-1")?.archivedAt).toEqual(new Date("2026-01-02T00:00:00.000Z"));

      store.restoreAgentSnapshot(serverId, "agent-1", undefined);
      expect(agents().has("agent-1")).toBe(false);
      store.restoreAgentSnapshot(serverId, "agent-1", agent);
      expect(agents().get("agent-1")?.archivedAt ?? null).toBeNull();
    } finally {
      store.syncHosts([]);
    }
  });

  it("applies workspace snapshots and removals to the host session", async () => {
    const serverId = "srv_facade_workspaces";
    const { store } = await onlineStore(serverId);
    try {
      const workspaces = () => useSessionStore.getState().sessions[serverId]!.workspaces;
      store.acceptWorkspaceSnapshots(serverId, [
        normalizeWorkspaceDescriptor(workspacePayload("ws-1")),
        normalizeWorkspaceDescriptor(workspacePayload("ws-2")),
      ]);
      expect([...workspaces().keys()].sort()).toEqual(["ws-1", "ws-2"]);

      store.removeWorkspaceSnapshot(serverId, "ws-1");
      expect([...workspaces().keys()]).toEqual(["ws-2"]);
    } finally {
      store.syncHosts([]);
    }
  });

  it("reports the online host, notifies subscribers and reconnects on demand", async () => {
    const serverId = "srv_facade_online";
    const { store, fakeClient } = await onlineStore(serverId, { viaRegistry: true });
    try {
      expect(store.getHosts().map((entry) => entry.serverId)).toEqual([serverId]);
      expect(store.getEarliestOnlineHostServerId()).toBe(serverId);
      expect(store.getClient(serverId)).toBe(fakeClient);

      const hostListener = vi.fn();
      const allListener = vi.fn();
      const unsubscribeHost = store.subscribe(serverId, hostListener);
      const unsubscribeAll = store.subscribeAll(allListener);
      const before = store.getVersion();
      fakeClient.setConnectionState({ status: "disconnected", reason: "network lost" });
      expect(store.getVersion()).toBeGreaterThan(before);
      expect(hostListener).toHaveBeenCalled();
      expect(allListener).toHaveBeenCalled();
      expect(store.getEarliestOnlineHostServerId()).toBeNull();

      unsubscribeHost();
      unsubscribeAll();
      hostListener.mockClear();
      allListener.mockClear();
      const verifications = fakeClient.connectionVerifications;
      store.retryConnection(serverId);
      expect(fakeClient.connectionVerifications).toBe(verifications + 1);
      expect(hostListener).not.toHaveBeenCalled();
      expect(allListener).not.toHaveBeenCalled();

      store.setAppVisible(false);
      expect(fakeClient.connectionVerifications).toBe(verifications + 1);
      store.setAppVisible(true);
      expect(fakeClient.connectionVerifications).toBe(verifications + 2);
      await expect(store.runProbeCycleNow()).resolves.toBeUndefined();
    } finally {
      store.syncHosts([]);
    }
  });

  it("applies fetched timeline pages to the viewed owner and revalidates cached history", async () => {
    const serverId = "srv_facade_timeline";
    const { store, fakeClient } = await onlineStore(serverId);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const owner = {
        flushStreamAgent: vi.fn(),
        applyTimelineResponse: vi.fn(),
        dispose: vi.fn(),
      };
      useSessionStore
        .getState()
        .setViewedTimelineSync(serverId, owner as unknown as ViewedTimelineOwner);
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: "test",
        features: { agentTimelineCachedReads: true },
      });
      const requests: unknown[] = [];
      const revalidation = createDeferred<never>();
      const cachedPage = { agentId: "agent-1", historyNeedsRefresh: true, entries: [] };
      Object.assign(fakeClient, {
        fetchAgentTimeline: async (_agentId: string, request: { allowCached?: boolean }) => {
          requests.push(request);
          if (request.allowCached === false) return revalidation.promise;
          return cachedPage;
        },
      });

      const page = await store.fetchAgentTimeline(serverId, "agent-1", { direction: "tail" });
      expect(page).toBe(cachedPage);
      expect(owner.flushStreamAgent).toHaveBeenCalledWith("agent-1");
      expect(owner.applyTimelineResponse).toHaveBeenCalledWith(cachedPage);
      expect(requests[0]).toEqual({ direction: "tail", allowCached: true });

      await vi.waitFor(() => expect(requests).toHaveLength(2));
      expect(requests[1]).toMatchObject({ direction: "tail", allowCached: false });
      const failure = new Error("history unavailable");
      revalidation.reject(failure);
      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith("[Timeline] native history revalidation failed", {
          serverId,
          agentId: "agent-1",
          error: failure,
        }),
      );
    } finally {
      warn.mockRestore();
      store.syncHosts([]);
    }
  });

  it("creates a viewed timeline owner backed by the host directory", async () => {
    const serverId = "srv_facade_owner";
    const { store } = await onlineStore(serverId);
    try {
      const observe = vi.fn(() => ({ ready: new Promise(() => {}), release: async () => {} }));
      const owner = store.createViewedTimelineOwner(serverId, {
        observe,
        readCursor: () => undefined,
        fetchPage: async () => ({}) as never,
        fetchLatestTail: async () => ({}) as never,
        reportError: () => {},
        schedule: () => () => {},
      });
      owner.setConnected(true);
      owner.setActive(true);
      owner.replaceVisibleAgentIds("chat", ["agent-1"]);
      await vi.waitFor(() => expect(observe).toHaveBeenCalledWith(["agent-1"]));
      expect(owner.getAgentTimelineStatus("agent-1")).toBe("pending");
      owner.dispose();
      await expect(store.prepareAgentTimeline(serverId, "agent-1")).resolves.toBeUndefined();
    } finally {
      store.syncHosts([]);
    }
  });
});

describe("HostRuntimeController active connection", () => {
  it.each([
    {
      connection: { id: "socket:/tmp/ait.sock", type: "directSocket", path: "/tmp/ait.sock" },
      expected: { type: "directSocket", endpoint: "/tmp/ait.sock", display: "socket" },
    },
    {
      connection: { id: "pipe:ait", type: "directPipe", path: "\\\\.\\pipe\\ait" },
      expected: { type: "directPipe", endpoint: "\\\\.\\pipe\\ait", display: "pipe" },
    },
    {
      connection: { id: "ssh:box", type: "remoteSsh", host: "box.local" },
      expected: { type: "remoteSsh", endpoint: "box.local", display: "box.local" },
    },
    {
      connection: { id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" },
      expected: { type: "directTcp", endpoint: "lan:6767", display: "lan:6767" },
    },
  ] satisfies { connection: HostConnection; expected: unknown }[])(
    "describes an online $connection.type connection",
    async ({ connection, expected }) => {
      const clients: FakeDaemonClient[] = [];
      const controller = new HostRuntimeController({
        host: makeHost({ connections: [connection], preferredConnectionId: connection.id }),
        deps: makeDeps({ [connection.id]: 5 }, clients),
      });

      await controller.start({ autoProbe: false });
      try {
        const snapshot = controller.getSnapshot();
        expect(snapshot.connectionStatus).toBe("online");
        expect(snapshot.activeConnectionId).toBe(connection.id);
        expect(snapshot.activeConnection).toEqual(expected);
      } finally {
        await controller.stop();
      }
    },
  );
});
