import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useReducer, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ScheduleCadence } from "@ait/protocol/schedule/types";
import type { FieldControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import {
  buildCronExpression,
  defaultCronBuilder,
  parseCronBuilder,
  WEEKDAY_ORDER,
  type CronBuilderKind,
} from "@/schedules/cron-builder";
import {
  builderHints,
  compileDraft,
  DEFAULT_DRAFT,
  draftFromBuilder,
  type BuilderDraft,
  type CompiledDraft,
} from "@/schedules/cron-draft";
import {
  getCronFrequencyOptions,
  resolveCronFrequency,
  type CronFrequency,
} from "@/schedules/schedule-cadence-options";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import { formatWeekdayName, validateCron } from "@/utils/schedule-format";
import { CronSummary } from "./cadence-summary";
import { TimezoneField } from "./timezone-field";

type CronCadence = Extract<ScheduleCadence, { type: "cron" }>;

const WEEKDAY_SHORTCUTS: { key: "weekdays" | "weekends" | "daily"; days: number[] }[] = [
  { key: "weekdays", days: [1, 2, 3, 4, 5] },
  { key: "weekends", days: [0, 6] },
  { key: "daily", days: [0, 1, 2, 3, 4, 5, 6] },
];

function sameDays(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((day) => b.includes(day));
}

function buildCronCadence(expression: string, timezone: string): CronCadence {
  return { type: "cron", expression, timezone };
}

function Chip({
  label,
  selected,
  onPress,
  testID,
  role = "radio",
  quiet = false,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
  role?: "radio" | "checkbox" | "button";
  quiet?: boolean;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole={role}
      accessibilityState={role === "checkbox" ? { checked: selected } : { selected }}
      aria-selected={role === "checkbox" ? undefined : selected}
      onPress={onPress}
      style={({ hovered }: { hovered?: boolean }) => [
        styles.chip,
        quiet && styles.chipQuiet,
        Boolean(hovered) && !selected && styles.chipHover,
        selected && styles.chipSelected,
      ]}
    >
      <Text style={[styles.chipLabel, selected && styles.chipLabelSelected]}>{label}</Text>
    </Pressable>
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
  const { t, i18n } = useTranslation();
  const numberInput = (field: "everyMinutes" | "everyHours" | "minute" | "day", label: string) => (
    <View style={styles.cell} key={field}>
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
    <View style={styles.cell} key="time">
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
        <View style={styles.row}>
          {numberInput("everyMinutes", t("schedules.cadence.builder.everyMinutes"))}
        </View>
      );
    case "hourly":
      return (
        <View style={styles.row}>
          {numberInput("everyHours", t("schedules.cadence.builder.everyHours"))}
          {numberInput("minute", t("schedules.cadence.builder.atMinute"))}
        </View>
      );
    case "daily":
      return <View style={styles.row}>{timeInput}</View>;
    case "weekly":
      return (
        <View style={styles.stack}>
          <Field label={t("schedules.cadence.builder.weekdays")} error={errors.days}>
            <View style={styles.stackTight}>
              <View style={styles.chips}>
                {WEEKDAY_ORDER.map((day) => (
                  <Chip
                    key={day}
                    role="checkbox"
                    testID={`cadence-weekday-${day}`}
                    label={formatWeekdayName(day, i18n.resolvedLanguage)}
                    selected={draft.days.includes(day)}
                    onPress={() =>
                      onDraftChange({
                        days: draft.days.includes(day)
                          ? draft.days.filter((value) => value !== day)
                          : [...draft.days, day].sort((a, b) => a - b),
                      })
                    }
                  />
                ))}
              </View>
              <View style={styles.chips}>
                {WEEKDAY_SHORTCUTS.map((shortcut) => (
                  <Chip
                    key={shortcut.key}
                    quiet
                    role="button"
                    testID={`cadence-weekday-shortcut-${shortcut.key}`}
                    label={t(`schedules.cadence.${shortcut.key}`)}
                    selected={sameDays(draft.days, shortcut.days)}
                    onPress={() => onDraftChange({ days: shortcut.days })}
                  />
                ))}
              </View>
            </View>
          </Field>
          <View style={styles.row}>{timeInput}</View>
        </View>
      );
    case "monthly":
      return (
        <View style={styles.row}>
          {numberInput("day", t("schedules.cadence.builder.dayOfMonth"))}
          {timeInput}
        </View>
      );
  }
}

/** A choice in the merged trigger row: a fixed elapsed interval, or one of the cron shapes. */
export type CadenceChoice = CronFrequency | "interval";

/**
 * One row of chips for every way a schedule can trigger. A fixed interval sits beside the
 * calendar shapes, so choosing how often a schedule runs is a single decision.
 */
export function CadenceChoiceChips({
  selected,
  onSelect,
}: {
  selected: CadenceChoice;
  onSelect: (choice: CadenceChoice) => void;
}) {
  const { t } = useTranslation();
  const frequencyOptions = useMemo(() => getCronFrequencyOptions(t), [t]);
  const options = useMemo<{ id: CadenceChoice; label: string }[]>(
    () => [
      ...frequencyOptions.filter((option) => option.id !== "custom"),
      { id: "interval", label: t("schedules.cadence.interval") },
      ...frequencyOptions.filter((option) => option.id === "custom"),
    ],
    [frequencyOptions, t],
  );
  return (
    <Field label={t("schedules.cadence.trigger")}>
      <View style={styles.chips} accessibilityRole="radiogroup">
        {options.map((option) => (
          <Chip
            key={option.id}
            testID={
              option.id === "interval"
                ? "schedule-cadence-kind-every"
                : `schedule-cadence-preset-${option.id}`
            }
            label={option.label}
            selected={option.id === selected}
            onPress={() => onSelect(option.id)}
          />
        ))}
      </View>
    </Field>
  );
}

export interface CronCadenceEditorProps {
  value: CronCadence;
  onChange: (next: CronCadence) => void;
  /** Leaves calendar times for a fixed interval, from the shared trigger row. */
  onSelectInterval: () => void;
  /** The chip to show selected when the expression alone would read as another shape. */
  initialFrequency?: CronFrequency;
  error?: string;
  size?: FieldControlSize;
}

/**
 * Calendar schedules: a live summary of when the schedule runs on top, then the frequency and
 * its few numbers, then the raw expression and time zone for anyone who wants them.
 */
export function CronCadenceEditor({
  value,
  onChange,
  onSelectInterval,
  initialFrequency,
  error,
  size = "md",
}: CronCadenceEditorProps) {
  const { t } = useTranslation();
  const deviceTimeZone = useMemo(getDeviceTimeZone, []);
  const cronTimeZone = value.timezone ?? deviceTimeZone;
  const [cronText, setCronText] = useState(() => value.expression);
  const [frequency, setFrequency] = useState<CronFrequency>(
    () => initialFrequency ?? resolveCronFrequency(value.expression),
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
  const builderError = compiled ? (Object.values(compiled.errors)[0] ?? null) : null;
  const localCronError = trimmedCron
    ? validateCron(trimmedCron, t)
    : t("schedules.cronErrors.required");
  const summaryError = builderError ?? error ?? localCronError;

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
      if (next === frequency) return;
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
    [applyBuilder, cronTimeZone, draft, frequency, onChange, trimmedCron],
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

  const hints = builderHints(compiled?.builder ?? parseCronBuilder(trimmedCron), t);

  return (
    <View style={styles.stack}>
      <CronSummary
        expression={trimmedCron}
        timeZone={cronTimeZone}
        deviceTimeZone={deviceTimeZone}
        error={summaryError}
        hints={hints}
      />

      <View style={styles.panel}>
        <CadenceChoiceChips
          selected={frequency}
          onSelect={(choice) =>
            choice === "interval" ? onSelectInterval() : handleFrequencyChange(choice)
          }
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

        <View style={styles.divider} />

        <View style={styles.row}>
          <View style={styles.cell}>
            <Field
              label={t("schedules.cadence.expression")}
              hint={t("schedules.cadence.expressionFields")}
            >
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
          </View>
          <View style={styles.cell}>
            <TimezoneField
              value={cronTimeZone}
              deviceTimeZone={deviceTimeZone}
              size={size}
              onChange={(timezone) => onChange(buildCronCadence(trimmedCron, timezone))}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: {
    gap: theme.spacing[3],
  },
  stackTight: {
    gap: theme.spacing[2],
  },
  panel: {
    gap: theme.spacing[4],
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  cell: {
    flexGrow: 1,
    flexBasis: 160,
    minWidth: 140,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  chip: {
    minWidth: 44,
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  chipQuiet: {
    backgroundColor: "transparent",
    borderStyle: "dashed",
  },
  chipHover: {
    borderColor: theme.colors.foregroundMuted,
  },
  chipSelected: {
    borderStyle: "solid",
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.accent,
  },
  chipLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  chipLabelSelected: {
    color: theme.colors.accentForeground,
    fontWeight: theme.fontWeight.medium,
  },
  divider: {
    height: 1,
    backgroundColor: theme.colors.border,
  },
  cronInput: {
    fontFamily: theme.fontFamily.mono,
  },
}));
