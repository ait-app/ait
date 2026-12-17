import { DatabaseSync } from "node:sqlite";
import { ReplicaCache } from "@/runtime/replica-cache";
import {
  createSqliteReplicaRowStore,
  type ReplicaSqliteConnection,
  type SqliteValue,
} from "@/runtime/replica-cache/row-store-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient, WorkspaceLabelListPayload } from "@ait/client/internal/daemon-client";
import { parseServerInfoStatusPayload, type SessionOutboundMessage } from "@ait/protocol/messages";
import {
  normalizeProjectDescriptor,
  normalizeWorkspaceDescriptor,
  selectAgentTurnPresentation,
  useSessionStore,
} from "@/stores/session-store";
import { cancelComposerAgent } from "@/composer/actions";
import { normalizeAgentSnapshot, projectAgentSnapshot } from "@/utils/agent-snapshots";
import {
  selectWorkspaceDirectoryServerIds,
  selectWorkspaceStructureProjects,
} from "@/stores/session-store-hooks/selectors";
import { buildSidebarWorkspacePlacementModel } from "@/hooks/sidebar-workspaces-view-model";
import { serverInfo } from "@ait/client/internal/protocol/messages";
import { object } from "@ait/client/internal/protocol/types";
import { useWorkspaceLabels } from "@/workspace-labels";
import type { DirectoryReplicaMutation } from "@/runtime/replica-cache";
import {
  DirectoryRefreshSupersededError,
  DirectorySync,
  type DirectoryCheckpointStorage,
} from "./index";

import { subscriptionFixture } from "../subscription-fixture";
import { createInitDeferred, getInitKey } from "@/utils/agent-initialization";

type WorkspaceFetchResult = Awaited<ReturnType<DaemonClient["fetchWorkspaces"]>>;
type ProjectListResult = Awaited<ReturnType<DaemonClient["listProjects"]>>;
type AgentFetchResult = Awaited<ReturnType<DaemonClient["fetchAgents"]>>;
type WorkspaceTargetResult = Awaited<ReturnType<DaemonClient["getWorkspace"]>>;

class FakeDirectoryClient {
  supportsWorkspaceLabels = false;
  supportsWorkspaceTargetRead = false;
  getWorkspaceCalls = 0;
  getWorkspaceResult: WorkspaceTargetResult | null = null;
  private pendingWorkspaceTarget: Promise<WorkspaceTargetResult> | null = null;
  listWorkspaceLabelsCalls = 0;
  fetchAgentsCalls = 0;
  lastAgentOptions: unknown;
  fetchWorkspacesCalls = 0;
  lastWorkspaceOptions: unknown;
  listProjectsCalls = 0;
  lastProjectOptions: unknown;
  projectResult: ProjectListResult | null = null;
  private pendingAgentFetch: Promise<AgentFetchResult> | null = null;
  private pendingWorkspaceFetch: Promise<WorkspaceFetchResult> | null = null;
  private pendingProjectFetch: Promise<ProjectListResult> | null = null;
  private readonly handlers = new Map<
    SessionOutboundMessage["type"],
    Set<(message: SessionOutboundMessage) => void>
  >();

  on<TType extends SessionOutboundMessage["type"]>(
    type: TType,
    handler: (message: Extract<SessionOutboundMessage, { type: TType }>) => void,
  ): () => void {
    const handlers = this.handlers.get(type) ?? new Set();
    const registered = handler as unknown as (message: SessionOutboundMessage) => void;
    handlers.add(registered);
    this.handlers.set(type, handlers);
    return () => handlers.delete(registered);
  }

  emit<TType extends SessionOutboundMessage["type"]>(
    message: Extract<SessionOutboundMessage, { type: TType }>,
  ): void {
    for (const handler of this.handlers.get(message.type) ?? []) handler(message);
  }

  holdWorkspaceFetch(): (result: WorkspaceFetchResult) => void {
    let complete!: (result: WorkspaceFetchResult) => void;
    this.pendingWorkspaceFetch = new Promise((resolve) => {
      complete = resolve;
    });
    return complete;
  }

  holdWorkspaceTarget(): (result: WorkspaceTargetResult) => void {
    let complete!: (result: WorkspaceTargetResult) => void;
    this.pendingWorkspaceTarget = new Promise((resolve) => {
      complete = resolve;
    });
    return complete;
  }

  async getWorkspace(workspaceId: string): Promise<WorkspaceTargetResult> {
    this.getWorkspaceCalls += 1;
    if (this.pendingWorkspaceTarget) {
      const pending = this.pendingWorkspaceTarget;
      this.pendingWorkspaceTarget = null;
      return pending;
    }
    return (
      this.getWorkspaceResult ?? {
        requestId: "target",
        workspaceId,
        state: "missing",
        workspace: null,
        project: null,
      }
    );
  }

  holdAgentFetch(): (result: AgentFetchResult) => void {
    let complete!: (result: AgentFetchResult) => void;
    this.pendingAgentFetch = new Promise((resolve) => {
      complete = resolve;
    });
    return complete;
  }

  holdProjectFetch(): (result: ProjectListResult) => void {
    let complete!: (result: ProjectListResult) => void;
    this.pendingProjectFetch = new Promise((resolve) => {
      complete = resolve;
    });
    return complete;
  }

  async fetchAgents(options?: unknown): Promise<Awaited<ReturnType<DaemonClient["fetchAgents"]>>> {
    this.fetchAgentsCalls += 1;
    this.lastAgentOptions = options;
    if (this.pendingAgentFetch) {
      const pending = this.pendingAgentFetch;
      this.pendingAgentFetch = null;
      return pending;
    }
    return {
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    };
  }

  async fetchWorkspaces(options?: unknown): Promise<WorkspaceFetchResult> {
    this.fetchWorkspacesCalls += 1;
    this.lastWorkspaceOptions = options;
    if (this.pendingWorkspaceFetch) {
      const pending = this.pendingWorkspaceFetch;
      this.pendingWorkspaceFetch = null;
      return pending;
    }
    return {
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    };
  }

  async listProjects(options?: unknown): Promise<ProjectListResult> {
    this.listProjectsCalls += 1;
    this.lastProjectOptions = options;
    if (this.pendingProjectFetch) {
      const pending = this.pendingProjectFetch;
      this.pendingProjectFetch = null;
      return pending;
    }
    if (this.projectResult) return this.projectResult;
    return {
      requestId: "projects",
      projects: [
        {
          projectId: "project-1",
          projectKey: "remote:github.com/acme/app",
          projectDisplayName: "acme/app",
          projectRootPath: "/repo/app",
          projectKind: "git",
        },
      ],
    };
  }

  observeAgents(options: Parameters<DaemonClient["observeAgents"]>[0]) {
    return subscriptionFixture(this.fetchAgents({ ...options, subscribe: {} }), (receive) =>
      this.on("agent.update", receive),
    );
  }

  observeWorkspaces(options: Parameters<DaemonClient["observeWorkspaces"]>[0]) {
    return subscriptionFixture(this.fetchWorkspaces(options), (receive) =>
      this.on("workspace.update", receive),
    );
  }

  observeEvents(events: readonly SessionOutboundMessage["type"][]) {
    return subscriptionFixture(Promise.resolve({ events }), (receive) => {
      const stops = events.map((event) => this.on(event, receive));
      return () => stops.forEach((stop) => stop());
    });
  }

  observeWorkspaceLabels() {
    return subscriptionFixture(this.listWorkspaceLabels(), () => () => {});
  }

  async listWorkspaceLabels(): Promise<WorkspaceLabelListPayload> {
    this.listWorkspaceLabelsCalls += 1;
    return {
      requestId: "workspace-labels",
      labels: [{ name: "Urgent", color: "red" }],
      sync: { mode: "snapshot", removals: [], generation: "generation-1", headSeq: 0 },
    };
  }

  getLastServerInfoMessage() {
    return {
      features: {
        workspaceLabels: this.supportsWorkspaceLabels,
        workspaceTargetRead: this.supportsWorkspaceTargetRead,
      },
    };
  }
}

const serverIds = new Set<string>();

function createDirectory(
  serverId: string,
  options?: {
    workspaceLabels?: boolean;
    workspaceTargetRead?: boolean;
    checkpoints?: DirectoryCheckpointStorage;
    markWorkspaceError?: (error: string | null) => void;
  },
): {
  client: FakeDirectoryClient;
  directory: DirectorySync;
} {
  serverIds.add(serverId);
  const client = new FakeDirectoryClient();
  client.supportsWorkspaceLabels = options?.workspaceLabels === true;
  client.supportsWorkspaceTargetRead = options?.workspaceTargetRead === true;
  const directory = new DirectorySync(
    serverId,
    {
      onAgentStoppedRunning: () => undefined,
      markAgentLoading: () => undefined,
      markAgentReady: () => undefined,
      markAgentError: () => undefined,
      markWorkspaceError: options?.markWorkspaceError,
    },
    options?.checkpoints,
  );
  directory.connectionChanged({
    client: client as unknown as DaemonClient,
    status: "online",
    source: { clientGeneration: 1, connectionEpoch: 1 },
  });
  return { client, directory };
}

function createAgent(serverId: string, id: string) {
  return {
    ...normalizeAgentSnapshot(
      {
        id,
        provider: "codex",
        cwd: "/repo",
        model: null,
        createdAt: "2026-08-26T00:00:00.000Z",
        updatedAt: "2026-08-26T00:00:00.000Z",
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
        title: "Cached",
        labels: {},
      },
      serverId,
    ),
    projectPlacement: null,
  };
}

