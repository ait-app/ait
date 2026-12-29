import { useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { MenuSeparator, menuRowContentInset } from "@/components/ui/menu";
import { StatusBadge } from "@/components/ui/status-badge";
import { useSessionStore } from "@/stores/session-store";
import { ComposerTrackPill, ComposerTrackRow, type ComposerTrackPillSegment } from "./tracks";
import {
  readBackgroundTasks,
  type BackgroundTaskItem,
  type BackgroundTasksSnapshot,
} from "./background-tasks-model";

export function useAgentBackgroundTasks(
  serverId: string,
  agentId: string,
): BackgroundTasksSnapshot | null {
  const raw = useSessionStore(
    (state) =>
      (
        state.sessions[serverId]?.agents.get(agentId) ??
        state.sessions[serverId]?.agentDetails.get(agentId)
      )?.runtimeInfo?.extra?.backgroundTasks,
  );
  return useMemo(() => readBackgroundTasks(raw), [raw]);
}

export function AgentBackgroundTasksTrack({
  serverId,
  agentId,
  backgroundTasks,
}: {
  serverId: string;
  agentId: string;
  backgroundTasks: BackgroundTasksSnapshot | null;
}) {
  const supportsSteer = useSessionStore((state) => {
    const agent =
      state.sessions[serverId]?.agents.get(agentId) ??
      state.sessions[serverId]?.agentDetails.get(agentId);
    return agent?.capabilities?.supportsSteer === true;
  });
  if (!backgroundTasks || backgroundTasks.tasks.length === 0) {
    return null;
  }
  return <BackgroundTasksTrack backgroundTasks={backgroundTasks} supportsSteer={supportsSteer} />;
}

export function BackgroundTasksTrack({
  backgroundTasks,
  supportsSteer = false,
}: {
  backgroundTasks: BackgroundTasksSnapshot;
  supportsSteer?: boolean;
}) {
  const { t } = useTranslation();
  const count = backgroundTasks.tasks.length;
  const label = backgroundTasks.waiting
    ? t("agentControls.backgroundTasks.waitingPill", { count })
    : t("agentControls.backgroundTasks.activePill", { count });
  const segments = useMemo<readonly ComposerTrackPillSegment[]>(
    () => [
      {
        bucket: backgroundTasks.waiting ? "attention" : "running",
        text: label,
      },
    ],
    [backgroundTasks.waiting, label],
  );

  return (
    <ComposerTrackPill
      testID="agent-background-tasks-pill"
      segments={segments}
      panelTitle={t("agentControls.backgroundTasks.title")}
      accessibilityLabel={label}
    >
      <View testID="agent-background-tasks-card">
        {backgroundTasks.tasks.map((task) => (
          <BackgroundTaskRow key={task.id} task={task} />
        ))}
        {backgroundTasks.waiting && supportsSteer ? (
          <>
            <MenuSeparator />
            <View style={styles.hint} testID="background-tasks-steer-hint">
              <Text style={styles.hintText}>{t("agentControls.backgroundTasks.steerHint")}</Text>
            </View>
          </>
        ) : null}
      </View>
    </ComposerTrackPill>
  );
}

function BackgroundTaskRow({ task }: { task: BackgroundTaskItem }) {
  const { t } = useTranslation();
  const kindLabel = t(`agentControls.backgroundTasks.kind.${task.kind}`);
  return (
    <ComposerTrackRow testID={`background-task-${task.id}`}>
      <View style={styles.rowContent}>
        <View style={styles.rowHeader}>
          <StatusBadge label={kindLabel} variant={task.kind === "schedule" ? "warning" : "muted"} />
          {task.isDaemon ? (
            <StatusBadge label={t("agentControls.backgroundTasks.daemon")} variant="muted" />
          ) : null}
          <Text style={styles.summary} numberOfLines={2}>
            {task.summary}
          </Text>
        </View>
        {task.description ? (
          <Text style={styles.description} numberOfLines={2}>
            {task.description}
          </Text>
        ) : null}
      </View>
    </ComposerTrackRow>
  );
}

const styles = StyleSheet.create((theme) => ({
  rowContent: {
    flex: 1,
    gap: theme.spacing[1],
    minWidth: 0,
  },
  rowHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  summary: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  description: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  hint: {
    paddingHorizontal: menuRowContentInset(theme),
    paddingVertical: theme.spacing[2],
  },
  hintText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
