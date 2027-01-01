import { afterEach, describe, expect, it } from "vitest";

import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { WorkspaceDescriptorPayload } from "@ait/protocol/messages";

import {
  normalizeWorkspaceDescriptor,
  selectAgentTurnPresentation,
  selectAgentTimelineState,
  selectTypedPrompts,
  useSessionStore,
  type Agent,
  type WorkspaceDescriptor,
} from "./session-store";
import { hydrateStreamState, type StreamItem } from "../types/stream";
import { reduceTurnLiveness, type TurnLivenessTransition } from "@/timeline/turn-liveness";

function createTestAgent(agentId: string): Agent {
  return {
    serverId: "test-server",
    id: agentId,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastUserMessageAt: null,
    lastActivityAt: new Date(0),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

function applyTestTurn(
  serverId: string,
  agentId: string,
  transition: TurnLivenessTransition | readonly TurnLivenessTransition[],
): void {
  useSessionStore.getState().setAgents(serverId, (agents) => {
    const agent = agents.get(agentId) ?? createTestAgent(agentId);
    const transitions = Array.isArray(transition) ? transition : [transition];
    const turn = transitions.reduce(reduceTurnLiveness, agent.turn);
    const next = new Map(agents);
    next.set(agentId, { ...agent, status: turn.phase === "open" ? "running" : "idle", turn });
    return next;
  });
}

function createWorkspace(
  input: Partial<WorkspaceDescriptor> & Pick<WorkspaceDescriptor, "id">,
): WorkspaceDescriptor {
  return {
    id: input.id,
    projectId: input.projectId ?? "project-1",
    projectDisplayName: input.projectDisplayName ?? "Project 1",
    projectCustomName: input.projectCustomName ?? null,
    projectRootPath: input.projectRootPath ?? "/repo",
    workspaceDirectory: input.workspaceDirectory ?? "/repo",
    projectKind: input.projectKind ?? "git",
    workspaceKind: input.workspaceKind ?? "local_checkout",
    name: input.name ?? "main",
    status: input.status ?? "done",
    statusEnteredAt: input.statusEnteredAt ?? null,
    archivingAt: input.archivingAt ?? null,
    diffStat: input.diffStat ?? null,
    scripts: input.scripts ?? [],
  };
}

afterEach(() => {
  useSessionStore.getState().clearSession("test-server");
});

function initializeTestSession(): void {
  useSessionStore.getState().initializeSession("test-server", null as unknown as DaemonClient);
}

function getTestSessionReferences() {
  const state = useSessionStore.getState();
  const session = state.sessions["test-server"];
  if (!session) {
    throw new Error("test session is not initialized");
  }
  return {
    sessions: state.sessions,
    session,
    workspaces: session.workspaces,
  };
}

function submittedMessage(clientMessageId: string): Extract<StreamItem, { kind: "user_message" }> {
  return {
    kind: "user_message",
    id: clientMessageId,
    clientMessageId,
    text: clientMessageId,
    timestamp: new Date("2026-07-31T10:00:00.000Z"),
  };
}

function hasSubmittedMessage(items: readonly StreamItem[] | undefined, clientMessageId: string) {
  return items?.some(
    (item) => item.kind === "user_message" && item.clientMessageId === clientMessageId,
  );
}

function permutations<T>(values: readonly T[]): T[][] {
  if (values.length === 0) return [[]];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map((suffix) =>
      [value].concat(suffix),
    ),
  );
}

function taskTexts(tasks: ReadonlyArray<{ text: string }>): string[] {
  return tasks.map((task) => task.text);
}

describe("agent task state", () => {
  it("notifies the task subscriber only when its task snapshot changes", () => {
    initializeTestSession();
    const snapshots: string[][] = [];
    const unsubscribe = useSessionStore.subscribe(
      (state) => state.sessions["test-server"]?.agentTasks.get("agent-1") ?? [],
      (tasks) => snapshots.push(taskTexts(tasks)),
    );

    const tasks = [{ id: "1", text: "Inspect", status: "pending" as const, completed: false }];
    useSessionStore
      .getState()
      .setAgentStreamState("test-server", "agent-1", { taskSnapshot: tasks });
    useSessionStore.getState().setFocusedTerminalId("test-server", "terminal-1");
    useSessionStore
      .getState()
      .setAgentStreamState("test-server", "agent-1", { taskSnapshot: [...tasks] });
    useSessionStore.getState().setAgentStreamState("test-server", "agent-1", {
      taskSnapshot: [{ ...tasks[0], status: "completed", completed: true }],
    });
    unsubscribe();

    expect(snapshots).toEqual([["Inspect"], ["Inspect"]]);
  });

  it("restores the latest task snapshot from an authoritative timeline", () => {
    initializeTestSession();
    const todo: StreamItem = {
      kind: "todo_list",
      id: "todo-1",
      provider: "codex",
      timestamp: new Date("2026-08-11T10:00:00.000Z"),
      activity: { type: "started", task: "Verify" },
      items: [{ text: "Verify", status: "in_progress", completed: false }],
    };

    useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [todo],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    expect(useSessionStore.getState().sessions["test-server"]?.agentTasks.get("agent-1")).toEqual(
      todo.items,
    );
  });

  describe("window replacement without a todo row", () => {
    const tasks = [{ text: "Verify", status: "in_progress" as const, completed: false }];

    function seedTasks(): void {
      initializeTestSession();
      useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
        items: [],
        head: [],
        range: { epoch: "epoch-1", startSeq: 1, endSeq: 10 },
        older: "unchanged",
        newer: false,
        synchronized: true,
        acknowledgedClientMessageIds: [],
      });
      useSessionStore
        .getState()
        .setAgentStreamState("test-server", "agent-1", { taskSnapshot: tasks });
    }

    function applyWindow(input: {
      epoch: string;
      older: "available" | "none" | "unchanged";
      items?: StreamItem[];
      newer?: boolean;
    }): void {
      useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
        items: input.items ?? [],
        head: [],
        range: { epoch: input.epoch, startSeq: 51, endSeq: 90 },
        older: input.older,
        newer: input.newer ?? false,
        synchronized: true,
        acknowledgedClientMessageIds: [],
      });
    }

    const currentTasks = () =>
      useSessionStore.getState().sessions["test-server"]?.agentTasks.get("agent-1");

    it("keeps tasks when the window starts after the history that held them", () => {
      seedTasks();
      applyWindow({ epoch: "epoch-1", older: "available" });
      expect(currentTasks()).toEqual(tasks);
    });

    it("clears tasks when the window reaches the start of history", () => {
      seedTasks();
      applyWindow({ epoch: "epoch-1", older: "none" });
      expect(currentTasks()).toBeUndefined();
    });

    it("clears tasks when the epoch changed", () => {
      seedTasks();
      applyWindow({ epoch: "epoch-2", older: "available" });
      expect(currentTasks()).toBeUndefined();
    });

    it("honors an explicitly empty todo row in the window", () => {
      seedTasks();
      const emptyTodo: StreamItem = {
        kind: "todo_list",
        id: "todo-empty",
        provider: "codex",
        timestamp: new Date("2026-08-11T10:00:00.000Z"),
        activity: { type: "started", task: "Verify" },
        items: [],
      };
      applyWindow({ epoch: "epoch-1", older: "available", items: [emptyTodo] });
      expect(currentTasks()).toBeUndefined();
    });

    it("clears tasks from an empty canonical snapshot hydrated in a partial latest page", () => {
      seedTasks();
      const items = hydrateStreamState(
        [
          {
            event: { type: "timeline", provider: "codex", item: { type: "todo", items: [] } },
            timestamp: new Date("2026-08-11T10:00:00.000Z"),
            timelineCursor: { epoch: "epoch-1", seq: 90 },
          },
        ],
        { source: "canonical" },
      );

      applyWindow({ epoch: "epoch-1", older: "available", items });

      expect(currentTasks()).toBeUndefined();
    });

    it.each([false, true])(
      "keeps live tasks while browsing an older snapshot (empty: %s)",
      (empty) => {
        seedTasks();
        const items = hydrateStreamState(
          [
            {
              event: {
                type: "timeline",
                provider: "codex",
                item: {
                  type: "todo",
                  items: empty ? [] : [{ text: "Old task", completed: false }],
                },
              },
              timestamp: new Date("2026-08-10T10:00:00.000Z"),
            },
          ],
          { source: "canonical" },
        );

        applyWindow({ epoch: "epoch-1", older: "none", newer: true, items });

        expect(currentTasks()).toEqual(tasks);
      },
    );

    it("does not infer current tasks from an older window without a known snapshot", () => {
      initializeTestSession();
      const items = hydrateStreamState(
        [
          {
            event: {
              type: "timeline",
              provider: "codex",
              item: { type: "todo", items: [{ text: "Old task", completed: false }] },
            },
            timestamp: new Date("2026-08-10T10:00:00.000Z"),
          },
        ],
        { source: "canonical" },
      );

      applyWindow({ epoch: "epoch-1", older: "none", newer: true, items });

      expect(currentTasks()).toBeUndefined();
    });

    it("invalidates live tasks when an older window belongs to a replacement epoch", () => {
      seedTasks();

      applyWindow({ epoch: "epoch-2", older: "available", newer: true });

      expect(currentTasks()).toBeUndefined();
    });
  });
});

