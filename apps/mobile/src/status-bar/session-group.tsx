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
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { StatusBarCard, StatusBarItem, StatusBarValue } from "./parts";

const RING_SIZE = 14;
const RING_STROKE = 2;

export interface FocusedAgentUsage {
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
        maxTokens: usage?.contextWindowMaxTokens ?? null,
        usedTokens: usage?.contextWindowUsedTokens ?? null,
        totalCostUsd: usage?.totalCostUsd ?? null,
      };
    }),
  );
}

/**
 * The focused agent's context window and, when switched on, its cost so far. Each draws only
 * when the agent reports it.
 */
export function resolveSessionItems(usage: FocusedAgentUsage) {
  const percentage =
    usage.maxTokens !== null && usage.usedTokens !== null
      ? getUsagePercentage(usage.maxTokens, usage.usedTokens)
      : null;
  const cost = usage.totalCostUsd === null ? null : formatSessionCost(usage.totalCostUsd);
  return { percentage, cost };
}

export function SessionItems({
  usage,
  showContext,
  showCost,
}: {
  usage: FocusedAgentUsage;
  showContext: boolean;
  showCost: boolean;
}) {
  const { t } = useTranslation();
  const { percentage, cost } = resolveSessionItems(usage);
  const shown = Math.round(percentage ?? 0);
  const level = getUsageLevel(shown);
  const tone = level === "critical" ? "danger" : level === "high" ? "warning" : null;
  return (
    <>
      {showContext && percentage !== null && usage.maxTokens !== null ? (
        <StatusBarItem
          id="context"
          zone="right"
          accessibilityLabel={t("contextWindow.accessibility", { percentage: shown })}
          content={
            <StatusBarCard
              headline={t("contextWindow.accessibility", { percentage: shown })}
              lines={[
                {
                  text: [
                    t("contextWindow.tokens", {
                      used: formatTokenCount(usage.usedTokens ?? 0),
                      max: formatTokenCount(usage.maxTokens),
                    }),
                    cost ? t("contextWindow.sessionCost", { cost }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · "),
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
      ) : null}
      {showCost && cost ? (
        <StatusBarItem
          id="session-cost"
          zone="right"
          accessibilityLabel={t("contextWindow.sessionCost", { cost })}
          content={<StatusBarCard headline={t("contextWindow.sessionCost", { cost })} />}
        >
          <StatusBarValue>{cost}</StatusBarValue>
        </StatusBarItem>
      ) : null}
    </>
  );
}
