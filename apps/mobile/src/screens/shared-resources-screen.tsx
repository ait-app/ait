import type { HubShare } from "@ait/client/internal/hub";
import { settingsStyles } from "@/styles/settings";
import { openableShare, useSharePermissions } from "@/sharing/use-viewer-share";
import { deviceRestriction } from "@/sharing/share-devices";
import { VisitorName } from "@/components/sharing/visitor-name";
import { DeviceLimit } from "@/components/sharing/device-limit";
import { SharedAgent } from "@/components/sharing/shared-agent";
import { TaskInbox } from "@/components/sharing/task-inbox";
import { router, type Href } from "expo-router";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import { PageHeader } from "@/components/page-header";
import { SettingsSection } from "@/components/settings";
import { PermissionBadge } from "@/components/sharing/share-ui";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronRight, RefreshCw, Shield } from "lucide-react-native";
import { ShareRole, changeRole } from "@/components/sharing/share-permission";
import type { ShareGrant, SharePermission, ShareSetting } from "@ait/protocol/messages";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Switch } from "@/components/ui/switch";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useHubServices } from "@/runtime/hub-service-store";
import { soleShareRecipient, useAccountState } from "@/runtime/account-state";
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
  return setting.displayName?.trim() || setting.projectName?.trim() || hostLabel;
}

