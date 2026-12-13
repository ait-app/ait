import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { ShareSetting, SharePermission } from "@ait/protocol/messages";
import { Combobox } from "@/components/ui/combobox";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";

// Editing a role must never turn a member selection into a group-wide share.
export function changeRole(setting: ShareSetting, permission: SharePermission) {
  return {
    resourceKind: setting.resourceKind,
    resourceKey: setting.resourceKey,
    groupId: setting.groupId ?? undefined,
    audience: setting.audience,
    recipients: setting.recipients,
    displayName: setting.displayName ?? undefined,
    projectName: setting.projectName ?? undefined,
    permission,
  };
}

export function ShareRole({
  setting,
  disabled,
  onChange,
}: {
  setting: ShareSetting;
  disabled: boolean;
  onChange: (role: SharePermission) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<View>(null);
  const roles = ["read", "write", "read_write"] as const;
  const label = t(`sharing.role.${setting.permission}`);
  if (setting.resourceKind === "agent") return <Text style={styles.value}>{label}</Text>;
  return (
    <View style={styles.control}>
      <ComboboxTrigger
        ref={anchorRef}
        disabled={disabled}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={label}
        testID={`share-role-${setting.settingId}`}
      >
        <Text numberOfLines={1} style={styles.value}>
          {label}
        </Text>
      </ComboboxTrigger>
      <Combobox
        options={roles.map((id) => ({ id, label: t(`sharing.role.${id}`) }))}
        value={setting.permission}
        anchorRef={anchorRef}
        open={open && !disabled}
        onOpenChange={setOpen}
        desktopMinWidth={205}
        onSelect={(id) => {
          setOpen(false);
          const role = roles.find((item) => item === id);
          if (role && role !== setting.permission) onChange(role);
        }}
      />
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  control: { flexShrink: 1, maxWidth: 200 },
  value: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, flexShrink: 1 },
}));
