import { DeviceLimit } from "@/components/sharing/device-limit";
import { SharedAgent } from "@/components/sharing/shared-agent";
import { TaskInbox } from "@/components/sharing/task-inbox";
import { AccessRules } from "@/components/sharing/access-rules";
import { useCallback, useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { RefreshCw, X } from "lucide-react-native";
import { ShareRole, changeRole } from "@/components/sharing/share-permission";
import type { SharePermission, ShareSetting } from "@ait/protocol/messages";
import { MenuHeader } from "@/components/headers/menu-header";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Switch } from "@/components/ui/switch";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useHubServices } from "@/runtime/hub-service-store";
import { useAccountState } from "@/runtime/account-state";
import { groupIncomingSharedHosts } from "@/runtime/shared-hosts";
import {
  forgetOutgoingShare,
  refreshOutgoingShares,
  selectIncomingShares,
  useOutgoingShares,
  type OutgoingShare,
} from "@/sharing/share-lists";
import {
  isSharedHostEnabled,
  useSharedHostPreferences,
} from "@/stores/shared-host-preferences-store";
import { useTranslation } from "react-i18next";

function settingTitle(setting: ShareSetting, hostLabel: string): string {
  return (
    setting.displayName?.trim() || setting.projectName?.trim() || setting.resourceKey || hostLabel
  );
}

