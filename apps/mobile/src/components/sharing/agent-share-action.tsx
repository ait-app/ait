import { useState } from "react";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import { OwnerSharing } from "./session-access";
import { ShareManagerSheet, type ShareResourceTarget } from "./share-manager-sheet";

export function AgentShareAction({
  serverId,
  agentId,
  inTabBar = false,
  iconOnly = false,
}: {
  serverId: string;
  agentId: string;
  inTabBar?: boolean;
  iconOnly?: boolean;
}) {
  const [target, setTarget] = useState<ShareResourceTarget | null>(null);
  const scope = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const agent = session?.agents.get(agentId);
      if (!agent || agent.archivedAt) return null;
      const workspaceId = agent.workspaceId;
      return {
        title: agent.title || agentId,
        workspaceId,
        projectId: workspaceId ? session.workspaces.get(workspaceId)?.projectId : undefined,
        creatorShareId: agent.labels?.["ait.guest.share-id"],
        creatorUserId: agent.labels?.["ait.guest.user-id"],
      };
    }),
  );
  if (!scope) return null;
  return (
    <>
      <OwnerSharing
        serverId={serverId}
        agentId={agentId}
        scope={scope}
        inTabBar={inTabBar}
        iconOnly={iconOnly}
        onPress={(source) =>
          setTarget(
            source
              ? {
                  serverId,
                  resourceKey: source.resourceKey,
                  resourceKind: source.resourceKind,
                  displayName: source.displayName || source.resourceKey || serverId,
                  projectName: source.projectName ?? undefined,
                }
              : { serverId, resourceKey: agentId, resourceKind: "agent", displayName: scope.title },
          )
        }
      />
      {target ? (
        <ShareManagerSheet visible target={target} onClose={() => setTarget(null)} />
      ) : null}
    </>
  );
}
