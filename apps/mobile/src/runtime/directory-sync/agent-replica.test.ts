import { describe, expect, it } from "vitest";
import type { DaemonClient, FetchAgentsEntry } from "@ait/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@ait/protocol/messages";
import {
  selectAgentTimelineState,
  selectAgentTurnPresentation,
  useSessionStore,
} from "@/stores/session-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import type { DirectoryReplicaMutation } from "@/runtime/replica-cache";
import { AgentDirectoryReplica } from "./agent-replica";

function payload(title: string): AgentSnapshotPayload {
  return {
    id: "agent",
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:01:00.000Z",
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
    title,
    labels: {},
  };
}

function entry(agent: AgentSnapshotPayload): FetchAgentsEntry {
  return {
    agent,
    project: {
      projectKey: "/repo",
      projectName: "repo",
      checkout: {
        cwd: "/repo",
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isManagedWorktree: false,
        mainRepoRoot: null,
      },
    },
  };
}

describe("AgentDirectoryReplica", () => {
  it("publishes a large directory's input queues once, preserving unrelated queues", () => {
    const serverId = "agent-replica-bulk";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    const queue = { nextTurn: [], nextStep: [] };
    store.setAgentInputQueue(serverId, "other", queue);
    const entries = Array.from({ length: 618 }, (_, index) =>
      entry({ ...payload("task"), id: String(index), inputQueue: { nextTurn: [], nextStep: [] } }),
    );
    let publications = 0;
    const unsubscribe = useSessionStore.subscribe((state, previous) => {
      if (
        state.sessions[serverId]?.agentInputQueues !== previous.sessions[serverId]?.agentInputQueues
      )
        publications++;
    });
    try {
      replica.commitSnapshot(entries, []);
      const queues = useSessionStore.getState().sessions[serverId]?.agentInputQueues;
      expect(queues?.size).toBe(619);
      expect(queues?.get("other")).toBe(queue);
      expect(publications).toBe(1);
      replica.commitSnapshot(entries, []);
      expect(publications).toBe(1);
      expect(useSessionStore.getState().sessions[serverId]?.agentInputQueues).toBe(queues);
    } finally {
      unsubscribe();
      store.clearSession(serverId);
    }
  });

  it.each([false, true])("does not republish unchanged permissions (pending: %s)", (pending) => {
    const serverId = "agent-replica-stable-permissions";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    const request = {
      id: "permission",
      provider: "codex" as const,
      name: "shell",
      kind: "tool" as const,
      title: "Run command",
    };
    try {
      replica.applyDelta({
        kind: "upsert",
        agent: {
          ...payload("First"),
          pendingPermissions: pending ? [request] : [],
        },
      });
      const permissions = store.getSession(serverId)?.pendingPermissions;
      replica.applyDelta({
        kind: "upsert",
        agent: {
          ...payload("Second"),
          pendingPermissions: pending ? [{ ...request }] : [],
        },
      });
      expect(store.getSession(serverId)?.pendingPermissions).toBe(permissions);
      replica.applyDelta({
        kind: "upsert",
        agent: {
          ...payload("Changed permission"),
          pendingPermissions: [{ ...request, title: "Changed command" }],
        },
      });
      expect([...store.getSession(serverId)!.pendingPermissions.values()]).toMatchObject([
        { request: { title: "Changed command" } },
      ]);
      replica.applyDelta({ kind: "upsert", agent: payload("Resolved permission") });
      expect(store.getSession(serverId)?.pendingPermissions.size).toBe(0);
    } finally {
      store.clearSession(serverId);
    }
  });

  it.each(["delta", "snapshot"] as const)(
    "does not erase freshly fetched history when the active directory removes it by %s",
    (removal) => {
      const serverId = `agent-replica-history-${removal}`;
      const store = useSessionStore.getState();
      store.initializeSession(serverId, null);
      const replica = new AgentDirectoryReplica(
        serverId,
        () => undefined,
        () => undefined,
      );
      const archived = { ...payload("archived"), archivedAt: "2026-09-11T00:00:00.000Z" };
      replica.submitTimelineAgent(replica.captureTimeline("agent"), archived);
      store.applyAgentTimelineResponseState(serverId, "agent", {
        items: [
          {
            kind: "assistant_message",
            id: "reply",
            text: "server history",
            timestamp: new Date(),
            timelineCursor: { epoch: "e", seq: 1 },
          },
        ],
        head: [],
        range: { epoch: "e", startSeq: 1, endSeq: 1 },
        older: "none",
        newer: false,
        synchronized: true,
        acknowledgedClientMessageIds: [],
      });
      if (removal === "delta") replica.applyDelta({ kind: "remove", agentId: "agent" });
      else replica.commitSnapshot([], []);
      expect(selectAgentTimelineState(store.getSession(serverId), "agent")).toMatchObject({
        status: "synced",
        items: [{ text: "server history" }],
      });
      replica.remove("agent");
      expect(selectAgentTimelineState(store.getSession(serverId), "agent")).toMatchObject({
        status: "cold",
      });
      store.clearSession(serverId);
    },
  );

  it("does not let a late cache read replace newer live turn state", () => {
    const serverId = "agent-replica-late-cache";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot([entry(payload("live"))], []);
    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: "turn-live", startedAt: null },
    });

    replica.commitCached(new Map([["agent", normalizeAgentSnapshot(payload("cached"), serverId)]]));

    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").turnId).toBe(
      "turn-live",
    );
    store.clearSession(serverId);
  });

  it("accepts the requested agent from the authoritative timeline after a cache miss", () => {
    const serverId = "agent-replica-cache-miss";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );

    expect(replica.submitTimelineAgent(replica.captureTimeline("agent"), payload("network"))).toBe(
      true,
    );
    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.title).toBe(
      "network",
    );
    store.clearSession(serverId);
  });

  it("persists stream-only turn transitions through the agent owner", () => {
    const serverId = "agent-replica-stream-turn";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const commits: DirectoryReplicaMutation[][] = [];
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      (mutations) => commits.push([...mutations]),
    );
    replica.commitSnapshot([entry(payload("agent"))], []);
    commits.length = 0;

    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt: new Date("2026-08-31T12:00:00.000Z") },
    });

    expect(commits).toEqual([
      [
        expect.objectContaining({
          kind: "agent",
          type: "upsert",
          id: "agent",
          value: expect.objectContaining({
            status: "idle",
            turn: {
              phase: "open",
              cancellationRequestId: null,
              turnId: "turn-1",
              startedAt: new Date("2026-08-31T12:00:00.000Z"),
            },
          }),
        }),
      ],
    ]);
    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").isActive).toBe(true);
    store.clearSession(serverId);
  });

  it("notifies the queue owner exactly once when a stream turn closes", () => {
    const serverId = "agent-replica-stream-stop";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const stopped: string[] = [];
    const replica = new AgentDirectoryReplica(
      serverId,
      (agentId) => stopped.push(agentId),
      () => undefined,
    );
    replica.commitSnapshot([entry(payload("agent"))], []);
    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt: null },
    });

    replica.applyTurnLiveness("agent", { type: "stream_close", turnId: "turn-1" });
    replica.applyTurnLiveness("agent", { type: "stream_close", turnId: "turn-1" });

    expect(stopped).toEqual(["agent"]);
    store.clearSession(serverId);
  });

  it.each(
    (["opencode", "omp"] as const).flatMap((provider) =>
      (["delta", "snapshot", "timeline", "changes"] as const).map((source) => ({
        provider,
        source,
      })),
    ),
  )(
    "keeps a completed $provider turn closed when its running snapshot arrives through $source",
    ({ provider, source }) => {
      const serverId = `agent-replica-completed-${provider}-${source}`;
      const store = useSessionStore.getState();
      store.initializeSession(serverId, null);
      const stopped: string[] = [];
      const replica = new AgentDirectoryReplica(
        serverId,
        (agentId) => stopped.push(agentId),
        () => undefined,
      );
      const running: AgentSnapshotPayload = {
        ...payload(`running ${provider}`),
        provider,
        status: "running",
        activeTurn: { turnId: "turn-1", startedAt: "2026-07-17T00:01:00.000Z" },
      };
      replica.commitSnapshot([entry(running)], []);
      const token = replica.captureTimeline("agent");
      replica.applyTurnLiveness("agent", { type: "stream_close", turnId: "turn-1" });

      if (source === "delta") replica.applyDelta({ kind: "upsert", ...entry(running) });
      else if (source === "snapshot") replica.commitSnapshot([entry(running)], []);
      else if (source === "timeline") replica.submitTimelineAgent(token, running);
      else replica.commitChanges([entry(running)], [], []);

      expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").isActive).toBe(false);
      expect(stopped).toEqual(["agent"]);

      replica.applyDelta({
        kind: "upsert",
        ...entry({ ...running, activeTurn: { turnId: "turn-2", startedAt: null } }),
      });
      expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").turnId).toBe(
        "turn-2",
      );
      store.clearSession(serverId);
    },
  );

  it("ignores completed turn replays while preserving a newer turn", () => {
    const serverId = "agent-replica-completed-replay";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot([entry(payload("agent"))], []);
    for (const turnId of ["turn-1", "turn-2"]) {
      replica.applyTurnLiveness("agent", {
        type: "stream_open",
        turn: { turnId, startedAt: null },
      });
      replica.applyTurnLiveness("agent", { type: "stream_close", turnId });
    }
    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt: null },
    });
    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").isActive).toBe(false);

    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: "turn-3", startedAt: null },
    });
    replica.applyDelta({
      kind: "upsert",
      ...entry({ ...payload("late turn-1"), activeTurn: { turnId: "turn-1", startedAt: null } }),
    });
    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").turnId).toBe("turn-3");
    store.clearSession(serverId);
  });

  it.each(["delta", "snapshot", "timeline", "changes"] as const)(
    "keeps a turn closed after an idle snapshot from %s when its terminal event was missed",
    (source) => {
      const serverId = `agent-replica-idle-snapshot-${source}`;
      const store = useSessionStore.getState();
      store.initializeSession(serverId, null);
      const replica = new AgentDirectoryReplica(
        serverId,
        () => undefined,
        () => undefined,
      );
      const running: AgentSnapshotPayload = {
        ...payload("running"),
        workspaceId: "workspace",
        status: "running",
        activeTurn: { turnId: "turn-1", startedAt: "2026-07-17T00:01:00.000Z" },
      };
      replica.commitSnapshot([entry(running)], []);
      const historyToken = replica.captureTimeline("agent");
      const idle: AgentSnapshotPayload = {
        ...running,
        status: "idle",
        activeTurn: null,
        updatedAt: "2026-07-17T00:02:00.000Z",
      };
      if (source === "delta") replica.applyDelta({ kind: "upsert", ...entry(idle) });
      else if (source === "snapshot") replica.commitSnapshot([entry(idle)], []);
      else if (source === "timeline") replica.submitTimelineAgent(historyToken, idle);
      else replica.commitChanges([entry(idle)], [], []);

      // A history read begun before completion returns after the idle snapshot.
      replica.submitTimelineAgent(historyToken, { ...running, updatedAt: idle.updatedAt });
      expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").isActive).toBe(false);
      replica.applyTurnLiveness("agent", {
        type: "stream_open",
        turn: { turnId: "turn-1", startedAt: null },
      });
      expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").isActive).toBe(false);
      expect(store.getSession(serverId)?.workspaceAgentActivity.get("workspace")?.status).toBe(
        "done",
      );

      replica.applyDelta({
        kind: "upsert",
        ...entry({
          ...running,
          updatedAt: "2026-07-17T00:03:00.000Z",
          activeTurn: { turnId: "turn-2", startedAt: "2026-07-17T00:03:00.000Z" },
        }),
      });
      replica.submitTimelineAgent(historyToken, running);
      replica.applyTurnLiveness("agent", { type: "stream_close", turnId: "turn-1" });
      expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").turnId).toBe(
        "turn-2",
      );
      expect(store.getSession(serverId)?.workspaceAgentActivity.get("workspace")?.status).toBe(
        "running",
      );
      store.clearSession(serverId);
    },
  );

  it("can recover a newer streamed turn after an idle snapshot predating its start", () => {
    const serverId = "agent-replica-idle-before-new-turn";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot([entry(payload("idle"))], []);
    const activeTurn = { turnId: "new-turn", startedAt: "2026-07-17T00:03:00.000Z" };
    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: activeTurn.turnId, startedAt: new Date(activeTurn.startedAt) },
    });
    replica.applyDelta({
      kind: "upsert",
      ...entry({ ...payload("earlier idle"), updatedAt: "2026-07-17T00:02:00.000Z" }),
    });
    replica.applyDelta({
      kind: "upsert",
      ...entry({
        ...payload("new turn"),
        status: "running",
        updatedAt: activeTurn.startedAt,
        activeTurn,
      }),
    });

    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").turnId).toBe(
      activeTurn.turnId,
    );
    store.clearSession(serverId);
  });

  it.each(["snapshot", "cache", "timeline"] as const)(
    "remembers a terminal event received before the agent is hydrated through %s",
    (source) => {
      const serverId = `agent-replica-early-terminal-${source}`;
      const store = useSessionStore.getState();
      store.initializeSession(serverId, null);
      const replica = new AgentDirectoryReplica(
        serverId,
        () => undefined,
        () => undefined,
      );
      replica.applyTurnLiveness("agent", { type: "stream_close", turnId: "turn-1" });
      const running: AgentSnapshotPayload = {
        ...payload("late hydration"),
        status: "running",
        activeTurn: { turnId: "turn-1", startedAt: null },
      };

      if (source === "snapshot") replica.commitSnapshot([entry(running)], []);
      else if (source === "cache") {
        replica.commitCached(new Map([["agent", normalizeAgentSnapshot(running, serverId)]]));
      } else replica.submitTimelineAgent(replica.captureTimeline("agent"), running);

      expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").isActive).toBe(false);
      store.clearSession(serverId);
    },
  );

  it("retains terminal identities across directory removal and clears them on entity deletion", () => {
    const serverId = "agent-replica-terminal-removal";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    const running: AgentSnapshotPayload = {
      ...payload("running"),
      activeTurn: { turnId: "turn-1", startedAt: null },
    };
    replica.commitSnapshot([entry(running)], []);
    replica.applyTurnLiveness("agent", { type: "stream_close", turnId: "turn-1" });
    replica.applyDelta({ kind: "remove", agentId: "agent" });
    replica.commitSnapshot([entry(running)], []);
    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").isActive).toBe(false);

    replica.remove("agent");
    replica.commitSnapshot([entry(running)], []);
    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").turnId).toBe("turn-1");
    store.clearSession(serverId);
  });

  it("preserves cancellation state when the same active turn is snapshotted", () => {
    const serverId = "agent-replica-cancellation-snapshot";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot(
      [
        entry({
          ...payload("running"),
          activeTurn: { turnId: "turn-1", startedAt: null },
        }),
      ],
      [],
    );
    replica.applyTurnLiveness("agent", { type: "cancellation_started", requestId: 7 });

    replica.applyDelta({
      kind: "upsert",
      agent: {
        ...payload("same running turn"),
        activeTurn: { turnId: "turn-1", startedAt: null },
      },
      project: entry(payload("project")).project,
    });

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn).toMatchObject({
      phase: "open",
      turnId: "turn-1",
      cancellationRequestId: 7,
    });

    replica.commitSnapshot(
      [
        entry({
          ...payload("same turn from refresh"),
          activeTurn: { turnId: "turn-1", startedAt: null },
        }),
      ],
      [],
    );
    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn).toMatchObject({
      phase: "open",
      turnId: "turn-1",
      cancellationRequestId: 7,
    });
    store.clearSession(serverId);
  });

  it("uses turn liveness for stopped transitions even when protocol status disagrees", () => {
    const serverId = "agent-replica-mismatched-status";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const stopped: string[] = [];
    const replica = new AgentDirectoryReplica(
      serverId,
      (agentId) => stopped.push(agentId),
      () => undefined,
    );
    replica.commitSnapshot(
      [
        entry({
          ...payload("open despite idle"),
          activeTurn: { turnId: "turn-1", startedAt: null },
        }),
      ],
      [],
    );

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")).toMatchObject({
      status: "idle",
      turn: { phase: "open", turnId: "turn-1" },
    });

    replica.applyDelta({
      kind: "upsert",
      agent: { ...payload("idle turn despite running"), status: "running", activeTurn: null },
      project: entry(payload("project")).project,
    });
    replica.applyDelta({
      kind: "upsert",
      agent: { ...payload("status-only update"), status: "idle", activeTurn: null },
      project: entry(payload("project")).project,
    });

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")).toMatchObject({
      status: "idle",
      turn: { phase: "idle" },
    });
    expect(stopped).toEqual(["agent"]);
    store.clearSession(serverId);
  });

  it("preserves an unchanged running agent's turn identity during catch-up", () => {
    const serverId = "agent-replica-catch-up";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot(
      [
        entry({
          ...payload("running"),
          status: "running",
          activeTurn: { turnId: "turn-1", startedAt: "2026-07-17T00:01:00.000Z" },
        }),
      ],
      [],
    );

    replica.commitChanges([], [], []);

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn).toEqual({
      phase: "open",
      turnId: "turn-1",
      startedAt: new Date("2026-07-17T00:01:00.000Z"),
      cancellationRequestId: null,
    });
    store.clearSession(serverId);
  });

  it("keeps membership authoritative across remove, stale timeline, and re-add", () => {
    const serverId = "agent-replica";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot([entry(payload("directory"))], []);
    const directoryPlacement = useSessionStore
      .getState()
      .sessions[serverId]?.agents.get("agent")?.projectPlacement;
    expect(directoryPlacement).toBeDefined();
    const staleToken = replica.captureTimeline("agent");

    replica.remove("agent");
    expect(replica.submitTimelineAgent(staleToken, payload("stale"))).toBe(false);
    expect(useSessionStore.getState().sessions[serverId]?.agents.has("agent")).toBe(false);

    replica.applyDelta({
      kind: "upsert",
      agent: payload("re-added"),
      project: entry(payload("x")).project,
    });
    expect(replica.submitTimelineAgent(staleToken, payload("still stale"))).toBe(false);
    const currentToken = replica.captureTimeline("agent");
    expect(replica.submitTimelineAgent(currentToken, payload("current"))).toBe(true);
    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.title).toBe(
      "current",
    );
    expect(
      useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.projectPlacement,
    ).toEqual(directoryPlacement);
    store.clearSession(serverId);
  });

  it("keeps a timeline-hydrated agent when a sequenced catch-up carries no entries", () => {
    const serverId = "agent-replica-timeline-membership";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );

    // A conversation opened from history arrives over its timeline, without the
    // project placement the directory carries, and is a member from then on.
    replica.submitTimelineAgent(replica.captureTimeline("agent"), payload("timeline only"));
    expect(useSessionStore.getState().sessions[serverId]?.agents.has("agent")).toBe(true);

    replica.commitChanges([], [], []);

    expect(useSessionStore.getState().sessions[serverId]?.agents.has("agent")).toBe(true);
    store.clearSession(serverId);
  });
});
