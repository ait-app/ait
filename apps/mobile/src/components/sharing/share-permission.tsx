import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { ui } from "./share-ui";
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
  const highlighted = useIsCompactFormFactor() && setting.permission === "read_write";
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<View>(null);
  const roles: readonly SharePermission[] =
    setting.resourceKind === "agent" ? ["read", "read_write"] : ["read", "write", "read_write"];
  const label = t(`sharing.role.${setting.permission}`);
  return (
    <View style={styles.control}>
      <ComboboxTrigger
        ref={anchorRef}
        style={[ui.select, highlighted && styles.active]}
        disabled={disabled}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={label}
        testID={`share-role-${setting.settingId}`}
      >
        <Text numberOfLines={1} style={[styles.value, highlighted && ui.positive]}>
          {t(`sharing.permission.${setting.permission}`)}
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
  active: { backgroundColor: theme.colors.linkChip, borderColor: theme.colors.accent },
  control: { flexShrink: 1, maxWidth: 150 },
  value: { color: theme.colors.foreground, fontSize: 13, flexShrink: 1 },
}));
