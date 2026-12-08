import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTaskBoardModel } from "./use-task-board";
import { taskLane } from "./model";

/**
 * How many root tasks are waiting on the user: the ones asking for input and the ones whose
 * work is ready to review. Running and finished tasks need nothing from them.
 */
export function useTasksNeedingYouCount(): number {
  const { roots } = useTaskBoardModel();
  let count = 0;
  for (const task of roots) {
    const lane = taskLane(task.bucket);
    if (lane === "needs_action" || lane === "review") count += 1;
  }
  return count;
}

/**
 * The task row's one number. It is neutral on purpose: the lanes already have their colours on
 * the board, and here the only question is whether anything needs the user. Nothing at zero.
 */
export function SidebarTaskCounts() {
  const { t } = useTranslation();
  const count = useTasksNeedingYouCount();
  if (count === 0) return null;
  const label = t("sidebar.tasks.needYou", { count });
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <View testID="sidebar-task-counts" accessibilityLabel={label}>
          <Text style={styles.count}>{count}</Text>
        </View>
      </TooltipTrigger>
      <TooltipContent side="right" align="center" offset={8}>
        <Text style={styles.tooltipText}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  count: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
}));
