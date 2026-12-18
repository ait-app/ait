import { useState } from "react";
import { useSessionStore } from "@/stores/session-store";
import { OwnerSharing } from "./session-access";
import { ShareManagerSheet } from "./share-manager-sheet";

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
  const [sharing, setSharing] = useState(false);
  const title = useSessionStore((state) => {
    const agent = state.sessions[serverId]?.agents.get(agentId);
    return agent && !agent.archivedAt ? agent.title || agentId : null;
  });
  if (!title) return null;
  return (
    <>
      <OwnerSharing
        serverId={serverId}
        agentId={agentId}
        inTabBar={inTabBar}
        iconOnly={iconOnly}
        onPress={() => setSharing(true)}
      />
      {sharing ? (
        <ShareManagerSheet
          visible
          target={{ serverId, resourceKey: agentId, resourceKind: "agent", displayName: title }}
          onClose={() => setSharing(false)}
        />
      ) : null}
    </>
  );
}