describe("agent timeline state", () => {
  it("commits canonical items, range, and older availability as one synced state", () => {
    initializeTestSession();
    const items: StreamItem[] = [
      {
        kind: "assistant_message",
        id: "canonical-row",
        text: "canonical",
        timestamp: new Date("2026-07-27T10:00:00.000Z"),
      },
    ];

    useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
      items,
      head: [],
      range: { epoch: "epoch-1", startSeq: 51, endSeq: 100 },
      older: "available",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions["test-server"], "agent-1"),
    ).toEqual({
      status: "synced",
      items,
      range: { epoch: "epoch-1", startSeq: 51, endSeq: 100 },
      older: "available",
      newer: "none",
    });
  });

  it("represents an empty authoritative timeline without inventing a range", () => {
    initializeTestSession();
    useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions["test-server"], "agent-1"),
    ).toEqual({ status: "synced", items: [], range: null, older: "none", newer: "none" });
  });

  it("preserves older availability when an applied response leaves it unchanged", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    store.applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [],
      head: [],
      range: { epoch: "epoch-1", startSeq: 200, endSeq: 240 },
      older: "available",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    store.applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [],
      head: [],
      range: { epoch: "epoch-1", startSeq: 200, endSeq: 240 },
      older: "unchanged",
      newer: false,
      synchronized: false,
      acknowledgedClientMessageIds: [],
    });

    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions["test-server"], "agent-1"),
    ).toEqual({
      status: "synced",
      items: [],
      range: { epoch: "epoch-1", startSeq: 200, endSeq: 240 },
      older: "available",
      newer: "none",
    });
  });

  it("stores turn liveness transitions without duplicating their policy", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    applyTestTurn("test-server", "agent-1", {
      type: "snapshot",
      activeTurn: { turnId: "turn-1", startedAt: null },
    });
    expect(store.getSession("test-server")?.agents.get("agent-1")?.turn).toEqual({
      phase: "open",
      turnId: "turn-1",
      startedAt: null,
      cancellationRequestId: null,
    });

    applyTestTurn("test-server", "agent-1", {
      type: "snapshot",
      activeTurn: null,
    });
    expect(store.getSession("test-server")?.agents.get("agent-1")?.turn).toEqual({
      phase: "idle",
      cancellationRequestId: null,
    });
  });
});

