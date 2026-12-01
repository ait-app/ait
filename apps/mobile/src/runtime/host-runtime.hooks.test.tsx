// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ConnectionState, DaemonClient } from "@ait/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostProfile } from "@/types/host-connection";
import {
  getHostRuntimeStore,
  HostRuntimeStore,
  type HostRuntimeStorage,
  useHostMutations,
  useHostRegistryLoaded,
  useHostRegistryStatus,
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeClient,
  useHostRuntimeConnectionStatus,
  useHostRuntimeConnectionStatuses,
  useHostRuntimeIsConnected,
  useHostRuntimeLastError,
  useHostRuntimeSnapshot,
  useHosts,
} from "./host-runtime";
import type { ReplicaRowStore } from "./replica-cache/row-store";
import { subscriptionFixture } from "./subscription-fixture";

const STORE_GLOBAL_KEY = "__paseoHostRuntimeStore";
const serverId = "srv_hooks";

/** The slice of a daemon client the host runtime drives while a host stays connected. */
class FakeDaemonClient {
  private state: ConnectionState = { status: "connected" };
  private listeners = new Set<(status: ConnectionState) => void>();
  private error: string | null = null;

  on(): () => void {
    return () => {};
  }

  observeEvents() {
    return subscriptionFixture(Promise.resolve({}), () => () => {});
  }

  async connect(): Promise<void> {
    this.setConnectionState({ status: "connected" });
  }

  async close(): Promise<void> {
    this.setConnectionState({ status: "disconnected", reason: "client_closed" });
  }

  ensureConnected(): void {
    if (this.state.status !== "connected") this.setConnectionState({ status: "connected" });
  }

  getConnectionState(): ConnectionState {
    return this.state;
  }

  getLastServerInfoMessage(): ReturnType<DaemonClient["getLastServerInfoMessage"]> {
    return { status: "server_info", serverId, hostname: "hooks", version: "0.8.0" };
  }

