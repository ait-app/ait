import {
  isWorkspaceManagerAgentLabels,
  WORKSPACE_MANAGER_AGENT_LABEL,
} from "@ait/protocol/agent-labels";
import type { CreateAgentRequestOptions } from "@ait/client/internal/daemon-client";
import type { Agent } from "@/stores/session-store";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

/** Provider settings the user picks for the manager Agent. */
export interface WorkspaceManagerExecution {
  provider: string;
  model: string | null;
  modeId: string | null;
  thinking: string | null;
}

/** Title the manager Agent carries, for hosts and older clients that still list it. */
export const WORKSPACE_MANAGER_AGENT_TITLE = "Workspace Manager";

/**
 * The workspace's current manager Agent: the newest unarchived Agent in the workspace that
 * carries the manager label. Older managers are archived when the provider changes, so at most
 * one is normally live; picking the newest keeps a race between devices deterministic.
 */
export function selectWorkspaceManagerAgent(
  agents: ReadonlyMap<string, Agent> | undefined,
  workspaceId: string,
): Agent | null {
  const target = normalizeWorkspaceOpaqueId(workspaceId);
  if (!agents || !target) return null;
  let newest: Agent | null = null;
  for (const agent of agents.values()) {
    if (
      agent.archivedAt ||
      !isWorkspaceManagerAgentLabels(agent.labels) ||
      normalizeWorkspaceOpaqueId(agent.workspaceId) !== target
    ) {
      continue;
    }
    if (!newest || agent.createdAt > newest.createdAt) newest = agent;
  }
  return newest;
}

/** The creation request for a new manager Agent in the workspace at `cwd`. */
export function buildWorkspaceManagerCreateRequest(input: {
  workspaceId: string;
  cwd: string;
  execution: WorkspaceManagerExecution;
  idempotencyKey: string;
}): CreateAgentRequestOptions {
  const { execution } = input;
  return {
    idempotencyKey: input.idempotencyKey,
    workspaceId: input.workspaceId,
    config: {
      provider: execution.provider,
      cwd: input.cwd,
      title: WORKSPACE_MANAGER_AGENT_TITLE,
      ...(execution.model ? { model: execution.model } : {}),
      ...(execution.modeId ? { modeId: execution.modeId } : {}),
      ...(execution.thinking ? { thinkingOptionId: execution.thinking } : {}),
    },
    labels: { [WORKSPACE_MANAGER_AGENT_LABEL]: "true" },
  };
}
