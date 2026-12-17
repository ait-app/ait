import { useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SelectField } from "@/components/ui/select-field";
import { useTranslation } from "react-i18next";
import type { ShareSetting, ShareGrant, SharePermission } from "@ait/protocol/messages";
import { CustomPermissions } from "./custom-permissions";

// Editing a role must never turn a member selection into a group-wide share.
export function changeRole(setting: ShareSetting, permission: ShareGrant) {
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
  onChange: (role: ShareGrant) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const role = typeof setting.permission === "string" ? setting.permission : "custom";
  const roles: readonly SharePermission[] =
    setting.resourceKind === "agent"
      ? ["viewer", "collaborator"]
      : ["viewer", "submitter", "collaborator", "custom"];
  const label = t(`sharing.permission.${role}`);
  return (
    <View style={styles.control}>
      <SelectField<SharePermission>
        label={label}
        field={false}
        size="sm"
        value={role}
        disabled={disabled}
        placeholder={label}
        emptyText={label}
        selectedDisplay={{ label }}
        options={roles.map((value) => ({
          id: value,
          value,
          label: t(`sharing.permission.${value}`),
        }))}
        triggerTestID={`share-role-${setting.settingId}`}
        onChange={(value) => {
          if (value === "custom") setEditing(true);
          else if (value !== role) onChange(value);
        }}
      />
      {editing && (
        <CustomPermissions
          key={setting.settingId}
          grant={setting.permission}
          disabled={disabled}
          onClose={() => setEditing(false)}
          onSave={(custom) => {
            setEditing(false);
            onChange({ custom });
          }}
        />
      )}
    </View>
  );
}
const styles = StyleSheet.create({ control: { flexShrink: 0, maxWidth: 150 } });
