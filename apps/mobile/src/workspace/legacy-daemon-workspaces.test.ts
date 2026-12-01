import { afterEach, describe, expect, it } from "vitest";
import type { DaemonClient, FetchAgentsEntry } from "@ait/client/internal/daemon-client";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { deriveWorkspaceAgentVisibility } from "@/workspace-tabs/agent-visibility";
import { buildAgentDirectoryState } from "@/utils/agent-directory-sync";
import { applyLegacyDaemonWorkspaceOwnership } from "./legacy-daemon-workspaces";

const SERVER_ID = "srv_legacy";

function legacyAgent(input: {
  id: string;
  cwd: string;
  status?: FetchAgentsEntry["agent"]["status"];
  updatedAt?: string;
}): FetchAgentsEntry {
  const updatedAt = input.updatedAt ?? "2026-06-18T10:00:00.000Z";
  return {
    agent: {
      id: input.id,
      provider: "mock",
      cwd: input.cwd,
      model: null,
      createdAt: updatedAt,
      updatedAt,
      lastUserMessageAt: null,
      status: input.status ?? "idle",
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
    },
    project: {
      projectKey: "/repo",
      projectName: "repo",
      workspaceName: "app",
      checkout: {
        cwd: input.cwd,
        isGit: true,
        currentBranch: "main",
        remoteUrl: "git@example.com:repo/app.git",
        worktreeRoot: input.cwd,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: "/repo",
      },
    },
  };
}

function getSnapshotAgent(snapshot: { agents: Map<string, Agent> }, agentId: string): Agent {
  const agent = snapshot.agents.get(agentId);
  if (!agent) {
    throw new Error(`test agent missing: ${agentId}`);
  }
  return agent;
}

afterEach(() => {
  useSessionStore.getState().clearSession(SERVER_ID);
});

describe("applyLegacyDaemonWorkspaceOwnership", () => {
  it("keeps old-daemon agent updates attached to the path-backed workspace", () => {
    const snapshot = buildAgentDirectoryState({
      serverId: SERVER_ID,
      entries: [legacyAgent({ id: "agent-running", cwd: "/repo/app", status: "running" })],
    });
    const store = useSessionStore.getState();
    store.initializeSession(SERVER_ID, null as unknown as DaemonClient);
    store.updateSessionServerInfo(SERVER_ID, {
      serverId: SERVER_ID,
      hostname: null,
      version: "0.1.96",
    });
    const cachedAgent = getSnapshotAgent(snapshot, "agent-running");
    snapshot.agents.set(cachedAgent.id, { ...cachedAgent, workspaceId: "/repo/app" });
    store.setAgents(SERVER_ID, snapshot.agents);

    const existingAgent = getSnapshotAgent(snapshot, "agent-running");
    const oldDaemonUpdate: Agent = {
      ...existingAgent,
      workspaceId: undefined,
      updatedAt: new Date("2026-06-18T10:01:00.000Z"),
      lastActivityAt: new Date("2026-06-18T10:01:00.000Z"),
    };

    const stampedUpdate = applyLegacyDaemonWorkspaceOwnership({
      serverId: SERVER_ID,
      agent: oldDaemonUpdate,
    });
    const visibility = deriveWorkspaceAgentVisibility({
      sessionAgents: new Map([[stampedUpdate.id, stampedUpdate]]),
      workspaceId: "/repo/app",
    });

    expect(stampedUpdate.workspaceId).toBe("/repo/app");
    expect(visibility.activeAgentIds).toEqual(new Set(["agent-running"]));
  });
});

describe("applyLegacyDaemonWorkspaceOwnership fallbacks", () => {
  function baseAgent(cwd: string): Agent {
    const snapshot = buildAgentDirectoryState({
      serverId: SERVER_ID,
      entries: [legacyAgent({ id: "agent-new", cwd })],
    });
    return { ...getSnapshotAgent(snapshot, "agent-new"), workspaceId: undefined };
  }

  function startSession(version: { workspaceMultiplicity?: boolean } = {}) {
    const store = useSessionStore.getState();
    store.initializeSession(SERVER_ID, null as unknown as DaemonClient);
    store.updateSessionServerInfo(SERVER_ID, {
      serverId: SERVER_ID,
      hostname: null,
      version: "0.1.96",
      ...(version.workspaceMultiplicity === undefined
        ? {}
        : { features: { workspaceMultiplicity: version.workspaceMultiplicity } }),
    });
  }

  it("keeps an agent that already names its workspace", () => {
    const agent = { ...baseAgent("/repo/app"), workspaceId: "ws-1" };
    expect(applyLegacyDaemonWorkspaceOwnership({ serverId: SERVER_ID, agent })).toBe(agent);
  });

  it("leaves agents alone on hosts with workspace multiplicity", () => {
    startSession({ workspaceMultiplicity: true });
    const agent = baseAgent("/repo/app");
    expect(applyLegacyDaemonWorkspaceOwnership({ serverId: SERVER_ID, agent })).toBe(agent);
  });

  it("places an unknown legacy agent in the workspace for its directory", () => {
    startSession();
    useSessionStore.getState().setWorkspaces(
      SERVER_ID,
      new Map([
        [
          "ws-app",
          {
            id: "ws-app",
            projectId: "repo",
            projectDisplayName: "repo",
            projectRootPath: "/repo",
            workspaceDirectory: "/repo/app/",
            projectKind: "git",
            workspaceKind: "local_checkout",
            name: "app",
            status: "done",
            statusEnteredAt: null,
            archivingAt: null,
            diffStat: null,
            scripts: [],
          },
        ],
      ]),
    );
    const agent = baseAgent("/repo/app");
    expect(applyLegacyDaemonWorkspaceOwnership({ serverId: SERVER_ID, agent }).workspaceId).toBe(
      "ws-app",
    );
  });

  it("falls back to the agent's directory as its workspace", () => {
    startSession();
    const agent = baseAgent("/repo/other");
    expect(applyLegacyDaemonWorkspaceOwnership({ serverId: SERVER_ID, agent }).workspaceId).toBe(
      "/repo/other",
    );
  });

  it("cannot place a legacy agent without a directory", () => {
    startSession();
    const agent = { ...baseAgent("/repo/app"), cwd: "" };
    expect(applyLegacyDaemonWorkspaceOwnership({ serverId: SERVER_ID, agent })).toBe(agent);
  });
});
