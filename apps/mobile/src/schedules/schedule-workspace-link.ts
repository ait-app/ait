import type { ScheduleSummary } from "@ait/protocol/schedule/types";

/**
 * Where the row can jump to. Only the cross-workspace Schedules page passes it: inside a
 * workspace's own schedule tab the row is already in its workspace.
 */
export interface ScheduleRowWorkspaceLink {
  /** The schedule's workspace, or the target session's; null when neither is still open. */
  workspaceId: string | null;
  /** The session an `agent` target sends to, while it still exists. */
  targetAgentId: string | null;
}

/** The open workspace and live target session a schedule row can jump to. */
export function resolveScheduleWorkspaceLink(
  schedule: Pick<ScheduleSummary, "workspaceId" | "target"> & { serverId: string },
  agentsByKey: ReadonlyMap<string, unknown>,
  agentWorkspaceByKey: ReadonlyMap<string, string>,
  openWorkspaceKeys: ReadonlyMap<string, unknown>,
): ScheduleRowWorkspaceLink {
  const { serverId, target } = schedule;
  const isOpen = (id: string | null | undefined): id is string =>
    Boolean(id) && openWorkspaceKeys.has(`${serverId}:${id}`);
  const agentKey = target.type === "agent" ? `${serverId}:${target.agentId}` : null;
  const targetAgentId =
    target.type === "agent" && agentKey && agentsByKey.has(agentKey) ? target.agentId : null;
  const agentWorkspaceId = agentKey ? agentWorkspaceByKey.get(agentKey) : undefined;
  const workspaceId = isOpen(schedule.workspaceId)
    ? schedule.workspaceId
    : isOpen(agentWorkspaceId)
      ? agentWorkspaceId
      : null;
  return { workspaceId, targetAgentId };
}
