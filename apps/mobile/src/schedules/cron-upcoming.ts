import {
  parseCronExpression,
  type ParsedCronExpression,
} from "@ait/protocol/schedule/cron-expression";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;
/** How far ahead the preview looks before it reports that an expression never fires. */
export const CRON_PREVIEW_HORIZON_DAYS = 8 * 366;

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function wallTimeAt(instant: number, formatter: Intl.DateTimeFormat): WallTime {
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(instant))) {
    if (part.type !== "literal") parts[part.type] = Number.parseInt(part.value, 10);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour % 24,
    minute: parts.minute,
  };
}

function wallAsUtc(wall: WallTime): number {
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
}

/** The zone's offset from UTC at `instant`, in milliseconds, at minute precision. */
function offsetAt(instant: number, formatter: Intl.DateTimeFormat): number {
  const floored = Math.floor(instant / MS_PER_MINUTE) * MS_PER_MINUTE;
  return wallAsUtc(wallTimeAt(floored, formatter)) - floored;
}

/**
 * Every instant whose local time is `wall`: none inside a spring-forward gap, two for a
 * repeated fall-back time. Matches the daemon, which fires on both passes.
 */
function instantsFor(wall: WallTime, formatter: Intl.DateTimeFormat): number[] {
  const local = wallAsUtc(wall);
  const offsets = new Set([
    offsetAt(local - 14 * MS_PER_HOUR, formatter),
    offsetAt(local, formatter),
    offsetAt(local + 14 * MS_PER_HOUR, formatter),
  ]);
  const instants = new Set<number>();
  for (const offset of offsets) {
    const instant = local - offset;
    if (wallAsUtc(wallTimeAt(instant, formatter)) === local) instants.add(instant);
  }
  return [...instants].sort((a, b) => a - b);
}

function rangeOf(matcher: ParsedCronExpression["minute"], min: number, max: number): number[] {
  const values: number[] = [];
  for (let value = min; value <= max; value += 1) {
    if (matcher.matches(value)) values.push(value);
  }
  return values;
}

/**
 * The next `count` trigger instants after `after`, using the daemon's rules: minute precision,
 * day-of-month and day-of-week must both match, and wall times are read in `timeZone`.
 * Returns null when the expression or time zone is invalid, and fewer than `count` dates when
 * the expression stops firing within the preview horizon.
 */
export function upcomingCronRuns(
  expression: string,
  timeZone: string,
  after: Date,
  count: number,
): Date[] | null {
  let fields: ParsedCronExpression;
  let formatter: Intl.DateTimeFormat;
  try {
    fields = parseCronExpression(expression);
    formatter = formatterFor(timeZone || "UTC");
  } catch {
    return null;
  }
  const hours = rangeOf(fields.hour, 0, 23);
  const minutes = rangeOf(fields.minute, 0, 59);
  const cursor = (Math.floor(after.getTime() / MS_PER_MINUTE) + 1) * MS_PER_MINUTE;
  const start = wallTimeAt(cursor, formatter);
  const runs: number[] = [];

  for (let offsetDays = 0; offsetDays <= CRON_PREVIEW_HORIZON_DAYS; offsetDays += 1) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + offsetDays));
    if (
      !fields.dayOfMonth.matches(date.getUTCDate()) ||
      !fields.month.matches(date.getUTCMonth() + 1) ||
      !fields.dayOfWeek.matches(date.getUTCDay())
    ) {
      continue;
    }
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    const midnight = Date.UTC(year, month - 1, day);
    // Without a transition today, local times map to instants by one fixed offset.
    // The local day lies within 14 hours either side of its UTC-labelled midnight.
    const before = offsetAt(midnight - 15 * MS_PER_HOUR, formatter);
    const steadyOffset =
      before === offsetAt(midnight + MS_PER_DAY + 15 * MS_PER_HOUR, formatter) ? before : null;
    const dayRuns: number[] = [];
    for (const hour of hours) {
      for (const minute of minutes) {
        const candidates =
          steadyOffset === null
            ? instantsFor({ year, month, day, hour, minute }, formatter)
            : [midnight + hour * MS_PER_HOUR + minute * MS_PER_MINUTE - steadyOffset];
        for (const instant of candidates) {
          if (instant >= cursor) dayRuns.push(instant);
        }
        if (steadyOffset !== null && dayRuns.length + runs.length >= count) break;
      }
      if (steadyOffset !== null && dayRuns.length + runs.length >= count) break;
    }
    dayRuns.sort((a, b) => a - b);
    for (const instant of dayRuns) {
      runs.push(instant);
      if (runs.length >= count) return runs.map((value) => new Date(value));
    }
  }
  return runs.map((value) => new Date(value));
}
