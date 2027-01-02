import React from "react";
import { useTranslation } from "react-i18next";
import { SelectField } from "@/components/ui/select-field";

export function BotSelect({
  label,
  value,
  options,
  onChange,
  disabled = false,
  placeholder,
  testID,
}: {
  label: string;
  value: string;
  options: { id: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  testID: string;
}) {
  const { t } = useTranslation();
  const fallback = placeholder ?? t("bots.defaultOption");
  return (
    <SelectField
      label={label}
      value={value}
      selectedDisplay={{
        label: options.find((option) => option.id === value)?.label || value || fallback,
      }}
      options={options.map((option) => ({ ...option, value: option.id }))}
      onChange={onChange}
      disabled={disabled}
      searchable
      desktopPlacement="auto"
      placeholder={fallback}
      emptyText={placeholder ? t("common.empty.noResults") : fallback}
      testID={testID}
      triggerTestID={`${testID}-trigger`}
    />
  );
}