describe("message submission ordering", () => {
  const agentId = "agent-1";
  const clientMessageId = "client-1";
  const startedAt = new Date("2026-07-31T10:00:01.000Z");
  const steps = [
    "accept",
    "canonical-row",
    "stream-open",
    "snapshot-idle",
    "snapshot-open",
    "stream-close",
  ] as const;

  function applyStep(step: (typeof steps)[number]): void {
    const store = useSessionStore.getState();
    if (step === "accept") {
      store.acceptAgentMessageSubmission("test-server", agentId, clientMessageId);
      return;
    }
    if (step === "canonical-row") {
      store.setAgentStreamState("test-server", agentId, {
        acknowledgedClientMessageIds: [clientMessageId],
      });
      return;
    }
    if (step === "stream-open") {
      applyTestTurn("test-server", agentId, {
        type: "stream_open",
        turn: { turnId: "turn-1", startedAt },
      });
      return;
    }
    if (step === "snapshot-open") {
      applyTestTurn("test-server", agentId, {
        type: "snapshot",
        activeTurn: { turnId: "turn-1", startedAt },
      });
      return;
    }
    if (step === "snapshot-idle") {
      applyTestTurn("test-server", agentId, {
        type: "snapshot",
        activeTurn: null,
      });
      return;
    }
    applyTestTurn("test-server", agentId, {
      type: "stream_close",
      turnId: "turn-1",
    });
  }

  it("keeps every ordering active until its canonical row and settles at quiescence", () => {
    const continuityViolations: string[] = [];
    const settlementViolations: string[] = [];

    for (const ordering of permutations(steps)) {
      useSessionStore.getState().clearSession("test-server");
      initializeTestSession();
      useSessionStore
        .getState()
        .beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
      let canonicalObserved = false;

      for (const step of ordering) {
        applyStep(step);
        canonicalObserved ||= step === "canonical-row";
        const presentation = selectAgentTurnPresentation(
          useSessionStore.getState().sessions["test-server"],
          agentId,
        );
        if (!canonicalObserved && !presentation.isActive) {
          continuityViolations.push(`${ordering.join(" → ")}: inactive after ${step}`);
        }
      }

      const store = useSessionStore.getState();
      store.acceptAgentMessageSubmission("test-server", agentId, clientMessageId);
      store.setAgentStreamState("test-server", agentId, {
        acknowledgedClientMessageIds: [clientMessageId],
      });
      applyTestTurn("test-server", agentId, [
        { type: "stream_close", turnId: "turn-1" },
        { type: "snapshot", activeTurn: null },
      ]);
      const settled = selectAgentTurnPresentation(
        useSessionStore.getState().sessions["test-server"],
        agentId,
      );
      if (settled.isActive) settlementViolations.push(ordering.join(" → "));
    }

    expect({ continuityViolations, settlementViolations }).toEqual({
      continuityViolations: [],
      settlementViolations: [],
    });
  });

  it("publishes the optimistic row and active presentation in one store notification", () => {
    initializeTestSession();
    const notifications: Array<{ hasOptimisticRow: boolean; isActive: boolean }> = [];
    const unsubscribe = useSessionStore.subscribe((state) => {
      const session = state.sessions["test-server"];
      notifications.push({
        hasOptimisticRow:
          hasSubmittedMessage(session?.agentStreamTail.get(agentId), clientMessageId) === true,
        isActive: selectAgentTurnPresentation(session, agentId).isActive,
      });
    });

    useSessionStore
      .getState()
      .beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
    unsubscribe();

    expect(notifications).toEqual([{ hasOptimisticRow: true, isActive: true }]);
  });

  it("keeps another unacknowledged submission active after one row is acknowledged", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    store.beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
    store.beginAgentMessageSubmission("test-server", agentId, submittedMessage("client-2"));
    store.acceptAgentMessageSubmission("test-server", agentId, clientMessageId);
    store.setAgentStreamState("test-server", agentId, {
      acknowledgedClientMessageIds: [clientMessageId],
    });

    expect(
      selectAgentTurnPresentation(useSessionStore.getState().sessions["test-server"], agentId)
        .isActive,
    ).toBe(true);
  });

  it("reconciles a created-agent row without creating a submission transaction", () => {
    initializeTestSession();
    const message = submittedMessage(clientMessageId);

    const handedOff = useSessionStore
      .getState()
      .handoffCreatedAgentUserMessage("test-server", agentId, message);

    const session = useSessionStore.getState().sessions["test-server"];
    expect({
      handedOff,
      tail: session?.agentStreamTail.get(agentId),
      head: session?.agentStreamHead.get(agentId) ?? [],
      submissions: session?.messageSubmissions.get(agentId) ?? [],
    }).toEqual({
      handedOff: true,
      tail: [message],
      head: [],
      submissions: [],
    });
  });
});

