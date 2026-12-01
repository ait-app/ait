import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReplicaCache } from "@/runtime/replica-cache";
import {
  createSqliteReplicaRowStore,
  type ReplicaSqliteConnection,
  type SqliteValue,
} from "@/runtime/replica-cache/row-store-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentStreamEventPayload } from "@ait/protocol/messages";
import type { CachedTimeline } from "@/runtime/replica-cache";
import { selectAgentTimelineState, useSessionStore, type Agent } from "@/stores/session-store";
import { useCreateFlowStore, type PendingCreateAttempt } from "@/stores/create-flow-store";
import type { StreamItem } from "@/types/stream";
import {
  createTimelineReplica,
  createViewedTimelineOwner,
  settleActiveThoughts,
  type TimelineReplica,
  type TimelineReplicaStorage,
  type ViewedTimelineOwner,
} from "./viewed-timeline-sync";

const SERVER_ID = "timeline-replica-host";
const AGENT_ID = "agent-1";

function item(
  id: string,
  text: string,
  seq: number,
): Extract<StreamItem, { kind: "assistant_message" }> {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp: new Date("2026-08-26T10:00:00.000Z"),
    timelineCursor: { epoch: "epoch-1", seq },
  };
}

function cachedTimeline(): CachedTimeline {
  return {
    agentId: AGENT_ID,
    items: [item("cached", "cached", 4)],
    range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
    hasOlder: true,
  };
}

function createOwner(
  storage: TimelineReplicaStorage,
  replica: TimelineReplica = createTimelineReplica({
    serverId: SERVER_ID,
    storage,
    prepareAgent: async () => undefined,
  }),
): ViewedTimelineOwner {
  return createViewedTimelineOwner({
    serverId: SERVER_ID,
    replica,
    replaceDemandedAgentIds: () => undefined,
    drainQueuedAgentMessage: () => undefined,
    ports: {
      observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
      readCursor: () => undefined,
      fetchPage: async () => ({ hasNewer: false, endCursor: null }),
      fetchLatestTail: async () => ({ hasNewer: false, endCursor: null }),
      reportError: () => undefined,
      schedule: () => () => undefined,
    },
  });
}

function applySynced(agentId: string, seq: number): void {
  useSessionStore.getState().applyAgentTimelineResponseState(SERVER_ID, agentId, {
    items: [item(`network-${agentId}`, "network", seq)],
    head: [],
    range: { epoch: "epoch-1", startSeq: 1, endSeq: seq },
    older: "available",
    newer: false,
    synchronized: true,
    acknowledgedClientMessageIds: [],
  });
}

afterEach(() => useSessionStore.getState().clearSession(SERVER_ID));

