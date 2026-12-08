import { useCallback, useMemo } from "react";
import { router } from "expo-router";
import { CircleAlert, CircleX } from "lucide-react-native";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTaskBoardModel } from "@/task-board/use-task-board";
import { buildTasksRoute } from "@/utils/host-routes";
import { countStatusBarTasks, type TaskGroupCount } from "./model";
import { ICON_SIZE, StatusBarCard, StatusBarItem, StatusBarValue } from "./parts";

/**
 * Every host's root tasks: how many run, how many wait on the user, how many failed. A quiet
 * hollow zero when nothing is going on.
 */
export function TasksItems() {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const { roots } = useTaskBoardModel();
  const fallbackTitle = t("agentList.fallbackTitle");
  const counts = useMemo(
    () =>
      countStatusBarTasks(
        roots.map((task) => ({ bucket: task.bucket, title: task.agent.title || fallbackTitle })),
      ),
    [fallbackTitle, roots],
  );
  const openTasks = useCallback(() => router.push(buildTasksRoute()), []);
  const action = t("statusBar.tasks.action");
  const card = (headline: string, group: TaskGroupCount, tone?: "warning" | "danger") => (
    <StatusBarCard
      headline={headline}
      lines={group.titles.map((title) => ({ text: title, tone }))}
      action={action}
    />
  );

  if (counts.running.count + counts.attention.count + counts.failed.count === 0) {
    const idle = t("statusBar.tasks.idle");
    return (
      <StatusBarItem
        id="tasks-idle"
        zone="right"
        onPress={openTasks}
        accessibilityLabel={idle}
        content={
          <StatusBarCard
            headline={idle}
            lines={[{ text: t("statusBar.tasks.idleDetail") }]}
            action={action}
          />
        }
      >
        <View style={styles.hollow} />
        <StatusBarValue muted>0</StatusBarValue>
      </StatusBarItem>
    );
  }

  const running = t("statusBar.tasks.running", { count: counts.running.count });
  const attention = t("sidebar.tasks.needYou", { count: counts.attention.count });
  const failed = t("statusBar.tasks.failed", { count: counts.failed.count });
  return (
    <>
      {counts.running.count > 0 ? (
        <StatusBarItem
          id="tasks-running"
          zone="right"
          onPress={openTasks}
          accessibilityLabel={running}
          content={card(running, counts.running)}
        >
          <View style={styles.runningDot} />
          <StatusBarValue>{counts.running.count}</StatusBarValue>
        </StatusBarItem>
      ) : null}
      {counts.attention.count > 0 ? (
        <StatusBarItem
          id="tasks-attention"
          zone="right"
          onPress={openTasks}
          accessibilityLabel={attention}
          content={card(attention, counts.attention, "warning")}
        >
          <CircleAlert size={ICON_SIZE} color={theme.colors.statusDotWarning} />
          <StatusBarValue>{counts.attention.count}</StatusBarValue>
        </StatusBarItem>
      ) : null}
      {counts.failed.count > 0 ? (
        <StatusBarItem
          id="tasks-failed"
          zone="right"
          onPress={openTasks}
          accessibilityLabel={failed}
          content={card(failed, counts.failed, "danger")}
        >
          <CircleX size={ICON_SIZE} color={theme.colors.statusDotDanger} />
          <StatusBarValue>{counts.failed.count}</StatusBarValue>
        </StatusBarItem>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  runningDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
    backgroundColor: theme.colors.statusDotRunning,
  },
  hollow: {
    width: 7,
    height: 7,
    borderRadius: 4,
    borderWidth: 1,
    flexShrink: 0,
    borderColor: theme.colors.foregroundMuted,
  },
}));
