import { useState } from "react";
import { useTranslation } from "react-i18next";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceShares } from "@/sharing/share-lists";
import { sourceTarget } from "./agent-share-action";
import { SharingStatus } from "./session-access";
import { ShareManagerSheet, type ShareResourceTarget } from "./share-manager-sheet";

/**
 * Tells the owner that the workspace on screen is shared right now. It takes no room while
 * nothing is shared: starting a share belongs to the workspace and session menus.
 */
export function WorkspaceShareStatus({
  serverId,
  workspaceId,
  agentId,
  style,
}: {
  serverId: string;
  workspaceId: string;
  /** The session in view, whose own share counts and can be managed from here. */
  agentId: string | null;
  /** Spacing for the pill, applied only while it shows. */
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<ShareResourceTarget | null>(null);
  const scope = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const agent = agentId ? session?.agents.get(agentId) : undefined;
      const live = agent && !agent.archivedAt ? agent : undefined;
      return {
        projectId: session?.workspaces.get(workspaceId)?.projectId,
        agentId: live?.id,
        agentTitle: live?.title || live?.id,
      };
    }),
  );
  const shares = useWorkspaceShares(
    serverId,
    { id: workspaceId, projectId: scope.projectId },
    scope.agentId,
  );
  return (
    <>
      {shares.length ? (
        <View style={style}>
          <SharingStatus
            shares={shares}
            serverId={serverId}
            agentId={scope.agentId}
            label={t("sharing.sharedNow")}
            onManage={(source) => {
              if (source) setTarget(sourceTarget(serverId, source));
              else if (scope.agentId && scope.agentTitle)
                setTarget({
                  serverId,
                  resourceKey: scope.agentId,
                  resourceKind: "agent",
                  displayName: scope.agentTitle,
                });
            }}
          />
        </View>
      ) : null}
      {target ? (
        <ShareManagerSheet visible target={target} onClose={() => setTarget(null)} />
      ) : null}
    </>
  );
}