describe("viewed timeline persistence", () => {
  it("keeps one complete reply when live chunks arrive before a cached chat catches up", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const partial = "Paragraph 1. Paragraph 2.";
    const complete = `${partial} Paragraph 3. END`;
    const owner = createOwner({
      readTimeline: async () => ({
        agentId: AGENT_ID,
        items: [{ ...item("reply-1", partial, 4), messageId: "reply-1" }],
        range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
        hasOlder: false,
      }),
      commitTimeline: () => undefined,
    });
    try {
      owner.replaceVisibleAgentIds("test", [AGENT_ID]);
      await expect
        .poll(
          () =>
            selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID)
              .status,
        )
        .toBe("painted");
      owner.enqueueStreamEvent(AGENT_ID, {
        event: {
          type: "timeline",
          provider: "codex",
          item: { type: "assistant_message", text: " Paragraph 3.", messageId: "reply-1" },
        } as AgentStreamEventPayload,
        seq: 5,
        epoch: "epoch-1",
        timestamp: new Date("2026-08-26T10:00:01.000Z"),
      });
      owner.flushStreamAgent(AGENT_ID);
      owner.applyTimelineResponse({
        requestId: "resume",
        agentId: AGENT_ID,
        agent: null,
        direction: "after",
        projection: "projected",
        reset: false,
        epoch: "epoch-1",
        window: { minSeq: 1, maxSeq: 6, nextSeq: 7 },
        startCursor: { epoch: "epoch-1", seq: 5 },
        endCursor: { epoch: "epoch-1", seq: 6 },
        entries: [
          {
            provider: "codex",
            item: { type: "assistant_message", text: complete, messageId: "reply-1" },
            timestamp: "2026-08-26T10:00:02.000Z",
            seqStart: 2,
            seqEnd: 6,
            sourceSeqRanges: [{ startSeq: 2, endSeq: 6 }],
            collapsed: ["assistant_merge"],
          },
        ],
        error: null,
        hasNewer: false,
        hasOlder: false,
        staleCursor: false,
        gap: false,
      });
      const replyTexts = () => {
        const session = useSessionStore.getState().sessions[SERVER_ID];
        return [
          ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
          ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
        ]
          .filter((entry) => entry.kind === "assistant_message")
          .map((entry) => entry.text);
      };
      expect.soft(replyTexts()).toEqual([complete]);
      owner.enqueueStreamEvent(AGENT_ID, {
        event: { type: "turn_completed", provider: "codex" } as AgentStreamEventPayload,
        seq: 7,
        epoch: "epoch-1",
        timestamp: new Date("2026-08-26T10:00:03.000Z"),
      });
      owner.flushStreamAgent(AGENT_ID);
      expect.soft(replyTexts()).toEqual([complete]);
    } finally {
      owner.dispose();
    }
  });

  it("shares an in-flight cache preparation with the viewed owner", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    let reads = 0;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => {
          reads += 1;
          return read;
        },
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const routePreparation = replica.prepare(AGENT_ID);
    const ownerPreparation = replica.prepare(AGENT_ID);
    release(cachedTimeline());
    await Promise.all([routePreparation, ownerPreparation]);

    expect(reads).toBe(1);
    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
  });

  it("paints cached history without claiming authoritative synchronization", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const owner = createOwner({
      readTimeline: async () => cachedTimeline(),
      commitTimeline: () => undefined,
    });

    owner.replaceVisibleAgentIds("test", [AGENT_ID]);

    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toEqual({ status: "painted", items: cachedTimeline().items });
    owner.dispose();
  });

  it("reconciles an overlapping projected message against its cached cursor", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const partial = "```mermaid\nflowchart LR\n  Start --> Mid";
    const complete = `${partial}dle\n  Middle --> Done\n\`\`\``;
    const owner = createOwner({
      readTimeline: async () => ({
        agentId: AGENT_ID,
        items: [item("cached", partial, 4)],
        range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
        hasOlder: false,
      }),
      commitTimeline: () => undefined,
    });

    owner.replaceVisibleAgentIds("test", [AGENT_ID]);
    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toMatchObject({ status: "painted" });

    owner.applyTimelineResponse({
      requestId: "page-after-cache",
      agentId: AGENT_ID,
      agent: null,
      direction: "after",
      projection: "projected",
      reset: false,
      epoch: "epoch-1",
      window: { minSeq: 1, maxSeq: 5, nextSeq: 6 },
      startCursor: { epoch: "epoch-1", seq: 5 },
      endCursor: { epoch: "epoch-1", seq: 5 },
      entries: [
        {
          provider: "mock",
          item: { type: "assistant_message", text: complete },
          timestamp: "2026-08-26T10:00:00.000Z",
          seqStart: 2,
          seqEnd: 5,
          sourceSeqRanges: [{ startSeq: 2, endSeq: 5 }],
          collapsed: ["assistant_merge"],
        },
      ],
      error: null,
      hasNewer: false,
      hasOlder: false,
      staleCursor: false,
      gap: false,
    });

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect([
      ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
      ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
    ]).toMatchObject([{ kind: "assistant_message", text: complete }]);
    owner.dispose();
  });

  it("reopens painted live mutations without persisting authoritative coverage", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let durable: CachedTimeline | undefined = cachedTimeline();
    let pending: CachedTimeline | undefined;
    const storage: TimelineReplicaStorage = {
      readTimeline: async () => durable,
      commitTimeline: (_serverId, _agentId, timeline, head = []) => {
        pending = { ...timeline, items: [...timeline.items, ...head] };
      },
    };
    const first = createOwner(storage);
    first.replaceVisibleAgentIds("test", [AGENT_ID]);
    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toMatchObject({ status: "painted" });

    first.enqueueStreamEvent(AGENT_ID, {
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: "live", messageId: "live" },
      } as AgentStreamEventPayload,
      seq: 5,
      epoch: "epoch-1",
      timestamp: new Date("2026-08-26T10:00:01.000Z"),
    });
    first.flushStreamAgent(AGENT_ID);

    expect(pending).toMatchObject({ range: null, hasOlder: false });
    expect(pending?.items.map((entry) => entry.id)).toEqual(["cached", expect.any(String)]);
    durable = pending;
    first.dispose();
    useSessionStore.getState().clearSession(SERVER_ID);
    useSessionStore.getState().initializeSession(SERVER_ID, null);

    const reopened = createOwner(storage);
    reopened.replaceVisibleAgentIds("test", [AGENT_ID]);
    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toMatchObject({
        status: "painted",
        items: [
          expect.objectContaining({ id: "cached" }),
          expect.objectContaining({ text: "live" }),
        ],
      });
    reopened.dispose();
  });

  it("replaces display-only cached replies on repeated refresh and restart", async () => {
    const answer = {
      ...item("dsh-answer", "Local answer 1 complete", 2),
      messageId: "native:dsh:answer",
    };
    let durable: CachedTimeline = {
      agentId: AGENT_ID,
      items: [answer],
      range: null,
      hasOlder: false,
    };
    const storage: TimelineReplicaStorage = {
      readTimeline: async () => durable,
      commitTimeline: (_serverId, _agentId, timeline, head = []) => {
        durable = { ...timeline, items: [...timeline.items, ...head] };
      },
    };
    for (let restart = 0; restart < 3; restart++) {
      useSessionStore.getState().initializeSession(SERVER_ID, null);
      const owner = createOwner(storage);
      owner.replaceVisibleAgentIds("test", [AGENT_ID]);
      await expect
        .poll(
          () =>
            selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID)
              .status,
        )
        .toBe("painted");
      for (let refresh = 0; refresh < 2; refresh++) {
        owner.applyTimelineResponse({
          requestId: `refresh-${restart}-${refresh}`,
          agentId: AGENT_ID,
          agent: null,
          direction: "tail",
          projection: "projected",
          reset: false,
          epoch: "epoch-1",
          window: { minSeq: 1, maxSeq: 2, nextSeq: 3 },
          startCursor: { epoch: "epoch-1", seq: 1 },
          endCursor: { epoch: "epoch-1", seq: 2 },
          entries: [
            {
              provider: "deepseek-harness",
              item: {
                type: "assistant_message",
                text: answer.text,
                messageId: answer.messageId,
              },
              timestamp: answer.timestamp.toISOString(),
              seqStart: 1,
              seqEnd: 2,
              sourceSeqRanges: [{ startSeq: 1, endSeq: 2 }],
              collapsed: ["assistant_merge"],
            },
          ],
          error: null,
          hasNewer: false,
          hasOlder: false,
          staleCursor: false,
          gap: false,
        });
        const session = useSessionStore.getState().sessions[SERVER_ID];
        expect([
          ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
          ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
        ]).toMatchObject([
          { kind: "assistant_message", text: answer.text, messageId: answer.messageId },
        ]);
      }
      owner.dispose();
      useSessionStore.getState().clearSession(SERVER_ID);
    }
  });

  it("does not let a late cache read overwrite newer network state", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const owner = createOwner({
      readTimeline: () => read,
      commitTimeline: () => undefined,
    });

    owner.replaceVisibleAgentIds("test", [AGENT_ID]);
    applySynced(AGENT_ID, 8);
    release(cachedTimeline());

    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toMatchObject({ status: "synced", range: { endSeq: 8 } });
    owner.dispose();
  });

  it("paints cached rows without replacing a live head that arrives during preparation", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => read,
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const preparation = replica.prepare(AGENT_ID);
    useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
      head: [item("live", "live", 5)],
    });
    release(cachedTimeline());
    await preparation;

    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toEqual({ status: "painted", items: cachedTimeline().items });
    expect(useSessionStore.getState().sessions[SERVER_ID]?.agentStreamHead.get(AGENT_ID)).toEqual([
      item("live", "live", 5),
    ]);
  });

  it("reconciles a live head that overlaps the cached canonical timeline", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => read,
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const preparation = replica.prepare(AGENT_ID);
    useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
      head: [item("cached", "cached", 4), item("live", "live", 5)],
    });
    release(cachedTimeline());
    await preparation;

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect([
      ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
      ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
    ]).toEqual([item("cached", "cached", 4), item("live", "live", 5)]);
    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
  });

  it("reconciles cached rows with a non-authoritative timeline painted during preparation", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => read,
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const preparation = replica.prepare(AGENT_ID);
    useSessionStore.getState().applyAgentTimelineResponseState(SERVER_ID, AGENT_ID, {
      items: [item("live", "live", 5)],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: false,
      acknowledgedClientMessageIds: [],
    });
    release(cachedTimeline());
    await preparation;

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect([
      ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
      ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
    ]).toEqual([item("cached", "cached", 4), item("live", "live", 5)]);
    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
  });

  it("persists accepted live stream commits through the owner", () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    applySynced(AGENT_ID, 8);
    const commits: CachedTimeline[] = [];
    const owner = createOwner({
      readTimeline: async () => undefined,
      commitTimeline: (_serverId, _agentId, timeline, head = []) => {
        const session = useSessionStore.getState().sessions[SERVER_ID];
        expect(timeline.items).toBe(session?.agentStreamTail.get(AGENT_ID));
        expect(head).toBe(session?.agentStreamHead.get(AGENT_ID));
        commits.push({ ...timeline, items: [...timeline.items, ...head] });
      },
    });
    owner.enqueueStreamEvent(AGENT_ID, {
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: "live", messageId: "live" },
      } as AgentStreamEventPayload,
      seq: 9,
      epoch: "epoch-1",
      timestamp: new Date("2026-08-26T10:00:01.000Z"),
    });
    owner.flushStreamAgent(AGENT_ID);

    expect(commits.at(-1)?.items.at(-1)).toMatchObject({ text: "live" });
    expect(commits.at(-1)?.range?.endSeq).toBe(9);
    owner.dispose();
  });

  it("applies and persists authoritative pages inside the owner", () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const keys: string[] = [];
    const owner = createOwner({
      readTimeline: async () => undefined,
      commitTimeline: (_serverId, agentId) => keys.push(agentId),
    });

    owner.applyTimelineResponse({
      requestId: "page-1",
      agentId: AGENT_ID,
      agent: null,
      direction: "tail",
      projection: "projected",
      reset: false,
      epoch: "epoch-1",
      window: { minSeq: 1, maxSeq: 0, nextSeq: 1 },
      startCursor: null,
      endCursor: null,
      entries: [],
      error: null,
      hasNewer: false,
      hasOlder: false,
      staleCursor: false,
      gap: false,
    });

    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toMatchObject({ status: "synced" });
    expect(keys).toEqual([AGENT_ID]);
    owner.dispose();
  });

  it("persists demanded agents independently", () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const keys: string[] = [];
    const owner = createOwner({
      readTimeline: async () => undefined,
      commitTimeline: (_serverId, agentId) => keys.push(agentId),
    });

    applySynced(AGENT_ID, 8);
    applySynced("agent-2", 3);
    for (const [agentId, seq] of [
      [AGENT_ID, 9],
      ["agent-2", 4],
    ] as const) {
      owner.enqueueStreamEvent(agentId, {
        event: {
          type: "timeline",
          provider: "codex",
          item: { type: "assistant_message", text: agentId, messageId: `live-${agentId}` },
        } as AgentStreamEventPayload,
        seq,
        epoch: "epoch-1",
        timestamp: new Date("2026-08-26T10:00:01.000Z"),
      });
      owner.flushStreamAgent(agentId);
    }

    expect(keys).toEqual([AGENT_ID, "agent-2"]);
    owner.dispose();
  });
});

