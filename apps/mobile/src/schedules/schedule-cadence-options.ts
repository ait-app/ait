import type { TFunction } from "i18next";
import { i18n } from "@/i18n/i18next";
import type { ScheduleCadence } from "@ait/protocol/schedule/types";
import { CRON_BUILDER_KINDS, parseCronBuilder, type CronBuilderKind } from "./cron-builder";

export type ScheduleFormCadence = Exclude<ScheduleCadence, { type: "once" }>;

export type CronFrequency = CronBuilderKind | "custom";

export interface CronFrequencyOption {
  id: CronFrequency;
  label: string;
}

export const CRON_FREQUENCIES: readonly CronFrequency[] = [...CRON_BUILDER_KINDS, "custom"];

/** The frequency an expression reads as: a built shape keeps its frequency, anything else is custom. */
export function resolveCronFrequency(expression: string): CronFrequency {
  return parseCronBuilder(expression)?.kind ?? "custom";
}

export function getCronFrequencyOptions(t: TFunction = i18n.t): CronFrequencyOption[] {
  return CRON_FREQUENCIES.map((id) => ({
    id,
    label:
      id === "custom" ? t("schedules.cadence.custom") : t(`schedules.cadence.frequencies.${id}`),
  }));
}

export function normalizeScheduleFormCadence(
  cadence: ScheduleCadence,
  timezone: string,
): ScheduleFormCadence {
  if (cadence.type === "once") return { type: "every", everyMs: 3_600_000 };
  return cadence.type === "cron" ? { ...cadence, timezone: cadence.timezone ?? timezone } : cadence;
}