describe("normalizeWorkspaceDescriptor", () => {
  it("normalizes workspace scripts and invalid activity timestamps", () => {
    const scripts = [
      {
        scriptName: "web",
        type: "service" as const,
        hostname: "web.paseo.localhost",
        port: 3000,
        lifecycle: "running" as const,
        health: "healthy" as const,
        exitCode: null,
        terminalId: null,
      },
    ];
    const workspace = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      archivingAt: null,
      status: "running",
      statusEnteredAt: null,
      activityAt: "not-a-date",
      diffStat: null,
      scripts,
    });

    expect(workspace.scripts).toEqual([
      {
        scriptName: "web",
        type: "service",
        hostname: "web.paseo.localhost",
        port: 3000,
        lifecycle: "running",
        health: "healthy",
        exitCode: null,
        terminalId: null,
      },
    ]);
    expect(workspace.scripts).not.toBe(scripts);
  });

  it("canonicalizes the workspace directory and treats a blank one as empty", () => {
    const canonical = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo/app/",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
    });
    expect(canonical.workspaceDirectory).toBe("/repo/app");

    const blank = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "   ",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
    });
    expect(blank.workspaceDirectory).toBe("");
  });

  it("defaults missing scripts to an empty array", () => {
    const payload = {
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
    } as WorkspaceDescriptorPayload;

    const workspace = normalizeWorkspaceDescriptor(payload);

    expect(workspace.scripts).toEqual([]);
  });

  it("defaults missing archivingAt to null", () => {
    const payload = {
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "done",
      activityAt: null,
      diffStat: null,
      scripts: [],
    } as unknown as WorkspaceDescriptorPayload;

    const workspace = normalizeWorkspaceDescriptor(payload);

    expect(workspace.archivingAt).toBeNull();
  });

  it("normalizes statusEnteredAt strings to Date and missing or null values to null", () => {
    const basePayload = {
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "running",
      activityAt: null,
      diffStat: null,
      scripts: [],
    } satisfies Omit<WorkspaceDescriptorPayload, "statusEnteredAt" | "archivingAt">;

    const withString = normalizeWorkspaceDescriptor({
      ...basePayload,
      archivingAt: null,
      statusEnteredAt: "2026-05-12T09:30:00.000Z",
    });
    const withNull = normalizeWorkspaceDescriptor({
      ...basePayload,
      archivingAt: null,
      statusEnteredAt: null,
    });
    const missing = normalizeWorkspaceDescriptor({
      ...basePayload,
      archivingAt: null,
    } as unknown as WorkspaceDescriptorPayload);

    expect(withString.statusEnteredAt).toEqual(new Date("2026-05-12T09:30:00.000Z"));
    expect(withNull.statusEnteredAt).toBeNull();
    expect(missing.statusEnteredAt).toBeNull();
  });

  it("preserves project placement from workspace descriptor payloads", () => {
    const workspace = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "remote:github.com/acme/app",
      projectDisplayName: "acme/app",
      projectRootPath: "/repo/app",
      workspaceDirectory: "/repo/app",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
      project: {
        projectKey: "remote:github.com/acme/app",
        projectName: "acme/app",
        checkout: {
          cwd: "/repo/app",
          isGit: true,
          currentBranch: "main",
          remoteUrl: "https://github.com/acme/app.git",
          worktreeRoot: "/repo/app",
          isManagedWorktree: false,
          mainRepoRoot: null,
        },
      },
    });

    expect(workspace.project).toEqual({
      projectKey: "remote:github.com/acme/app",
      projectName: "acme/app",
      checkout: {
        cwd: "/repo/app",
        isGit: true,
        currentBranch: "main",
        remoteUrl: "https://github.com/acme/app.git",
        worktreeRoot: "/repo/app",
        isManagedWorktree: false,
        mainRepoRoot: null,
      },
    });
  });
});

