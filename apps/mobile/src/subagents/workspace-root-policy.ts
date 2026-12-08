import { isWorkspaceManagerAgentLabels } from "@ait/protocol/agent-labels";
import type { Agent } from "@/stores/session-store";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

type WorkspaceAgent = Pick<Agent, "parentAgentId" | "workspaceId"> & Partial<Pick<Agent, "labels">>;

export function isWorkspaceRootAgent(
  agent: WorkspaceAgent,
  parentAgent: (Pick<Agent, "workspaceId"> & Partial<Pick<Agent, "labels">>) | undefined,
): boolean {
  // The manager Agent lives in its own Workspace Manager tab, never as a root Agent tab.
  if (isWorkspaceManagerAgentLabels(agent.labels)) {
    return false;
  }
  // Agents the hidden manager starts are the user's work: they open as ordinary root tabs.
  if (!agent.parentAgentId || isWorkspaceManagerAgentLabels(parentAgent?.labels)) {
    return true;
  }

  const workspaceId = normalizeWorkspaceOpaqueId(agent.workspaceId);
  const parentWorkspaceId = normalizeWorkspaceOpaqueId(parentAgent?.workspaceId);
  return Boolean(workspaceId && parentWorkspaceId && workspaceId !== parentWorkspaceId);
}
