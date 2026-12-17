import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { CustomAccess, ShareGrant } from "@ait/protocol/messages";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { ShareField, SharePrimaryButton } from "./share-ui";

function initialAccess(grant: ShareGrant): CustomAccess {
  if (typeof grant !== "string") return grant.custom;
  const collaborate = grant === "collaborator" || grant === "operate";
  const inbox = grant === "submitter";
  const level = inbox ? "disabled" : collaborate ? "edit" : "view";
  return {
    files: level,
    download: !inbox,
    agents: inbox ? "disabled" : "all",
    control: collaborate ? "own" : "disabled",
    create: collaborate,
    approve: false,
    terminal: level,
    git: inbox ? "disabled" : collaborate ? "local" : "view",
  };
}

export function CustomPermissions({
  grant,
  onSave,
  onClose,
  disabled,
}: {
  grant: ShareGrant;
  onSave: (value: CustomAccess) => void;
  onClose: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(() => initialAccess(grant));
  const label = (key: string) => t(`sharing.custom.${key}`);
  const noAgents = draft.agents === "disabled";
  const patch = (changes: Partial<CustomAccess>) =>
    setDraft((previous) => {
      const next = { ...previous, ...changes };
      if (next.agents === "disabled") {
        next.control = "disabled";
        next.create = false;
      }
      if (next.control === "disabled") next.approve = false;
      if (next.files === "disabled" && next.agents === "disabled") next.download = false;
      return next;
    });
  function row<T extends string>(
    key: keyof CustomAccess,
    value: T,
    options: { value: T; label: string }[],
    onChange: (value: T) => void,
    unavailable = false,
  ) {
    return (
      <View style={styles.row}>
        <Text style={[settingsStyles.rowTitle, styles.title, unavailable && styles.muted]}>
          {label(key)}
        </Text>
        <View style={styles.control}>
          <ShareField
            compact
            label={label(key)}
            value={value}
            disabled={disabled || unavailable}
            options={options}
            onChange={onChange}
          />
        </View>
      </View>
    );
  }
  function binary(key: "control" | "create" | "approve" | "download", unavailable: boolean) {
    const allowed = key === "control" ? draft.control === "own" : draft[key];
    return row<"allow" | "deny">(
      key,
      allowed ? "allow" : "deny",
      [
        { value: "deny", label: label("deny") },
        { value: "allow", label: t("sharing.allow") },
      ],
      (choice) => {
        const allow = choice === "allow";
        patch(key === "control" ? { control: allow ? "own" : "disabled" } : { [key]: allow });
      },
      unavailable,
    );
  }
  function select<K extends "files" | "agents" | "terminal" | "git">(
    key: K,
    values: readonly CustomAccess[K][],
  ) {
    return row(
      key,
      draft[key],
      values.map((value) => ({
        value,
        label: label(key === "terminal" && value === "edit" ? "interactive" : value),
      })),
      (value) => patch({ [key]: value }),
    );
  }
  return (
    <AdaptiveModalSheet
      visible
      header={{ title: label("title") }}
      onClose={onClose}
      desktopMaxWidth={500}
      snapPoints={["85%"]}
      footerContainerStyle={styles.actions}
      footer={
        <>
          <Button size="sm" variant="ghost" onPress={onClose}>
            {t("common.actions.cancel")}
          </Button>
          <SharePrimaryButton disabled={disabled} onPress={() => onSave(draft)}>
            {t("common.actions.save")}
          </SharePrimaryButton>
        </>
      }
      contentStyle={styles.content}
    >
      <Text style={settingsStyles.rowHint}>
        {label("hint")} {t("sharing.customLimit")}
      </Text>
      <View style={styles.group}>
        {select("files", ["disabled", "view", "edit"])}
        {binary("download", noAgents && draft.files === "disabled")}
      </View>
      <View style={[styles.group, styles.divider]}>
        {select("agents", ["disabled", "own", "all"])}
        {binary("create", noAgents)}
        {binary("control", noAgents)}
        {binary("approve", draft.control === "disabled")}
        {draft.control === "disabled" && (
          <Text style={settingsStyles.rowHint}>
            {label(noAgents ? "needsSessions" : "needsControl")}
          </Text>
        )}
      </View>
      <View style={[styles.group, styles.divider]}>
        {select("terminal", ["disabled", "view", "edit"])}
        {select("git", ["disabled", "view", "local", "push"])}
      </View>
      {(draft.create || draft.control === "own" || draft.terminal === "edit") && (
        <Text style={settingsStyles.rowHint}>{t("sharing.writeRisk")}</Text>
      )}
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[4],
    gap: theme.spacing[3],
  },
  group: { gap: theme.spacing[2] },
  divider: { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: theme.spacing[3] },
  control: { width: "43%", maxWidth: 158 },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3], minHeight: 32 },
  title: { flex: 1 },
  muted: { color: theme.colors.foregroundMuted },
  actions: { justifyContent: "flex-end" },
}));