export function SharedResourcesScreen() {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const incoming = useHubServices((state) => selectIncomingShares(state.snapshot));
  const incomingHosts = useMemo(() => groupIncomingSharedHosts(incoming, t), [incoming, t]);
  const center = useAccountState((state) => state.center);
  const accountId = useAccountState((state) => state.accountId);
  const disabledHostKeys = useSharedHostPreferences((state) => state.disabledHostKeys);
  const preferencesHydrated = useSharedHostPreferences((state) => state.hydrated);
  const setHostEnabled = useSharedHostPreferences((state) => state.setHostEnabled);
  const { shares: outgoing, loading, error: listError } = useOutgoingShares();
  const compact = useIsCompactFormFactor();
  const narrow = useWindowDimensions().width < 340;
  const [selected, setSelected] = useState<string | null>(null);
  const [version, reload] = useState(0);
  const enabled = (hostId: string) =>
    isSharedHostEnabled({ disabledHostKeys }, { center, accountId }, hostId);
  const permissions = useSharePermissions();
  const inbox = selected
    ? openableShare(
        incoming.find((s) => s.shareId === selected && enabled(s.hostId)),
        permissions.get(selected),
      )
    : undefined;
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
      permission?: ShareGrant,
      requiredDeviceId?: string | null,
      recipient?: string,
    ) => {
      const client = getHostRuntimeStore().getClient(entry.serverId);
      if (!client) return;
      setRemoving(entry.setting.settingId);
      setStopError(null);
      try {
        if (permission) {
          // Another invitation may have been accepted since the picker opened.
          if (
            requiredDeviceId &&
            (!recipient ||
              !entry.setting.shareId ||
              (await soleShareRecipient(center, entry.setting.shareId)) !== recipient)
          ) {
            refreshOutgoingShares(entry.serverId);
            throw new Error(t("sharing.updateError"));
          }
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
    [center, t],
  );

  if (inbox?.resourceKind === "agent")
    return <SharedAgent key={inbox.shareId} share={inbox} onBack={() => setSelected(null)} />;
  if (inbox)
    return <TaskInbox key={inbox.shareId} share={inbox} onBack={() => setSelected(null)} />;
  return (
    <View style={styles.container}>
      <MenuHeader title={t("sharing.title")} />
      <ScrollView>
        <View style={[styles.content, compact && styles.mobile]}>
          <PageHeader
            title={t("sharing.title")}
            description={t("sharing.pageDescription")}
            testID="sharing-page-header"
          />
          <SettingsSection
            flush
            testID="sharing-incoming"
            title={t("sharing.sharedWithMeCount", { count: incomingHosts.length })}
          >
            <View style={settingsStyles.panel}>
              {incomingHosts.length ? (
                incomingHosts.map((host, index) => {
                  const grants = incoming.filter((s) => s.hostId === host.hostId);
                  const visible = enabled(host.hostId);
                  const toggle = (
                    <Switch
                      value={visible}
                      disabled={!preferencesHydrated}
                      accessibilityLabel={t("sharing.showHostInHosts", { host: host.label })}
                      onValueChange={(value) =>
                        setHostEnabled({ center, accountId }, host.hostId, value)
                      }
                    />
                  );
                  return (
                    <View key={host.hostId} style={index > 0 && styles.divider}>
                      {grants.length > 1 && (
                        <View style={[styles.row, styles.hostHeader]}>
                          <Text style={[settingsStyles.rowContent, settingsStyles.rowTitle]}>
                            {host.label}
                          </Text>
                          {toggle}
                        </View>
                      )}
                      {grants.map((share) => (
                        <IncomingRow
                          key={share.shareId}
                          share={share}
                          permission={visible ? permissions.get(share.shareId) : undefined}
                          hostLabel={grants.length === 1 ? host.label : undefined}
                          toggle={grants.length === 1 ? toggle : null}
                          onOpen={
                            visible && openableShare(share, permissions.get(share.shareId))
                              ? () => setSelected(share.shareId)
                              : undefined
                          }
                        />
                      ))}
                    </View>
                  );
                })
              ) : (
                <View style={styles.card}>
                  <Text style={settingsStyles.rowTitle}>{t("sharing.emptyIncomingTitle")}</Text>
                  <Text style={settingsStyles.rowHint}>{t("sharing.emptyIncomingHint")}</Text>
                </View>
              )}
            </View>
          </SettingsSection>
          <SettingsSection
            flush
            testID="sharing-outgoing"
            title={t("sharing.sharedByMeCount", { count: outgoing.length })}
            trailing={
              <Button
                variant="ghost"
                size="xs"
                leftIcon={RefreshCw}
                onPress={refresh}
                disabled={loading}
              >
                {t("sharing.refresh")}
              </Button>
            }
          >
            {error && (
              <Text accessibilityRole="alert" style={[styles.danger, styles.errorBanner]}>
                {error}
              </Text>
            )}
            {outgoing.length || !error ? (
              <View style={settingsStyles.panel}>
                {loading && !outgoing.length ? (
                  <View style={[styles.card, styles.loadingCard]}>
                    <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
                  </View>
                ) : outgoing.length ? (
                  outgoing.map((entry, index) => {
                    const { setting, hostLabel, groupName } = entry;
                    const limitedDevice = setting.requiredDeviceId
                      ? entry.devices?.find(
                          (device) => device.deviceId === setting.requiredDeviceId,
                        )
                      : undefined;
                    const statusLabel =
                      setting.state === "accepted"
                        ? t("sharing.active")
                        : setting.state === "pending"
                          ? t("sharing.status.waiting")
                          : setting.code === "agent_shares_unsupported"
                            ? t("sharing.agentUnsupported")
                            : t("sharing.status.rejected", {
                                code: setting.code ?? setting.state,
                              });
                    return (
                      <View
                        key={setting.settingId}
                        style={[
                          styles.card,
                          narrow && styles.narrowCard,
                          index > 0 && styles.divider,
                          !compact && styles.row,
                        ]}
                      >
                        <View style={!compact ? settingsStyles.rowContent : undefined}>
                          <View style={styles.titleRow}>
                            <Text
                              numberOfLines={1}
                              style={[settingsStyles.rowTitle, styles.itemTitle]}
                            >
                              {settingTitle(setting, hostLabel)}
                            </Text>
                            <Text
                              style={[
                                styles.statusText,
                                setting.state === "pending" && styles.warning,
                                setting.state === "rejected" && styles.danger,
                              ]}
                            >
                              {statusLabel}
                            </Text>
                          </View>
                          <VisitorName
                            userId={limitedDevice?.userId}
                            name={limitedDevice?.displayName || t("sharing.guest")}
                          >
                            <Text style={settingsStyles.rowHint}>
                              {t(`sharing.scope.${setting.resourceKind}`)} ·{" "}
                              {groupName ?? t(setting.groupId ? "sharing.group" : "sharing.direct")}{" "}
                              · {hostLabel}
                              {setting.requiredDeviceId
                                ? " · " + deviceRestriction(t, limitedDevice)
                                : null}
                            </Text>
                          </VisitorName>
                        </View>
                        <View
                          style={[
                            styles.actions,
                            compact && styles.mobileActions,
                            narrow && styles.narrowActions,
                          ]}
                        >
                          <ShareRole
                            setting={setting}
                            disabled={removing !== null}
                            onChange={(permission) => void update(entry, permission)}
                          />
                          <View
                            style={[
                              styles.actions,
                              compact && styles.trailingActions,
                              narrow && styles.narrowActions,
                            ]}
                          >
                            <Button
                              variant="outline"
                              size="xs"
                              loading={removing === setting.settingId}
                              disabled={removing !== null}
                              onPress={() => void update(entry)}
                            >
                              {t("sharing.stop")}
                            </Button>
                            <DeviceLimit
                              serverId={entry.serverId}
                              setting={setting}
                              devices={entry.devices}
                              verifiedClients={entry.verifiedClients === true}
                              disabled={removing !== null}
                              onChange={(device, recipient) =>
                                void update(entry, setting.permission, device, recipient)
                              }
                            />
                          </View>
                        </View>
                      </View>
                    );
                  })
                ) : (
                  <View style={styles.card}>
                    <Text style={settingsStyles.rowTitle}>{t("sharing.emptyOutgoingTitle")}</Text>
                    <Text style={settingsStyles.rowHint}>{t("sharing.emptyOutgoingHint")}</Text>
                  </View>
                )}
              </View>
            ) : null}
          </SettingsSection>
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

function IncomingRow({
  share,
  permission,
  hostLabel,
  toggle,
  onOpen,
}: {
  share: HubShare;
  permission?: SharePermission;
  hostLabel?: string;
  toggle: React.ReactNode;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const subtitle = [
    share.displayName || share.hostName,
    share.groupName ?? t("sharing.direct"),
  ].join(" · ");
  return (
    <View style={[styles.row, hostLabel ? styles.card : styles.grant]}>
      <View style={settingsStyles.rowContent}>
        {hostLabel && <Text style={settingsStyles.rowTitle}>{hostLabel}</Text>}
        <Text style={settingsStyles.rowHint}>{subtitle}</Text>
      </View>
      {permission && <PermissionBadge permission={permission} />}
      {onOpen && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[
            hostLabel,
            subtitle,
            permission && t("sharing.permission." + permission),
          ]
            .filter(Boolean)
            .join(" · ")}
          style={({ hovered, pressed }) => [
            StyleSheet.absoluteFill,
            (hovered || pressed) && styles.highlight,
          ]}
          onPress={onOpen}
        />
      )}
      {toggle}
      {onOpen && (
        <ChevronRight size={16} pointerEvents="none" color={theme.colors.foregroundMuted} />
      )}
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
  const compact = useIsCompactFormFactor();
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
      style={({ hovered, pressed }) => [
        settingsStyles.panel,
        styles.row,
        styles.ruleCard,
        hovered && styles.ruleCardHover,
        pressed && styles.pressed,
      ]}
      onPress={() => router.push(buildSettingsHostSectionRoute(serverId, "access-rules") as Href)}
    >
      <Shield size={16} color={theme.colors.foregroundMuted} />
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{t("sharing.rules")}</Text>
        <Text style={settingsStyles.rowHint}>
          {count === null
            ? t("sharing.ruleLink", { host: label })
            : t(compact ? "sharing.ruleLinkShort" : "sharing.ruleLinkCount", {
                host: label,
                total: count,
              })}
        </Text>
      </View>
      <ChevronRight size={15} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  warning: { color: theme.colors.statusWarning },
  danger: { color: theme.colors.statusDanger },
  container: { flex: 1, backgroundColor: theme.colors.surface0 },
  content: {
    padding: theme.spacing[4],
    paddingTop: 28,
    width: "100%",
    maxWidth: 744,
    alignSelf: "center",
    gap: 24,
  },
  mobile: { paddingTop: theme.spacing[4], gap: 20 },
  card: { paddingHorizontal: 14, paddingVertical: 12, minHeight: 60, justifyContent: "center" },
  loadingCard: { alignItems: "center", minHeight: 72 },
  ruleCard: { paddingHorizontal: 14, paddingVertical: 12, minHeight: 60 },
  ruleCardHover: {
    borderColor: theme.colors.foregroundExtraMuted,
    backgroundColor: theme.colors.surface2,
  },
  hostHeader: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4 },
  grant: { paddingHorizontal: 14, minHeight: 44, paddingVertical: 8 },
  highlight: { backgroundColor: theme.colors.interactionHighlight },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    marginBottom: 2,
  },
  itemTitle: { flexShrink: 1 },
  statusText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    lineHeight: 16,
  },
  divider: { borderTopWidth: 1, borderTopColor: theme.colors.border },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  narrowCard: { paddingHorizontal: theme.spacing[2] },
  narrowActions: { gap: theme.spacing[1] },
  mobileActions: { marginTop: 10, flexWrap: "wrap" },
  trailingActions: { marginStart: "auto" },
  errorBanner: { marginBottom: 8, fontSize: theme.fontSize.sm },
  pressed: { opacity: 0.8 },
}));
