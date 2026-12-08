import type { TFunction } from "i18next";
import { i18n } from "@/i18n/i18next";
import type { ScheduleCadence, ScheduleSummary } from "@ait/protocol/schedule/types";
import { validateCronExpression } from "@ait/protocol/schedule/cron-expression";
import {
  formatClock,
  pad2,
  parseCronBuilder,
  WEEKDAY_ORDER,
  type CronBuilder,
} from "@/schedules/cron-builder";

export type IntervalUnit = "milliseconds" | "seconds" | "minutes" | "hours" | "days";
type CronCadence = Extract<ScheduleCadence, { type: "cron" }>;

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = MS_PER_MINUTE * 60;
const MS_PER_DAY = MS_PER_HOUR * 24;

const UNIT_MS: Record<IntervalUnit, number> = {
  milliseconds: 1,
  seconds: 1_000,
  minutes: MS_PER_MINUTE,
  hours: MS_PER_HOUR,
  days: MS_PER_DAY,
};

const DAY_NAMES = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

export function scheduleProductName(t: TFunction = i18n.t): string {
  return t("schedules.product.schedule");
}

export function resolveScheduleTitle(schedule: ScheduleSummary, t: TFunction = i18n.t): string {
  const name = schedule.name?.trim();
  if (name) {
    return name;
  }
  if (schedule.target.type === "new-agent") {
    const configTitle = schedule.target.config.title?.trim();
    if (configTitle) {
      return configTitle;
    }
  }
  const firstPromptLine = schedule.prompt
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (
    firstPromptLine ||
    t("schedules.untitled", {
      product: scheduleProductName(t).toLowerCase(),
    })
  );
}

export function everyMsToParts(ms: number): {
  value: number;
  unit: IntervalUnit;
} {
  if (!Number.isFinite(ms) || ms <= 0) {
    return { value: 1, unit: "hours" };
  }
  if (ms % MS_PER_DAY === 0) {
    return { value: ms / MS_PER_DAY, unit: "days" };
  }
  if (ms % MS_PER_HOUR === 0) {
    return { value: ms / MS_PER_HOUR, unit: "hours" };
  }
  if (ms % MS_PER_MINUTE === 0) return { value: ms / MS_PER_MINUTE, unit: "minutes" };
  if (ms % 1_000 === 0) return { value: ms / 1_000, unit: "seconds" };
  return { value: ms, unit: "milliseconds" };
}

export function partsToEveryMs(value: number, unit: IntervalUnit): number {
  const normalized = Number.isFinite(value) ? Math.max(1, Math.round(value)) : 1;
  return normalized * UNIT_MS[unit];
}

function formatEvery(everyMs: number, t: TFunction): string {
  const { value, unit } = everyMsToParts(everyMs);
  return t(`schedules.cadence.${unit}`, { count: value });
}

export function formatCadence(cadence: ScheduleCadence, t: TFunction = i18n.t): string {
  if (cadence.type === "once") {
    return t("schedules.cadence.onceAt", {
      time: new Date(cadence.at).toLocaleString(i18n.resolvedLanguage),
    });
  }
  if (cadence.type === "every") {
    return formatEvery(cadence.everyMs, t);
  }
  return describeCron(cadence, t) ?? cadence.expression;
}

/**
 * Humanize the cron shapes the cadence editor builds: every N minutes, every N hours at a
 * minute, and a fixed time daily, on chosen weekdays or on a day of the month. Returns null
 * when the expression is invalid or another shape (callers fall back to the raw expression).
 */
export function describeCron(
  cadence: CronCadence,
  t: TFunction = i18n.t,
  locale: string | undefined = i18n.resolvedLanguage,
  { withTimezone = true }: { withTimezone?: boolean } = {},
): string | null {
  const builder = parseCronBuilder(cadence.expression);
  if (!builder) {
    return null;
  }
  switch (builder.kind) {
    case "minutes":
      return builder.every === 1
        ? t("schedules.cadence.presets.every-minute")
        : t("schedules.cadence.minutes", { count: builder.every });
    case "hourly":
      if (builder.every > 1) {
        return t("schedules.cadence.everyHoursAt", {
          hours: builder.every,
          minute: pad2(builder.minute),
        });
      }
      return builder.minute === 0
        ? t("schedules.cadence.presets.every-hour")
        : t("schedules.cadence.hourAt", {
            minute: pad2(builder.minute),
          });
    default: {
      const day = describeCronDay(builder, t, locale);
      const time = formatClock(builder.hour, builder.minute);
      return withTimezone
        ? t("schedules.cadence.at", { day, time, timezone: cadence.timezone ?? "UTC" })
        : t("schedules.cadence.atTime", { day, time });
    }
  }
}

