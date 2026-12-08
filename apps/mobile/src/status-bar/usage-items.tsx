import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { formatResetLabel } from "@/usage/format";
import { UsageMeter } from "@/usage/meter";
import type { PinnedUsageSource } from "@/usage/pinned";
import { useOpenUsageSettings } from "@/usage/sidebar-item";
import { UsageSourceIcon } from "@/usage/source-icon";
import { usageToneEmphasis } from "./model";
import { StatusBarCard, StatusBarItem, StatusBarSeparator, StatusBarValue } from "./parts";

/**
 * One item per account with a pinned usage window: its icon, then each window's meter and
 * percent. Colour only for a window the source marks as running low. Nothing while no pinned
 * window has data.
 */
export function UsageItems({
  sources,
  meters,
  leadingSeparator,
}: {
  sources: readonly PinnedUsageSource[];
  meters: boolean;
  leadingSeparator: boolean;
}) {
  const openUsage = useOpenUsageSettings();
  if (sources.length === 0) return null;
  return (
    <>
      {leadingSeparator ? <StatusBarSeparator /> : null}
      {sources.map((source) => (
        <UsageSourceItem key={source.key} source={source} meters={meters} onPress={openUsage} />
      ))}
    </>
  );
}

function UsageSourceItem({
  source,
  meters,
  onPress,
}: {
  source: PinnedUsageSource;
  meters: boolean;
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
        return (
          <Fragment key={window.key}>
            {meters ? (
              <UsageMeter percent={window.percent} tone={tone ?? "default"} style={styles.meter} />
            ) : null}
            <StatusBarValue tone={tone} testID="status-bar-usage-window">
              {window.percentText}
            </StatusBarValue>
          </Fragment>
        );
      })}
    </StatusBarItem>
  );
}

const styles = StyleSheet.create(() => ({
  meter: {
    width: 32,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
}));