export function SharedResourcesScreen() {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const incoming = useHubServices((state) => selectIncomingShares(state.snapshot));
  const incomingHosts = useMemo(() => groupIncomingSharedHosts(incoming), [incoming]);
  const center = useAccountState((state) => state.center);
  const accountId = useAccountState((state) => state.accountId);
  const disabledHostKeys = useSharedHostPreferences((state) => state.disabledHostKeys);
  const preferencesHydrated = useSharedHostPreferences((state) => state.hydrated);
  const setHostEnabled = useSharedHostPreferences((state) => state.setHostEnabled);
  const { shares: outgoing, loading, error: listError } = useOutgoingShares();
  const [rulesHost, setRulesHost] = useState<string | null>(null);
  const [stopError, setStopError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const error = stopError ?? (listError ? listError.message || t("sharing.listError") : null);

  const refresh = useCallback(() => {
    setStopError(null);
    refreshOutgoingShares();
  }, []);

  const update = useCallback(
    async (
      entry: OutgoingShare,
      permission?: SharePermission,
      requiredDeviceId?: string | null,
    ) => {
      const client = getHostRuntimeStore().getClient(entry.serverId);
      if (!client) return;
      setRemoving(entry.setting.settingId);
      setStopError(null);
      try {
        if (permission) {
          await client.setShare({ ...changeRole(entry.setting, permission), requiredDeviceId });
          refreshOutgoingShares(entry.serverId);
          return;
        }
        await client.removeShare({
          resourceKind: entry.setting.resourceKind,
          resourceKey: entry.setting.resourceKey,
          ...(entry.setting.groupId ? { groupId: entry.setting.groupId } : {}),
        });
        await forgetOutgoingShare(entry.serverId, entry.setting.settingId);
      } catch (cause) {
        setStopError(
          cause instanceof Error
            ? cause.message
            : t(permission ? "sharing.updateError" : "sharing.stopError"),
        );
      } finally {
        setRemoving(null);
      }
    },
    [t],
  );

  return (
    <View style={styles.container}>
      <MenuHeader title={t("sharing.title")} />
      <ScrollView>
        <View style={styles.content}>
          <View style={styles.pageHeader}>
            <PageHeader
              title={t("sharing.title")}
              description={t("sharing.pageDescription")}
              testID="sharing-page-header"
            />
          </View>
          <SettingsSection
            title={t("sharing.sharedWithMeCount", { count: incomingHosts.length })}
            info={t("sharing.incomingHostHint")}
            testID="sharing-incoming"
          >
            <SettingsCard>
              {incomingHosts.length ? (
                incomingHosts.map((host) => (
                  <SettingsRow
                    key={host.hostId}
                    label={host.label}
                    hint={incoming
                      .filter((s) => s.hostId === host.hostId)
                      .map((s) =>
                        [
                          s.displayName || s.hostName,
                          s.groupName ?? t("sharing.direct"),
                          t(`sharing.role.${s.permission}`),
                        ].join(" · "),
                      )
                      .join("\n")}
                  >
                    <Switch
                      value={isSharedHostEnabled(
                        { disabledHostKeys },
                        { center, accountId },
                        host.hostId,
                      )}
                      disabled={!preferencesHydrated}
                      accessibilityLabel={t("sharing.showHostInHosts", { host: host.label })}
                      onValueChange={(enabled) =>
                        setHostEnabled({ center, accountId }, host.hostId, enabled)
                      }
                    />
                  </SettingsRow>
                ))
              ) : (
                <SettingsRow
                  label={t("sharing.emptyIncomingTitle")}
                  hint={t("sharing.emptyIncomingHint")}
                />
              )}
            </SettingsCard>
          </SettingsSection>
          {incoming
            .filter(
              (share) =>
                share.resourceKind === "agent" &&
                isSharedHostEnabled({ disabledHostKeys }, { center, accountId }, share.hostId),
            )
            .map((share) => (
              <SharedAgent key={share.shareId} share={share} />
            ))}
          {incoming
            .filter(
              (share) =>
                share.resourceKind !== "agent" &&
                share.permission === "write" &&
                isSharedHostEnabled({ disabledHostKeys }, { center, accountId }, share.hostId),
            )
            .map((share) => (
              <TaskInbox key={share.shareId} share={share} />
            ))}
          <SettingsSection
            title={t("sharing.sharedByMeCount", { count: outgoing.length })}
            testID="sharing-outgoing"
            trailing={
              <Button
                variant="ghost"
                size="sm"
                leftIcon={RefreshCw}
                onPress={refresh}
                disabled={loading}
              >
                {t("sharing.refresh")}
              </Button>
            }
            flush
          >
            {error ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            ) : null}
            {loading && outgoing.length === 0 ? (
              <SettingsCard>
                <View style={styles.loading}>
                  <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
                  <Text style={styles.meta}>{t("sharing.loading")}</Text>
                </View>
              </SettingsCard>
            ) : outgoing.length ? (
              <SettingsCard>
                {outgoing.map((entry) => (
                  <SettingsRow
                    key={entry.setting.settingId}
                    label={settingTitle(entry.setting, entry.hostLabel)}
                    hint={`${t(`sharing.scope.${entry.setting.resourceKind}`)} · ${entry.groupName ?? t("sharing.direct")} · ${entry.hostLabel}`}
                  >
                    <View style={styles.actions}>
                      {entry.setting.state !== "accepted" ? (
                        <Text style={styles.meta}>{entry.setting.state}</Text>
                      ) : null}
                      <ShareRole
                        setting={entry.setting}
                        disabled={removing !== null}
                        onChange={(p) => void update(entry, p)}
                      />
                      <DeviceLimit
                        setting={entry.setting}
                        disabled={removing !== null}
                        onChange={(device) => void update(entry, entry.setting.permission, device)}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={X}
                        loading={removing === entry.setting.settingId}
                        disabled={removing !== null}
                        onPress={() => void update(entry)}
                      >
                        {t("sharing.stop")}
                      </Button>
                    </View>
                  </SettingsRow>
                ))}
              </SettingsCard>
            ) : !error ? (
              <SettingsCard>
                <SettingsRow
                  label={t("sharing.emptyOutgoingTitle")}
                  hint={t("sharing.emptyOutgoingHint")}
                />
              </SettingsCard>
            ) : null}
          </SettingsSection>
          {[...new Map(outgoing.map((entry) => [entry.serverId, entry.hostLabel])).entries()].map(
            ([id, label]) => (
              <Button
                key={id}
                size="sm"
                variant="ghost"
                onPress={() => setRulesHost((current) => (current === id ? null : id))}
              >
                {t("sharing.rules")} · {label}
              </Button>
            ),
          )}
          {rulesHost && outgoing.some((entry) => entry.serverId === rulesHost) ? (
            <AccessRules key={rulesHost} serverId={rulesHost} />
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, backgroundColor: theme.colors.surface0 },
  content: {
    padding: theme.spacing[4],
    paddingTop: theme.spacing[6],
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  pageHeader: { paddingBottom: theme.spacing[2] },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
  loading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[4],
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: { flexWrap: "wrap", flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
}));