describe("mergeWorkspaces", () => {
  it("preserves scripts on merged workspace entries", () => {
    const store = useSessionStore.getState();
    store.initializeSession("test-server", null as unknown as DaemonClient);
    store.setWorkspaces(
      "test-server",
      new Map([["/repo/main", createWorkspace({ id: "/repo/main", scripts: [] })]]),
    );

    store.mergeWorkspaces("test-server", [
      createWorkspace({
        id: "/repo/main",
        scripts: [
          {
            scriptName: "web",
            type: "service",
            hostname: "web.paseo.localhost",
            port: 3000,
            lifecycle: "running",
            health: "healthy",
            exitCode: null,
            terminalId: null,
          },
        ],
      }),
    ]);

    expect(store.getSession("test-server")?.workspaces.get("/repo/main")?.scripts).toEqual([
      {
        scriptName: "web",
        type: "service",
        hostname: "web.paseo.localhost",
        port: 3000,
        lifecycle: "running",
        health: "healthy",
        exitCode: null,
        terminalId: null,
      },
    ]);
  });

  it("preserves identity when merging content-equal workspace descriptors", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({ id: "/repo/main" });

    store.mergeWorkspaces("test-server", [workspace]);
    const first = getTestSessionReferences();

    store.mergeWorkspaces("test-server", [{ ...workspace, scripts: [...workspace.scripts] }]);
    const second = getTestSessionReferences();

    expect(second.sessions).toBe(first.sessions);
    expect(second.session).toBe(first.session);
    expect(second.workspaces).toBe(first.workspaces);
    expect(second.workspaces.get("/repo/main")).toBe(first.workspaces.get("/repo/main"));
  });

  it("preserves unaffected workspace entry identity when one workspace changes", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspaceA = createWorkspace({ id: "/repo/a", name: "main" });
    const workspaceB = createWorkspace({ id: "/repo/b", name: "feature" });

    store.mergeWorkspaces("test-server", [workspaceA, workspaceB]);
    const before = getTestSessionReferences();
    const beforeA = before.workspaces.get("/repo/a");
    const beforeB = before.workspaces.get("/repo/b");

    store.mergeWorkspaces("test-server", [{ ...workspaceA, status: "running" }]);
    const after = getTestSessionReferences();

    expect(after.sessions).not.toBe(before.sessions);
    expect(after.session).not.toBe(before.session);
    expect(after.workspaces).not.toBe(before.workspaces);
    expect(after.workspaces.get("/repo/a")).not.toBe(beforeA);
    expect(after.workspaces.get("/repo/b")).toBe(beforeB);
  });

  it("uses incoming null diff stat as authoritative", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({
      id: "/repo/main",
      diffStat: { additions: 2, deletions: 1 },
    });
    store.mergeWorkspaces("test-server", [workspace]);
    const before = getTestSessionReferences();

    store.mergeWorkspaces("test-server", [{ ...workspace, diffStat: null }]);
    const after = getTestSessionReferences();

    expect(after.sessions).not.toBe(before.sessions);
    expect(after.session).not.toBe(before.session);
    expect(after.workspaces).not.toBe(before.workspaces);
    expect(after.workspaces.get(workspace.id)?.diffStat).toBeNull();
  });
});

