/** @vitest-environment jsdom */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@ait/protocol/messages";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { acceptSubagentSnapshot, refreshUnifiedSubagents } from "./unified";

// The replica lives in the host runtime; these tests only need to see what reaches it.
let acceptAgentSnapshot: MockInstance<HostRuntimeStore["acceptAgentSnapshot"]>;

const SERVER_ID = "unified-server";
const PLACEMENT = { projectKey: "/repo", projectName: "repo" } as Agent["projectPlacement"];

function snapshot(id: string, overrides: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
  return {
    id,
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-07-12T10:00:00.000Z",
    updatedAt: "2026-07-12T10:00:00.000Z",
    lastUserMessageAt: null,
    status: "idle",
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
    title: null,
    labels: {},
    ...overrides,
  };
}

type HostRuntimeStore = ReturnType<typeof getHostRuntimeStore>;
type ListSubagents = (parentAgentId: string) => Promise<{ agents: AgentSnapshotPayload[] }>;

function createClient(listSubagents: ListSubagents, isConnected = true) {
  return { listSubagents: vi.fn(listSubagents), isConnected } as unknown as DaemonClient & {
    listSubagents: ReturnType<typeof vi.fn<ListSubagents>>;
  };
}

/** Starts the session over on `client`, with `agents` as its replica. */
function initialize(client: DaemonClient | null, agents: Partial<Agent>[] = []) {
  useSessionStore.getState().clearSession(SERVER_ID);
  useSessionStore.getState().initializeSession(SERVER_ID, client as DaemonClient);
  useSessionStore
    .getState()
    .setAgents(SERVER_ID, new Map(agents.map((agent) => [agent.id!, agent as Agent])));
}

function acceptedAgents(): Agent[] {
  return acceptAgentSnapshot.mock.calls.map(([, agent]) => agent as Agent);
}

beforeEach(() => {
  acceptAgentSnapshot = vi
    .spyOn(getHostRuntimeStore(), "acceptAgentSnapshot")
    .mockImplementation((_serverId, agent) => agent);
  initialize(null);
});

afterEach(() => {
  useSessionStore.getState().clearSession(SERVER_ID);
  vi.restoreAllMocks();
});

describe("acceptSubagentSnapshot", () => {
  it("hands a discovered child to the agent replica, under its parent's project", async () => {
    initialize(null, [{ id: "parent", projectPlacement: PLACEMENT }]);

    await acceptSubagentSnapshot(SERVER_ID, snapshot("child", { parentAgentId: "parent" }));

    expect(acceptAgentSnapshot).toHaveBeenCalledTimes(1);
    expect(acceptAgentSnapshot.mock.calls[0]![0]).toBe(SERVER_ID);
    expect(acceptedAgents()[0]).toMatchObject({
      id: "child",
      serverId: SERVER_ID,
      parentAgentId: "parent",
      projectPlacement: PLACEMENT,
    });
  });

  it("keeps the project placement a known child already has", async () => {
    const own = { projectKey: "/other", projectName: "other" } as Agent["projectPlacement"];
    initialize(null, [
      { id: "parent", projectPlacement: PLACEMENT },
      { id: "child", projectPlacement: own },
    ]);

    await acceptSubagentSnapshot(SERVER_ID, snapshot("child", { parentAgentId: "parent" }));

    expect(acceptedAgents()[0]?.projectPlacement).toBe(own);
  });

  it("accepts a child with no known parent without a placement", async () => {
    await acceptSubagentSnapshot(SERVER_ID, snapshot("orphan"));

    expect(acceptedAgents()[0]).toMatchObject({ id: "orphan", projectPlacement: undefined });
  });

  it("drops a snapshot from a client the session no longer uses or that has disconnected", async () => {
    const current = createClient(async () => ({ agents: [] }));
    const stale = createClient(async () => ({ agents: [] }));
    initialize(current);

    await acceptSubagentSnapshot(SERVER_ID, snapshot("child"), stale);
    expect(acceptAgentSnapshot).not.toHaveBeenCalled();

    const disconnected = createClient(async () => ({ agents: [] }), false);
    initialize(disconnected);
    await acceptSubagentSnapshot(SERVER_ID, snapshot("child"), disconnected);
    expect(acceptAgentSnapshot).not.toHaveBeenCalled();

    initialize(current);
    await acceptSubagentSnapshot(SERVER_ID, snapshot("child"), current);
    expect(acceptAgentSnapshot).toHaveBeenCalledTimes(1);
  });
});

describe("refreshUnifiedSubagents", () => {
  it("lists the parent's children and accepts each one", async () => {
    const client = createClient(async () => ({
      agents: [
        snapshot("child-1", { parentAgentId: "parent" }),
        snapshot("child-2", { parentAgentId: "parent" }),
      ],
    }));
    initialize(client);

    await refreshUnifiedSubagents(client, SERVER_ID, "parent");

    expect(client.listSubagents).toHaveBeenCalledWith("parent");
    expect(acceptedAgents().map((agent) => agent.id)).toEqual(["child-1", "child-2"]);
  });

  it("shares one request between callers while it is in flight, then asks again", async () => {
    const pending: ((payload: { agents: AgentSnapshotPayload[] }) => void)[] = [];
    const client = createClient(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    initialize(client);

    const first = refreshUnifiedSubagents(client, SERVER_ID, "parent");
    const second = refreshUnifiedSubagents(client, SERVER_ID, "parent");
    const otherParent = refreshUnifiedSubagents(client, SERVER_ID, "other-parent");
    expect(second).toBe(first);
    expect(otherParent).not.toBe(first);
    expect(client.listSubagents).toHaveBeenCalledTimes(2);

    for (const resolve of pending) resolve({ agents: [] });
    await Promise.all([first, otherParent]);

    void refreshUnifiedSubagents(client, SERVER_ID, "parent");
    expect(client.listSubagents).toHaveBeenCalledTimes(3);
  });

  it("ignores a listing that arrives after the session moved to another client", async () => {
    const client = createClient(async () => ({ agents: [snapshot("child")] }));
    initialize(createClient(async () => ({ agents: [] })));

    await refreshUnifiedSubagents(client, SERVER_ID, "parent");

    expect(acceptAgentSnapshot).not.toHaveBeenCalled();
  });

  it("clears the in-flight request when the listing fails, so a later refresh can retry", async () => {
    const client = createClient(async () => {
      throw new Error("offline");
    });
    initialize(client);

    await expect(refreshUnifiedSubagents(client, SERVER_ID, "parent")).rejects.toThrow("offline");
    await expect(refreshUnifiedSubagents(client, SERVER_ID, "parent")).rejects.toThrow("offline");

    expect(client.listSubagents).toHaveBeenCalledTimes(2);
  });
});
