import { i18n } from "@/i18n/i18next";

/**
 * How often a relative label can change, which is all a caller needs to know to keep it honest.
 * `static` means it never will again.
 */
export type RelativeTimeResolution = "minute" | "hour" | "day" | "static";

export interface RelativeTimeLabel {
  label: string;
  resolution: RelativeTimeResolution;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Past a week the elapsed count stops meaning anything; the date itself is more use. */
const ABSOLUTE_AFTER_MS = 7 * DAY_MS;

/**
 * The active app language for `Intl`. English stays on the runtime default (`undefined`) so the
 * user's OS-level regional formatting is unchanged; every other language is passed explicitly.
 * Read from the shared i18n instance, the same way `usage/copy.ts` does outside React.
 */
function intlLocale(): string | undefined {
  const language = i18n.language;
  return !language || language === "en" || language.startsWith("en-") ? undefined : language;
}

/** "5m", "2h" or "3d" in the active language, from the same keys the usage cards use. */
function formatElapsed(value: ElapsedValue): string {
  return i18n.t(`providerUsage.${value.unit}`, { count: value.count });
}

/**
 * How long ago something was, before it's worded. The prose and compact formatters share this so
 * their thresholds can't drift apart; they differ only in how much room they have to say it.
 *
 * `elapsed` takes an "ago" in prose, `now` and `date` read as absolutes and never do.
 *
 * Deliberately never sub-minute. A seconds label is only correct for the second it was rendered,
 * so it either lies or forces a once-a-second re-render of a list that has nothing new to say.
 * Everything under a minute is "now", which is both true and stable.
 *
 * The resolution comes back with the value so a caller can wake at the rate the label actually
 * changes instead of guessing — see `useTimeAgo`.
 */
interface ElapsedValue {
  unit: "minutes" | "hours" | "days";
  count: number;
}

type Age =
  | { kind: "now"; resolution: "minute" }
  | { kind: "elapsed"; value: ElapsedValue; resolution: Exclude<RelativeTimeResolution, "static"> }
  | { kind: "date"; value: string; resolution: "static" };

function describeAge(date: Date, now: Date): Age {
  const elapsedMs = now.getTime() - date.getTime();

  if (elapsedMs < MINUTE_MS) {
    return { kind: "now", resolution: "minute" };
  }
  if (elapsedMs < HOUR_MS) {
    return {
      kind: "elapsed",
      value: { unit: "minutes", count: Math.floor(elapsedMs / MINUTE_MS) },
      resolution: "minute",
    };
  }
  if (elapsedMs < DAY_MS) {
    return {
      kind: "elapsed",
      value: { unit: "hours", count: Math.floor(elapsedMs / HOUR_MS) },
      resolution: "hour",
    };
  }
  if (elapsedMs < ABSOLUTE_AFTER_MS) {
    return {
      kind: "elapsed",
      value: { unit: "days", count: Math.floor(elapsedMs / DAY_MS) },
      resolution: "day",
    };
  }

  const value = date.toLocaleDateString(intlLocale() ?? "en-US", {
    month: "short",
    day: "numeric",
  });
  return { kind: "date", value, resolution: "static" };
}

/**
 * A human-friendly relative time, with the resolution it changes at.
 * Examples: "just now", "5m ago", "2h ago", "3d ago", "Jan 15".
 */
export function describeTimeAgo(date: Date, now: Date = new Date()): RelativeTimeLabel {
  const age = describeAge(date, now);
  if (age.kind === "now") {
    return { label: i18n.t("providerUsage.justNow"), resolution: age.resolution };
  }
  if (age.kind === "elapsed") {
    const time = formatElapsed(age.value);
    return { label: i18n.t("providerUsage.ago", { time }), resolution: age.resolution };
  }
  return { label: age.value, resolution: age.resolution };
}

export function formatTimeAgo(date: Date, now: Date = new Date()): string {
  return describeTimeAgo(date, now).label;
}

/**
 * The same instant with the prose removed, for somewhere with no room for it — a dense list
 * where the column is understood to be a timestamp and "ago" is the only word on the line.
 * Examples: "now", "5m", "2h", "3d", "Jan 15".
 */
export function describeCompactTimeAgo(date: Date, now: Date = new Date()): RelativeTimeLabel {
  const age = describeAge(date, now);
  if (age.kind === "now") {
    return { label: i18n.t("common.relativeTime.now"), resolution: age.resolution };
  }
  if (age.kind === "elapsed") {
    return { label: formatElapsed(age.value), resolution: age.resolution };
  }
  return { label: age.value, resolution: age.resolution };
}

export function formatCompactTimeAgo(date: Date, now: Date = new Date()): string {
  return describeCompactTimeAgo(date, now).label;
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Whole local calendar days from `a` to `b`; DST-length days still count as one. */
function localCalendarDaysBetween(a: Date, b: Date): number {
  const startOfA = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
  const startOfB = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
  return Math.round((startOfB - startOfA) / (1000 * 60 * 60 * 24));
}

// Cached Intl formatter. Explicitly carrying `hourCycle` from the resolved
// options is what makes the runtime respect the user's OS-level 12h/24h
// preference rather than the locale's default cycle.
const cachedTimeFormatters = new Map<string, Intl.DateTimeFormat>();
function getTimeFormatter(locale: string | undefined): Intl.DateTimeFormat {
  const cacheKey = locale ?? "";
  const cached = cachedTimeFormatters.get(cacheKey);
  if (cached) return cached;
  const resolved = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).resolvedOptions();
  const formatter = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: resolved.hourCycle,
  });
  cachedTimeFormatters.set(cacheKey, formatter);
  return formatter;
}

/**
 * Format a chat-message timestamp for hover-revealed UI.
 * - Same day: "10:11 PM" or "22:11" depending on user preference
 * - 1-6 calendar days ago: "Wednesday 10:11 PM"
 * - Older: "14 May 2026, 10:11 PM"
 */
export function formatMessageTimestamp(date: Date, now: Date = new Date()): string {
  const locale = intlLocale();
  const time = getTimeFormatter(locale).format(date);

  if (isSameLocalDay(date, now)) {
    return time;
  }

  // Calendar days, not 24h blocks: a message from last Wednesday must not read as "Wednesday"
  // when today is also Wednesday.
  const diffDays = localCalendarDaysBetween(date, now);
  if (diffDays >= 1 && diffDays <= 6) {
    const weekday = date.toLocaleDateString(locale, { weekday: "long" });
    return `${weekday} ${time}`;
  }

  const dateLabel = date.toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return `${dateLabel}, ${time}`;
}

/**
 * Format a duration as a compact human-readable string.
 * - 0-60s: whole seconds ("47s")
 * - Minutes/hours: integers only ("2m 12s", "1h 5m")
 */
export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return "0s";
  }
  const totalSeconds = durationMs / 1000;

  if (totalSeconds < 60) {
    return `${Math.floor(totalSeconds)}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const seconds = Math.floor(totalSeconds) % 60;
    return seconds === 0 ? `${totalMinutes}m` : `${totalMinutes}m ${seconds}s`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`;
}