function assistantEntry(seq: number, text: string) {
  return {
    provider: "mock",
    item: { type: "assistant_message" as const, text },
    timestamp: `2026-08-26T10:00:${String(seq).padStart(2, "0")}.000Z`,
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
  };
}

function afterPage(input: { startSeq: number; endSeq: number; hasNewer: boolean; text?: string }) {
  return {
    requestId: `page-${input.startSeq}`,
    agentId: AGENT_ID,
    agent: null,
    direction: "after" as const,
    projection: "projected" as const,
    reset: false,
    epoch: "epoch-1",
    window: { minSeq: 1, maxSeq: 12, nextSeq: 13 },
    startCursor: { epoch: "epoch-1", seq: input.startSeq },
    endCursor: { epoch: "epoch-1", seq: input.endSeq },
    entries: input.text === undefined ? [] : [assistantEntry(input.startSeq, input.text)],
    error: null,
    hasNewer: input.hasNewer,
    hasOlder: false,
    staleCursor: false,
    gap: false,
  };
}

describe("catch-up continuation while painted", () => {
  it("resumes after the last applied page instead of replaying from the cached cursor", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: async () => cachedTimeline(),
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });
    await replica.prepare(AGENT_ID);
    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
    const owner = createOwner(
      { readTimeline: async () => undefined, commitTimeline: () => undefined },
      replica,
    );

    owner.applyTimelineResponse(
      afterPage({ startSeq: 5, endSeq: 8, hasNewer: true, text: "page" }),
    );

    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 8 });
    owner.dispose();
  });

  it("does not duplicate a partial page when a retry resumes from the replica cursor", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: async () => cachedTimeline(),
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });
    await replica.prepare(AGENT_ID);
    const owner = createOwner(
      { readTimeline: async () => undefined, commitTimeline: () => undefined },
      replica,
    );
    owner.applyTimelineResponse(
      afterPage({ startSeq: 5, endSeq: 8, hasNewer: true, text: "page" }),
    );

    const resumedFrom = replica.readCursor(AGENT_ID)?.endSeq ?? 0;
    owner.applyTimelineResponse(
      resumedFrom < 8
        ? afterPage({ startSeq: 5, endSeq: 8, hasNewer: false, text: "page" })
        : afterPage({ startSeq: 9, endSeq: 9, hasNewer: false }),
    );

    const tail = useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get(AGENT_ID);
    expect(tail).toMatchObject([{ kind: "assistant_message", text: "cachedpage" }]);
    owner.dispose();
  });
});

