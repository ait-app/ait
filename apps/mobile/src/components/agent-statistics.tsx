import type { AgentStatistics } from "@ait/protocol/messages";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { useAgentStatistics, generationRate } from "@/usage/agent-statistics";
import { cacheHitRate } from "@/usage/history-model";

interface Target {
  serverId: string;
  agentId: string;
  sessionCost?: string | null;
}

function Row({
  label,
  value,
  mark,
}: {
  label: string;
  value: string | number | null;
  mark?: "fresh" | "read" | "write";
}) {
  if (value == null) return null;
  return (
    <View style={styles.row}>
      {mark ? <View style={[styles.dot, styles[mark]]} /> : null}
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.number} selectable>
        {typeof value === "number" ? value.toLocaleString() : value}
      </Text>
    </View>
  );
}

function Snapshot({ serverId, agentId }: Target) {
  const { t } = useTranslation();
  const usage = useSessionStore((state) => {
    const session = state.sessions[serverId];
    return (session?.agents.get(agentId) ?? session?.agentDetails.get(agentId))?.lastUsage;
  });
  if (
    !usage ||
    (usage.inputTokens == null && usage.cachedInputTokens == null && usage.outputTokens == null)
  )
    return null;
  return (
    <View style={styles.section}>
      <Text style={styles.hint}>{t("contextWindow.snapshot")}</Text>
      <Row label={t("contextWindow.snapshotInput")} value={usage.inputTokens ?? null} />
      <Row label={t("contextWindow.read")} value={usage.cachedInputTokens ?? null} />
      <Row label={t("contextWindow.output")} value={usage.outputTokens ?? null} />
    </View>
  );
}

function seconds(value: number | null) {
  return value == null ? null : `${(value / 1000).toFixed(2)} s`;
}

