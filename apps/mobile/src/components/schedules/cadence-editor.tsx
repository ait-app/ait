import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ScheduleCadence } from "@ait/protocol/schedule/types";
import type { FieldControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import type { ScheduleFormCadence } from "@/schedules/schedule-cadence-options";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import { everyMsToParts, partsToEveryMs, type IntervalUnit } from "@/utils/schedule-format";
import { IntervalSummary } from "./cadence-summary";
import { CronCadenceEditor } from "./cron-cadence-editor";

export interface CadenceEditorProps {
  value: ScheduleFormCadence;
  onChange: (next: ScheduleFormCadence) => void;
  error?: string;
  size?: FieldControlSize;
}

/**
 * When a schedule runs: on calendar times (cron) or every fixed amount of elapsed time. Each
 * mode leads with a summary of the resulting runs so edits show their effect immediately.
 */
export function CadenceEditor({ value, onChange, error, size = "md" }: CadenceEditorProps) {
  const { t } = useTranslation();
  const timezone = useMemo(getDeviceTimeZone, []);
  const options = useMemo<SegmentedControlOption<ScheduleFormCadence["type"]>[]>(
    () => [
      {
        value: "cron",
        label: t("schedules.cadence.calendar"),
        testID: "schedule-cadence-kind-cron",
      },
      {
        value: "every",
        label: t("schedules.cadence.interval"),
        testID: "schedule-cadence-kind-every",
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
    <Field label={t("schedules.cadence.trigger")}>
      <View style={styles.stack}>
        <SegmentedControl
          options={options}
          value={value.type}
          onValueChange={selectKind}
          size="sm"
          testID="schedule-cadence-kind-trigger"
          style={styles.kind}
        />
        {value.type === "cron" ? (
          <CronCadenceEditor value={value} onChange={onChange} error={error} size={size} />
        ) : (
          <IntervalCadenceEditor value={value} onChange={onChange} error={error} size={size} />
        )}
      </View>
    </Field>
  );
}

function IntervalCadenceEditor({
  value,
  onChange,
  error,
  size,
}: CadenceEditorProps & { value: Extract<ScheduleCadence, { type: "every" }> }) {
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
  kind: {
    alignSelf: "flex-start",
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