describe("thought finalization after catch-up", () => {
  function seedLoadingThought(): void {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    useSessionStore.getState().applyAgentTimelineResponseState(SERVER_ID, AGENT_ID, {
      items: [
        {
          kind: "thought",
          id: "thought-1",
          text: "pondering",
          timestamp: new Date("2026-08-26T10:00:00.000Z"),
          status: "loading",
          timelineCursor: { epoch: "epoch-1", seq: 4 },
        },
      ],
      head: [],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });
  }

  function setTurnPhase(phase: "idle" | "open"): void {
    useSessionStore.getState().setAgents(SERVER_ID, (agents) => {
      const next = new Map(agents);
      next.set(AGENT_ID, { id: AGENT_ID, turn: { phase } } as unknown as Agent);
      return next;
    });
  }

  function thoughtStatus(): unknown {
    const tail = useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get(AGENT_ID);
    return tail?.find((row) => row.kind === "thought")?.status;
  }

  const owner = () =>
    createOwner({ readTimeline: async () => undefined, commitTimeline: () => undefined });

  it("settles a thought when the catch-up finds the agent's turn already over", () => {
    seedLoadingThought();
    setTurnPhase("idle");
    const timeline = owner();

    timeline.applyTimelineResponse(afterPage({ startSeq: 5, endSeq: 5, hasNewer: false }));

    expect(thoughtStatus()).toBe("ready");
    timeline.dispose();
  });

  it("settles a thought when the directory reports the turn ended after the catch-up", () => {
    seedLoadingThought();
    setTurnPhase("open");
    const timeline = owner();
    timeline.applyTimelineResponse(afterPage({ startSeq: 5, endSeq: 5, hasNewer: false }));
    expect(thoughtStatus()).toBe("loading");

    settleActiveThoughts(SERVER_ID, AGENT_ID);

    expect(thoughtStatus()).toBe("ready");
    timeline.dispose();
  });

  it("keeps a thought streaming while the agent's turn is still open", () => {
    seedLoadingThought();
    setTurnPhase("open");
    const timeline = owner();

    timeline.applyTimelineResponse(afterPage({ startSeq: 5, endSeq: 5, hasNewer: false }));

    expect(thoughtStatus()).toBe("loading");
    timeline.dispose();
  });

  it("does not settle a thought on a partial catch-up page", () => {
    seedLoadingThought();
    setTurnPhase("idle");
    const timeline = owner();

    timeline.applyTimelineResponse(afterPage({ startSeq: 5, endSeq: 5, hasNewer: true }));

    expect(thoughtStatus()).toBe("loading");
    timeline.dispose();
  });
});