  subscribeConnectionStatus(listener: (status: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  get lastError(): string | null {
    return this.error;
  }

  async ping(): Promise<{ rttMs: number }> {
    return { rttMs: 1 };
  }

  async measureLatency(): Promise<number> {
    return 1;
  }

  setReconnectEnabled(): void {}

  getLastLivenessRttMs(): number | null {
    return null;
  }

  setConnectionState(next: ConnectionState): void {
    this.state = next;
    if (next.status === "disconnected") this.error = next.reason ?? this.error;
    for (const listener of this.listeners) listener(next);
  }
}

function memoryRowStore(): ReplicaRowStore {
  return {
    open: async () => undefined,
    read: async () => [],
    readAll: async () => [],
    apply: async () => undefined,
    deleteHost: async () => undefined,
    renameHost: async () => undefined,
    clear: async () => undefined,
  };
}

/** Keeps the host registry in memory, so nothing a test saves reaches AsyncStorage. */
function memoryStorage(): HostRuntimeStorage {
  const values = new Map<string, string>();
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

function makeHost(): HostProfile {
  return {
    serverId,
    label: "hooks host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [{ id: "direct:lan:6767", type: "directTcp", endpoint: "lan:6767" }],
    preferredConnectionId: "direct:lan:6767",
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

// A host that is removed closes its client, so every connection gets a fresh one.
let client = new FakeDaemonClient();
function nextClient(): DaemonClient {
  if (client.getConnectionState().status === "disconnected") client = new FakeDaemonClient();
  return client as unknown as DaemonClient;
}
const store = new HostRuntimeStore({
  storage: memoryStorage(),
  deps: {
    createClient: () => nextClient(),
    connectToDaemon: async ({ host }) => ({
      client: nextClient(),
      serverId: host.serverId,
      hostname: host.label ?? null,
    }),
    getClientId: async () => "cid_hooks",
  },
  replicaRowStore: memoryRowStore(),
});

async function waitForStatus(status: string): Promise<void> {
  await vi.waitFor(() => expect(store.getSnapshot(serverId)?.connectionStatus).toBe(status));
}

beforeAll(() => {
  Reflect.set(globalThis, STORE_GLOBAL_KEY, store);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // A failed case must not leave its host registered for the next one.
  store.syncHosts([]);
});

afterAll(() => {
  Reflect.deleteProperty(globalThis, STORE_GLOBAL_KEY);
});

describe("host runtime hooks", () => {
  it("share one process-wide store", () => {
    expect(getHostRuntimeStore()).toBe(store);
    expect(getHostRuntimeStore()).toBe(store);
  });

  it("report defaults for a host the runtime does not know", () => {
    const { result } = renderHook(() => ({
      snapshot: useHostRuntimeSnapshot("srv_unknown"),
      client: useHostRuntimeClient("srv_unknown"),
      connected: useHostRuntimeIsConnected("srv_unknown"),
      status: useHostRuntimeConnectionStatus("srv_unknown"),
      lastError: useHostRuntimeLastError("srv_unknown"),
      directory: useHostRuntimeAgentDirectoryStatus("srv_unknown"),
      statuses: useHostRuntimeConnectionStatuses(["srv_unknown"]),
    }));

    expect(result.current).toEqual({
      snapshot: null,
      client: null,
      connected: false,
      status: "connecting",
      lastError: null,
      directory: "idle",
      statuses: new Map([["srv_unknown", "connecting"]]),
    });
  });

  it("follow a host through connect and disconnect", async () => {
    const serverIds = [serverId];
    const { result } = renderHook(() => ({
      snapshot: useHostRuntimeSnapshot(serverId),
      client: useHostRuntimeClient(serverId),
      connected: useHostRuntimeIsConnected(serverId),
      status: useHostRuntimeConnectionStatus(serverId),
      lastError: useHostRuntimeLastError(serverId),
      directory: useHostRuntimeAgentDirectoryStatus(serverId),
      statuses: useHostRuntimeConnectionStatuses(serverIds),
    }));

    act(() => store.syncHosts([makeHost()]));
    await act(() => waitForStatus("online"));
    await vi.waitFor(() => expect(result.current.connected).toBe(true));
    expect(result.current.client).toBe(client);
    expect(result.current.status).toBe("online");
    expect(result.current.snapshot?.serverId).toBe(serverId);
    expect(result.current.statuses.get(serverId)).toBe("online");
    expect(result.current.lastError).toBeNull();
    expect(result.current.directory).toBe(store.getSnapshot(serverId)?.agentDirectoryStatus);

    act(() => client.setConnectionState({ status: "disconnected", reason: "network lost" }));
    expect(result.current.connected).toBe(false);
    expect(result.current.status).not.toBe("online");
    expect(result.current.statuses.get(serverId)).toBe(result.current.status);
    expect(result.current.lastError).toBe("network lost");

    act(() => store.retryConnection(serverId));
    await vi.waitFor(() => expect(result.current.connected).toBe(true));
  });

  it("drop a host's snapshot once it leaves the host list", async () => {
    const { result } = renderHook(() => useHostRuntimeSnapshot(serverId));
    act(() => store.syncHosts([makeHost()]));
    await act(() => waitForStatus("online"));
    expect(result.current?.serverId).toBe(serverId);

    act(() => store.syncHosts([]));

    expect(result.current).toBeNull();
  });

  it("list hosts and registry state from the host list subscription", async () => {
    const { result } = renderHook(() => ({
      hosts: useHosts(),
      available: useHosts({ availableOnly: true }),
      status: useHostRegistryStatus(),
      loaded: useHostRegistryLoaded(),
    }));
    expect(result.current.status).toBe(store.getHostRegistryStatus());
    expect(result.current.loaded).toBe(store.isHostRegistryLoaded());

    await act(() => store.upsertDirectConnection({ serverId, endpoint: "lan:6767" }));
    expect(result.current.hosts.map((host) => host.serverId)).toEqual([serverId]);
    expect(result.current.available).toBe(store.getAvailableHosts());
    await act(() => waitForStatus("online"));
    await act(() => store.removeHost(serverId));
    expect(result.current.hosts).toEqual([]);
  });

  it("route host mutations to the shared store", async () => {
    const profile = makeHost();
    const probed = { profile, serverId, hostname: "hooks" };
    const upsert = vi.spyOn(store, "upsertDirectConnection").mockResolvedValue(profile);
    const probeDirect = vi.spyOn(store, "probeAndUpsertDirectConnection").mockResolvedValue(probed);
    const probeSsh = vi.spyOn(store, "probeAndUpsertRemoteSshConnection").mockResolvedValue(probed);
    const rename = vi.spyOn(store, "renameHost").mockResolvedValue();
    const color = vi.spyOn(store, "setHostColor").mockResolvedValue();
    const badge = vi.spyOn(store, "setHostBadgeDisplay").mockResolvedValue();
    const remove = vi.spyOn(store, "removeHost").mockResolvedValue();
    const removeConnection = vi.spyOn(store, "removeConnection").mockResolvedValue();
    const { result, rerender } = renderHook(() => useHostMutations());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);

    const mutations = result.current;
    await expect(
      mutations.upsertDirectConnection({ serverId, endpoint: "lan:6767" }),
    ).resolves.toBe(profile);
    await expect(mutations.probeAndUpsertDirectConnection({ endpoint: "lan:6767" })).resolves.toBe(
      probed,
    );
    await expect(mutations.probeAndUpsertRemoteSshConnection({ host: "box" })).resolves.toBe(
      probed,
    );
    await mutations.renameHost(serverId, "Renamed");
    await mutations.setHostColor(serverId, "blue" as Parameters<typeof color>[1]);
    await mutations.setHostBadgeDisplay(serverId, "icon" as Parameters<typeof badge>[1]);
    await mutations.removeHost(serverId);
    await mutations.removeConnection(serverId, "direct:lan:6767");

    expect(upsert).toHaveBeenCalledWith({ serverId, endpoint: "lan:6767" });
    expect(probeDirect).toHaveBeenCalledWith({ endpoint: "lan:6767" });
    expect(probeSsh).toHaveBeenCalledWith({ host: "box" });
    expect(rename).toHaveBeenCalledWith(serverId, "Renamed");
    expect(color).toHaveBeenCalledWith(serverId, "blue");
    expect(badge).toHaveBeenCalledWith(serverId, "icon");
    expect(remove).toHaveBeenCalledWith(serverId);
    expect(removeConnection).toHaveBeenCalledWith(serverId, "direct:lan:6767");
  });
});
