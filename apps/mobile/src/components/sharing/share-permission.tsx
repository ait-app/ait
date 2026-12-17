import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SelectField } from "@/components/ui/select-field";
import { useTranslation } from "react-i18next";
import type { ShareSetting, SharePermission } from "@ait/protocol/messages";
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
  setting: Pick<ShareSetting, "resourceKind" | "permission" | "settingId">;
  disabled: boolean;
  onChange: (role: SharePermission) => void;
}) {
  const { t } = useTranslation();
  const roles: readonly SharePermission[] =
    setting.resourceKind === "agent" ? ["read", "read_write"] : ["read", "write", "read_write"];
  const label = t(`sharing.role.${setting.permission}`);
  return (
    <View style={styles.control}>
      <SelectField<SharePermission>
        label={label}
        field={false}
        size="sm"
        value={setting.permission}
        disabled={disabled}
        placeholder={label}
        emptyText={label}
        selectedDisplay={{ label: t(`sharing.permission.${setting.permission}`) }}
        options={roles.map((value) => ({ id: value, value, label: t(`sharing.role.${value}`) }))}
        triggerTestID={`share-role-${setting.settingId}`}
        onChange={(value) => {
          if (value !== setting.permission) onChange(value);
        }}
      />
    </View>
  );
}
const styles = StyleSheet.create({ control: { flexShrink: 0, maxWidth: 150 } });