describe("create handoff lifetime", () => {
  const DRAFT_ID = "draft-1";

  afterEach(() => useCreateFlowStore.getState().clearAll());

  function sentCreateHandoff(): void {
    useCreateFlowStore.getState().setPending({
      draftId: DRAFT_ID,
      serverId: SERVER_ID,
      agentId: AGENT_ID,
      clientMessageId: "client-message-1",
      text: "Create this chat.",
      timestamp: 0,
    });
    useCreateFlowStore.getState().markLifecycle({ draftId: DRAFT_ID, lifecycle: "sent" });
  }

  function createHandoff(): PendingCreateAttempt | undefined {
    return useCreateFlowStore.getState().pendingByDraftId[DRAFT_ID];
  }

  function syncedTailPage(): Parameters<ViewedTimelineOwner["applyTimelineResponse"]>[0] {
    return {
      requestId: "tail-1",
      agentId: AGENT_ID,
      agent: null,
      direction: "tail",
      projection: "projected",
      reset: false,
      epoch: "epoch-1",
      window: { minSeq: 1, maxSeq: 0, nextSeq: 1 },
      startCursor: null,
      endCursor: null,
      entries: [],
      error: null,
      hasNewer: false,
      hasOlder: false,
      staleCursor: false,
      gap: false,
    };
  }

  interface HeldCatchUpOwner {
    owner: ViewedTimelineOwner;
    release: () => void;
  }

  async function ownerWithHeldCatchUp(): Promise<HeldCatchUpOwner> {
    let releaseTailFetch!: () => void;
    let tailFetchStarted = false;
    const tailFetched = new Promise<void>((resolve) => {
      releaseTailFetch = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline: async () => undefined, commitTimeline: () => undefined },
      prepareAgent: async () => undefined,
    });
    const owner = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica,
      replaceDemandedAgentIds: () => undefined,
      drainQueuedAgentMessage: () => undefined,
      ports: {
        observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
        readCursor: () => undefined,
        fetchPage: async () => {
          tailFetchStarted = true;
          await tailFetched;
          return { hasNewer: false, endCursor: null };
        },
        fetchLatestTail: async () => ({ hasNewer: false, endCursor: null }),
        reportError: () => undefined,
        schedule: () => () => undefined,
      },
    });

    owner.setConnected(true);
    owner.replaceVisibleAgentIds("test", [AGENT_ID]);
    await expect.poll(() => tailFetchStarted).toBe(true);
    return { owner, release: releaseTailFetch };
  }

  it("keeps the handoff through the first synchronized page and releases it when the chat is current", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    sentCreateHandoff();
    const { owner, release } = await ownerWithHeldCatchUp();

    owner.applyTimelineResponse(syncedTailPage());
    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toMatchObject({ status: "synced" });
    expect(createHandoff()).toMatchObject({ agentId: AGENT_ID, lifecycle: "sent" });

    release();
    await expect.poll(() => createHandoff()).toBeUndefined();
    owner.dispose();
  });

  it("releases the handoff when the chat's tab closes before catch-up completes", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    sentCreateHandoff();
    const { owner, release } = await ownerWithHeldCatchUp();

    owner.replaceVisibleAgentIds("test", []);
    owner.replaceOpenTabAgentIds([]);

    expect(createHandoff()).toBeUndefined();
    release();
    owner.dispose();
  });
});

