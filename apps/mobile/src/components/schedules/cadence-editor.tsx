import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useCallback, useMemo, useReducer, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ScheduleCadence } from "@ait/protocol/schedule/types";
import type { FieldControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import {
  buildCronExpression,
  defaultCronBuilder,
  formatClock,
  parseClock,
  parseCronBuilder,
  WEEKDAY_ORDER,
  type CronBuilder,
  type CronBuilderKind,
} from "@/schedules/cron-builder";
import { upcomingCronRuns } from "@/schedules/cron-upcoming";
import {
  getCronFrequencyOptions,
  resolveCronFrequency,
  type CronFrequency,
  type ScheduleFormCadence,
} from "@/schedules/schedule-cadence-options";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import {
  everyMsToParts,
  partsToEveryMs,
  type IntervalUnit,
  describeCron,
  formatNextRun,
  formatWeekdayName,
  validateCron,
} from "@/utils/schedule-format";

type CronCadence = Extract<ScheduleCadence, { type: "cron" }>;

const UPCOMING_RUN_COUNT = 5;

export interface CadenceEditorProps {
  value: ScheduleFormCadence;
  onChange: (next: ScheduleFormCadence) => void;
  error?: string;
  size?: FieldControlSize;
}

/** What the user typed in the builder fields, kept as text so a half-typed number survives. */
interface BuilderDraft {
  everyMinutes: string;
  everyHours: string;
  minute: string;
  time: string;
  days: number[];
  day: string;
}

type BuilderField = "everyMinutes" | "everyHours" | "minute" | "time" | "days" | "day";

const DEFAULT_DRAFT: BuilderDraft = {
  everyMinutes: "15",
  everyHours: "1",
  minute: "0",
  time: "09:00",
  days: [1, 2, 3, 4, 5],
  day: "1",
};

function draftFromBuilder(builder: CronBuilder | null, previous: BuilderDraft): BuilderDraft {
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

interface CompiledDraft {
  builder: CronBuilder | null;
  errors: Partial<Record<BuilderField, string>>;
}

function compileDraft(kind: CronBuilderKind, draft: BuilderDraft, t: TFunction): CompiledDraft {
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

function buildCronCadence(expression: string, timezone: string): CronCadence {
  return { type: "cron", expression, timezone };
}

/** Notes about shapes whose real behavior differs from what the numbers suggest. */
function builderHints(builder: CronBuilder | null, t: TFunction): string[] {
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

interface UpcomingRun {
  key: string;
  label: string;
  relative: string;
  local: string | null;
}

function computeUpcomingRuns(
  expression: string,
  timeZone: string,
  deviceTimeZone: string,
  t: TFunction,
  locale: string | undefined,
): UpcomingRun[] | null {
  const runs = upcomingCronRuns(expression, timeZone, new Date(), UPCOMING_RUN_COUNT);
  if (!runs) return null;
  try {
    const options: Intl.DateTimeFormatOptions = {
      month: "short",
      day: "numeric",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    };
    const zoned = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    const local =
      deviceTimeZone && deviceTimeZone !== timeZone
        ? new Intl.DateTimeFormat(locale, {
            ...options,
            timeZone: deviceTimeZone,
          })
        : null;
    return runs.map((run) => ({
      key: String(run.getTime()),
      label: zoned.format(run),
      relative: formatNextRun(run.toISOString(), t),
      local: local
        ? t("schedules.cadence.preview.local", {
            time: local.format(run),
          })
        : null,
    }));
  } catch {
    return null;
  }
}

function CronPreview({
  expression,
  timeZone,
  deviceTimeZone,
  hints,
}: {
  expression: string;
  timeZone: string;
  deviceTimeZone: string;
  hints: string[];
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const description =
    describeCron({ type: "cron", expression, timezone: timeZone }, t, locale) ??
    `${t("schedules.cadence.custom")} · ${expression}`;
  const runs = computeUpcomingRuns(expression, timeZone, deviceTimeZone, t, locale);

  return (
    <View style={styles.previewCard} testID="cadence-cron-preview">
      <View style={styles.previewSection}>
        <Text style={styles.previewHeading}>{t("schedules.cadence.preview.title")}</Text>
        <Text style={styles.previewSummary} testID="cadence-cron-summary">
          {description}
        </Text>
      </View>
      {runs ? (
        <View style={styles.previewSection}>
          <Text style={styles.previewHeading}>{t("schedules.cadence.preview.upcoming")}</Text>
          {runs.length === 0 ? (
            <Text style={styles.warning} testID="cadence-cron-never">
              {t("schedules.cadence.preview.none")}
            </Text>
          ) : (
            runs.map((run) => (
              <View key={run.key} style={styles.runRow} testID="cadence-cron-upcoming-run">
                <View style={styles.runDot} />
                <Text style={styles.runLabel}>{run.label}</Text>
                <Text style={styles.runMeta}>
                  {run.local ? `${run.relative} · ${run.local}` : run.relative}
                </Text>
              </View>
            ))
          )}
        </View>
      ) : null}
      {hints.map((hint) => (
        <Text key={hint} style={styles.hint}>
          {hint}
        </Text>
      ))}
    </View>
  );
}

function WeekdayPicker({
  days,
  onToggle,
}: {
  days: readonly number[];
  onToggle: (day: number) => void;
}) {
  const { i18n } = useTranslation();
  return (
    <View style={styles.weekdayRow}>
      {WEEKDAY_ORDER.map((day) => {
        const selected = days.includes(day);
        return (
          <Pressable
            key={day}
            testID={`cadence-weekday-${day}`}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: selected }}
            onPress={() => onToggle(day)}
            style={[styles.weekdayChip, selected && styles.weekdayChipSelected]}
          >
            <Text style={[styles.weekdayLabel, selected && styles.weekdayLabelSelected]}>
              {formatWeekdayName(day, i18n.resolvedLanguage)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

interface BuilderFieldsProps {
  kind: CronBuilderKind;
  draft: BuilderDraft;
  errors: CompiledDraft["errors"];
  resetKey: number;
  size: FieldControlSize;
  onDraftChange: (patch: Partial<BuilderDraft>) => void;
}

function CronBuilderFields({
  kind,
  draft,
  errors,
  resetKey,
  size,
  onDraftChange,
}: BuilderFieldsProps) {
  const { t } = useTranslation();
  const numberInput = (field: "everyMinutes" | "everyHours" | "minute" | "day", label: string) => (
    <View style={styles.builderCell} key={field}>
      <Field label={label} error={errors[field]}>
        <FormTextInput
          size={size}
          testID={`cadence-builder-${field}`}
          accessibilityLabel={label}
          initialValue={draft[field]}
          resetKey={`cadence-builder-${field}-${resetKey}`}
          keyboardType="number-pad"
          onChangeText={(text) => onDraftChange({ [field]: text })}
        />
      </Field>
    </View>
  );
  const timeInput = (
    <View style={styles.builderCell} key="time">
      <Field label={t("schedules.cadence.builder.time")} error={errors.time}>
        <FormTextInput
          size={size}
          testID="cadence-builder-time"
          accessibilityLabel={t("schedules.cadence.builder.time")}
          initialValue={draft.time}
          resetKey={`cadence-builder-time-${resetKey}`}
          placeholder="09:00"
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(text) => onDraftChange({ time: text })}
        />
      </Field>
    </View>
  );

  switch (kind) {
    case "minutes":
      return (
        <View style={styles.builderRow}>
          {numberInput("everyMinutes", t("schedules.cadence.builder.everyMinutes"))}
        </View>
      );
    case "hourly":
      return (
        <View style={styles.builderRow}>
          {numberInput("everyHours", t("schedules.cadence.builder.everyHours"))}
          {numberInput("minute", t("schedules.cadence.builder.atMinute"))}
        </View>
      );
    case "daily":
      return <View style={styles.builderRow}>{timeInput}</View>;
    case "weekly":
      return (
        <View style={styles.stack}>
          <Field label={t("schedules.cadence.builder.weekdays")} error={errors.days}>
            <WeekdayPicker
              days={draft.days}
              onToggle={(day) =>
                onDraftChange({
                  days: draft.days.includes(day)
                    ? draft.days.filter((value) => value !== day)
                    : [...draft.days, day].sort((a, b) => a - b),
                })
              }
            />
          </Field>
          <View style={styles.builderRow}>{timeInput}</View>
        </View>
      );
    case "monthly":
      return (
        <View style={styles.builderRow}>
          {numberInput("day", t("schedules.cadence.builder.dayOfMonth"))}
          {timeInput}
        </View>
      );
  }
}

function CronCadenceEditor({
  value,
  onChange,
  error,
  size = "md",
}: CadenceEditorProps & { value: CronCadence }) {
  const { t } = useTranslation();
  const frequencyOptions = useMemo<SelectFieldOption<CronFrequency>[]>(
    () =>
      getCronFrequencyOptions(t).map((option) => ({
        ...option,
        value: option.id,
        testID: `schedule-cadence-preset-${option.id}`,
      })),
    [t],
  );
  const deviceTimeZone = useMemo(getDeviceTimeZone, []);
  const cronTimeZone = value.timezone ?? deviceTimeZone;
  const [cronText, setCronText] = useState(() => value.expression);
  const [frequency, setFrequency] = useState<CronFrequency>(() =>
    resolveCronFrequency(value.expression),
  );
  const [draft, setDraft] = useState<BuilderDraft>(() =>
    draftFromBuilder(parseCronBuilder(value.expression), DEFAULT_DRAFT),
  );
  const [cronResetKey, bumpCronResetKey] = useReducer((key: number) => key + 1, 0);
  const [builderResetKey, bumpBuilderResetKey] = useReducer((key: number) => key + 1, 0);

  const trimmedCron = cronText.trim();
  const compiled = useMemo<CompiledDraft | null>(
    () => (frequency === "custom" ? null : compileDraft(frequency, draft, t)),
    [draft, frequency, t],
  );
  const hasBuilderErrors = Boolean(compiled && Object.keys(compiled.errors).length > 0);
  const localCronError = trimmedCron ? validateCron(trimmedCron, t) : null;
  const effectiveError = hasBuilderErrors ? null : (error ?? localCronError);

  // Builder edits rewrite the expression; the expression field stays the source of truth.
  const applyBuilder = useCallback(
    (kind: CronBuilderKind, nextDraft: BuilderDraft) => {
      const next = compileDraft(kind, nextDraft, t);
      const expression = next.builder ? buildCronExpression(next.builder) : "";
      if (next.builder) {
        setCronText(expression);
        bumpCronResetKey();
      }
      onChange(buildCronCadence(expression, cronTimeZone));
    },
    [cronTimeZone, onChange, t],
  );

  const handleFrequencyChange = useCallback(
    (next: CronFrequency) => {
      setFrequency(next);
      if (next === "custom") {
        onChange(buildCronCadence(trimmedCron, cronTimeZone));
        return;
      }
      const current = parseCronBuilder(trimmedCron);
      const builder = current?.kind === next ? current : defaultCronBuilder(next, current);
      const nextDraft = draftFromBuilder(builder, draft);
      setDraft(nextDraft);
      bumpBuilderResetKey();
      applyBuilder(next, nextDraft);
    },
    [applyBuilder, cronTimeZone, draft, onChange, trimmedCron],
  );

  const handleDraftChange = useCallback(
    (patch: Partial<BuilderDraft>) => {
      if (frequency === "custom") return;
      const nextDraft = { ...draft, ...patch };
      setDraft(nextDraft);
      applyBuilder(frequency, nextDraft);
    },
    [applyBuilder, draft, frequency],
  );

  // Typing an expression the builder understands keeps (or moves to) that frequency, with the
  // builder fields showing its numbers. Only an expression it cannot build reads as custom.
  const handleCronChange = useCallback(
    (text: string) => {
      setCronText(text);
      const trimmed = text.trim();
      const builder = parseCronBuilder(trimmed);
      if (builder) {
        setFrequency(builder.kind);
        setDraft((previous) => draftFromBuilder(builder, previous));
        bumpBuilderResetKey();
      } else if (trimmed && validateCron(trimmed, t) === null) {
        setFrequency("custom");
      }
      onChange(buildCronCadence(trimmed, cronTimeZone));
    },
    [cronTimeZone, onChange, t],
  );

  const selectedFrequency = frequencyOptions.find((option) => option.value === frequency) ?? null;
  const showPreview = !effectiveError && !hasBuilderErrors && Boolean(trimmedCron);

  let feedback: ReactNode = null;
  if (effectiveError) {
    feedback = <Text style={styles.error}>{effectiveError}</Text>;
  } else if (showPreview) {
    feedback = (
      <CronPreview
        expression={trimmedCron}
        timeZone={cronTimeZone}
        deviceTimeZone={deviceTimeZone}
        hints={builderHints(compiled?.builder ?? parseCronBuilder(trimmedCron), t)}
      />
    );
  }

  return (
    <Field label={t("schedules.cadence.label")}>
      <View style={styles.stack}>
        <SelectField
          label={t("schedules.cadence.label")}
          value={frequency}
          selectedDisplay={selectedFrequency}
          options={frequencyOptions}
          onChange={handleFrequencyChange}
          placeholder={t("schedules.cadence.select")}
          emptyText={t("schedules.cadence.empty")}
          searchable={false}
          title={t("schedules.cadence.label")}
          size={size}
          triggerTestID="schedule-cadence-preset-trigger"
          field={false}
        />

        {frequency === "custom" ? null : (
          <CronBuilderFields
            kind={frequency}
            draft={draft}
            errors={compiled?.errors ?? {}}
            resetKey={builderResetKey}
            size={size}
            onDraftChange={handleDraftChange}
          />
        )}

        <Field label={t("schedules.cadence.expression")}>
          <FormTextInput
            size={size}
            testID="cadence-cron-expression"
            accessibilityLabel={t("schedules.cadence.expression")}
            initialValue={cronText}
            resetKey={`cadence-cron-${cronResetKey}`}
            onChangeText={handleCronChange}
            placeholder="0 9 * * *"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            style={styles.cronInput}
          />
        </Field>
        <Field label={t("schedules.cadence.timezone")}>
          <FormTextInput
            size={size}
            testID="cadence-timezone"
            accessibilityLabel={t("schedules.cadence.timezone")}
            initialValue={cronTimeZone}
            onChangeText={(timezone) => onChange(buildCronCadence(trimmedCron, timezone.trim()))}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={deviceTimeZone}
          />
        </Field>
        {feedback}
      </View>
    </Field>
  );
}

export function CadenceEditor({ value, onChange, error, size = "md" }: CadenceEditorProps) {
  const { t } = useTranslation();
  const timezone = useMemo(getDeviceTimeZone, []);
  const options = useMemo<SelectFieldOption<ScheduleFormCadence["type"]>[]>(
    () => [
      {
        id: "every",
        value: "every",
        label: t("schedules.cadence.interval"),
        testID: "schedule-cadence-kind-every",
      },
      {
        id: "cron",
        value: "cron",
        label: t("schedules.cadence.calendar"),
        testID: "schedule-cadence-kind-cron",
      },
    ],
    [t],
  );
  const selectKind = useCallback(
    (kind: ScheduleFormCadence["type"]) => {
      if (kind === value.type) return;
      onChange(
        kind === "every"
          ? { type: "every", everyMs: 60 * 60 * 1000 }
          : { type: "cron", expression: "0 9 * * *", timezone },
      );
    },
    [onChange, timezone, value.type],
  );
  return (
    <View style={styles.stack}>
      <SelectField
        label={t("schedules.cadence.trigger")}
        value={value.type}
        selectedDisplay={options.find((option) => option.value === value.type) ?? null}
        placeholder={t("schedules.cadence.select")}
        emptyText={t("schedules.cadence.empty")}
        options={options}
        onChange={selectKind}
        searchable={false}
        size={size}
        triggerTestID="schedule-cadence-kind-trigger"
      />
      {value.type === "cron" ? (
        <CronCadenceEditor value={value} onChange={onChange} error={error} size={size} />
      ) : (
        <IntervalCadenceEditor value={value} onChange={onChange} error={error} size={size} />
      )}
    </View>
  );
}

function IntervalCadenceEditor({
  value,
  onChange,
  error,
  size,
}: CadenceEditorProps & {
  value: Extract<ScheduleCadence, { type: "every" }>;
}) {
  const { t } = useTranslation();
  const initial = everyMsToParts(value.everyMs);
  const [amount, setAmount] = useState(String(initial.value));
  const [unit, setUnit] = useState<IntervalUnit>(initial.unit);
  const options = useMemo<SelectFieldOption<IntervalUnit>[]>(
    () =>
      (["milliseconds", "seconds", "minutes", "hours", "days"] as const).map((unit) => ({
        id: unit,
        value: unit,
        label: t(`schedules.cadence.units.${unit}`),
      })),
    [t],
  );
  return (
    <Field label={t("schedules.cadence.interval")} error={error}>
      <View style={styles.stack}>
        <FormTextInput
          size={size}
          initialValue={amount}
          keyboardType="number-pad"
          testID="cadence-interval-amount"
          accessibilityLabel={t("schedules.cadence.intervalAmount")}
          onChangeText={(text) => {
            setAmount(text);
            onChange({
              type: "every",
              everyMs: /^[1-9]\d*$/.test(text.trim()) ? partsToEveryMs(Number(text), unit) : 0,
            });
          }}
        />
        <SelectField
          label={t("schedules.cadence.intervalUnit")}
          value={unit}
          options={options}
          searchable={false}
          size={size}
          selectedDisplay={options.find((option) => option.value === unit) ?? null}
          placeholder={t("schedules.cadence.select")}
          emptyText={t("schedules.cadence.empty")}
          triggerTestID="cadence-interval-unit"
          onChange={(next) => {
            setUnit(next);
            onChange({
              type: "every",
              everyMs: /^[1-9]\d*$/.test(amount.trim()) ? partsToEveryMs(Number(amount), next) : 0,
            });
          }}
        />
      </View>
    </Field>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: {
    gap: theme.spacing[3],
  },
  builderRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  builderCell: {
    flexGrow: 1,
    flexBasis: 140,
    minWidth: 120,
  },
  weekdayRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  weekdayChip: {
    minWidth: 44,
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  weekdayChipSelected: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.accent,
  },
  weekdayLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  weekdayLabelSelected: {
    color: theme.colors.accentForeground,
    fontWeight: theme.fontWeight.medium,
  },
  cronInput: {
    fontFamily: theme.fontFamily.mono,
  },
  previewCard: {
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  previewSection: {
    gap: theme.spacing[1],
  },
  previewHeading: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  previewSummary: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  runRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  runDot: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  runLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontVariant: ["tabular-nums"],
  },
  runMeta: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  hint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  warning: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusWarning,
  },
  error: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
}));
