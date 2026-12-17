import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { formatResetLabel } from "@/usage/format";
import { UsageMeter } from "@/usage/meter";
import type { PinnedUsageSource } from "@/usage/pinned";
import { useOpenUsageSettings } from "@/usage/sidebar-item";
import { UsageSourceIcon } from "@/usage/source-icon";
import { usagePeriodLabel, usageToneEmphasis, type StatusBarDensity } from "./model";
import { StatusBarCard, StatusBarItem, StatusBarSeparator, StatusBarValue } from "./parts";

/**
 * Each account shows its icon followed by the pinned meters, percentages and periods.
 * Only windows running low get a warning colour.
 */
export function UsageItems({
  serverId,
  sources,
  mode,
  leadingSeparator,
}: {
  serverId: string;
  sources: readonly PinnedUsageSource[];
  mode: StatusBarDensity["usageMode"];
  leadingSeparator: boolean;
}) {
  const openUsage = useOpenUsageSettings(serverId);
  if (sources.length === 0) return null;
  return (
    <>
      {leadingSeparator ? <StatusBarSeparator /> : null}
      {sources.map((source) => (
        <UsageSourceItem key={source.key} source={source} mode={mode} onPress={openUsage} />
      ))}
    </>
  );
}

function UsageSourceItem({
  source,
  mode,
  onPress,
}: {
  source: PinnedUsageSource;
  mode: StatusBarDensity["usageMode"];
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const headline = t("statusBar.usage.headline", { source: source.label });
  return (
    <StatusBarItem
      id="usage"
      zone="right"
      onPress={onPress}
      accessibilityLabel={`${headline}: ${source.windows.map((window) => window.summary).join(", ")}`}
      content={
        <StatusBarCard
          headline={headline}
          lines={source.windows.map((window) => {
            const reset = formatResetLabel(window.resetsAt, t, false, window.shortLabel);
            return {
              text: reset ? `${window.summary} · ${reset}` : window.summary,
              tone: usageToneEmphasis(window.tone),
            };
          })}
          action={t("statusBar.usage.action")}
        />
      }
    >
      <UsageSourceIcon sourceId={source.key.split(":")[0]} svg={source.icon} size={14} />
      {source.windows.map((window) => {
        const tone = usageToneEmphasis(window.tone);
        const period = usagePeriodLabel(window.shortLabel);
        const percent = mode === "meter" ? null : window.percentText;
        return (
          <Fragment key={window.key}>
            {mode !== "percent" ? (
              <UsageMeter
                percent={window.percent}
                tone={tone ?? "default"}
                style={[styles.meter, mode === "meter" && styles.wideMeter]}
              />
            ) : null}
            {percent || period ? (
              <StatusBarValue tone={tone} testID="status-bar-usage-window">
                {percent}
                {period ? (
                  <Text style={styles.period}>{percent ? ` ${period}` : period}</Text>
                ) : null}
              </StatusBarValue>
            ) : null}
          </Fragment>
        );
      })}
    </StatusBarItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  period: { color: theme.colors.foregroundMuted },
  meter: {
    width: 20,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  wideMeter: { width: 32 },
}));