describe("setWorkspaces", () => {
  it("preserves identity when replacing workspaces with content-equal entries", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({ id: "/repo/main" });
    store.setWorkspaces("test-server", new Map([[workspace.id, workspace]]));
    const before = getTestSessionReferences();

    store.setWorkspaces(
      "test-server",
      new Map([[workspace.id, { ...workspace, scripts: [...workspace.scripts] }]]),
    );
    const after = getTestSessionReferences();

    expect(after.sessions).toBe(before.sessions);
    expect(after.session).toBe(before.session);
    expect(after.workspaces).toBe(before.workspaces);
    expect(after.workspaces.get(workspace.id)).toBe(before.workspaces.get(workspace.id));
  });
});

describe("removeWorkspace", () => {
  it("preserves identity when removing a missing workspace", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({ id: "/repo/main" });
    store.setWorkspaces("test-server", new Map([[workspace.id, workspace]]));
    const before = getTestSessionReferences();

    store.removeWorkspace("test-server", "/repo/missing");
    const after = getTestSessionReferences();

    expect(after.sessions).toBe(before.sessions);
    expect(after.session).toBe(before.session);
    expect(after.workspaces).toBe(before.workspaces);
  });
});

describe("session store actions without a matching session", () => {
  const missing = "missing-server";
  const message = submittedMessage("client-x");
  const timelineResponse = {
    items: [],
    head: [],
    range: null,
    older: "none" as const,
    newer: false,
    synchronized: true,
    acknowledgedClientMessageIds: [],
  };

  it.each<[string, () => unknown]>([
    [
      "updating the client",
      () =>
        useSessionStore.getState().updateSessionClient(missing, null as unknown as DaemonClient),
    ],
    [
      "updating server info",
      () =>
        useSessionStore
          .getState()
          .updateSessionServerInfo(missing, { serverId: missing, hostname: "h", version: "1" }),
    ],
    [
      "setting stream state",
      () => useSessionStore.getState().setAgentStreamState(missing, "a", { tail: [] }),
    ],
    [
      "beginning a submission",
      () => useSessionStore.getState().beginAgentMessageSubmission(missing, "a", message),
    ],
    [
      "rejecting a submission",
      () => useSessionStore.getState().rejectAgentMessageSubmission(missing, "a", "client-x"),
    ],
    ["clearing a stream head", () => useSessionStore.getState().clearAgentStreamHead(missing, "a")],
    [
      "bumping the history generation",
      () => useSessionStore.getState().bumpHistorySyncGeneration(missing),
    ],
    [
      "marking history synchronized",
      () => useSessionStore.getState().markAgentHistorySynchronized(missing, "a"),
    ],
    [
      "marking history authoritative",
      () => useSessionStore.getState().setAgentAuthoritativeHistoryApplied(missing, "a", true),
    ],
    [
      "applying a timeline response",
      () =>
        useSessionStore.getState().applyAgentTimelineResponseState(missing, "a", timelineResponse),
    ],
    ["setting agents", () => useSessionStore.getState().setAgents(missing, new Map())],
    ["setting workspaces", () => useSessionStore.getState().setWorkspaces(missing, new Map())],
    ["setting projects", () => useSessionStore.getState().setProjects(missing, [])],
    ["merging no workspaces", () => useSessionStore.getState().mergeWorkspaces("test-server", [])],
  ])("leaves the store unchanged when %s", (_case, act) => {
    initializeTestSession();
    const before = useSessionStore.getState();

    act();

    expect(useSessionStore.getState()).toBe(before);
  });

  it("reports an unknown rejection for a server without a session", () => {
    expect(useSessionStore.getState().rejectAgentMessageSubmission(missing, "a", "client-x")).toBe(
      "unknown",
    );
  });
});

