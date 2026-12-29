import { RotateCw } from "lucide-react-native";
import { useCallback, useMemo } from "react";
import { Text, View, type StyleProp, type TextStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  extraMutedIconColorMapping,
  iconButtonChromeGlyphSize,
  smallIconButtonChromeFrameSize,
} from "@/components/ui/icon-button-chrome";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ToolbarButton, paneContentToolbarIconSize } from "@/components/ui/pane-content-toolbar";
import { StatusBadge } from "@/components/ui/status-badge";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import { useCompactTimeAgo } from "@/hooks/use-compact-time-ago";
import { UsageBalanceBar } from "./balance-bar";
import { useUsageCopy, type UsageCopy } from "./copy";
import type { UsageDisplay } from "./display";
import { useTranslation } from "react-i18next";
import { formatUsageFreshness, resolveUsageReport, type UsageRefresh } from "./model";
import { useReportRefresh } from "./queries";
import { UsageSourceIcon } from "./source-icon";
import type { UsageReport, UsageReportEntry, UsageWindow } from "./types";
import { UsageWindowBar } from "./window-bar";

function statusText(report: UsageReport, usageCopy: UsageCopy): string | null {
  if (report.status === "available") return null;
  return report.status === "error" ? usageCopy.error : usageCopy.unavailable;
}

const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

