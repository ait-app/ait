import { ScrollView, useWindowDimensions } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { useTranslation } from "react-i18next";
import {
  ContextWindowRing,
  formatSessionCost,
  getProgressColor,
  getUsageLevel,
  getUsagePercentage,
} from "@/components/context-window-meter";
import { formatTokenCount } from "@/components/context-window-meter.utils";
import { useHostFeature } from "@/runtime/host-features";
import { ChatStatistics } from "@/components/agent-statistics";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { StatusBarCard, StatusBarItem, StatusBarValue } from "./parts";

const RING_SIZE = 14;
const RING_STROKE = 2;

export interface FocusedAgentUsage {
  serverId: string | null;
  agentId: string | null;
  maxTokens: number | null;
  usedTokens: number | null;
  totalCostUsd: number | null;
}

/** The focused agent's last reported usage on the active workspace's host. */
export function useFocusedAgentUsage(serverId: string | null): FocusedAgentUsage {
  return useSessionStore(
    useShallow((state) => {
      const session = serverId ? state.sessions[serverId] : undefined;
      const agentId = session?.focusedAgentId ?? null;
      const usage = agentId ? session?.agents.get(agentId)?.lastUsage : undefined;
      return {
        serverId,
        agentId,
        maxTokens: usage?.contextWindowMaxTokens ?? null,
        usedTokens: usage?.contextWindowUsedTokens ?? null,
        totalCostUsd: usage?.totalCostUsd ?? null,
      };
    }),
  );
}

/** The only persistent session indicator is the focused Agent's context occupancy. */
export function contextPercentage(usage: FocusedAgentUsage) {
  return usage.maxTokens !== null && usage.usedTokens !== null
    ? getUsagePercentage(usage.maxTokens, usage.usedTokens)
    : null;
}

export function SessionItems({ usage }: { usage: FocusedAgentUsage }) {
  const { t } = useTranslation();
  const { height, width } = useWindowDimensions();
  const hasStats = useHostFeature(usage.serverId, "agentStatistics");
  const percentage = contextPercentage(usage);
  if (percentage === null || usage.maxTokens === null || !usage.serverId || !usage.agentId)
    return null;
  const shown = Math.round(percentage);
  const level = getUsageLevel(shown);
  const tone = level === "critical" ? "danger" : level === "high" ? "warning" : null;
  const cost = usage.totalCostUsd === null ? null : formatSessionCost(usage.totalCostUsd);
  const headline = t("contextWindow.accessibility", { percentage: shown });
  const tokens = t("contextWindow.tokens", {
    used: formatTokenCount(usage.usedTokens ?? 0),
    max: formatTokenCount(usage.maxTokens),
  });
  return (
    <StatusBarItem
      id="context"
      openCardOnClick
      zone="right"
      accessibilityLabel={headline}
      content={
        <ScrollView
          style={{ maxHeight: height * 0.8, width: Math.min(312, width - 48) }}
          contentContainerStyle={styles.content}
        >
          <StatusBarCard
            headline={headline}
            lines={[
              {
                text:
                  !hasStats && cost
                    ? `${tokens} · ${t("contextWindow.sessionCost", { cost })}`
                    : tokens,
              },
              tone
                ? {
                    text: t(
                      tone === "danger" ? "statusBar.context.critical" : "statusBar.context.high",
                    ),
                    tone,
                  }
                : null,
            ]}
          />
          <ChatStatistics serverId={usage.serverId} agentId={usage.agentId} />
        </ScrollView>
      }
    >
      <ContextWindowRing
        size={RING_SIZE}
        radius={(RING_SIZE - RING_STROKE) / 2}
        strokeWidth={RING_STROKE}
        percentage={percentage}
        uniProps={(uniTheme: Theme) => ({
          progressColor: getProgressColor(percentage, uniTheme),
          trackColor: uniTheme.colors.surface3,
        })}
      />
      <StatusBarValue tone={tone}>{`${shown}%`}</StatusBarValue>
    </StatusBarItem>
  );
}

const styles = StyleSheet.create((theme) => ({ content: { gap: theme.spacing[1.5] } }));
