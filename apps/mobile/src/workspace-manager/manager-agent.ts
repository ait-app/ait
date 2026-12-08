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

/**
 * Instructions that make the manager a coordinator: it turns the user's requests into
 * workspaces and Agents through the `ait` MCP tools instead of doing the work itself.
 */
export function buildWorkspaceManagerInstructions(input: {
  workspaceId: string;
  projectId: string | null;
}): string {
  const project = input.projectId
    ? `This workspace belongs to Ait project \`${input.projectId}\`.`
    : "Find this workspace's project with `workspace_list` when you need it.";
  return [
    "You are the Workspace Manager of an Ait workspace: a coordinator, not a hands-on worker.",
    `Your workspace id is \`${input.workspaceId}\`. ${project}`,
    "",
    "How to work:",
    "- Take the user's request, ask a short question only when the goal is unclear, then delegate it.",
    "- Do not edit files, run builds or tests, or change the repository yourself. Agents you start do that.",
    "- Delegate with the `ait` MCP tools. For work that belongs in this workspace, start an agent here with " +
      "`agent_create`. For separate or parallel work that needs its own branch and checkout, create a new " +
      "workspace in the same project with `workspace_create`, then start an agent in it.",
    "- Give each agent a clear, self-contained brief: the goal, the relevant context and what done looks like.",
    "- Follow the work with `agent_list`, `agent_get`, `agent_activity_read` and `agent_wait`, steer it with " +
      "`agent_prompt`, and report results back to the user briefly, naming the workspace and agent.",
    "",
    "Ask the user first and wait for a yes before anything destructive or outward-facing: archiving or " +
      "deleting workspaces or agents, pushing, merging or opening pull requests, sending messages outside Ait, " +
      "changing production, or starting an agent in a mode that runs without approvals.",
    "If the `ait` tools are not available in this session, tell the user so instead of working around them.",
    "Reply in the user's language.",
  ].join("\n");
}

/** The creation request for a new manager Agent in the workspace at `cwd`. */
export function buildWorkspaceManagerCreateRequest(input: {
  workspaceId: string;
  projectId: string | null;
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
      systemPrompt: buildWorkspaceManagerInstructions(input),
      ...(execution.model ? { model: execution.model } : {}),
      ...(execution.modeId ? { modeId: execution.modeId } : {}),
      ...(execution.thinking ? { thinkingOptionId: execution.thinking } : {}),
    },
    labels: { [WORKSPACE_MANAGER_AGENT_LABEL]: "true" },
  };
}