function createWorkspaceEntry(id: string): WorkspaceFetchResult["entries"][number] {
  return {
    id,
    projectId: "snapshot-project",
    projectDisplayName: "Snapshot project",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${id}`,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: id,
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

afterEach(() => {
  for (const serverId of serverIds) useSessionStore.getState().clearSession(serverId);
  serverIds.clear();
  useWorkspaceLabels.setState({ hosts: {} });
});

function targetDirectory(serverId: string, checkpoints?: DirectoryCheckpointStorage) {
  const context = createDirectory(serverId, { workspaceTargetRead: true, checkpoints });
  useSessionStore
    .getState()
    .initializeSession(serverId, context.client as unknown as DaemonClient, 1);
  useSessionStore.getState().updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: "test",
    features: { workspaceTargetRead: true, projectList: true },
  });
  return context;
}

function targetResult(id: string): WorkspaceTargetResult {
  return {
    requestId: "target",
    workspaceId: id,
    state: "ready",
    workspace: createWorkspaceEntry(id),
    project: {
      projectId: "snapshot-project",
      projectDisplayName: "Snapshot project",
      projectRootPath: "/repo",
      projectKind: "git",
    },
  };
}

describe("target workspace reads", () => {
  it("opens and persists a target while the full directory is blocked, coalescing reads", async () => {
    const serverId = "target-before-directory";
    const commit = vi.fn();
    const { client, directory } = targetDirectory(serverId, {
      readAgent: async () => undefined,
      readWorkspace: async () => undefined,
      readDirectory: async () => ({
        agents: new Map(),
        workspaces: new Map(),
        projects: new Map(),
      }),
      commitDirectoryMutations: commit,
    });
    const finishProjects = client.holdProjectFetch();
    const finishAgents = client.holdAgentFetch();
    const finishTarget = client.holdWorkspaceTarget();
    directory.setDemand({}, true);
    await vi.waitFor(() => expect(client.listProjectsCalls).toBe(1));
    const first = directory.prepareWorkspaceRoute("target");
    const second = directory.prepareWorkspaceRoute("target");
    await vi.waitFor(() => expect(client.getWorkspaceCalls).toBe(1));
    finishTarget(targetResult("target"));
    expect(await Promise.all([first, second])).toEqual(["ready", "ready"]);
    const session = useSessionStore.getState().sessions[serverId];
    expect(session.workspaces.get("target")?.name).toBe("target");
    expect(session.hasHydratedWorkspaces).toBe(false);
    expect(session.hasHydratedAgents).toBe(false);
    expect(commit).toHaveBeenCalledWith(
      serverId,
      expect.arrayContaining([
        expect.objectContaining({ kind: "workspace", type: "upsert", id: "target" }),
      ]),
    );
    expect(commit.mock.calls.every((call) => call[2] === undefined)).toBe(true);
    finishProjects({ requestId: "projects", projects: [] });
    finishAgents({
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await directory.refreshDemand();
    expect(useSessionStore.getState().sessions[serverId].workspaces.has("target")).toBe(true);
    directory.dispose();
  });

  it("rejects replies from an old connection epoch", async () => {
    const serverId = "target-reconnect";
    const { client, directory } = targetDirectory(serverId);
    const finishOld = client.holdWorkspaceTarget();
    const old = directory.prepareWorkspaceRoute("target");
    await vi.waitFor(() => expect(client.getWorkspaceCalls).toBe(1));
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    expect(await directory.prepareWorkspaceRoute("target")).toBe("missing");
    finishOld(targetResult("target"));
    expect(await old).toBeNull();
    expect(useSessionStore.getState().sessions[serverId].workspaces.has("target")).toBe(false);
    directory.dispose();
  });

  it("re-reads after a buffered Project remove instead of resurrecting the old target", async () => {
    const serverId = "target-delete-race";
    const { client, directory } = targetDirectory(serverId);
    const finishWorkspaces = client.holdWorkspaceFetch();
    directory.setDemand({}, true);
    await vi.waitFor(() => expect(client.fetchWorkspacesCalls).toBe(1));
    const finishTarget = client.holdWorkspaceTarget();
    const pending = directory.prepareWorkspaceRoute("target");
    await vi.waitFor(() => expect(client.getWorkspaceCalls).toBe(1));
    client.emit({
      type: "project.update",
      payload: { kind: "remove", projectId: "snapshot-project" },
    });
    finishTarget(targetResult("target"));
    expect(await pending).toBe("missing");
    expect(client.getWorkspaceCalls).toBe(2);
    finishWorkspaces({
      requestId: "workspaces",
      entries: [
        createWorkspaceEntry("target"),
        { ...createWorkspaceEntry("other"), projectId: "other-project" },
      ],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await directory.refreshDemand();
    const session = useSessionStore.getState().sessions[serverId];
    expect(session.workspaces.has("target")).toBe(false);
    expect(session.workspaces.has("other")).toBe(true);
    directory.dispose();
  });

  it("distinguishes archived and missing targets without declaring a complete baseline", async () => {
    const serverId = "target-archived";
    const { client, directory } = targetDirectory(serverId);
    client.getWorkspaceResult = {
      requestId: "target",
      workspaceId: "target",
      state: "archived",
      workspace: null,
      project: null,
    };
    expect(await directory.prepareWorkspaceRoute("target")).toBe("archived");
    client.getWorkspaceResult = null;
    expect(await directory.prepareWorkspaceRoute("absent")).toBe("missing");
    expect(useSessionStore.getState().sessions[serverId].hasHydratedWorkspaces).toBe(false);
    directory.dispose();
  });

  it("uses a cached target immediately and preserves the legacy host fallback", async () => {
    const serverId = "target-cache";
    const { client, directory } = targetDirectory(serverId);
    useSessionStore
      .getState()
      .mergeWorkspaces(serverId, [normalizeWorkspaceDescriptor(createWorkspaceEntry("cached"))]);
    expect(await directory.prepareWorkspaceRoute("cached")).toBe("ready");
    expect(client.getWorkspaceCalls).toBe(0);
    client.supportsWorkspaceTargetRead = false;
    expect(await directory.prepareWorkspaceRoute("uncached")).toBeNull();
    expect(client.getWorkspaceCalls).toBe(0);
    directory.dispose();
  });

  it("loads a visible agent by identity without awaiting a directory snapshot", async () => {
    const serverId = "target-agent";
    const { client, directory } = targetDirectory(serverId);
    const snapshot = projectAgentSnapshot(createAgent(serverId, "visible"));
    const fetchAgent = vi.fn(async () => ({ agent: snapshot, project: null }));
    Object.assign(client, { fetchAgent });
    await Promise.all([
      directory.prepareAgentRoute("visible"),
      directory.prepareAgentRoute("visible"),
    ]);
    expect(fetchAgent).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().sessions[serverId].agents.has("visible")).toBe(true);
    expect(useSessionStore.getState().sessions[serverId].hasHydratedAgents).toBe(false);
    expect(client.fetchAgentsCalls).toBe(0);
    directory.dispose();
  });

  it("settles a stale running composer after an idle host accepts cancellation without an event", async () => {
    const serverId = "cancel-stale-turn";
    const { client, directory } = targetDirectory(serverId);
    const agent = createAgent(serverId, "visible");
    directory.acceptAgent(agent);
    directory.applyAgentTurnLiveness(agent.id, {
      type: "stream_open",
      turn: { turnId: "finished-turn", startedAt: new Date() },
    });
    const fetchAgent = vi.fn(async () => ({ agent: projectAgentSnapshot(agent), project: null }));
    Object.assign(client, { fetchAgent });
    const cancelAgent = vi.fn(async () => undefined);
    const presentation = () =>
      selectAgentTurnPresentation(useSessionStore.getState().sessions[serverId], agent.id);
    expect(presentation().isActive).toBe(true);

    await cancelComposerAgent({
      client: { cancelAgent },
      agentId: agent.id,
      isAgentRunning: true,
      isCancellingAgent: false,
      isConnected: true,
      refreshAgentSnapshot: () => directory.refreshAgentSnapshot(agent.id),
    });

    expect(cancelAgent).toHaveBeenCalledWith(agent.id);
    expect(presentation().isActive).toBe(false);
    expect(fetchAgent).toHaveBeenCalledWith(agent.id);
    expect(client.fetchAgentsCalls).toBe(0);
    expect(useSessionStore.getState().sessions[serverId].hasHydratedAgents).toBe(false);
    directory.dispose();
  });

  it("keeps a turn active when the host has accepted cancellation but is still running", async () => {
    const serverId = "cancel-still-running";
    const { client, directory } = targetDirectory(serverId);
    const agent = createAgent(serverId, "visible");
    const activeTurn = { turnId: "turn", startedAt: "2026-08-26T00:00:01.000Z" };
    directory.acceptAgent(agent);
    Object.assign(client, {
      fetchAgent: async () => ({
        agent: { ...projectAgentSnapshot(agent), status: "running", activeTurn },
        project: null,
      }),
    });

    await directory.refreshAgentSnapshot(agent.id);

    expect(
      selectAgentTurnPresentation(useSessionStore.getState().sessions[serverId], agent.id),
    ).toMatchObject({ isActive: true, turnId: "turn" });
    directory.dispose();
  });

  it("re-reads an idle snapshot if a new turn opens while cancellation is being reconciled", async () => {
    const serverId = "cancel-new-turn";
    const { client, directory } = targetDirectory(serverId);
    const agent = createAgent(serverId, "visible");
    directory.acceptAgent(agent);
    const reading = Promise.withResolvers<void>();
    const first = Promise.withResolvers<Awaited<ReturnType<DaemonClient["fetchAgent"]>>>();
    const activeTurn = { turnId: "new-turn", startedAt: "2026-08-26T00:00:01.000Z" };
    const fetchAgent = vi
      .fn()
      .mockImplementationOnce(() => {
        reading.resolve();
        return first.promise;
      })
      .mockResolvedValue({
        agent: { ...projectAgentSnapshot(agent), status: "running", activeTurn },
        project: null,
      });
    Object.assign(client, { fetchAgent });

    const refresh = directory.refreshAgentSnapshot(agent.id);
    await reading.promise;
    directory.applyAgentTurnLiveness(agent.id, {
      type: "stream_open",
      turn: { turnId: activeTurn.turnId, startedAt: new Date(activeTurn.startedAt) },
    });
    first.resolve({ agent: projectAgentSnapshot(agent), project: null });
    await refresh;

    expect(fetchAgent).toHaveBeenCalledTimes(2);
    expect(
      selectAgentTurnPresentation(useSessionStore.getState().sessions[serverId], agent.id),
    ).toMatchObject({ isActive: true, turnId: "new-turn" });
    directory.dispose();
  });

  it("ignores a cancellation snapshot from a previous connection", async () => {
    const serverId = "cancel-reconnected";
    const { client, directory } = targetDirectory(serverId);
    const agent = createAgent(serverId, "visible");
    directory.acceptAgent(agent);
    const reading = Promise.withResolvers<void>();
    const first = Promise.withResolvers<Awaited<ReturnType<DaemonClient["fetchAgent"]>>>();
    Object.assign(client, {
      fetchAgent: () => {
        reading.resolve();
        return first.promise;
      },
    });

    const refresh = directory.refreshAgentSnapshot(agent.id);
    await reading.promise;
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    directory.applyAgentTurnLiveness(agent.id, {
      type: "stream_open",
      turn: { turnId: "new-connection-turn", startedAt: new Date() },
    });
    first.resolve({ agent: projectAgentSnapshot(agent), project: null });
    await refresh;

    expect(
      selectAgentTurnPresentation(useSessionStore.getState().sessions[serverId], agent.id),
    ).toMatchObject({ isActive: true, turnId: "new-connection-turn" });
    directory.dispose();
  });

  it("refreshes the cancelled agent while another agent opens a turn", async () => {
    const serverId = "cancel-unrelated-turn";
    const { client, directory } = targetDirectory(serverId);
    const agent = createAgent(serverId, "visible");
    directory.acceptAgent(agent);
    directory.acceptAgent(createAgent(serverId, "other"));
    const reading = Promise.withResolvers<void>();
    const first = Promise.withResolvers<Awaited<ReturnType<DaemonClient["fetchAgent"]>>>();
    const fetchAgent = vi.fn(() => {
      reading.resolve();
      return first.promise;
    });
    Object.assign(client, { fetchAgent });

    const refresh = directory.refreshAgentSnapshot(agent.id);
    await reading.promise;
    directory.applyAgentTurnLiveness("other", {
      type: "stream_open",
      turn: { turnId: "other-turn", startedAt: new Date() },
    });
    first.resolve({ agent: projectAgentSnapshot(agent), project: null });
    await refresh;

    expect(fetchAgent).toHaveBeenCalledOnce();
    expect(
      selectAgentTurnPresentation(useSessionStore.getState().sessions[serverId], "other"),
    ).toMatchObject({ isActive: true, turnId: "other-turn" });
    directory.dispose();
  });

  it("reports malformed target responses without poisoning the replica", async () => {
    const serverId = "target-invalid";
    const { client, directory } = targetDirectory(serverId);
    client.getWorkspaceResult = targetResult("different");
    await expect(directory.prepareWorkspaceRoute("target")).rejects.toThrow("identity mismatch");
    expect(useSessionStore.getState().sessions[serverId].workspaces.size).toBe(0);
    directory.dispose();
  });

  it("loads only a bounded Workspace agent page without marking a complete directory", async () => {
    const serverId = "target-agent-page";
    const { client, directory } = targetDirectory(serverId);
    const finish = client.holdAgentFetch();
    const pending = directory.prepareWorkspaceAgents("target");
    await vi.waitFor(() => expect(client.fetchAgentsCalls).toBe(1));
    expect(client.lastAgentOptions).toMatchObject({
      scope: "active",
      filter: { workspaceIds: ["target"] },
      page: { limit: 40 },
    });
    const cached = createAgent(serverId, "cached-tab");
    useSessionStore.getState().setAgents(serverId, new Map([[cached.id, cached]]));
    const snapshot = {
      ...projectAgentSnapshot(createAgent(serverId, "first")),
      workspaceId: "target",
    };
    finish({
      requestId: "agents",
      entries: [
        {
          agent: snapshot,
          project: {
            projectKey: "/repo",
            projectName: "Repo",
            checkout: {
              cwd: "/repo",
              isGit: false,
              currentBranch: null,
              remoteUrl: null,
              worktreeRoot: null,
              isPaseoOwnedWorktree: false,
              mainRepoRoot: null,
            },
          },
        },
      ],
      pageInfo: { hasMore: true, nextCursor: "next", prevCursor: null },
    });
    expect(await pending).toBe(true);
    const session = useSessionStore.getState().sessions[serverId];
    expect(session.agents.has("first")).toBe(true);
    expect(session.agents.has("cached-tab")).toBe(true);
    expect(session.hasHydratedAgents).toBe(false);
    expect(session.hasHydratedWorkspaces).toBe(false);
    directory.dispose();
  });
});

describe("DirectorySync session readiness", () => {
  it("restores the cached directory before network demand", async () => {
    const serverId = "offline-cached-directory";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedWorkspace = normalizeWorkspaceDescriptor({
      id: "cached-workspace",
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      workspaceDirectory: "/repo/cached",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "cached",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const cachedProject = normalizeProjectDescriptor({
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      projectKind: "git",
    });
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map([[cachedWorkspace.id, cachedWorkspace]]),
          projects: new Map([[cachedProject.projectId, cachedProject]]),
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);

    await directory.restoreCachedDirectory();

    expect(
      useSessionStore.getState().sessions[serverId]?.workspaces.get(cachedWorkspace.id),
    ).toEqual(cachedWorkspace);
    expect(selectWorkspaceDirectoryServerIds(useSessionStore.getState(), [serverId])).toEqual([
      serverId,
    ]);
    expect(client.fetchAgentsCalls).toBe(0);
    expect(client.fetchWorkspacesCalls).toBe(0);
    directory.dispose();
  });

  it("prepares a cached agent workspace route without sidebar demand", async () => {
    const serverId = "cached-agent-route";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedAgent = createAgent(serverId, "agent-1");
    const cachedWorkspace = normalizeWorkspaceDescriptor({
      id: "workspace-1",
      projectId: "project-1",
      projectDisplayName: "Paseo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    cachedAgent.workspaceId = cachedWorkspace.id;
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => cachedAgent,
        readWorkspace: async () => ({ workspace: cachedWorkspace }),
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);

    await directory.prepareAgentRoute(cachedAgent.id);

    const session = useSessionStore.getState().sessions[serverId];
    expect(session?.hasHydratedAgents).toBe(false);
    expect(session?.hasWorkspaceDirectorySnapshot).toBe(false);
    expect(session?.agents.get(cachedAgent.id)).toEqual(cachedAgent);
    expect(session?.workspaces.get(cachedWorkspace.id)).toEqual(cachedWorkspace);
    expect(client.fetchAgentsCalls).toBe(0);
    expect(client.fetchWorkspacesCalls).toBe(0);
    directory.dispose();
  });

  it("persists accepted script status updates through the directory owner", async () => {
    const serverId = "script-status-owner";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const commits: DirectoryReplicaMutation[][] = [];
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: (_serverId, mutations) => commits.push([...mutations]),
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const workspace = normalizeWorkspaceDescriptor({
      id: "workspace-1",
      projectId: "project-1",
      projectDisplayName: "Paseo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "running",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    directory.setDemand({}, true);
    await directory.refreshDemand();
    directory.acceptWorkspaces([workspace]);
    commits.length = 0;

    client.emit({
      type: "script_status_update",
      payload: {
        workspaceId: workspace.id,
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
      },
    });

    expect(
      useSessionStore.getState().sessions[serverId]?.workspaces.get(workspace.id)?.scripts[0]
        ?.lifecycle,
    ).toBe("running");
    const persisted = commits
      .flat()
      .find(
        (
          mutation,
        ): mutation is Extract<DirectoryReplicaMutation, { kind: "workspace"; type: "upsert" }> =>
          mutation.kind === "workspace" &&
          mutation.type === "upsert" &&
          mutation.id === workspace.id,
      );
    expect(persisted?.value.scripts[0]?.lifecycle).toBe("running");
    directory.dispose();
  });

  it("subscribes to live agent updates when the directory is demanded", async () => {
    const serverId = "demanded-directory-subscription";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });

    await directory.refreshAll();

    expect(client.lastAgentOptions).toMatchObject({ subscribe: {} });
    directory.dispose();
  });

  it("coalesces overlapping route and full-directory demand", async () => {
    const serverId = "coalesced-directory-demand";
    const { client, directory } = createDirectory(serverId);
    const releaseAgents = client.holdAgentFetch();
    const releaseWorkspaces = client.holdWorkspaceFetch();
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });

    directory.setAgentRouteDemand(["agent-1"]);
    directory.setDemand({}, true);
    await expect.poll(() => client.fetchAgentsCalls).toBe(1);
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);

    releaseAgents({
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    releaseWorkspaces({
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await directory.refreshDemand();

    expect(client.fetchAgentsCalls).toBe(1);
    expect(client.fetchWorkspacesCalls).toBe(1);
    directory.dispose();
  });

  it("publishes cached directory data before the authoritative request completes", async () => {
    const serverId = "cached-directory";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const releaseNetwork = client.holdWorkspaceFetch();
    let cacheReads = 0;
    const cachedWorkspace = normalizeWorkspaceDescriptor({
      id: "cached-workspace",
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      workspaceDirectory: "/repo/cached",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "cached",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const cachedProject = normalizeProjectDescriptor({
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      projectKind: "git",
    });
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => {
          cacheReads += 1;
          return {
            agents: new Map(),
            workspaces: new Map([[cachedWorkspace.id, cachedWorkspace]]),
            projects: new Map([[cachedProject.projectId, cachedProject]]),
          };
        },
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });

    const refresh = directory.refreshWorkspaces();
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);

    expect(cacheReads).toBe(1);
    expect(
      useSessionStore.getState().sessions[serverId]?.workspaces.get("cached-workspace")?.name,
    ).toBe("cached");

    releaseNetwork({
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await refresh;
    expect(useSessionStore.getState().sessions[serverId]?.workspaces.size).toBe(0);
    directory.dispose();
  });

  it("reconciles workspace changes on top of the accepted cached baseline", async () => {
    const serverId = "cached-workspace-changes";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedWorkspace = normalizeWorkspaceDescriptor({
      id: "cached-workspace",
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      workspaceDirectory: "/repo/cached",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "cached",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const cachedProject = normalizeProjectDescriptor({
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      projectKind: "git",
    });
    const releaseNetwork = client.holdWorkspaceFetch();
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map([[cachedWorkspace.id, cachedWorkspace]]),
          projects: new Map([[cachedProject.projectId, cachedProject]]),
          checkpoint: { workspaces: { generation: "g", afterSeq: 7 } },
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true },
    });

    const refresh = directory.refreshWorkspaces();
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
    releaseNetwork({
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "g", headSeq: 7, mode: "changes", removals: [] },
    });
    await refresh;

    expect(client.lastWorkspaceOptions).toMatchObject({
      sync: { generation: "g", afterSeq: 7 },
    });
    expect(useSessionStore.getState().sessions[serverId]?.workspaces.has(cachedWorkspace.id)).toBe(
      true,
    );
    directory.dispose();
  });

  it("reconciles agent changes on top of the accepted cached baseline", async () => {
    const serverId = "cached-agent-changes";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedAgent = createAgent(serverId, "cached-agent");
    const releaseNetwork = client.holdAgentFetch();
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map([[cachedAgent.id, cachedAgent]]),
          workspaces: new Map(),
          projects: new Map(),
          checkpoint: { agents: { generation: "g", afterSeq: 7 } },
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true },
    });

    const refresh = directory.refreshAgents();
    await expect.poll(() => client.fetchAgentsCalls).toBe(1);
    releaseNetwork({
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "g", headSeq: 7, mode: "changes", removals: [] },
    });
    await refresh;

    expect(client.lastAgentOptions).toMatchObject({
      sync: { generation: "g", afterSeq: 7 },
    });
    expect(useSessionStore.getState().sessions[serverId]?.agents.has(cachedAgent.id)).toBe(true);
    directory.dispose();
  });

  it("does not use a cached checkpoint when the corresponding cache read loses its race", async () => {
    const serverId = "late-directory-cache";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    let releaseCache!: (
      value: Awaited<ReturnType<DirectoryCheckpointStorage["readDirectory"]>>,
    ) => void;
    const cacheRead = new Promise<Awaited<ReturnType<DirectoryCheckpointStorage["readDirectory"]>>>(
      (resolve) => {
        releaseCache = resolve;
      },
    );
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: () => cacheRead,
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true },
    });

    directory.setAgentRouteDemand(["agent-1"]);
    await directory.refreshDemand();
    const refresh = directory.refreshWorkspaces();
    await Promise.resolve();
    client.emit({
      type: "workspace.update",
      payload: { kind: "remove", id: "deleted-live" },
    });
    releaseCache({
      agents: new Map(),
      workspaces: new Map(),
      projects: new Map(),
      checkpoint: { workspaces: { generation: "stale", afterSeq: 99 } },
    });
    await refresh;

    expect(client.lastWorkspaceOptions).not.toHaveProperty("sync.generation");
    directory.dispose();
  });

  it("does not resurrect an agent deleted while its targeted cache row is loading", async () => {
    const serverId = "late-agent-cache";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedAgent = {
      ...normalizeAgentSnapshot(
        {
          id: "agent-1",
          provider: "codex",
          cwd: "/repo",
          model: null,
          createdAt: "2026-08-26T00:00:00.000Z",
          updatedAt: "2026-08-26T00:00:00.000Z",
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
          title: "Cached",
          labels: {},
        },
        serverId,
      ),
      projectPlacement: null,
    };
    let releaseAgent!: (agent: typeof cachedAgent) => void;
    const agentRead = new Promise<typeof cachedAgent>((resolve) => {
      releaseAgent = resolve;
    });
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: () => agentRead,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);

    const load = directory.loadCachedAgent(cachedAgent.id);
    directory.removeAgent(cachedAgent.id);
    releaseAgent(cachedAgent);
    await load;

    expect(useSessionStore.getState().sessions[serverId]?.agents.has(cachedAgent.id)).toBe(false);
    directory.dispose();
  });

  it("does not resurrect an agent removed by an authoritative snapshot while cache loads", async () => {
    const serverId = "late-agent-authoritative-snapshot";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedAgent = createAgent(serverId, "agent-1");
    const releaseNetwork = client.holdAgentFetch();
    let releaseAgent!: (agent: typeof cachedAgent) => void;
    const agentRead = new Promise<typeof cachedAgent>((resolve) => {
      releaseAgent = resolve;
    });
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: () => agentRead,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { directorySync: true, workspaceMultiplicity: true },
    });

    const refresh = directory.refreshAgents();
    const load = directory.loadCachedAgent(cachedAgent.id);
    releaseNetwork({
      requestId: "authoritative-snapshot",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await refresh;
    releaseAgent(cachedAgent);
    await load;

    expect(useSessionStore.getState().sessions[serverId]?.agents.has(cachedAgent.id)).toBe(false);
    directory.dispose();
  });

  it("uses the saved agent sequence while bounding the bootstrap page", async () => {
    const serverId = "agent-list-sequence-page";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
          checkpoint: { agents: { generation: "generation", afterSeq: 12 } },
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { directorySync: true, workspaceMultiplicity: true },
    });

    await directory.refreshAgents({
      subscribe: {},
      page: { limit: 200 },
    });

    expect(client.lastAgentOptions).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      subscribe: {},
      page: { limit: 200 },
      sync: { generation: "generation", afterSeq: 12 },
    });
    directory.dispose();
  });

  it("waits for workspace capability metadata before choosing the workspace protocol", async () => {
    const serverId = "workspace-metadata";
    const { client, directory } = createDirectory(serverId);

    const refresh = directory.refreshWorkspaces({ subscribe: true });
    await Promise.resolve();
    expect(client.fetchWorkspacesCalls).toBe(0);

    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    await Promise.resolve();
    expect(client.fetchWorkspacesCalls).toBe(0);

    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    await refresh;

    expect(client.fetchWorkspacesCalls).toBe(1);
    expect(useSessionStore.getState().sessions[serverId]?.hasHydratedWorkspaces).toBe(true);
    directory.dispose();
  });

  it("fetches the project descriptor channel when the daemon advertises it", async () => {
    const serverId = "project-list";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, projectList: true },
    });

    await directory.refreshWorkspaces();

    expect(client.listProjectsCalls).toBe(1);
    expect(useSessionStore.getState().sessions[serverId]?.projects.get("project-1")).toMatchObject({
      projectId: "project-1",
      projectKey: "remote:github.com/acme/app",
    });
    directory.dispose();
  });

  it("merges project changes from the existing list RPC and advances its cursor", async () => {
    const serverId = "project-list-sequence";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const writes: {
      mutations: readonly DirectoryReplicaMutation[];
      checkpoint: unknown;
    }[] = [];
    const cachedProjects = [
      normalizeProjectDescriptor({
        projectId: "project-1",
        projectDisplayName: "Old name",
        projectRootPath: "/repo/one",
        projectKind: "git",
      }),
      normalizeProjectDescriptor({
        projectId: "project-2",
        projectDisplayName: "Removed",
        projectRootPath: "/repo/two",
        projectKind: "git",
      }),
      normalizeProjectDescriptor({
        projectId: "untouched-project",
        projectDisplayName: "Untouched",
        projectRootPath: "/repo/untouched",
        projectKind: "git",
      }),
    ];
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(cachedProjects.map((project) => [project.projectId, project])),
          checkpoint: { projects: { generation: "generation", afterSeq: 4 } },
        }),
        commitDirectoryMutations: (_serverId, mutations, checkpoint) =>
          writes.push({ mutations: [...mutations], checkpoint }),
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, projectList: true, directorySync: true },
    });
    client.projectResult = {
      requestId: "projects",
      projects: [
        {
          projectId: "project-1",
          projectDisplayName: "New name",
          projectRootPath: "/repo/one",
          projectKind: "git",
          syncSeq: 5,
        },
      ],
      sync: {
        generation: "generation",
        headSeq: 6,
        mode: "changes",
        removals: [{ id: "project-2", seq: 6 }],
      },
    };

    await directory.refreshWorkspaces();

    expect(client.lastProjectOptions).toEqual({
      sync: { generation: "generation", afterSeq: 4 },
    });
    const projects = useSessionStore.getState().sessions[serverId]?.projects;
    expect(Array.from(projects?.keys() ?? [])).toEqual(["project-1", "untouched-project"]);
    expect(projects?.get("project-1")?.projectDisplayName).toBe("New name");
    expect(writes.map(({ checkpoint }) => checkpoint)).toContainEqual({
      projects: { generation: "generation", afterSeq: 6 },
    });
    const writtenProjectIds = writes
      .flatMap(({ mutations }) => mutations)
      .filter((mutation) => mutation.kind === "project")
      .map((mutation) => mutation.id);
    expect(writtenProjectIds).toEqual(["project-1", "project-2"]);
    expect(writtenProjectIds).not.toContain("untouched-project");
    directory.dispose();
  });

  it.each(["projects", "workspaces"] as const)(
    "requests projects and workspaces together and commits once when %s responds first",
    async (firstResponse) => {
      const serverId = `parallel-directory-${firstResponse}`;
      const { client, directory } = createDirectory(serverId);
      const store = useSessionStore.getState();
      store.initializeSession(serverId, client as unknown as DaemonClient, 1);
      store.updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: "test",
        features: { workspaceMultiplicity: true, projectList: true },
      });
      const releaseProjects = client.holdProjectFetch();
      const releaseWorkspaces = client.holdWorkspaceFetch();
      const project = {
        projectId: "parallel-project",
        projectDisplayName: "Project baseline",
        projectRootPath: "/repo/parallel",
        projectKind: "git" as const,
      };
      const projects: ProjectListResult = { requestId: "projects", projects: [project] };
      const workspaces: WorkspaceFetchResult = {
        requestId: "workspaces",
        entries: [createWorkspaceEntry("parallel-workspace")],
        emptyProjects: [{ ...project, projectDisplayName: "Newer workspace overlay" }],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      };
      const refresh = directory.refreshWorkspaces();
      try {
        await expect.poll(() => client.listProjectsCalls).toBe(1);
        await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
        if (firstResponse === "projects") releaseProjects(projects);
        else releaseWorkspaces(workspaces);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(useSessionStore.getState().sessions[serverId].workspaces.size).toBe(0);
        expect(useSessionStore.getState().sessions[serverId].projects.size).toBe(0);
        releaseProjects(projects);
        releaseWorkspaces(workspaces);
        await refresh;
        const session = useSessionStore.getState().sessions[serverId];
        expect(session.workspaces.has("parallel-workspace")).toBe(true);
        expect(session.projects.get(project.projectId)?.projectDisplayName).toBe(
          "Newer workspace overlay",
        );
      } finally {
        releaseProjects(projects);
        releaseWorkspaces(workspaces);
        await refresh;
        directory.dispose();
      }
    },
  );

  it("keeps the accepted baseline when an old connection finishes its workspace request", async () => {
    const serverId = "superseded-workspace-baseline";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true },
    });
    directory.acceptWorkspaces([normalizeWorkspaceDescriptor(createWorkspaceEntry("retained"))]);
    const release = client.holdWorkspaceFetch();
    const refresh = directory.refreshWorkspaces();
    const rejected = expect(refresh).rejects.toBeInstanceOf(DirectoryRefreshSupersededError);
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    release({
      requestId: "old-empty-snapshot",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "g", headSeq: 7, mode: "snapshot", removals: [] },
    });
    await rejected;
    expect([...useSessionStore.getState().sessions[serverId].workspaces.keys()]).toEqual([
      "retained",
    ]);
    directory.dispose();
  });

  it("rejects a session wait on disconnect so the reconnect can refresh", async () => {
    const serverId = "session-wait-reconnect";
    const { client, directory } = createDirectory(serverId);
    const staleRefresh = directory.refreshAgents();
    await Promise.resolve();

    directory.connectionChanged({
      client: null,
      status: "offline",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    await expect(staleRefresh).rejects.toBeInstanceOf(DirectoryRefreshSupersededError);

    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    const currentRefresh = directory.refreshAgents();
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);
    await currentRefresh;

    expect(client.fetchAgentsCalls).toBe(1);
    directory.dispose();
  });

  it("buffers workspace and project updates in the same hydration transaction", async () => {
    const serverId = "workspace-project-transaction";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    const completeFetch = client.holdWorkspaceFetch();

    directory.setDemand({}, true);
    const refresh = directory.refreshDemand();
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
    client.emit({
      type: "workspace.update",
      payload: {
        kind: "remove",
        id: "removed-workspace",
        emptyProject: {
          projectId: "workspace-project",
          projectDisplayName: "Project from workspace update",
          projectRootPath: "/repo/workspace-project",
          projectKind: "git",
        },
      },
    });
    client.emit({
      type: "project.update",
      payload: {
        kind: "upsert",
        project: {
          projectId: "snapshot-project",
          projectDisplayName: "Renamed during hydration",
          projectRootPath: "/moved/snapshot-project",
          projectKind: "directory",
        },
      },
    });
    client.emit({
      type: "workspace.update",
      payload: {
        kind: "upsert",
        workspace: { ...createWorkspaceEntry("updated-workspace"), name: "Live name" },
      },
    });
    completeFetch({
      requestId: "workspaces",
      entries: [
        createWorkspaceEntry("removed-workspace"),
        createWorkspaceEntry("updated-workspace"),
      ],
      emptyProjects: [
        {
          projectId: "snapshot-project",
          projectDisplayName: "Stale snapshot project",
          projectRootPath: "/repo/snapshot-project",
          projectKind: "git",
        },
      ],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await refresh;

    const projects = useSessionStore.getState().sessions[serverId]?.projects;
    expect(Array.from(projects?.keys() ?? [])).toEqual(["snapshot-project", "workspace-project"]);
    expect(projects?.get("snapshot-project")).toMatchObject({
      projectDisplayName: "Renamed during hydration",
      projectRootPath: "/moved/snapshot-project",
      projectKind: "directory",
    });
    expect(projects?.get("workspace-project")).toMatchObject({
      projectDisplayName: "Project from workspace update",
    });
    expect(
      [...useSessionStore.getState().sessions[serverId].workspaces.values()].map(
        ({ id, name }) => ({ id, name }),
      ),
    ).toEqual([{ id: "updated-workspace", name: "Live name" }]);
    directory.dispose();
  });

  it("ignores passive project events before directory demand", async () => {
    const serverId = "project-before-workspace-hydration";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });

    client.emit({
      type: "project.update",
      payload: {
        kind: "upsert",
        project: {
          projectId: "early-project",
          projectDisplayName: "Early project",
          projectRootPath: "/repo/early-project",
          projectKind: "git",
        },
      },
    });

    expect(useSessionStore.getState().sessions[serverId]?.hasHydratedWorkspaces).toBe(false);

    await directory.refreshWorkspaces({ subscribe: true });

    expect(useSessionStore.getState().sessions[serverId]?.hasHydratedWorkspaces).toBe(true);
    expect(useSessionStore.getState().sessions[serverId]?.projects.has("early-project")).toBe(
      false,
    );
    directory.dispose();
  });
});

function createSqliteCache() {
  const database = new DatabaseSync(":memory:");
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
    storage,
    reopen: () => new ReplicaCache(storage),
    holdRead: (operation: () => Promise<void>) => {
      beforeRead = operation;
    },
  };
}

it("fills every cached workspace beneath live updates received during the SQLite read", async () => {
  const serverId = "sqlite-directory-race";
  serverIds.add(serverId);
  const { cache, database, holdRead } = createSqliteCache();
  cache.setHosts([serverId]);
  const project = normalizeProjectDescriptor({
    projectId: "project",
    projectDisplayName: "Cached",
    projectRootPath: "/repo",
    projectKind: "git",
  });
  const workspaces = ["first", "second", "third"].map((id) =>
    normalizeWorkspaceDescriptor({
      id,
      projectId: "project",
      projectDisplayName: "Cached",
      projectRootPath: "/repo",
      workspaceDirectory: `/repo/${id}`,
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: id,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    }),
  );
  cache.replaceDirectoryBaseline(serverId, {
    agents: new Map([["agent", createAgent(serverId, "agent")]]),
    workspaces: new Map(workspaces.map((workspace) => [workspace.id, workspace])),
    projects: new Map([[project.projectId, project]]),
  });
  await cache.flush();
  const client = new FakeDirectoryClient();
  const directory = new DirectorySync(
    serverId,
    {
      onAgentStoppedRunning: () => {},
      markAgentLoading: () => {},
      markAgentReady: () => {},
      markAgentError: () => {},
    },
    cache,
  );
  useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);
  directory.connectionChanged({
    client: client as unknown as DaemonClient,
    status: "online",
    source: { clientGeneration: 1, connectionEpoch: 1 },
  });
  useSessionStore.getState().updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: "test",
    features: { workspaceMultiplicity: true },
  });
  directory.setAgentRouteDemand(["agent"]);
  await directory.refreshDemand();
  let updated = false;
  holdRead(async () => {
    if (updated) return;
    updated = true;
    client.emit({
      type: "workspace.update",
      payload: {
        kind: "upsert",
        workspace: {
          ...workspaces[0],
          name: "Live",
          activityAt: null,
          statusEnteredAt: null,
        },
      },
    });
  });
  await directory.restoreCachedDirectory();
  const session = useSessionStore.getState().sessions[serverId];
  expect(
    [...session.workspaces.values()]
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  ).toEqual([
    { id: "first", name: "Live" },
    { id: "second", name: "second" },
    { id: "third", name: "third" },
  ]);
  expect(session.agents.get("agent")?.title).toBe("Cached");
  expect(session.hasWorkspaceDirectorySnapshot).toBe(true);
  directory.dispose();
  await cache.flush();
  database.close();
});

describe("snapshot-only host directories", () => {
  it("reports workspace directory failures and clears the error after retry", async () => {
    const serverId = "workspace-directory-error";
    const markWorkspaceError = vi.fn();
    const { client, directory } = createDirectory(serverId, { markWorkspaceError });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    vi.spyOn(client, "fetchWorkspaces").mockRejectedValueOnce(new Error("forbidden"));
    try {
      await expect(directory.refreshWorkspaces()).rejects.toThrow("forbidden");
      expect(markWorkspaceError).toHaveBeenLastCalledWith("forbidden");
      await directory.refreshWorkspaces();
      expect(markWorkspaceError).toHaveBeenLastCalledWith(null);
    } finally {
      directory.dispose();
    }
  });

  it("negotiates live directory events against the connected host's catalog", async () => {
    const serverId = "directory-event-negotiation";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    const observeEvents = vi.spyOn(client, "observeEvents");
    const demand = {};
    try {
      directory.setDemand(demand, true);
      await directory.refreshDemand();
      expect(observeEvents).toHaveBeenCalledWith(["project.update", "script_status_update"], {
        supportedOnly: true,
      });
    } finally {
      directory.setDemand(demand, false);
      directory.dispose();
    }
  });

  it("clears the previous workspace directory when a share becomes submitter-only", async () => {
    const serverId = "shared:inbox";
    const { client, directory } = targetDirectory(serverId);
    try {
      directory.acceptWorkspaces([normalizeWorkspaceDescriptor(createWorkspaceEntry("prior"))]);
      const session = () => useSessionStore.getState().sessions[serverId];
      expect(session().workspaces.has("prior")).toBe(true);
      const info = {
        serverId,
        hostname: null,
        version: "test",
        features: { workspaceMultiplicity: false },
        sharePermission: "submitter" as const,
        shareCapabilities: {
          listAgents: false,
          sendMessage: false,
          submitTask: true,
          terminalInput: false,
        },
      };
      Object.assign(client, { getLastServerInfoMessage: () => info });
      useSessionStore.getState().updateSessionServerInfo(serverId, info);
      await directory.refreshAll();
      expect(client.fetchAgentsCalls).toBe(0);
      expect(client.fetchWorkspacesCalls).toBe(0);
      expect(client.listProjectsCalls).toBe(0);
      expect(session().workspaces.size).toBe(0);
      expect(session().projects.size).toBe(0);
    } finally {
      directory.dispose();
    }
  });

  it("loads a file-only share without fetching the Agent directory", async () => {
    const serverId = "shared:files";
    const { client, directory } = createDirectory(serverId);
    const info = {
      status: "server_info" as const,
      serverId,
      hostname: null,
      version: "1",
      features: { directorySubscriptions: false, projectList: true, workspaceMultiplicity: true },
      sharePermission: "custom" as const,
      shareCapabilities: {
        listAgents: false,
        sendMessage: false,
        submitTask: false,
        terminalInput: false,
      },
    };
    Object.assign(client, { getLastServerInfoMessage: () => info });
    const sessions = useSessionStore.getState();
    sessions.initializeSession(serverId, client as unknown as DaemonClient, 1);
    sessions.updateSessionServerInfo(serverId, info);
    try {
      await directory.refreshAll();
      expect(client.fetchAgentsCalls).toBe(0);
      expect(client.listProjectsCalls).toBe(1);
      expect(useSessionStore.getState().sessions[serverId]?.agents.size).toBe(0);
    } finally {
      directory.dispose();
    }
  });

  it("loads and polls snapshots without unsupported subscriptions, then stops without demand", async () => {
    vi.useFakeTimers();
    const serverId = "snapshot-only-host";
    const { client, directory } = createDirectory(serverId);
    const info = {
      status: "server_info" as const,
      serverId,
      features: {
        directorySubscriptions: false,
        projectList: true,
        workspaceMultiplicity: true,
      },
    };
    Object.assign(client, { getLastServerInfoMessage: () => info });
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);
    useSessionStore
      .getState()
      .updateSessionServerInfo(serverId, { ...info, hostname: null, version: "0.0.6" });
    const observeAgents = vi.spyOn(client, "observeAgents");
    const observeWorkspaces = vi.spyOn(client, "observeWorkspaces");
    const observeEvents = vi.spyOn(client, "observeEvents");
    const demand = {};
    try {
      directory.setDemand(demand, true);
      await directory.refreshDemand();
      expect(client.listProjectsCalls).toBe(1);
      expect(useSessionStore.getState().sessions[serverId]?.projects.size).toBe(1);
      expect(observeAgents).not.toHaveBeenCalled();
      expect(observeWorkspaces).not.toHaveBeenCalled();
      expect(observeEvents).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5000);
      expect(client.listProjectsCalls).toBe(2);
      directory.setDemand(demand, false);
      await vi.advanceTimersByTimeAsync(10000);
      expect(client.listProjectsCalls).toBe(2);
    } finally {
      directory.dispose();
      vi.useRealTimers();
    }
  });

  it("refreshes shared snapshots after personal read actions without waiting for the next poll", async () => {
    vi.useFakeTimers();
    const serverId = "shared:read-state";
    const { client, directory } = createDirectory(serverId);
    const info = {
      status: "server_info" as const,
      serverId,
      features: { directorySubscriptions: false, projectList: false, workspaceMultiplicity: true },
    };
    Object.assign(client, { getLastServerInfoMessage: () => info });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, { ...info, hostname: null, version: "test" });
    const demand = {};
    const mark = () =>
      client.emit({
        type: "workspace.mark_unread.response",
        payload: {
          requestId: "r",
          workspaceId: "w",
          markedAgentId: "a",
          success: true,
          error: null,
        },
      });
    try {
      directory.setDemand(demand, true);
      await directory.refreshDemand();
      const agents = client.fetchAgentsCalls;
      const workspaces = client.fetchWorkspacesCalls;
      mark();
      await vi.advanceTimersByTimeAsync(0); // virtual time
      expect(client.fetchAgentsCalls).toBe(agents + 1);
      expect(client.fetchWorkspacesCalls).toBe(workspaces + 1);
      client.emit({
        type: "clear_agent_attention_response",
        payload: { requestId: "r2", agentId: "a", agents: [] },
      });
      await vi.advanceTimersByTimeAsync(0); // virtual time
      expect(client.fetchWorkspacesCalls).toBe(workspaces + 2);
      directory.setDemand(demand, false);
      mark();
      await vi.advanceTimersByTimeAsync(0); // virtual time
      expect(client.fetchWorkspacesCalls).toBe(workspaces + 2);
    } finally {
      directory.dispose();
      vi.useRealTimers();
    }
  });

  it("loads a workspace-only share into the project and workspace lists without listing projects", async () => {
    const serverId = "shared:workspace-only";
    const { client, directory } = createDirectory(serverId);
    // Real Rust handshakes advertise host implementations, even when the guest's
    // scope forbids project.list. Use the production adapter to derive UI features.
    const envelope = serverInfo(
      { server_id: "owner-host", features: ["directory-sync-v1", "directory-subscriptions-v1"] },
      new Set([
        "project.list.request",
        "workspace.list.request",
        "agent.list.request",
        "subscription.release.request",
        "session.events.set_subscription.request",
      ]),
      "workspace",
    );
    const info = parseServerInfoStatusPayload(object(object(envelope).payload));
    if (!info) throw new Error("Invalid guest server info");
    Object.assign(client, { getLastServerInfoMessage: () => info });
    const listProjects = vi.spyOn(client, "listProjects").mockRejectedValue(new Error("forbidden"));
    const sharedWorkspace = createWorkspaceEntry("only-shared-workspace");
    const fetchWorkspaces = vi.spyOn(client, "fetchWorkspaces").mockResolvedValue({
      requestId: "workspaces",
      entries: [sharedWorkspace],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, { ...info, serverId, hostname: null, version: "test" });
    const demand = {};
    try {
      directory.setDemand(demand, true);
      await expect(directory.refreshDemand()).resolves.toBeUndefined();
      expect(listProjects).not.toHaveBeenCalled();
      expect(fetchWorkspaces).toHaveBeenCalledOnce();
      const query = fetchWorkspaces.mock.calls[0]?.[0];
      expect(query).not.toHaveProperty("subscribe");
      expect(query).not.toHaveProperty("sync");
      const state = useSessionStore.getState();
      const hydrated = selectWorkspaceDirectoryServerIds(state, [serverId]);
      const projects = selectWorkspaceStructureProjects(state, hydrated);
      const sidebar = buildSidebarWorkspacePlacementModel({ projects });
      expect(sidebar.projects.map((project) => project.projectName)).toEqual(["Snapshot project"]);
      expect(sidebar.workspaces).toEqual([
        expect.objectContaining({ serverId, workspaceId: sharedWorkspace.id }),
      ]);
    } finally {
      directory.setDemand(demand, false);
      directory.dispose();
    }
  });
});

it.each(["before", "during", "before-metadata", "damaged"] as const)(
  "retains unchanged workspaces across route/full demand and restart (cache: %s)",
  async (timing) => {
    const cacheFirst = timing === "before";
    const damaged = timing === "damaged";
    const serverId = `cache-route-overlap-${timing}`;
    serverIds.add(serverId);
    const { cache, database, reopen, storage } = createSqliteCache();
    cache.setHosts([serverId]);
    const projectEntry: ProjectListResult["projects"][number] = {
      projectId: "P",
      projectDisplayName: "Project P",
      projectRootPath: "/repo",
      projectKind: "git",
    };
    const project = normalizeProjectDescriptor(projectEntry);
    const workspaceEntries: WorkspaceFetchResult["entries"] = ["A", "B"].map((id) => ({
      id,
      projectId: "P",
      projectDisplayName: "Project P",
      projectRootPath: "/repo",
      workspaceDirectory: `/repo/${id}`,
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: id,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    }));
    const workspaces = workspaceEntries.map(normalizeWorkspaceDescriptor);
    const cursor = { generation: "g", afterSeq: 7 };
    cache.replaceDirectoryBaseline(serverId, {
      agents: new Map(),
      projects: new Map([[project.projectId, project]]),
      workspaces: new Map(
        (damaged ? [] : workspaces).map((workspace) => [workspace.id, workspace]),
      ),
      checkpoint: { projects: cursor, workspaces: cursor, agents: cursor },
    });
    await cache.flush();
    if (damaged) {
      await storage.apply({
        deletes: [],
        upserts: [
          {
            serverId,
            kind: "checkpoint",
            id: "singleton",
            payload: JSON.stringify({ projects: cursor, workspaces: cursor, agents: cursor }),
          },
        ],
      });
    }

    // The host keeps A/B unchanged. A current cursor legitimately receives no rows.
    class UnchangedDirectoryClient extends FakeDirectoryClient {
      readonly workspaceSyncRequests: unknown[] = [];
      override async fetchWorkspaces(
        options?: Parameters<DaemonClient["fetchWorkspaces"]>[0],
      ): Promise<WorkspaceFetchResult> {
        this.fetchWorkspacesCalls += 1;
        this.lastWorkspaceOptions = options;
        this.workspaceSyncRequests.push(options?.sync);
        const changes = options?.sync?.generation === "g" && options.sync.afterSeq === 7;
        return {
          requestId: "workspaces",
          entries: changes ? [] : [workspaceEntries[options?.page?.cursor ? 1 : 0]],
          emptyProjects: [],
          pageInfo: {
            hasMore: !changes && !options?.page?.cursor,
            nextCursor: !changes && !options?.page?.cursor ? "page-2" : null,
            prevCursor: null,
          },
          sync: {
            generation: "g",
            headSeq: 7,
            mode: changes ? "changes" : "snapshot",
            removals: [],
          },
        };
      }
    }
    const client = new UnchangedDirectoryClient();
    const releaseAgents = client.holdAgentFetch();
    const releaseProjects = client.holdProjectFetch();
    const projectResult: ProjectListResult = {
      requestId: "projects",
      projects: [projectEntry],
      sync: { generation: "g", headSeq: 7, mode: "snapshot", removals: [] },
    };
    client.projectResult = projectResult;
    const callbacks = {
      onAgentStoppedRunning: () => {},
      markAgentLoading: () => {},
      markAgentReady: () => {},
      markAgentError: () => {},
    };
    const directory = new DirectorySync(serverId, callbacks, cache);
    const publishServerInfo = () => {
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: "test",
        features: { workspaceMultiplicity: true, directorySync: true, projectList: true },
      });
    };
    const initializeSession = (ready = true) => {
      useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);
      if (ready) publishServerInfo();
    };
    const connection = {
      client: client as unknown as DaemonClient,
      status: "online" as const,
      source: { clientGeneration: 1, connectionEpoch: 1 },
    };
    initializeSession(timing !== "before-metadata");
    directory.connectionChanged(connection);
    const visibleIds = () =>
      [...useSessionStore.getState().sessions[serverId].workspaces.keys()].sort();
    let restarted: DirectorySync | undefined;
    const restartedCache = reopen();
    try {
      if (cacheFirst) await directory.restoreCachedDirectory();
      directory.setAgentRouteDemand(["agent"]);
      if (timing === "before-metadata") {
        await directory.restoreCachedDirectory();
        publishServerInfo();
      }
      await expect.poll(() => client.listProjectsCalls).toBe(1);
      await expect.poll(() => client.fetchAgentsCalls).toBe(1);
      directory.setDemand({}, true);
      await directory.restoreCachedDirectory();
      expect(visibleIds()).toEqual(damaged ? [] : ["A", "B"]);

      releaseProjects(projectResult);
      releaseAgents({
        requestId: "agents",
        entries: [],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
        sync: {
          generation: "g",
          headSeq: 7,
          mode: cacheFirst ? "changes" : "snapshot",
          removals: [],
        },
      });
      await directory.refreshDemand();
      expect(client.lastProjectOptions).toEqual({ sync: cacheFirst ? cursor : {} });
      expect(client.workspaceSyncRequests).toEqual(cacheFirst ? [cursor] : [{}, {}]);
      expect.soft(visibleIds(), "after overlapping refresh").toEqual(["A", "B"]);
      await cache.flush();
      expect([...(await cache.readDirectory(serverId)).workspaces.keys()].sort()).toEqual([
        "A",
        "B",
      ]);

      await directory.refreshAll();
      await cache.flush();
      directory.dispose();
      useSessionStore.getState().clearSession(serverId);
      restartedCache.setHosts([serverId]);
      const persisted = await restartedCache.readDirectory(serverId);
      expect(persisted.checkpoint?.workspaces).toEqual(cursor);
      expect
        .soft([...persisted.workspaces.keys()].sort(), "persisted baseline")
        .toEqual(["A", "B"]);
      initializeSession();
      restarted = new DirectorySync(serverId, callbacks, restartedCache);
      restarted.connectionChanged(connection);
      await restarted.refreshAll();
      expect.soft(visibleIds(), "after restart and refresh").toEqual(["A", "B"]);
      const beforeUpdate = visibleIds();
      client.emit({
        type: "workspace.update",
        payload: { kind: "upsert", workspace: workspaceEntries[0], generation: "g", seq: 8 },
      });
      expect(visibleIds()).toEqual([...new Set([...beforeUpdate, "A"])].sort());
      client.emit({
        type: "workspace.update",
        payload: { kind: "upsert", workspace: workspaceEntries[1], generation: "g", seq: 9 },
      });
      expect(visibleIds()).toEqual(["A", "B"]);
    } finally {
      directory.dispose();
      restarted?.dispose();
      await cache.flush();
      await restartedCache.flush();
      database.close();
    }
  },
);

function createWorkspaceLabelDirectory(serverId: string) {
  const { client, directory } = createDirectory(serverId, { workspaceLabels: true });
  const store = useSessionStore.getState();
  store.initializeSession(serverId, client as unknown as DaemonClient, 1);
  store.updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: "test",
    features: {
      directorySync: true,
      projectList: true,
      workspaceLabels: true,
      workspaceMultiplicity: true,
    },
  });
  return { client, directory };
}

async function flushWorkspaceLabels(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

describe("DirectorySync workspace labels", () => {
  it("loads the catalog when an agent route is open before the sidebar", async () => {
    const serverId = "workspace-labels-route-then-full";
    const { directory } = createWorkspaceLabelDirectory(serverId);

    directory.setAgentRouteDemand(["agent-1"]);
    await directory.refreshDemand();
    directory.setDemand({}, true);
    await flushWorkspaceLabels();

    expect(useWorkspaceLabels.getState().hosts[serverId]).toMatchObject({
      status: "online",
      labels: [{ name: "Urgent", color: "red" }],
    });
    directory.dispose();
  });

  it("loads the catalog when the sidebar demands the directory first", async () => {
    const serverId = "workspace-labels-full-first";
    const { directory } = createWorkspaceLabelDirectory(serverId);

    directory.setDemand({}, true);
    await directory.refreshDemand();

    expect(useWorkspaceLabels.getState().hosts[serverId]).toMatchObject({
      status: "online",
      labels: [{ name: "Urgent", color: "red" }],
    });
    directory.dispose();
  });

  it("keeps the picker online during a full refresh", async () => {
    const serverId = "workspace-labels-refresh-no-flicker";
    const { client, directory } = createWorkspaceLabelDirectory(serverId);
    directory.setDemand({}, true);
    await directory.refreshDemand();
    const callsBeforeRefresh = client.listWorkspaceLabelsCalls;
    const statuses: string[] = [];
    const unsubscribe = useWorkspaceLabels.subscribe((state) => {
      const status = state.hosts[serverId]?.status;
      if (status) statuses.push(status);
    });

    await directory.refreshDemand();

    expect(client.listWorkspaceLabelsCalls).toBeGreaterThan(callsBeforeRefresh);
    expect(statuses).not.toContain("offline");
    unsubscribe();
    directory.dispose();
  });

  it("restores the catalog after reconnecting", async () => {
    const serverId = "workspace-labels-reconnect";
    const { client, directory } = createWorkspaceLabelDirectory(serverId);
    directory.setDemand({}, true);
    await directory.refreshDemand();

    directory.connectionChanged({
      client: null,
      status: "offline",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    expect(useWorkspaceLabels.getState().hosts[serverId]?.status).toBe("offline");
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    await flushWorkspaceLabels();

    expect(useWorkspaceLabels.getState().hosts[serverId]).toMatchObject({
      status: "online",
      labels: [{ name: "Urgent", color: "red" }],
    });
    directory.dispose();
  });
});

describe("target read guards", () => {
  function agentEntry(serverId: string, id: string, workspaceId = "target") {
    return {
      agent: { ...projectAgentSnapshot(createAgent(serverId, id)), workspaceId },
      project: null,
    } as unknown as AgentFetchResult["entries"][number];
  }

  it("rejects a ready target that omits its descriptor", async () => {
    const serverId = "target-no-descriptor";
    const { client, directory } = targetDirectory(serverId);
    client.getWorkspaceResult = { ...targetResult("target"), workspace: null };
    await expect(directory.prepareWorkspaceRoute("target")).rejects.toThrow(
      "Workspace lookup did not return its descriptor",
    );
    expect(useSessionStore.getState().sessions[serverId].workspaces.size).toBe(0);
    directory.dispose();
  });

  it("gives up when the workspace directory changes during every target read", async () => {
    const serverId = "target-churn";
    const { client, directory } = targetDirectory(serverId);
    client.holdWorkspaceFetch();
    directory.setDemand({}, true);
    await vi.waitFor(() => expect(client.fetchWorkspacesCalls).toBe(1));
    Object.assign(client, {
      getWorkspace: async (workspaceId: string) => {
        client.getWorkspaceCalls += 1;
        client.emit({
          type: "project.update",
          payload: { kind: "remove", projectId: `churn-${client.getWorkspaceCalls}` },
        });
        return targetResult(workspaceId);
      },
    });
    await expect(directory.prepareWorkspaceRoute("target")).rejects.toThrow(
      "Workspace changed during loading. Please retry.",
    );
    expect(client.getWorkspaceCalls).toBe(3);
    directory.dispose();
  });

  it("leaves an unknown agent unloaded and rejects a reply for another agent", async () => {
    const serverId = "target-agent-guards";
    const { client, directory } = targetDirectory(serverId);
    const fetchAgent = vi.fn(async (): Promise<unknown> => null);
    Object.assign(client, { fetchAgent });

    await directory.prepareAgentRoute("ghost");
    expect(fetchAgent).toHaveBeenCalledWith("ghost");
    expect(useSessionStore.getState().sessions[serverId].agents.has("ghost")).toBe(false);

    fetchAgent.mockResolvedValueOnce({
      agent: projectAgentSnapshot(createAgent(serverId, "other")),
      project: null,
    });
    await expect(directory.refreshAgentSnapshot("ghost")).rejects.toThrow(
      "Agent lookup identity mismatch",
    );
    expect(useSessionStore.getState().sessions[serverId].agents.has("other")).toBe(false);
    directory.dispose();
  });

  it("gives up when an agent's turn changes during every snapshot read", async () => {
    const serverId = "target-agent-churn";
    const { client, directory } = targetDirectory(serverId);
    const agent = createAgent(serverId, "busy");
    directory.acceptAgent(agent);
    let reads = 0;
    Object.assign(client, {
      fetchAgent: async () => {
        reads += 1;
        directory.applyAgentTurnLiveness(agent.id, {
          type: "stream_open",
          turn: { turnId: `turn-${reads}`, startedAt: new Date(reads) },
        });
        return { agent: projectAgentSnapshot(agent), project: null };
      },
    });
    await expect(directory.refreshAgentSnapshot(agent.id)).rejects.toThrow(
      "Agent changed during loading. Please retry.",
    );
    expect(reads).toBe(3);
    directory.dispose();
  });

  it("rejects a workspace agent page that leaks another workspace's agents", async () => {
    const serverId = "target-agent-scope";
    const { client, directory } = targetDirectory(serverId);
    const finish = client.holdAgentFetch();
    const pending = directory.prepareWorkspaceAgents("target");
    await vi.waitFor(() => expect(client.fetchAgentsCalls).toBe(1));
    finish({
      requestId: "agents",
      entries: [agentEntry(serverId, "mine"), agentEntry(serverId, "theirs", "elsewhere")],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await expect(pending).rejects.toThrow("Workspace agent lookup returned an invalid scope");
    expect(useSessionStore.getState().sessions[serverId].agents.size).toBe(0);
    directory.dispose();
  });

  it("drops a workspace agent page that arrives after a reconnect", async () => {
    const serverId = "target-agent-reconnect";
    const { client, directory } = targetDirectory(serverId);
    const finish = client.holdAgentFetch();
    const pending = directory.prepareWorkspaceAgents("target");
    await vi.waitFor(() => expect(client.fetchAgentsCalls).toBe(1));
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    finish({
      requestId: "agents",
      entries: [agentEntry(serverId, "late")],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    expect(await pending).toBe(false);
    expect(useSessionStore.getState().sessions[serverId].agents.has("late")).toBe(false);
    directory.dispose();
  });

  it("does not read workspace agents from a host without targeted reads", async () => {
    const serverId = "target-agent-legacy";
    const { client, directory } = targetDirectory(serverId);
    client.supportsWorkspaceTargetRead = false;
    expect(await directory.prepareWorkspaceAgents("target")).toBe(false);
    expect(client.fetchAgentsCalls).toBe(0);
    directory.dispose();
  });

  it("rejects host-assigned subscription ids supplied by the caller", async () => {
    const serverId = "target-subscription-id";
    const { client, directory } = targetDirectory(serverId);
    await expect(
      directory.refreshAgents({ subscribe: { subscriptionId: "mine" } }),
    ).rejects.toThrow("Subscription IDs are assigned by the host");
    expect(client.fetchAgentsCalls).toBe(0);
    directory.dispose();
  });

  it("ignores a repeated agent route demand", async () => {
    const serverId = "target-route-demand";
    const { client, directory } = targetDirectory(serverId);
    directory.setAgentRouteDemand(["a", "b"]);
    await vi.waitFor(() => expect(client.fetchAgentsCalls).toBe(1));
    directory.setAgentRouteDemand(["b", "a"]);
    directory.setAgentRouteDemand(["a", "b"]);
    await directory.refreshDemand();
    expect(client.fetchAgentsCalls).toBe(2);
    directory.dispose();
  });
});

describe("offline directory", () => {
  function offlineDirectory(serverId: string, checkpoints?: DirectoryCheckpointStorage) {
    serverIds.add(serverId);
    const markAgentReady = vi.fn();
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady,
        markAgentError: () => undefined,
      },
      checkpoints,
    );
    return { directory, markAgentReady };
  }

  it("serves the agents it already holds and refuses host reads", async () => {
    const serverId = "offline-directory";
    const { directory, markAgentReady } = offlineDirectory(serverId);
    useSessionStore.getState().initializeSession(serverId, null as unknown as DaemonClient, 1);
    const agent = createAgent(serverId, "kept");
    directory.acceptAgent(agent);

    const result = await directory.refreshAgents();
    expect([...result.agents.keys()]).toEqual(["kept"]);
    expect(result.subscriptionId).toBeNull();
    expect(markAgentReady).toHaveBeenCalled();
    await expect(directory.refreshWorkspaces()).resolves.toBeUndefined();
    await expect(directory.refreshAgentSnapshot("kept")).rejects.toThrow(
      `Host ${serverId} is not connected`,
    );
    await expect(directory.fetchTimeline("kept", {})).rejects.toThrow(
      `Host ${serverId} is not connected`,
    );
    expect(await directory.prepareWorkspaceRoute("unknown")).toBeNull();
    directory.dispose();
  });

  it("skips cached workspace reads that the session already has or cannot hold", async () => {
    const serverId = "offline-cached-workspace";
    const readWorkspace = vi.fn(async () => ({
      workspace: normalizeWorkspaceDescriptor(createWorkspaceEntry("cached")),
    }));
    const { directory } = offlineDirectory(serverId, {
      readAgent: async () => undefined,
      readWorkspace,
      readDirectory: async () => ({
        agents: new Map(),
        workspaces: new Map(),
        projects: new Map(),
      }),
      commitDirectoryMutations: () => undefined,
    });

    expect(await directory.prepareWorkspaceRoute("cached")).toBeNull();
    expect(readWorkspace).toHaveBeenCalledTimes(1);

    useSessionStore.getState().initializeSession(serverId, null as unknown as DaemonClient, 1);
    expect(await directory.prepareWorkspaceRoute("cached")).toBe("ready");
    expect(await directory.prepareWorkspaceRoute("cached")).toBe("ready");
    expect(readWorkspace).toHaveBeenCalledTimes(2);
    directory.dispose();
  });
});

describe("directory facade writes", () => {
  it("accepts the agent a timeline page carries and persists the change", async () => {
    const serverId = "timeline-agent";
    const commits: unknown[] = [];
    const { client, directory } = targetDirectory(serverId, {
      readAgent: async () => undefined,
      readWorkspace: async () => undefined,
      readDirectory: async () => ({
        agents: new Map(),
        workspaces: new Map(),
        projects: new Map(),
      }),
      commitDirectoryMutations: (_serverId, mutations, checkpoint) =>
        commits.push({ mutations, checkpoint }),
    });
    const agent = { ...createAgent(serverId, "timeline"), title: "From timeline" };
    const page = { requestId: "timeline", agent: projectAgentSnapshot(agent), entries: [] };
    Object.assign(client, { fetchAgentTimeline: vi.fn(async () => page) });

    await expect(directory.fetchTimeline("timeline", { direction: "tail" })).resolves.toBe(page);
    expect(useSessionStore.getState().sessions[serverId].agents.get("timeline")?.title).toBe(
      "From timeline",
    );
    expect(commits.length).toBeGreaterThan(0);
    directory.dispose();
  });

  it("accepts a project snapshot into the session and its checkpoint", () => {
    const serverId = "accept-project";
    const commits: DirectoryReplicaMutation[][] = [];
    const { directory } = targetDirectory(serverId, {
      readAgent: async () => undefined,
      readWorkspace: async () => undefined,
      readDirectory: async () => ({
        agents: new Map(),
        workspaces: new Map(),
        projects: new Map(),
      }),
      commitDirectoryMutations: (_serverId, mutations) => commits.push([...mutations]),
    });
    const project = normalizeProjectDescriptor({
      projectId: "project-9",
      projectDisplayName: "Nine",
      projectRootPath: "/repo/nine",
      projectKind: "git",
    });
    directory.acceptProject(project);
    expect(useSessionStore.getState().sessions[serverId].projects.get("project-9")).toEqual(
      project,
    );
    expect(commits.flat()).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "project", id: "project-9" })]),
    );
    directory.dispose();
  });
});

describe("agent removal and closed turns", () => {
  it("removes an agent's permissions and activity and fails its pending initialization", async () => {
    const serverId = "remove-agent-state";
    const { directory } = targetDirectory(serverId);
    const agent = createAgent(serverId, "doomed");
    directory.acceptAgent(agent);
    const session = () => useSessionStore.getState().sessions[serverId];
    const request = { id: "perm", provider: "codex", name: "shell", kind: "tool" as const };
    useSessionStore.getState().setPendingPermissions(
      serverId,
      new Map([
        ["doomed:perm", { key: "doomed:perm", agentId: agent.id, request }],
        ["other:perm", { key: "other:perm", agentId: "other", request }],
      ]),
    );
    useSessionStore.getState().setAgentLastActivity(agent.id, new Date(1));
    const initKey = getInitKey(serverId, agent.id);
    const initialization = createInitDeferred(initKey, "tail").promise;

    directory.removeAgent(agent.id);

    await expect(initialization).rejects.toThrow("Agent was removed during initialization");
    expect(session().agents.has(agent.id)).toBe(false);
    expect([...session().pendingPermissions.keys()]).toEqual(["other:perm"]);
    expect(useSessionStore.getState().agentLastActivity.has(agent.id)).toBe(false);
    directory.dispose();
  });

  it("archives nothing for an agent it does not hold", () => {
    const serverId = "archive-missing";
    const { directory } = targetDirectory(serverId);
    const before = useSessionStore.getState().sessions[serverId].agents;
    directory.archiveAgent("ghost", "2026-11-01T00:00:00.000Z");
    expect(useSessionStore.getState().sessions[serverId].agents).toBe(before);
    directory.dispose();
  });

  it("forgets the oldest closed turn once an agent has closed too many", () => {
    const serverId = "closed-turn-window";
    const { directory } = targetDirectory(serverId);
    const agent = createAgent(serverId, "busy");
    directory.acceptAgent(agent);
    const open = (turnId: string) =>
      directory.applyAgentTurnLiveness(agent.id, {
        type: "stream_open",
        turn: { turnId, startedAt: new Date(1) },
      });
    const phase = () =>
      useSessionStore.getState().sessions[serverId].agents.get(agent.id)?.turn.phase;
    for (let index = 0; index <= 128; index += 1) {
      open(`turn-${index}`);
      directory.applyAgentTurnLiveness(agent.id, { type: "stream_close", turnId: `turn-${index}` });
    }

    open("turn-1");
    expect(phase()).toBe("idle");
    open("turn-0");
    expect(phase()).toBe("open");
    directory.dispose();
  });
});