function Breakdown({ data, sessionCost }: { data: AgentStatistics; sessionCost?: string | null }) {
  const { t, i18n } = useTranslation();
  const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, generation } = data;
  const buckets =
    inputTokens != null && cacheReadTokens != null && cacheWriteTokens != null
      ? { inputTokens, cacheReadTokens, cacheWriteTokens }
      : null;
  const total = buckets
    ? buckets.inputTokens + buckets.cacheReadTokens + buckets.cacheWriteTokens
    : null;
  const share = buckets && !data.partial ? cacheHitRate(buckets) : null;
  const prefix = data.partial ? "≥ " : "";
  const count = (n: number | null) => (n == null ? null : prefix + n.toLocaleString(i18n.language));
  const requestRate =
    data.requestDurationMs && data.turnOutputTokens != null && data.turnRequests
      ? `${((data.turnOutputTokens * 1000) / data.requestDurationMs).toFixed(1)} tok/s`
      : null;
  const samples =
    generation && data.turnRequests && generation.requests < data.turnRequests
      ? ` (${generation.requests}/${data.turnRequests})`
      : "";
  return (
    <>
      <Text style={styles.title}>{t("contextWindow.session")}</Text>
      {data.partial && !data.running ? (
        <Text style={styles.hint}>{t("contextWindow.partial")}</Text>
      ) : null}
      <Row label={t("providerUsage.history.callsTitle")} value={data.calls} />
      <Row label={t("providerUsage.history.requestsTitle")} value={count(data.requests)} />
      <Row label={t("contextWindow.input")} value={count(total)} />
      {buckets && total && !data.partial ? (
        <View style={styles.bar}>
          {buckets.inputTokens > 0 ? (
            <View style={[styles.fresh, { flex: buckets.inputTokens }]} />
          ) : null}
          {buckets.cacheReadTokens > 0 ? (
            <View style={[styles.read, { flex: buckets.cacheReadTokens }]} />
          ) : null}
          {buckets.cacheWriteTokens > 0 ? (
            <View style={[styles.write, { flex: buckets.cacheWriteTokens }]} />
          ) : null}
        </View>
      ) : null}
      <Row label={t("contextWindow.fresh")} value={count(inputTokens)} mark="fresh" />
      <Row
        label={t("contextWindow.read")}
        value={
          share == null
            ? count(cacheReadTokens)
            : `${count(cacheReadTokens)} (${(share * 100).toFixed(1)}%)`
        }
        mark="read"
      />
      <Row label={t("contextWindow.write")} value={count(cacheWriteTokens)} mark="write" />
      {cacheWriteTokens != null && data.cacheWrite1hTokens ? (
        <Row label={t("contextWindow.writeHour")} value={count(data.cacheWrite1hTokens)} />
      ) : null}
      <Row label={t("contextWindow.output")} value={count(outputTokens)} />
      <Row label={t("contextWindow.reasoning")} value={count(data.reasoningTokens)} />
      {inputTokens == null &&
      cacheReadTokens == null &&
      cacheWriteTokens == null &&
      outputTokens == null ? (
        <Text style={styles.hint}>{t("contextWindow.missing")}</Text>
      ) : null}
      <Row
        label={t("providerUsage.history.costTitle")}
        value={data.reportedCostUsd == null ? null : prefix + "$" + data.reportedCostUsd.toFixed(4)}
      />
      {data.reportedCostUsd == null && sessionCost ? (
        <Text style={styles.hint}>{t("contextWindow.sessionCost", { cost: sessionCost })}</Text>
      ) : null}
      <Row label={t("contextWindow.child")} value={count(data.childTokens)} />
      <Text style={[styles.title, styles.divider]}>
        {t(data.running ? "contextWindow.running" : "contextWindow.latest")}
      </Text>
      {generation ? (
        <Row
          label={
            t(generation.contentOnly ? "contextWindow.contentSpeed" : "contextWindow.speed") +
            samples
          }
          value={generationRate(generation)}
        />
      ) : (
        <Row label={t("contextWindow.requestRate")} value={requestRate} />
      )}
      <Row label={t("contextWindow.firstToken")} value={seconds(data.firstTokenMs)} />
      <Row label={t("contextWindow.firstText")} value={seconds(data.firstTextMs)} />
      <Row label={t("contextWindow.duration")} value={seconds(data.durationMs)} />
      {!generation &&
      !requestRate &&
      !data.running &&
      data.turnOutputTokens != null &&
      data.turnOutputTokens > 0 ? (
        <Text style={styles.hint}>{t("contextWindow.noSpeed")}</Text>
      ) : null}
    </>
  );
}

function StatisticsPanel(target: Target) {
  const { t } = useTranslation();
  const { data, loading } = useAgentStatistics(target.serverId, target.agentId);
  return (
    <View style={styles.section} testID="agent-statistics">
      {data && data.calls > 0 ? (
        <Breakdown data={data} sessionCost={target.sessionCost} />
      ) : (
        <Text style={styles.hint}>
          {loading
            ? t("providerUsage.loading")
            : data
              ? t("contextWindow.missing")
              : t("contextWindow.unavailable")}
        </Text>
      )}
    </View>
  );
}

export function ChatStatistics(target: Target) {
  const supported = useHostFeature(target.serverId, "agentStatistics");
  if (!target.agentId) return null;
  return supported ? <StatisticsPanel {...target} /> : <Snapshot {...target} />;
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[1.5], minWidth: 200 },
  title: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  divider: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[2],
    marginTop: theme.spacing[1.5],
  },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  label: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, flex: 1 },
  number: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
    textAlign: "right",
    flexShrink: 1,
  },
  hint: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  bar: {
    flexDirection: "row",
    height: 8,
    gap: 2,
    borderRadius: theme.borderRadius.base,
    overflow: "hidden",
    marginVertical: theme.spacing[1],
  },
  dot: { width: 8, height: 8, borderRadius: theme.borderRadius.sm },
  fresh: { backgroundColor: theme.colors.palette.blue[400] },
  read: { backgroundColor: theme.colors.statusSuccess },
  write: { backgroundColor: theme.colors.palette.amber[500] },
}));