export function UsageCard({
  serverId,
  agentId,
  entry,
  display,
  pinnable,
  refreshable,
  compact = false,
}: {
  serverId: string;
  agentId?: string;
  entry: UsageReportEntry;
  display: UsageDisplay;
  /** Whether each window row pins the window to the sidebar. */
  pinnable: boolean;
  /** Whether the header has a Refresh button. Without one the freshness shows on the card. */
  refreshable: boolean;
  compact?: boolean;
}) {
  const usageCopy = useUsageCopy();
  const isCompact = useIsCompactFormFactor();
  const { refresh, refreshState } = useReportRefresh(serverId, entry.id, agentId);
  // Where there is no hover the freshness is printed on the card; elsewhere the Refresh tooltip.
  const showsFreshnessInline = isNative || isCompact || !refreshable;
  const usage = entry.report;
  const status = statusText(usage, usageCopy);
  const account = entry.account.label ?? null;
  const { windows, balances, details, planLabel, successfulAt, retained, messages } =
    resolveUsageReport(entry, usageCopy);

  const containerStyle = useMemo(
    () => [styles.container, compact ? styles.containerCompact : styles.containerPadded],
    [compact],
  );
  const dotStyle = useMemo(
    () => [
      styles.statusDot,
      usage.status === "available" && styles.statusDotAvailable,
      usage.status === "error" && styles.statusDotError,
    ],
    [usage.status],
  );

  return (
    <View style={containerStyle} testID={`usage-report-${entry.id}`}>
      <View style={styles.header}>
        <View style={compact ? styles.iconPlain : styles.iconTile}>
          <UsageSourceIcon
            sourceId={entry.sourceId}
            svg={entry.icon ?? null}
            size={compact ? 14 : 16}
          />
        </View>
        <View style={styles.identity}>
          <View style={styles.nameRow}>
            <Text style={compact ? styles.nameCompact : styles.name} numberOfLines={1}>
              {entry.sourceLabel}
            </Text>
            {planLabel ? <StatusBadge label={planLabel} variant="muted" /> : null}
          </View>
          {account ? (
            <Text style={styles.account} numberOfLines={1} testID="usage-account">
              {account}
            </Text>
          ) : null}
        </View>
        {status ? (
          <View style={styles.statusChip}>
            <View style={dotStyle} />
            <Text style={styles.statusLabel}>{status}</Text>
          </View>
        ) : null}
        {refreshable ? (
          <UsageRefreshButton
            sourceLabel={entry.sourceLabel}
            successfulAt={successfulAt}
            retained={retained}
            refreshState={refreshState}
            onRefresh={refresh}
            compact={isCompact}
          />
        ) : null}
      </View>

      {messages.length > 0 ? (
        <Text style={styles.error} testID="usage-login-error">
          {messages.join("\n")}
        </Text>
      ) : null}

      {windows.length > 0 || balances.length > 0 ? (
        <View style={styles.bars}>
          {windows.map((window) => (
            <CardWindowBar
              key={window.id}
              entry={entry}
              window={window}
              retained={retained}
              display={display}
              pinnable={pinnable}
              compact={compact}
            />
          ))}
          {balances.map((balance) => (
            <UsageBalanceBar key={balance.id} balance={balance} retained={retained} />
          ))}
        </View>
      ) : null}

      {details.length > 0 ? (
        <View style={styles.details}>
          {details.map((detail) => (
            <View key={detail.id} style={styles.detailRow}>
              <Text style={styles.detailLabel} numberOfLines={1}>
                {usageCopy.nativeText(detail.label)}
              </Text>
              <Text style={styles.detailValue} numberOfLines={1}>
                {usageCopy.nativeText(detail.value)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {showsFreshnessInline ? (
        <UsageFreshness
          successfulAt={successfulAt}
          retained={retained}
          style={styles.freshness}
          testID="usage-freshness"
        />
      ) : null}

      {refreshState === "failed" ? (
        <Text style={styles.error} testID="usage-refresh-error">
          {usageCopy.refreshFailed}
        </Text>
      ) : null}
    </View>
  );
}

function CardWindowBar({
  entry,
  window,
  display,
  pinnable,
  retained,
  compact,
}: {
  retained: boolean;
  compact: boolean;
  entry: UsageReportEntry;
  window: UsageWindow;
  display: UsageDisplay;
  pinnable: boolean;
}) {
  const usageCopy = useUsageCopy();
  const pin = useMemo(
    () => ({ sourceId: entry.sourceId, windowId: window.id }),
    [entry.sourceId, window.id],
  );
  const { togglePin } = display;
  const toggle = useCallback(() => togglePin(pin), [pin, togglePin]);
  return (
    <UsageWindowBar
      window={window}
      retained={retained}
      displayAs={display.displayAs}
      pinnable={pinnable}
      pinned={display.isPinned(pin)}
      onTogglePin={toggle}
      pinLabel={usageCopy.pinWindow(entry.sourceLabel, window.label)}
      pinTestID={`usage-pin-${entry.sourceId}-${window.id}`}
      compact={compact}
    />
  );
}

/** Refreshes this one report. Its tooltip says when the report on screen was fetched. */
function UsageRefreshButton({
  sourceLabel,
  successfulAt,
  retained,
  refreshState,
  onRefresh,
  compact,
}: {
  sourceLabel: string;
  successfulAt: string | null;
  retained: boolean;
  refreshState: UsageRefresh;
  onRefresh: () => void;
  compact: boolean;
}) {
  const usageCopy = useUsageCopy();
  const isPending = refreshState === "pending";
  const iconSize = paneContentToolbarIconSize(compact);
  const freshness = useMemo(
    () => (
      <UsageFreshness
        successfulAt={successfulAt}
        retained={retained}
        style={styles.tooltipText}
        testID="usage-freshness-tooltip"
      />
    ),
    [successfulAt, retained],
  );
  return (
    <ToolbarButton
      label={usageCopy.refreshSource(sourceLabel)}
      tooltip={freshness}
      tooltipSide="top"
      compact={compact}
      disabled={isPending}
      onPress={onRefresh}
      style={compact ? styles.refreshButtonCompact : styles.refreshButton}
      testID="usage-refresh"
    >
      {isPending ? (
        <ThemedLoadingSpinner size={iconSize} uniProps={extraMutedIconColorMapping} />
      ) : (
        <ThemedRotateCw size={iconSize} uniProps={extraMutedIconColorMapping} />
      )}
    </ToolbarButton>
  );
}

/** Its own component so the relative-time clock re-renders one `<Text>`, not the card. */
function UsageFreshness({
  successfulAt,
  retained,
  style,
  testID,
}: {
  successfulAt: string | null;
  retained: boolean;
  style: StyleProp<TextStyle>;
  testID: string;
}) {
  const { t } = useTranslation();
  const elapsed = useCompactTimeAgo(successfulAt ? new Date(successfulAt) : null);
  return (
    <Text style={style} numberOfLines={1} testID={testID}>
      {successfulAt
        ? formatUsageFreshness(elapsed, successfulAt ?? undefined, t, retained)
        : t("providerUsage.noSuccessfulUpdate")}
    </Text>
  );
}

// The Refresh glyph lands on the card's right rail and the header keeps its text height;
// the button's larger hitbox overhangs both instead of pushing them.
function iconHitboxOverhang(compact: boolean) {
  const overhang =
    (smallIconButtonChromeFrameSize(compact) - iconButtonChromeGlyphSize("small", compact)) / 2;
  return { marginRight: -overhang, marginVertical: -overhang };
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[3],
  },
  // The gap is one step under the card padding: window rows add their own vertical padding.
  containerPadded: {
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
  },
  containerCompact: {
    gap: theme.spacing[3],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  iconTile: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    marginRight: theme.spacing[1],
  },
  iconPlain: {
    alignItems: "center",
    justifyContent: "center",
  },
  identity: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  name: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  nameCompact: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  account: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  statusChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingVertical: 2,
    paddingHorizontal: theme.spacing[2],
    borderRadius: 5,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.foregroundMuted,
  },
  statusDotAvailable: {
    backgroundColor: theme.colors.statusSuccess,
  },
  statusDotError: {
    backgroundColor: theme.colors.statusDanger,
  },
  statusLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  // Window rows carry their own vertical padding, which already separates them.
  bars: {
    gap: theme.spacing[1],
  },
  details: {
    gap: theme.spacing[1],
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  detailLabel: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  detailValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.4,
  },
  freshness: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  tooltipText: {
    color: theme.colors.popoverForeground,
    fontSize: theme.fontSize.sm,
  },
  refreshButton: iconHitboxOverhang(false),
  refreshButtonCompact: iconHitboxOverhang(true),
}));