function createSqliteCache(path = ":memory:") {
  const database = new DatabaseSync(path);

  let beforeRead = async () => {};
  const connection: ReplicaSqliteConnection = {
    async exec(sql) {
      database.exec(sql);
    },
    async run(sql, params = []) {
      database.prepare(sql).run(...params);
    },
    async all<Row>(sql: string, params: readonly SqliteValue[] = []) {
      const rows = database.prepare(sql).all(...params) as Row[];
      if (sql.includes("FROM rows") && sql.includes("WHERE")) await beforeRead();
      return rows;
    },
    async transaction(operation) {
      database.exec("BEGIN IMMEDIATE");
      try {
        await operation(connection);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const storage = createSqliteReplicaRowStore({ open: async () => connection }, 1);
  const cache = new ReplicaCache(storage);
  return {
    cache,
    database,
    holdRead: (operation: () => Promise<void>) => {
      beforeRead = operation;
    },
  };
}

describe("SQLite baseline restoration", () => {
  it("keeps same-text replies distinct across sequential preparation, empty catch-up and SQLite reopen", async () => {
    const directory = mkdtempSync(join(tmpdir(), "ait-timeline-reopen-"));
    const path = join(directory, "cache.sqlite");
    const canonical: StreamItem[] = [
      { ...item("first-user", "hello", 1), kind: "user_message", messageId: "first-user" },
      { ...item("first-answer", "Local answer 1 complete", 2), messageId: "first-answer" },
      { ...item("last-user", "after restart", 3), kind: "user_message", messageId: "last-user" },
      { ...item("last-answer", "Local answer 1 complete", 4), messageId: "last-answer" },
    ];
    const seeded = createSqliteCache(path);
    seeded.cache.setHosts([SERVER_ID]);
    seeded.cache.commitTimeline(SERVER_ID, AGENT_ID, {
      agentId: AGENT_ID,
      items: canonical,
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      hasOlder: false,
    });
    await seeded.cache.flush();
    seeded.database.close();
    try {
      for (let restart = 0; restart < 4; restart++) {
        const { cache, database } = createSqliteCache(path);
        cache.setHosts([SERVER_ID]);
        useSessionStore.getState().initializeSession(SERVER_ID, null);
        const replica = createTimelineReplica({
          serverId: SERVER_ID,
          storage: cache,
          prepareAgent: async () => {},
        });
        const owner = createOwner(cache, replica);
        try {
          // Route preparation and visible-view preparation can run sequentially.
          await replica.prepare(AGENT_ID);
          await replica.prepare(AGENT_ID);
          for (let refresh = 0; refresh < 2; refresh++) {
            // The daemon has no new rows or model activity, so catch-up is empty.
            owner.applyTimelineResponse({
              requestId: `reopen-${restart}-${refresh}`,
              agentId: AGENT_ID,
              agent: null,
              direction: "after",
              projection: "projected",
              reset: false,
              epoch: "epoch-1",
              window: { minSeq: 1, maxSeq: 4, nextSeq: 5 },
              startCursor: null,
              endCursor: null,
              entries: [],
              error: null,
              hasNewer: false,
              hasOlder: false,
              staleCursor: false,
              gap: false,
            });
            const session = useSessionStore.getState().sessions[SERVER_ID];
            expect([
              ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
              ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
            ]).toEqual(canonical);
            expect(selectAgentTimelineState(session, AGENT_ID).status).toBe("synced");
          }
          await cache.flush();
          expect((await cache.readTimeline(SERVER_ID, AGENT_ID))?.items).toEqual(canonical);
        } finally {
          owner.dispose();
          await cache.flush();
          database.close();
          useSessionStore.getState().clearSession(SERVER_ID);
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    "keeps display-only cached history under a live event (synced=%s)",
    async (synced) => {
      useSessionStore.getState().initializeSession(SERVER_ID, null);
      const { cache, database, holdRead } = createSqliteCache();
      cache.setHosts([SERVER_ID]);
      cache.commitTimeline(SERVER_ID, AGENT_ID, {
        ...cachedTimeline(),
        items: [item("earlier", "earlier", 1), ...cachedTimeline().items],
        range: null,
      });
      await cache.flush();
      holdRead(async () => {
        if (synced) applySynced(AGENT_ID, 8);
        else
          useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
            head: [item("cached", "cached", 4), item("live", "live", 5)],
          });
      });
      const replica = createTimelineReplica({
        serverId: SERVER_ID,
        storage: cache,
        prepareAgent: async () => {},
      });
      await replica.prepare(AGENT_ID);
      const session = useSessionStore.getState().sessions[SERVER_ID];
      const timeline = selectAgentTimelineState(session, AGENT_ID);
      expect(timeline.status).toBe(synced ? "synced" : "painted");
      expect([
        ...(timeline.status === "cold" ? [] : timeline.items),
        ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
      ]).toEqual(
        synced
          ? [item(`network-${AGENT_ID}`, "network", 8)]
          : [item("earlier", "earlier", 1), item("cached", "cached", 4), item("live", "live", 5)],
      );
      expect(replica.readCursor(AGENT_ID)).toBeUndefined();
      database.close();
    },
  );

  it("starts the timeline disk read while agent preparation is pending", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const { cache, database, holdRead } = createSqliteCache();
    cache.setHosts([SERVER_ID]);
    cache.commitTimeline(SERVER_ID, AGENT_ID, cachedTimeline());
    await cache.flush();
    let readStarted = false;
    let release!: () => void;
    const agentReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    holdRead(async () => {
      readStarted = true;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: cache,
      prepareAgent: () => agentReady,
    });
    const preparation = replica.prepare(AGENT_ID);
    try {
      await expect.poll(() => readStarted, { timeout: 500 }).toBe(true);
    } finally {
      release();
      await preparation;
      database.close();
    }
  });
});

describe("timeline replica preparation edge cases", () => {
  function paint(items: StreamItem[]): void {
    useSessionStore.getState().applyAgentTimelineResponseState(SERVER_ID, AGENT_ID, {
      items,
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: false,
      acknowledgedClientMessageIds: [],
    });
  }

  function timelineState() {
    return selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID);
  }

  it("does not read the cache for an already synchronized chat or persist a cold one", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const reads: string[] = [];
    const commits: string[] = [];
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: async (_serverId, agentId) => {
          reads.push(agentId);
          return undefined;
        },
        commitTimeline: (_serverId, agentId) => commits.push(agentId),
      },
      prepareAgent: async () => undefined,
    });

    replica.timelineUpdated("cold-agent");
    applySynced(AGENT_ID, 3);
    await replica.prepare(AGENT_ID);

    expect(reads).toEqual([]);
    expect(commits).toEqual([]);
  });

  it("keeps live rows that already cover a display-only cache of an unchanged painted chat", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    paint([item("live", "live", 1)]);
    const cached = {
      agentId: AGENT_ID,
      items: [item("cached", "cached", 1)],
      range: null,
      hasOlder: false,
    };
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline: async () => cached, commitTimeline: () => undefined },
      prepareAgent: async () => undefined,
    });

    await replica.prepare(AGENT_ID);

    const state = timelineState();
    expect(state.status).toBe("painted");
    expect(state.status !== "cold" && state.items.map((entry) => entry.id)).toEqual(["live"]);
    expect(replica.readRange(AGENT_ID)).toBeUndefined();
  });

  it.each([
    ["the painted rows changed", true],
    ["a cold chat was painted", false],
  ])("drops display-only cached rows when %s during the read", async (_case, paintedBefore) => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    if (paintedBefore) paint([item("before", "before", 1)]);
    const cached = {
      agentId: AGENT_ID,
      items: [item("cached", "cached", 1)],
      range: null,
      hasOlder: false,
    };
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: async () => {
          paint([item("during", "during", 2)]);
          return cached;
        },
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    await replica.prepare(AGENT_ID);

    const state = timelineState();
    expect(state.status !== "cold" && state.items.map((entry) => entry.id)).toEqual(["during"]);
  });
});

describe("scheduled live stream commits", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("commits queued live events on the next frame or timer, whichever comes first", async () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      frames.push(callback),
    );
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    applySynced(AGENT_ID, 8);
    const commits: string[] = [];
    const owner = createOwner({
      readTimeline: async () => undefined,
      commitTimeline: (_serverId, agentId) => commits.push(agentId),
    });

    owner.flushStreamAgent(AGENT_ID);
    expect(commits).toEqual([]);
    owner.enqueueStreamEvent(AGENT_ID, {
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: "scheduled", messageId: "scheduled" },
      } as AgentStreamEventPayload,
      seq: 9,
      epoch: "epoch-1",
      timestamp: new Date("2026-08-26T10:00:01.000Z"),
    });
    expect(commits).toEqual([]);

    await vi.runOnlyPendingTimersAsync(); // virtual time
    frames.forEach((frame) => frame(0));

    expect(commits).toEqual([AGENT_ID]);
    expect(
      useSessionStore.getState().sessions[SERVER_ID]?.agentStreamHead.get(AGENT_ID) ??
        useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get(AGENT_ID),
    ).toEqual(expect.arrayContaining([expect.objectContaining({ text: "scheduled" })]));
    owner.dispose();
  });
});
