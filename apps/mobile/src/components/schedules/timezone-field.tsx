import { useTranslation } from "react-i18next";
import { useMemo } from "react";
import type { FieldControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";

/** `UTC+08:00` style offset of a zone right now, or null when the platform cannot say. */
export function formatUtcOffset(timeZone: string, at = new Date()): string | null {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value;
    if (!name) return null;
    return name === "GMT" ? "UTC+00:00" : name.replace("GMT", "UTC");
  } catch {
    return null;
  }
}

/** Every zone the platform knows, or null where it cannot list them (older Hermes builds). */
function listTimeZones(): string[] | null {
  const supportedValuesOf = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
    .supportedValuesOf;
  if (typeof supportedValuesOf !== "function") return null;
  try {
    return supportedValuesOf("timeZone");
  } catch {
    return null;
  }
}

export interface TimezoneFieldProps {
  value: string;
  deviceTimeZone: string;
  onChange: (timeZone: string) => void;
  size: FieldControlSize;
}

/** Searchable list of IANA zones with their offsets; a text field where the platform has none. */
export function TimezoneField({ value, deviceTimeZone, onChange, size }: TimezoneFieldProps) {
  const { t } = useTranslation();
  const zones = useMemo(listTimeZones, []);
  const options = useMemo<SelectFieldOption<string>[] | null>(() => {
    if (!zones) return null;
    const names = [...new Set([deviceTimeZone, value, "UTC", ...zones])].filter(Boolean);
    return names.map((zone) => {
      const offset = formatUtcOffset(zone);
      const description =
        zone === deviceTimeZone
          ? [t("schedules.cadence.timezoneDevice"), offset].filter(Boolean).join(" · ")
          : (offset ?? undefined);
      return { id: zone, value: zone, label: zone, description };
    });
  }, [deviceTimeZone, t, value, zones]);

  if (!options) {
    return (
      <Field label={t("schedules.cadence.timezone")}>
        <FormTextInput
          size={size}
          testID="cadence-timezone"
          accessibilityLabel={t("schedules.cadence.timezone")}
          initialValue={value}
          onChangeText={(text) => onChange(text.trim())}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={deviceTimeZone}
        />
      </Field>
    );
  }

  const selected = options.find((option) => option.value === value) ?? {
    label: value,
  };
  return (
    <SelectField
      label={t("schedules.cadence.timezone")}
      value={value}
      selectedDisplay={selected}
      options={options}
      onChange={onChange}
      searchable
      searchPlaceholder={t("schedules.cadence.timezoneSearch")}
      placeholder={deviceTimeZone}
      emptyText={t("schedules.cadence.invalidTimezone")}
      title={t("schedules.cadence.timezone")}
      size={size}
      triggerTestID="cadence-timezone"
    />
  );
}
