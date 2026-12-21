import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import {
  buildOrchestrationDetailLines,
  readOrchestrationRuntimeInfo,
} from "@/agent-controls/orchestration";
import { useHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { AgentUsage } from "@/usage";
import { formatTokenCount } from "./context-window-meter.utils";
import { ChatStatistics } from "./agent-statistics";
import { TimelineExport } from "./timeline-export";

interface ContextWindowDetailsProps {
  serverId: string;
  agentId: string;
  context: {
    percentage: number;
    usedTokens: number;
    maxTokens: number;
  } | null;
  sessionCost: string | null;
  /** The hover card and tooltip title themselves; the sheet's header carries the title instead. */
  showTitle: boolean;
  /** Whether the usage cards have a Refresh button; without one they show their freshness. */
  refreshable: boolean;
}

/**
 * What the context window meter opens: how full the window is, then the usage of the agent's
 * account. The desktop hover card, the native wide tooltip, and the compact sheet all render it.
 */
export function ContextWindowDetails({
  serverId,
  agentId,
  context,
  sessionCost,
  showTitle,
  refreshable,
}: ContextWindowDetailsProps) {
  const { t } = useTranslation();
  const hasStats = useHostFeature(serverId, "agentStatistics");
  const { runtimeInfo, disconnected, provider, configuredModelId, runtimeModelId } =
    useSessionStore(
      useShallow((state) => {
        const session = state.sessions[serverId];
        const current = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
        return {
          runtimeInfo: current?.runtimeInfo ?? null,
          disconnected: session?.client?.isConnected === false,
          provider: current?.provider,
          configuredModelId: current?.model ?? null,
          runtimeModelId: current?.runtimeInfo?.model ?? null,
        };
      }),
    );
  const selection = provider ? { provider, configuredModelId, runtimeModelId } : undefined;
  const orchestrationLines = buildOrchestrationDetailLines(
    readOrchestrationRuntimeInfo(runtimeInfo),
    t,
    {
      disconnected,
      selection,
    },
  );
  return (
    <>
      <View style={styles.summary}>
        {showTitle ? <Text style={styles.title}>{t("contextWindow.title")}</Text> : null}
        {context ? (
          <>
            <Text style={styles.text}>
              {t("contextWindow.used", { percentage: context.percentage })}
            </Text>
            <Text style={styles.detail}>
              {t("contextWindow.tokens", {
                used: formatTokenCount(context.usedTokens),
                max: formatTokenCount(context.maxTokens),
              })}
            </Text>
            {hasStats ? (
              <Text style={styles.detail}>
                {t("contextWindow.remaining", {
                  value: Math.max(0, context.maxTokens - context.usedTokens).toLocaleString(),
                })}
              </Text>
            ) : null}
          </>
        ) : (
          <Text style={styles.detail}>{t("contextWindow.noData")}</Text>
        )}
        {!hasStats && sessionCost ? (
          <Text style={styles.detail}>{t("contextWindow.sessionCost", { cost: sessionCost })}</Text>
        ) : null}
      </View>
      <ChatStatistics
        key={JSON.stringify([serverId, agentId])}
        sessionCost={sessionCost}
        serverId={serverId}
        agentId={agentId}
      />
      {orchestrationLines.length > 0 ? (
        <View style={styles.summary} testID="context-window-orchestration">
          <Text style={styles.title}>{t("agentControls.orchestration.detailsTitle")}</Text>
          {orchestrationLines.map((line) => (
            <Text key={line.key} style={styles.detail} selectable>
              {line.text}
            </Text>
          ))}
        </View>
      ) : null}
      <TimelineExport serverId={serverId} agentId={agentId} />
      <AgentUsage serverId={serverId} agentId={agentId} refreshable={refreshable} />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  summary: {
    gap: theme.spacing[1.5],
    minWidth: 200,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  text: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: theme.fontSize.base * 1.4,
  },
  detail: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.4,
  },
}));