describe("session store change detection", () => {
  it("keeps the store when server info and agent activity are unchanged", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    const info = { serverId: "test-server", hostname: " host ", version: "1.0.0" };
    store.updateSessionServerInfo("test-server", info);
    const afterFirst = useSessionStore.getState();

    store.updateSessionServerInfo("test-server", { ...info, hostname: "host" });
    store.setAgentLastActivityBatch(afterFirst.agentLastActivity);
    store.setWorkspaces("test-server", (workspaces) => workspaces);

    expect(useSessionStore.getState()).toBe(afterFirst);
    expect(afterFirst.sessions["test-server"]?.serverInfo?.hostname).toBe("host");
  });

  it("has no typed prompts without a session", () => {
    expect(selectTypedPrompts(undefined, "agent-1")).toEqual([]);
  });

  it("requires a client identity to begin a submission", () => {
    initializeTestSession();
    const { clientMessageId: _omitted, ...anonymous } = submittedMessage("client-1");

    expect(() =>
      useSessionStore
        .getState()
        .beginAgentMessageSubmission("test-server", "agent-1", anonymous as never),
    ).toThrow("Beginning a message submission requires client identity");
  });

  it("does not hand off the same created-agent row twice", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    const message = submittedMessage("client-1");
    store.handoffCreatedAgentUserMessage("test-server", "agent-1", message);
    const before = useSessionStore.getState();

    expect(store.handoffCreatedAgentUserMessage("test-server", "agent-1", message)).toBe(false);
    expect(useSessionStore.getState()).toBe(before);
  });

  it("clears a buffered stream head", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    store.applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [],
      head: [submittedMessage("client-1")],
      range: null,
      older: "none",
      newer: false,
      synchronized: false,
      acknowledgedClientMessageIds: [],
    });
    expect(useSessionStore.getState().sessions["test-server"]?.agentStreamHead.has("agent-1")).toBe(
      true,
    );

    store.clearAgentStreamHead("test-server", "agent-1");

    expect(useSessionStore.getState().sessions["test-server"]?.agentStreamHead.has("agent-1")).toBe(
      false,
    );
  });
});