function describeCronDay(
  builder: Extract<CronBuilder, { kind: "daily" | "weekly" | "monthly" }>,
  t: TFunction,
  locale: string | undefined,
): string {
  if (builder.kind === "daily") {
    return t("schedules.cadence.daily");
  }
  if (builder.kind === "monthly") {
    return t("schedules.cadence.monthlyOn", { day: builder.day });
  }
  const key = builder.days.join(",");
  if (key === "0,1,2,3,4,5,6") return t("schedules.cadence.daily");
  if (key === "1,2,3,4,5") return t("schedules.cadence.weekdays");
  if (key === "0,6") return t("schedules.cadence.weekends");
  if (builder.days.length === 1) return t(`schedules.cadence.${DAY_NAMES[builder.days[0]]}`);
  const ordered = WEEKDAY_ORDER.filter((day) => builder.days.includes(day));
  return t("schedules.cadence.weeklyOn", {
    days: ordered
      .map((day) => formatWeekdayName(day, locale))
      .join(t("schedules.cadence.daySeparator")),
  });
}

/** Short localized weekday name for a cron weekday number (0 is Sunday). */
export function formatWeekdayName(day: number, locale: string | undefined): string {
  // 2023-01-01 was a Sunday.
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2023, 0, 1 + day)));
}

export function validateCron(expr: string, t: TFunction = i18n.t): string | null {
  const trimmed = expr.trim();
  if (!trimmed) {
    return t("schedules.cronErrors.required");
  }

  const error = validateCronExpression(trimmed);
  if (!error) {
    return null;
  }
  if (error === "Cron expressions must have 5 fields") {
    return t("schedules.cronErrors.fields");
  }
  const match =
    /^Invalid cron (minute|hour|day-of-month|month|day-of-week) (step|range|value|field)$/.exec(
      error,
    );
  if (match) {
    const field = match[1] as "minute" | "hour" | "day-of-month" | "month" | "day-of-week";
    const kind = match[2] as "step" | "range" | "value" | "field";
    return t(`schedules.cronErrors.${field}.${kind}`);
  }
  return t("schedules.cronErrors.invalid");
}

/**
 * Forward-relative description of the next run, e.g. "in 3h", "in 2d", "soon".
 * Returns "" when there is no scheduled next run.
 */
export function formatNextRun(iso: string | null, t: TFunction = i18n.t): string {
  if (!iso) {
    return "";
  }
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) {
    return "";
  }

  const diffMs = target - Date.now();
  if (diffMs <= 0) {
    return t("schedules.time.soon");
  }
  if (diffMs < MS_PER_MINUTE) {
    return t("schedules.time.soon");
  }
  // Round within each unit, but let a value that rounds up to a full next unit move to that
  // unit: 59m45s reads "in 1h", never "in 60m"; 23h40m reads "in 1d", never "in 24h".
  const minutes = Math.round(diffMs / MS_PER_MINUTE);
  if (minutes < 60) {
    return t("schedules.time.nextMinutes", { count: minutes });
  }
  const hours = Math.round(diffMs / MS_PER_HOUR);
  if (hours < 24) {
    return t("schedules.time.nextHours", { count: hours });
  }
  return t("schedules.time.nextDays", {
    count: Math.round(diffMs / MS_PER_DAY),
  });
}

/** Localized timestamps for schedule creation and run history. */
export function formatScheduleTimeAgo(
  date: Date,
  t: TFunction = i18n.t,
  locale = i18n.resolvedLanguage,
): string {
  const diffMs = Date.now() - date.getTime();
  if (diffMs < 10_000) return t("schedules.time.now");
  if (diffMs < MS_PER_MINUTE)
    return t("schedules.time.secondsAgo", {
      count: Math.floor(diffMs / 1000),
    });
  if (diffMs < MS_PER_HOUR)
    return t("schedules.time.minutesAgo", {
      count: Math.floor(diffMs / MS_PER_MINUTE),
    });
  if (diffMs < MS_PER_DAY)
    return t("schedules.time.hoursAgo", {
      count: Math.floor(diffMs / MS_PER_HOUR),
    });
  if (diffMs < 7 * MS_PER_DAY)
    return t("schedules.time.daysAgo", {
      count: Math.floor(diffMs / MS_PER_DAY),
    });
  return date.toLocaleDateString(locale, { month: "short", day: "numeric" });
}
