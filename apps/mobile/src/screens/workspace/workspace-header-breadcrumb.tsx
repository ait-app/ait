import { useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ScreenTitle } from "@/components/headers/screen-title";
import { extraMutedIconColorMapping } from "@/components/ui/icon-color";
import {
  useSidebarProjectStatusBucket,
  type SidebarStateBucket,
  type SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";

const ThemedChevronRight = withUnistyles(ChevronRight);

/**
 * The wide header's title: the project the workspace belongs to, then the workspace itself.
 *
 * The workspace is where you are, so it keeps the title weight and gives up its width last; the
 * project is the way back up and reads muted. A project name that only repeats the workspace name
 * is left out rather than shown as a crumb that leads nowhere new.
 */
export function WorkspaceHeaderBreadcrumb({
  project,
  workspace,
  showProject,
  serverId,
  workspaceId,
}: {
  project: string;
  workspace: string;
  showProject: boolean;
  /** With the workspace's identity, the title is followed by its status while it has one. */
  serverId?: string;
  workspaceId?: string;
}) {
  return (
    <View style={styles.row}>
      {showProject ? (
        <>
          <Text testID="workspace-header-subtitle" style={styles.project} numberOfLines={1}>
            {project}
          </Text>
          <View style={styles.separator} testID="workspace-header-breadcrumb-separator">
            <ThemedChevronRight size={14} uniProps={extraMutedIconColorMapping} />
          </View>
        </>
      ) : null}
      <ScreenTitle testID="workspace-header-title">{workspace}</ScreenTitle>
      {serverId && workspaceId ? (
        <WorkspaceHeaderStatus serverId={serverId} workspaceId={workspaceId} />
      ) : null}
    </View>
  );
}

type ShownStatus = Extract<SidebarStateBucket, "running" | "needs_input" | "failed">;

const SHOWN_STATUSES: readonly SidebarStateBucket[] = ["running", "needs_input", "failed"];

function isShownStatus(bucket: SidebarStateBucket | null): bucket is ShownStatus {
  return bucket !== null && SHOWN_STATUSES.includes(bucket);
}

/**
 * The workspace's status as its sidebar row shows it, in words. Only the states that are still
 * moving or want something are shown; a finished or idle workspace has no chip.
 */
function WorkspaceHeaderStatus({
  serverId,
  workspaceId,
}: {
  serverId: string;
  workspaceId: string;
}) {
  const { t } = useTranslation();
  // The sidebar's own derivation: a project aggregate over this one workspace is that
  // workspace's bucket. It reads only the placement's identity.
  const placements = useMemo(
    () => [{ serverId, workspaceId } as SidebarWorkspacePlacement],
    [serverId, workspaceId],
  );
  const bucket = useSidebarProjectStatusBucket({ workspaces: placements, enabled: true });
  if (!isShownStatus(bucket)) {
    return null;
  }
  return (
    <View style={styles.status} testID="workspace-header-status">
      <View style={[styles.statusDot, statusDotStyle(bucket)]} />
      <Text style={styles.statusLabel} numberOfLines={1}>
        {t(`workspace.headerStatus.${bucket}`)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minWidth: 0,
    flexShrink: 1,
    overflow: "hidden",
  },
  // Shrinks well before the workspace name does: a clipped project is still recognizable.
  project: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    flexShrink: 4,
    minWidth: 0,
  },
  separator: {
    flexShrink: 0,
  },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    flexShrink: 0,
    marginLeft: theme.spacing[2],
  },
  statusDot: {
    width: theme.spacing[1.5],
    height: theme.spacing[1.5],
    borderRadius: theme.borderRadius.full,
  },
  statusDotRunning: { backgroundColor: theme.colors.statusDotRunning },
  statusDotNeedsInput: { backgroundColor: theme.colors.statusDotWarning },
  statusDotFailed: { backgroundColor: theme.colors.statusDotDanger },
  statusLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));

// Read at render time: a module-scope map would capture the styles before the persisted theme loads.
function statusDotStyle(status: ShownStatus) {
  switch (status) {
    case "running":
      return styles.statusDotRunning;
    case "needs_input":
      return styles.statusDotNeedsInput;
    case "failed":
      return styles.statusDotFailed;
  }
}
