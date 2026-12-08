import type { TFunction } from "i18next";
import { formatClock, parseClock, type CronBuilder, type CronBuilderKind } from "./cron-builder";

export interface BuilderDraft {
  everyMinutes: string;
  everyHours: string;
  minute: string;
  time: string;
  days: number[];
  day: string;
}

export type BuilderField = "everyMinutes" | "everyHours" | "minute" | "time" | "days" | "day";

export const DEFAULT_DRAFT: BuilderDraft = {
  everyMinutes: "15",
  everyHours: "1",
  minute: "0",
  time: "09:00",
  days: [1, 2, 3, 4, 5],
  day: "1",
};

export function draftFromBuilder(
  builder: CronBuilder | null,
  previous: BuilderDraft,
): BuilderDraft {
  if (!builder) return previous;
  switch (builder.kind) {
    case "minutes":
      return { ...previous, everyMinutes: String(builder.every) };
    case "hourly":
      return {
        ...previous,
        everyHours: String(builder.every),
        minute: String(builder.minute),
      };
    case "daily":
      return {
        ...previous,
        time: formatClock(builder.hour, builder.minute),
      };
    case "weekly":
      return {
        ...previous,
        time: formatClock(builder.hour, builder.minute),
        days: builder.days,
      };
    case "monthly":
      return {
        ...previous,
        time: formatClock(builder.hour, builder.minute),
        day: String(builder.day),
      };
  }
}

function readInteger(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return value >= min && value <= max ? value : null;
}

export interface CompiledDraft {
  builder: CronBuilder | null;
  errors: Partial<Record<BuilderField, string>>;
}

export function compileDraft(
  kind: CronBuilderKind,
  draft: BuilderDraft,
  t: TFunction,
): CompiledDraft {
  const errors: CompiledDraft["errors"] = {};
  const number = (field: BuilderField, text: string, min: number, max: number) => {
    const value = readInteger(text, min, max);
    if (value === null)
      errors[field] = t("schedules.cadence.builder.invalidNumber", {
        min,
        max,
      });
    return value ?? min;
  };
  const clock = () => {
    const parsed = parseClock(draft.time);
    if (!parsed) errors.time = t("schedules.cadence.builder.invalidTime");
    return parsed ?? { hour: 0, minute: 0 };
  };
  let builder: CronBuilder;
  switch (kind) {
    case "minutes":
      builder = {
        kind,
        every: number("everyMinutes", draft.everyMinutes, 1, 59),
      };
      break;
    case "hourly":
      builder = {
        kind,
        every: number("everyHours", draft.everyHours, 1, 23),
        minute: number("minute", draft.minute, 0, 59),
      };
      break;
    case "daily":
      builder = { kind, ...clock() };
      break;
    case "weekly":
      if (draft.days.length === 0) errors.days = t("schedules.cadence.builder.pickWeekday");
      builder = { kind, days: draft.days, ...clock() };
      break;
    case "monthly":
      builder = {
        kind,
        day: number("day", draft.day, 1, 31),
        ...clock(),
      };
      break;
  }
  return {
    builder: Object.keys(errors).length === 0 ? builder : null,
    errors,
  };
}

export function builderHints(builder: CronBuilder | null, t: TFunction): string[] {
  if (builder?.kind === "minutes" && 60 % builder.every !== 0) {
    return [t("schedules.cadence.builder.stepRestart", { cycle: 60 })];
  }
  if (builder?.kind === "hourly" && 24 % builder.every !== 0) {
    return [t("schedules.cadence.builder.stepRestart", { cycle: 24 })];
  }
  if (builder?.kind === "monthly" && builder.day > 28) {
    return [t("schedules.cadence.builder.monthlySkip", { day: builder.day })];
  }
  return [];
}
