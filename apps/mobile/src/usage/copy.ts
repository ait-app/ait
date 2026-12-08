import type { UsageProblem } from "@ait/protocol/messages";
import { useMemo } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { en } from "@/i18n/translation-resources";
import { describeTimeAgo, formatCompactTimeAgo } from "@/utils/time";
import type { HistoryRange } from "./history-model";

const nativeUsageTextKeys = new Map<string, string>(
  Object.entries(en.providerUsage.nativeText).map(([key, text]) => [
    text,
    `providerUsage.nativeText.${key}`,
  ]),
);

/** Translate Ait's built-in messages at render time; preserve custom provider text. */
export function formatNativeUsageText(text: string, t: TFunction): string {
  const key = nativeUsageTextKeys.get(text);
  return key ? t(key) : text;
}

export function formatUsageTimeAgo(
  label: string,
  date?: Date,
  t: TFunction = i18n.t.bind(i18n),
  now: Date = new Date(),
): string {
  if (label === "now") return t("providerUsage.justNow");
  const duration = /^(\d+)([mhd])$/.exec(label);
  if (duration) {
    const unit = duration[2] === "m" ? "minutes" : duration[2] === "h" ? "hours" : "days";
    const time = t(`providerUsage.${unit}`, { count: Number(duration[1]) });
    return t("providerUsage.ago", { time });
  }
  // Compact labels are worded in the active language, so past the English tokens above the date
  // is the only reliable source for the prose.
  return date ? describeTimeAgo(date, now).label : label;
}

function createUsageCopy(t: TFunction) {
  return {
    nativeText: (text: string) => formatNativeUsageText(text, t),
    problem: (problem: UsageProblem, now: Date = new Date()): string => {
      if (problem.kind === "no_quota") {
        // Localize the daemon's built-in fallback without hiding provider-specific details.
        return !problem.detail || problem.detail === en.providerUsage.nativePlanUnavailable
          ? t("providerUsage.nativePlanUnavailable")
          : formatNativeUsageText(problem.detail, t);
      }
      const remedy = problem.refreshedBy
        ? t("providerUsage.loginRefreshCommand", { command: problem.refreshedBy })
        : t("providerUsage.loginSignInAgain");
      if (problem.kind === "rejected")
        return t("providerUsage.loginRejected", { status: problem.status, remedy });
      const expiredAt = new Date(problem.expiresAt);
      const time = formatUsageTimeAgo(formatCompactTimeAgo(expiredAt, now), expiredAt, t, now);
      return t("providerUsage.loginExpired", { time, remedy });
    },
    get planUsage() {
      return t("providerUsage.title");
    },
    get refresh() {
      return t("providerUsage.refresh");
    },
    get refreshAll() {
      return t("providerUsage.refreshAll");
    },
    get refreshing() {
      return t("providerUsage.refreshing");
    },
    get refreshFailed() {
      return t("providerUsage.refreshFailed");
    },
    get loading() {
      return t("providerUsage.loading");
    },
    get empty() {
      return t("providerUsage.empty");
    },
    get errorTitle() {
      return t("providerUsage.errorTitle");
    },
    get error() {
      return t("providerUsage.error");
    },
    get unavailable() {
      return t("providerUsage.unavailable");
    },
    agentError: (reason: string) => t("providerUsage.agentError", { reason }),
    hostUnavailable: (host: string) => t("providerUsage.hostUnavailableNamed", { host }),
    hostUpgradeRequired: (host: string) => t("providerUsage.hostUpgradeRequiredNamed", { host }),
    get clientUnavailable() {
      return t("providerUsage.clientUnavailable");
    },
    get retry() {
      return t("providerUsage.retry");
    },
    get pin() {
      return t("providerUsage.pin");
    },
    get unpin() {
      return t("providerUsage.unpin");
    },
    pinWindow: (source: string, window: string) => t("providerUsage.pinWindow", { source, window }),
    refreshSource: (source: string) => t("providerUsage.refreshSource", { source }),
    get displayAs() {
      return t("providerUsage.displayAs");
    },
    get displayUsed() {
      return t("providerUsage.displayUsed");
    },
    get displayRemaining() {
      return t("providerUsage.displayRemaining");
    },
    get pinInfo() {
      return t("providerUsage.pinInfo");
    },
    get displayTitle() {
      return t("providerUsage.displayTitle");
    },
    get sidebarHost() {
      return t("providerUsage.sidebarHost");
    },
    get sidebarHostHint() {
      return t("providerUsage.sidebarHostHint");
    },
    get sidebarHostCurrent() {
      return t("providerUsage.sidebarHostCurrent");
    },
    get sidebarHostUse() {
      return t("providerUsage.sidebarHostUse");
    },
    get nativeReadFailed() {
      return t("providerUsage.nativeReadFailed");
    },
    history: createHistoryCopy(t),
  } as const;
}

function createHistoryCopy(t: TFunction) {
  const figure = (key: string) => (value: string) => t(`providerUsage.history.${key}`, { value });
  return {
    get title() {
      return t("providerUsage.history.title");
    },
    range: (range: HistoryRange): string =>
      range === "24h"
        ? t("providerUsage.hours", { count: 24 })
        : t("providerUsage.days", { count: range === "7d" ? 7 : 30 }),
    get byProvider() {
      return t("providerUsage.history.byProvider");
    },
    get byModel() {
      return t("providerUsage.history.byModel");
    },
    get byDay() {
      return t("providerUsage.history.byDay");
    },
    get unknownModel() {
      return t("providerUsage.history.unknownModel");
    },
    calls: figure("calls"),
    failedCalls: figure("failedCalls"),
    requests: figure("requests"),
    tokens: figure("tokens"),
    input: figure("input"),
    output: figure("output"),
    cacheRead: figure("cacheRead"),
    cacheWrite: figure("cacheWrite"),
    cacheHitRate: figure("cacheHitRate"),
    reportedCost: figure("reportedCost"),
    recordedSince: (date: string) => t("providerUsage.history.recordedSince", { date }),
    get empty() {
      return t("providerUsage.history.empty");
    },
    unreachable: (hosts: readonly string[]) =>
      t("providerUsage.history.unreachable", { hosts: hosts.join(", ") }),
    failed: (host: string, reason: string) => t("providerUsage.history.failed", { host, reason }),
    notRecorded: (hosts: readonly string[]) =>
      t("providerUsage.history.notRecorded", { hosts: hosts.join(", ") }),
    get tokensTitle() {
      return t("providerUsage.history.tokensTitle");
    },
    get callsTitle() {
      return t("providerUsage.history.callsTitle");
    },
    get requestsTitle() {
      return t("providerUsage.history.requestsTitle");
    },
    get cacheHitTitle() {
      return t("providerUsage.history.cacheHitTitle");
    },
    get costTitle() {
      return t("providerUsage.history.costTitle");
    },
    get tokensPerDay() {
      return t("providerUsage.history.tokensPerDay");
    },
    peak: (value: string) => t("providerUsage.history.peak", { value }),
  } as const;
}

export type UsageCopy = ReturnType<typeof createUsageCopy>;
// Resolve copy when read, so non-React view models use the current language too.
export const usageCopy = createUsageCopy(i18n.t.bind(i18n));

/** Language changes also invalidate component and React Compiler memoization. */
export function useUsageCopy() {
  const { t } = useTranslation();
  return useMemo(() => createUsageCopy(t), [t]);
}
