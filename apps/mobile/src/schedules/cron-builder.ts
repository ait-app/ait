import { validateCronExpression } from "@ait/protocol/schedule/cron-expression";

/**
 * The structured shapes the cadence editor can build without the user writing cron by hand.
 * Every shape maps to exactly one canonical 5-field expression and back, so editing a number
 * keeps the frequency instead of falling through to a custom expression.
 */
export type CronBuilder =
  | { kind: "minutes"; every: number }
  | { kind: "hourly"; every: number; minute: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; days: number[]; hour: number; minute: number }
  | { kind: "monthly"; day: number; hour: number; minute: number };

export type CronBuilderKind = CronBuilder["kind"];

export const CRON_BUILDER_KINDS: readonly CronBuilderKind[] = [
  "minutes",
  "hourly",
  "daily",
  "weekly",
  "monthly",
];

/** Monday first, the order people scan a week in. */
export const WEEKDAY_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

const INTEGER = /^\d+$/;

function literal(field: string, min: number, max: number): number | null {
  if (!INTEGER.test(field)) return null;
  const value = Number.parseInt(field, 10);
  return value >= min && value <= max ? value : null;
}

/** `*` is every unit, `*\/N` every N units; anything else is not a plain step. */
function everyStep(field: string, max: number): number | null {
  if (field === "*") return 1;
  const match = /^\*\/(\d+)$/.exec(field);
  if (!match) return null;
  const step = Number.parseInt(match[1], 10);
  return step >= 1 && step <= max && String(step) === match[1] ? step : null;
}

function parseWeekdays(field: string): number[] | null {
  const days = new Set<number>();
  for (const part of field.split(",")) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range) {
      const start = Number.parseInt(range[1], 10);
      const end = Number.parseInt(range[2], 10);
      if (start > end || end > 6) return null;
      for (let day = start; day <= end; day += 1) days.add(day);
      continue;
    }
    const day = literal(part, 0, 6);
    if (day === null) return null;
    days.add(day);
  }
  return [...days].sort((a, b) => a - b);
}

/** Recognizes the expressions a {@link CronBuilder} produces, or returns null for anything else. */
export function parseCronBuilder(expression: string): CronBuilder | null {
  const trimmed = expression.trim();
  if (validateCronExpression(trimmed) !== null) return null;
  const [minuteField, hourField, domField, monthField, dowField] = trimmed.split(/\s+/);
  if (monthField !== "*") return null;

  const minuteStep = everyStep(minuteField, 59);
  if (minuteStep !== null) {
    return hourField === "*" && domField === "*" && dowField === "*"
      ? { kind: "minutes", every: minuteStep }
      : null;
  }

  const minute = literal(minuteField, 0, 59);
  if (minute === null) return null;

  const hourStep = everyStep(hourField, 23);
  if (hourStep !== null) {
    return domField === "*" && dowField === "*"
      ? { kind: "hourly", every: hourStep, minute }
      : null;
  }

  const hour = literal(hourField, 0, 23);
  if (hour === null) return null;

  if (domField === "*") {
    if (dowField === "*") return { kind: "daily", hour, minute };
    const days = parseWeekdays(dowField);
    return days ? { kind: "weekly", days, hour, minute } : null;
  }

  const day = literal(domField, 1, 31);
  return day !== null && dowField === "*" ? { kind: "monthly", day, hour, minute } : null;
}

/** Writes runs of three or more consecutive days as ranges: Monday to Friday is `1-5`. */
export function formatWeekdayField(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const parts: string[] = [];
  let index = 0;
  while (index < sorted.length) {
    let end = index;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end += 1;
    if (end - index >= 2) {
      parts.push(`${sorted[index]}-${sorted[end]}`);
    } else {
      for (let i = index; i <= end; i += 1) parts.push(String(sorted[i]));
    }
    index = end + 1;
  }
  return parts.join(",");
}

export function buildCronExpression(builder: CronBuilder): string {
  switch (builder.kind) {
    case "minutes":
      return builder.every === 1 ? "* * * * *" : `*/${builder.every} * * * *`;
    case "hourly":
      return builder.every === 1
        ? `${builder.minute} * * * *`
        : `${builder.minute} */${builder.every} * * *`;
    case "daily":
      return `${builder.minute} ${builder.hour} * * *`;
    case "weekly":
      return `${builder.minute} ${builder.hour} * * ${formatWeekdayField(builder.days)}`;
    case "monthly":
      return `${builder.minute} ${builder.hour} ${builder.day} * *`;
  }
}

/** Starting values when the user switches to a frequency, keeping the time they already chose. */
export function defaultCronBuilder(
  kind: CronBuilderKind,
  previous?: CronBuilder | null,
): CronBuilder {
  const hour = previous && "hour" in previous ? previous.hour : 9;
  const minute = previous && "minute" in previous ? previous.minute : 0;
  switch (kind) {
    case "minutes":
      return { kind, every: 15 };
    case "hourly":
      return { kind, every: 1, minute };
    case "daily":
      return { kind, hour, minute };
    case "weekly":
      return { kind, days: [1, 2, 3, 4, 5], hour, minute };
    case "monthly":
      return { kind, day: 1, hour, minute };
  }
}

export function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function formatClock(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

/** Accepts `9:05`, `09:05` and `0905`. */
export function parseClock(text: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}
