import { DeviceLimit } from "@/components/sharing/device-limit";
import { SharedAgent } from "@/components/sharing/shared-agent";
import { TaskInbox } from "@/components/sharing/task-inbox";
import { router, type Href } from "expo-router";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import { PermissionBadge, SectionHeading, ui } from "@/components/sharing/share-ui";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronRight, Ban } from "lucide-react-native";
import { ShareRole, changeRole } from "@/components/sharing/share-permission";
import type { SharePermission, ShareSetting } from "@ait/protocol/messages";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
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
  const compact = useIsCompactFormFactor();
  const [selected, setSelected] = useState<string | null>(null);
  const [version, reload] = useState(0);
  const enabled = (hostId: string) =>
    isSharedHostEnabled({ disabledHostKeys }, { center, accountId }, hostId);
  const inbox = incoming.find(
    (s) =>
      s.shareId === selected &&
      s.permission === "write" &&
      s.resourceKind !== "agent" &&
      enabled(s.hostId),
  );
  const [stopError, setStopError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const error = stopError ?? (listError ? listError.message || t("sharing.listError") : null);

  const refresh = useCallback(() => {
    setStopError(null);
    refreshOutgoingShares();
    reload((n) => n + 1);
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

  if (inbox)
    return <TaskInbox key={inbox.shareId} share={inbox} onBack={() => setSelected(null)} />;
  return (
    <View style={styles.container}>
      <MenuHeader title={t("sharing.title")} />
      <ScrollView>
        <View style={[styles.content, compact && styles.mobile]}>
          <View testID="sharing-page-header">
            {!compact && <Text style={styles.title}>{t("sharing.title")}</Text>}
            <Text style={styles.description}>{t("sharing.pageDescription")}</Text>
          </View>
          <View testID="sharing-incoming">
            <SectionHeading
              title={t("sharing.sharedWithMeCount", { count: incomingHosts.length })}
            />
            <View style={[ui.group, compact && ui.panel]}>
              {incomingHosts.length ? (
                incomingHosts.map((host, index) => {
                  const grants = incoming.filter((s) => s.hostId === host.hostId);
                  const visible = enabled(host.hostId);
                  return (
                    <View key={host.hostId} style={[styles.card, index > 0 && styles.divider]}>
                      <View style={ui.row}>
                        <View style={ui.fill}>
                          <Text style={ui.text}>{host.label}</Text>
                          {grants.map((share) => {
                            const opens =
                              visible &&
                              share.permission === "write" &&
                              share.resourceKind !== "agent";
                            const label = [
                              share.displayName || share.hostName,
                              share.groupName ?? t("sharing.direct"),
                            ].join(" · ");
                            return (
                              <View style={styles.grant} key={share.shareId}>
                                {opens ? (
                                  <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={label}
                                    hitSlop={5}
                                    style={[ui.row, ui.fill]}
                                    onPress={() => setSelected(share.shareId)}
                                  >
                                    <Text style={[ui.meta, ui.positive]} numberOfLines={2}>
                                      {label}
                                    </Text>
                                    <ChevronRight size={12} color={theme.colors.accentBright} />
                                  </Pressable>
                                ) : (
                                  <Text style={[ui.meta, ui.fill]}>{label}</Text>
                                )}
                                {grants.length > 1 && (
                                  <PermissionBadge permission={share.permission} />
                                )}
                              </View>
                            );
                          })}
                        </View>
                        {grants.length === 1 && (
                          <PermissionBadge permission={grants[0].permission} />
                        )}
                        <Switch
                          value={visible}
                          disabled={!preferencesHydrated}
                          accessibilityLabel={t("sharing.showHostInHosts", { host: host.label })}
                          onValueChange={(value) =>
                            setHostEnabled({ center, accountId }, host.hostId, value)
                          }
                        />
                      </View>
                      {visible &&
                        grants
                          .filter((s) => s.resourceKind === "agent")
                          .map((s) => <SharedAgent key={s.shareId} share={s} />)}
                    </View>
                  );
                })
              ) : (
                <View style={styles.card}>
                  <Text style={ui.text}>{t("sharing.emptyIncomingTitle")}</Text>
                  <Text style={ui.meta}>{t("sharing.emptyIncomingHint")}</Text>
                </View>
              )}
            </View>
          </View>
          <View testID="sharing-outgoing">
            <SectionHeading title={t("sharing.sharedByMeCount", { count: outgoing.length })}>
              <Pressable
                accessibilityRole="button"
                hitSlop={6}
                onPress={refresh}
                disabled={loading}
              >
                <Text style={styles.description}>{t("sharing.refresh")}</Text>
              </Pressable>
            </SectionHeading>
            {error && (
              <Text accessibilityRole="alert" style={ui.danger}>
                {error}
              </Text>
            )}
            {outgoing.length || !error ? (
              <View style={[ui.group, compact && ui.panel]}>
                {loading && !outgoing.length ? (
                  <View style={styles.card}>
                    <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
                  </View>
                ) : outgoing.length ? (
                  outgoing.map((entry, index) => {
                    const { setting, hostLabel, groupName } = entry;
                    return (
                      <View
                        key={setting.settingId}
                        style={[styles.card, index > 0 && styles.divider, !compact && ui.row]}
                      >
                        <View style={!compact && ui.fill}>
                          <Text style={ui.text}>{settingTitle(setting, hostLabel)}</Text>
                          <Text style={ui.meta}>
                            {t(`sharing.scope.${setting.resourceKind}`)} ·{" "}
                            {groupName ?? t("sharing.direct")} · {hostLabel}
                          </Text>
                        </View>
                        <View style={[ui.row, styles.actions, compact && styles.mobileActions]}>
                          <ShareRole
                            setting={setting}
                            disabled={removing !== null}
                            onChange={(permission) => void update(entry, permission)}
                          />
                          <Text
                            style={[
                              ui.meta,
                              setting.state === "pending" && ui.warning,
                              setting.state === "rejected" && ui.danger,
                            ]}
                          >
                            {setting.state === "accepted"
                              ? t("sharing.active")
                              : setting.state === "pending"
                                ? t("sharing.status.waiting")
                                : t("sharing.status.rejected", {
                                    code: setting.code ?? setting.state,
                                  })}
                          </Text>
                          {compact && <View style={ui.fill} />}
                          <DeviceLimit
                            setting={setting}
                            disabled={removing !== null}
                            onChange={(device) => void update(entry, setting.permission, device)}
                          />
                          <Button
                            variant="outline"
                            size="xs"
                            style={ui.action}
                            textStyle={ui.actionText}
                            loading={removing === setting.settingId}
                            disabled={removing !== null}
                            onPress={() => void update(entry)}
                          >
                            {t("sharing.stop")}
                          </Button>
                        </View>
                      </View>
                    );
                  })
                ) : (
                  <View style={styles.card}>
                    <Text style={ui.text}>{t("sharing.emptyOutgoingTitle")}</Text>
                    <Text style={ui.meta}>{t("sharing.emptyOutgoingHint")}</Text>
                  </View>
                )}
              </View>
            ) : null}
          </View>
          {[...new Map(outgoing.map((entry) => [entry.serverId, entry.hostLabel]))].map(
            ([serverId, label]) => (
              <RuleLink key={serverId} serverId={serverId} label={label} version={version} />
            ),
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function RuleLink({
  serverId,
  label,
  version,
}: {
  serverId: string;
  label: string;
  version: number;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    const client = getHostRuntimeStore().getClient(serverId);
    void client
      ?.listAccessRules?.()
      .then((result) => {
        if (active) setCount(result.rules.length);
      })
      .catch(() => {
        if (active) setCount(null);
      });
    return () => {
      active = false;
    };
  }, [serverId, version]);
  return (
    <Pressable
      accessibilityRole="link"
      style={[ui.group, ui.row, styles.card]}
      onPress={() => router.push(buildSettingsHostSectionRoute(serverId, "access-rules") as Href)}
    >
      <Ban size={15} color={theme.colors.foregroundMuted} />
      <View style={ui.fill}>
        <Text style={ui.text}>{t("sharing.rules")}</Text>
        <Text style={ui.meta}>
          {t("sharing.ruleLink", { host: label })}
          {count !== null ? " · " + count : ""}
        </Text>
      </View>
      <ChevronRight size={14} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, backgroundColor: theme.colors.surface0 },
  content: {
    padding: 16,
    paddingTop: 28,
    width: "100%",
    maxWidth: 744,
    alignSelf: "center",
    gap: 28,
  },
  mobile: { paddingTop: 16, gap: 20 },
  title: {
    fontWeight: theme.fontWeight.semibold,
    fontSize: 20,
    color: theme.colors.foreground,
    lineHeight: 28,
    marginBottom: 4,
  },
  description: { fontSize: 13, color: theme.colors.foregroundMuted, lineHeight: 20 },
  card: { paddingHorizontal: 13, paddingVertical: 10, minHeight: 59, justifyContent: "center" },
  grant: { flexDirection: "row", gap: 8, alignItems: "center" },
  divider: { borderTopWidth: 1, borderTopColor: theme.colors.border },
  actions: { flexWrap: "wrap", maxWidth: "65%" },
  mobileActions: { marginTop: 7, maxWidth: "100%" },
}));
