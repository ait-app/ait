import type { ShareGrant } from "@ait/protocol/messages";
import type { ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { StatusBadge } from "@/components/ui/status-badge";

export function PermissionBadge({ permission: grant }: { permission: ShareGrant | string }) {
  const { t } = useTranslation();
  const permission = typeof grant === "string" ? grant : "custom";
  if (!["custom", "viewer", "submitter", "collaborator", "operate"].includes(permission))
    return null;
  return (
    <View accessible accessibilityLabel={t(`sharing.permission.${permission}`)}>
      <StatusBadge label={t(`sharing.permission.${permission}`)} />
    </View>
  );
}

export function SharePrimaryButton({
  children,
  disabled,
  loading = false,
  onPress,
}: {
  children: string;
  disabled: boolean;
  loading?: boolean;
  onPress: () => void;
}) {
  // While loading, Button's spinner needs the default accent background.
  const inactive = disabled && !loading;
  return (
    <Button
      size="sm"
      variant={inactive ? "secondary" : "default"}
      disabled={disabled}
      loading={loading}
      style={(disabled || loading) && styles.solid}
      textStyle={inactive && styles.inactiveText}
      onPress={onPress}
    >
      {children}
    </Button>
  );
}

export function ShareField<T extends string>({
  label,
  value,
  options,
  onChange,
  compact = false,
  wide = false,
  disabled = false,
  leading,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  compact?: boolean;
  wide?: boolean;
  disabled?: boolean;
  leading?: ReactNode;
}) {
  return (
    <View style={compact ? styles.compact : [styles.field, wide && styles.wide]}>
      <SelectField<T>
        label={label}
        value={value}
        size="sm"
        field={!compact}
        triggerLeading={leading}
        selectedDisplay={options.find((option) => option.value === value) ?? null}
        options={options.map((option) => ({ ...option, id: option.value || "all" }))}
        onChange={onChange}
        placeholder="—"
        emptyText="—"
        disabled={disabled || !options.length}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  solid: { opacity: 1 },
  inactiveText: { color: theme.colors.foregroundMuted },
  field: { flexGrow: 1, flexBasis: 114, minWidth: 112 },
  wide: { flexBasis: 176 },
  compact: { flexShrink: 1 },
}));
