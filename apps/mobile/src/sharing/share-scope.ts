import type { ShareSetting } from "@ait/protocol/messages";

export interface AgentScope {
  workspaceId?: string;
  projectId?: string;
  creatorShareId?: string;
  creatorUserId?: string;
}

export function coversWorkspace(
  share: Pick<ShareSetting, "resourceKind" | "resourceKey">,
  workspace: { id?: string; projectId?: string },
): boolean {
  switch (share.resourceKind) {
    case "workspace":
      return share.resourceKey === workspace.id;
    case "project":
      return share.resourceKey === workspace.projectId;
    case "node":
      return true;
    case "agent":
      return false;
  }
}

// Describe published grants, not a live authorization decision for a particular device.
export function coversAgent(setting: ShareSetting, agentId: string, scope?: AgentScope): boolean {
  if (setting.state !== "accepted" || setting.permission === "submitter") return false;
  if (setting.resourceKind === "agent") return setting.resourceKey === agentId;
  if (!scope || !coversWorkspace(setting, { id: scope.workspaceId, projectId: scope.projectId })) {
    return false;
  }
  if (typeof setting.permission === "string") return true;
  switch (setting.permission.custom.agents) {
    case "disabled":
      return false;
    case "all":
      return true;
    case "own":
      return Boolean(
        scope.creatorUserId &&
        setting.shareId &&
        setting.shareId === scope.creatorShareId &&
        (setting.audience !== "members" || setting.recipients.includes(scope.creatorUserId)),
      );
  }
}