describe("message submission rejection and canonical observation", () => {
  const agentId = "agent-1";

  function session() {
    return useSessionStore.getState().sessions["test-server"]!;
  }

  it("removes the optimistic row of a rejected submission and keeps the others", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    store.beginAgentMessageSubmission("test-server", agentId, submittedMessage("client-1"));
    store.beginAgentMessageSubmission("test-server", agentId, submittedMessage("client-2"));

    expect(store.rejectAgentMessageSubmission("test-server", agentId, "client-1")).toBe("rejected");

    expect(hasSubmittedMessage(session().agentStreamTail.get(agentId), "client-1")).toBe(false);
    expect(hasSubmittedMessage(session().agentStreamTail.get(agentId), "client-2")).toBe(true);
    expect(
      session()
        .messageSubmissions.get(agentId)
        ?.map((s) => s.clientMessageId),
    ).toEqual(["client-2"]);
  });

  it("keeps the row of a submission the provider already acknowledged", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    store.beginAgentMessageSubmission("test-server", agentId, submittedMessage("client-1"));
    store.setAgentStreamState("test-server", agentId, {
      acknowledgedClientMessageIds: ["client-1"],
    });

    expect(store.rejectAgentMessageSubmission("test-server", agentId, "client-1")).toBe("accepted");
    const before = useSessionStore.getState();
    expect(store.rejectAgentMessageSubmission("test-server", agentId, "client-1")).toBe("unknown");

    expect(useSessionStore.getState()).toBe(before);
    expect(hasSubmittedMessage(session().agentStreamTail.get(agentId), "client-1")).toBe(true);
    expect(session().messageSubmissions.has(agentId)).toBe(false);
  });

  it.each([
    [["client-1"], []],
    [["client-1", "client-2"], ["client-2"]],
  ])("settles submissions %j acknowledged by a canonical timeline response", (begun, remaining) => {
    initializeTestSession();
    const store = useSessionStore.getState();
    for (const clientMessageId of begun) {
      store.beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
      store.acceptAgentMessageSubmission("test-server", agentId, clientMessageId);
    }

    store.applyAgentTimelineResponseState("test-server", agentId, {
      items: [submittedMessage("client-1")],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: ["client-1"],
    });

    expect(
      session()
        .messageSubmissions.get(agentId)
        ?.map((s) => s.clientMessageId) ?? [],
    ).toEqual(remaining);
  });
});
