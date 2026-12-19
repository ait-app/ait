import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ScheduleCadence } from "@ait/protocol/schedule/types";
import type { FieldControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { buildCronExpression, defaultCronBuilder } from "@/schedules/cron-builder";
import type { CronFrequency, ScheduleFormCadence } from "@/schedules/schedule-cadence-options";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import { everyMsToParts, partsToEveryMs, type IntervalUnit } from "@/utils/schedule-format";
import { IntervalSummary } from "./cadence-summary";
import { CadenceChoiceChips, CronCadenceEditor, type CadenceChoice } from "./cron-cadence-editor";

export interface CadenceEditorProps {
  value: ScheduleFormCadence;
  onChange: (next: ScheduleFormCadence) => void;
  error?: string;
  size?: FieldControlSize;
}

/**
 * When a schedule runs. Fixed intervals and calendar (cron) shapes share one row of choices;
 * each leads with a summary of the resulting runs so edits show their effect immediately.
 */
export function CadenceEditor({ value, onChange, error, size = "md" }: CadenceEditorProps) {
  const timezone = useMemo(getDeviceTimeZone, []);
  // Remembers which calendar chip was picked from the interval view, so "custom" stays custom
  // even though its starter expression reads as a daily shape.
  const [cronEntry, setCronEntry] = useState<{ key: number; frequency?: CronFrequency }>({
    key: 0,
  });
  const selectChoice = useCallback(
    (choice: CadenceChoice) => {
      if (choice === "interval") {
        if (value.type !== "every") onChange({ type: "every", everyMs: 60 * 60 * 1000 });
        return;
      }
      const expression =
        choice === "custom" ? "0 9 * * *" : buildCronExpression(defaultCronBuilder(choice));
      setCronEntry((current) => ({ key: current.key + 1, frequency: choice }));
      onChange({ type: "cron", expression, timezone });
    },
    [onChange, timezone, value.type],
  );
  return value.type === "cron" ? (
    <CronCadenceEditor
      key={cronEntry.key}
      value={value}
      onChange={onChange}
      onSelectInterval={() => selectChoice("interval")}
      initialFrequency={cronEntry.frequency}
      error={error}
      size={size}
    />
  ) : (
    <IntervalCadenceEditor
      value={value}
      onChange={onChange}
      onSelectChoice={selectChoice}
      error={error}
      size={size}
    />
  );
}

function IntervalCadenceEditor({
  value,
  onChange,
  onSelectChoice,
  error,
  size,
}: CadenceEditorProps & {
  value: Extract<ScheduleCadence, { type: "every" }>;
  onSelectChoice: (choice: CadenceChoice) => void;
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
  const everyMs = (text: string, nextUnit: IntervalUnit) =>
    /^[1-9]\d*$/.test(text.trim()) ? partsToEveryMs(Number(text), nextUnit) : 0;
  return (
    <View style={styles.stack}>
      <IntervalSummary everyMs={value.everyMs} error={error ?? null} />
      <CadenceChoiceChips selected="interval" onSelect={onSelectChoice} />
      <View style={styles.row}>
        <View style={styles.cell}>
          <Field label={t("schedules.cadence.intervalAmount")}>
            <FormTextInput
              size={size}
              initialValue={amount}
              keyboardType="number-pad"
              testID="cadence-interval-amount"
              accessibilityLabel={t("schedules.cadence.intervalAmount")}
              onChangeText={(text) => {
                setAmount(text);
                onChange({ type: "every", everyMs: everyMs(text, unit) });
              }}
            />
          </Field>
        </View>
        <View style={styles.cell}>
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
              onChange({ type: "every", everyMs: everyMs(amount, next) });
            }}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: {
    gap: theme.spacing[3],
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
}));
