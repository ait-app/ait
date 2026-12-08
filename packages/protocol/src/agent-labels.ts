export const PARENT_AGENT_ID_LABEL = "ait.agent.parent-id";
/** What daemons that predate the rename write; still read so those connections keep their tree. */
export const LEGACY_PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";
/** Written by a daemon that was called from another host: that host's `serverId` and the caller agent. */
export const PARENT_SERVER_ID_LABEL = "ait.parent.server-id";
export const REMOTE_PARENT_AGENT_ID_LABEL = "ait.parent.agent-id";
const OPEN_AGENT_TAB_LABEL_PREFIX = "paseo.open-agent-tab.";
/**
 * Marks a workspace's manager Agent. Clients keep such an Agent out of agent lists and tabs and
 * show it only in the workspace's Workspace Manager tab.
 */
export const WORKSPACE_MANAGER_AGENT_LABEL = "ait.workspace-manager";

/** Whether `labels` mark the workspace's manager Agent. */
export function isWorkspaceManagerAgentLabels(
  labels: Record<string, unknown> | null | undefined,
): boolean {
  return labels?.[WORKSPACE_MANAGER_AGENT_LABEL] === "true";
}

export function getOpenAgentTabLabel(clientId: string): string {
  return `${OPEN_AGENT_TAB_LABEL_PREFIX}${clientId}`;
}

export function isOpenAgentTabLabel(label: string): boolean {
  return label.startsWith(OPEN_AGENT_TAB_LABEL_PREFIX);
}

export function getParentAgentIdFromLabels(labels: Record<string, unknown> | null | undefined) {
  return (
    readNonEmptyLabel(labels, PARENT_AGENT_ID_LABEL) ??
    readNonEmptyLabel(labels, LEGACY_PARENT_AGENT_ID_LABEL)
  );
}

function readNonEmptyLabel(labels: Record<string, unknown> | null | undefined, key: string) {
  const value = labels?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** The calling agent on another host, only when both labels are present. */
export function getRemoteParentFromLabels(
  labels: Record<string, unknown> | null | undefined,
): { serverId: string; agentId: string } | null {
  const serverId = readNonEmptyLabel(labels, PARENT_SERVER_ID_LABEL);
  const agentId = readNonEmptyLabel(labels, REMOTE_PARENT_AGENT_ID_LABEL);
  return serverId && agentId ? { serverId, agentId } : null;
}
