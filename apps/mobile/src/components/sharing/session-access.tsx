import type { ShareSetting } from "@ait/protocol/messages";
import type { AgentScope } from "@/sharing/share-scope";
import { VisitorName } from "./visitor-name";
import { settingsStyles } from "@/styles/settings";
import { duplicateNames, visitorName } from "@/sharing/author";
import { Pressable, View, Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useState } from "react";
import { useSessionStore } from "@/stores/session-store";
import { refreshOutgoingShares, useAgentShares } from "@/sharing/share-lists";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import { CONTROL_HEIGHTS } from "@/components/ui/control-geometry";
import { Eye, Lock, Users, Shield } from "lucide-react-native";
import { PermissionBadge } from "./share-ui";

export function OwnerSharing({
  serverId,
  agentId,
  scope,
  onPress,
}: {
  serverId: string;
  agentId: string;
  scope: AgentScope;
  onPress: (source?: ShareSetting) => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const shares = useAgentShares(serverId, agentId, scope);
  if (!shares.length)
    return (
      <View style={styles.bar}>
        <Pressable
          onPress={() => onPress()}
          style={({ hovered, pressed }) => [
            styles.ghostPill,
            hovered && styles.ghostPillHover,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={t("sharing.action")}
        >
          <Users size={13} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={styles.meta}>
            {t("sharing.action")}
          </Text>
        </Pressable>
      </View>
    );
  const kind = shares.length === 1 ? shares[0].setting.resourceKind : null;
  const inherited = kind && kind !== "agent";
  const label =
    t("sharing.sharedNow") + " · " + (inherited ? t(`sharing.scope.${kind}`) : shares.length);
  return (
    <View style={styles.bar}>
      <SharingStatus
        shares={shares}
        serverId={serverId}
        agentId={agentId}
        label={label}
        accessibilityLabel={inherited ? label : t("sharing.sharedNow")}
        onManage={onPress}
      />
    </View>
  );
}

/** The live pill for grants in force. Mount it only while there are some. */
export function SharingStatus({
  shares,
  serverId,
  agentId,
  label,
  accessibilityLabel = label,
  onManage,
}: {
  shares: ReturnType<typeof useAgentShares>;
  serverId: string;
  agentId?: string;
  label: string;
  accessibilityLabel?: string;
  onManage: (source?: ShareSetting) => void;
}) {
  const { theme } = useUnistyles();
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refreshOutgoingShares(serverId);
      }}
    >
      <DropdownMenuTrigger
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={[styles.pill, styles.active]}
      >
        <View style={styles.liveDot} />
        <Users size={13} color={theme.colors.foregroundMuted} />
        <Text numberOfLines={1} style={[styles.meta, styles.pillLabel]}>
          {label}
        </Text>
      </DropdownMenuTrigger>
      <DropdownMenuContent width={332} side="bottom" align="end">
        {open && (
          <SharingDetails
            shares={shares}
            serverId={serverId}
            agentId={agentId}
            onManage={(source) => {
              setOpen(false);
              onManage(source);
            }}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SharingDetails({
  shares,
  serverId,
  agentId,
  onManage,
}: {
  shares: ReturnType<typeof useAgentShares>;
  serverId: string;
  /** The session in view. Without one there is no single session to share or to read activity from. */
  agentId?: string;
  onManage: (source?: ShareSetting) => void;
}) {
  const { t, i18n } = useTranslation();
  const { theme } = useUnistyles();
  const tail = useSessionStore((state) =>
    agentId ? state.sessions[serverId]?.agentStreamTail?.get(agentId) : undefined,
  );
  const hasInherited = shares.some((row) => row.setting.resourceKind !== "agent");
  const ids = new Set(shares.map((s) => s.setting.shareId));
  const recent = [];
  if (tail) {
    for (let i = tail.length - 1; i >= 0 && recent.length < 4; i--) {
      const item = tail[i];
      if (
        item.kind === "user_message" &&
        item.author?.kind === "guest" &&
        ids.has(item.author.shareId)
      ) {
        recent.push({ author: item.author, timestamp: item.timestamp });
      }
    }
  }
  const duplicates = duplicateNames([
    ...shares.flatMap((row) => row.visits),
    ...recent.map((item) => item.author),
  ]);
  const events = shares.flatMap((row) =>
    row.visits.map((visit) => ({
      at: new Date(visit.openedAt),
      userId: visit.userId,
      name: visitorName(visit, duplicates, t),
      device: visit.deviceName || t("sharing.unnamedDevice"),
      action: t("sharing.opened"),
    })),
  );
  for (const item of recent) {
    events.push({
      at: item.timestamp,
      userId: item.author.userId,
      name: visitorName(item.author, duplicates, t),
      device: item.author.deviceName || t("sharing.unnamedDevice"),
      action: t("sharing.sent"),
    });
  }
  events.sort((a, b) => b.at.getTime() - a.at.getTime());
  return (
    <View style={styles.details}>
      <View style={settingsStyles.sectionHeader}>
        <Text style={[settingsStyles.sectionHeaderTitle, settingsStyles.rowContent]}>
          {t("sharing.sharedNow")}
        </Text>
        {agentId ? (
          <Pressable
            accessibilityRole="button"
            hitSlop={6}
            style={({ pressed }) => [pressed && styles.pressed]}
            onPress={() => onManage()}
          >
            <Text numberOfLines={1} style={[styles.meta, styles.link, styles.manageText]}>
              {hasInherited ? t("sharing.sessionSharing") : t("sharing.manage")}…
            </Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.grantList}>
        {shares.map((row) => {
          const { setting } = row;
          if (setting.resourceKind !== "agent") {
            const source = [t(`sharing.scope.${setting.resourceKind}`), setting.displayName]
              .filter(Boolean)
              .join(" · ");
            return (
              <Pressable
                key={setting.settingId}
                accessibilityRole="button"
                accessibilityLabel={t("sharing.manage") + " · " + source}
                style={({ pressed }) => [styles.grantRow, pressed && styles.pressed]}
                onPress={() => onManage(setting)}
              >
                <View style={settingsStyles.rowContent}>
                  <Text style={settingsStyles.rowTitle} numberOfLines={1}>
                    {source}
                  </Text>
                  <Text style={styles.meta} numberOfLines={1}>
                    {row.groupName ?? t("sharing.direct")}
                  </Text>
                </View>
                <PermissionBadge permission={setting.permission} />
                <Text style={[styles.meta, styles.link]}>{t("sharing.manage")}…</Text>
              </Pressable>
            );
          }
          const first = row.visits[0];
          const name =
            row.groupName ?? (first ? visitorName(first, duplicates, t) : t("sharing.direct"));
          return (
            <View style={styles.grantRow} key={row.setting.settingId}>
              <View style={[styles.avatar, !row.groupName && styles.round]}>
                {row.groupName ? (
                  <Users size={14} color={theme.colors.foregroundMuted} />
                ) : (
                  <Text style={styles.avatarText}>{Array.from(name)[0]}</Text>
                )}
              </View>
              <View style={settingsStyles.rowContent}>
                <VisitorName userId={row.groupName ? undefined : first?.userId} name={name}>
                  <Text numberOfLines={1} style={settingsStyles.rowTitle}>
                    {name}
                  </Text>
                </VisitorName>
                {hasInherited && <Text style={styles.meta}>{t("sharing.scope.agent")}</Text>}
                {row.visits.length > 0 ? (
                  row.visits.map((visit) => {
                    const watcher = row.groupName || visit !== first;
                    const display = visitorName(visit, duplicates, t);
                    return (
                      <VisitorName
                        key={visit.openedAt + visit.userId}
                        userId={watcher ? visit.userId : undefined}
                        name={display}
                      >
                        <Text style={styles.meta}>
                          {watcher ? (
                            t("sharing.watching", { name: display })
                          ) : (
                            <Text style={styles.positive}>
                              {t("common.connectionStatus.online")}
                            </Text>
                          )}
                          {" · "}
                          {visit.deviceName || t("sharing.unnamedDevice")}
                        </Text>
                      </VisitorName>
                    );
                  })
                ) : (
                  <Text style={styles.meta}>{t("sharing.status.shared")}</Text>
                )}
              </View>
              <PermissionBadge permission={row.setting.permission} />
            </View>
          );
        })}
      </View>
      {events.length > 0 && (
        <View style={styles.activity}>
          {events.slice(0, 4).map((event, i) => (
            <View key={i} style={styles.activityRow}>
              <Text style={[styles.meta, styles.eventTime]}>
                {event.at.toLocaleTimeString(i18n.resolvedLanguage, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </Text>
              <VisitorName userId={event.userId} name={event.name} style={styles.actorSlot}>
                <Text numberOfLines={1} style={[styles.meta, styles.eventActor]}>
                  {[event.name, event.device].filter(Boolean).join(" · ")}
                </Text>
              </VisitorName>
              <Text numberOfLines={1} style={[styles.meta, styles.eventAction]}>
                {event.action}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function WritingNotice({ serverId, agentId }: { serverId: string; agentId: string }) {
  const shares = useAgentShares(serverId, agentId);
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  if (!shares.some((s) => s.setting.permission === "collaborator")) return null;
  return (
    <View style={styles.rail}>
      <View style={[styles.pill, styles.banner]}>
        <Shield size={13} color={theme.colors.foregroundMuted} />
        <Text style={[styles.meta, styles.name]}>{t("sharing.sharedWrite")}</Text>
      </View>
    </View>
  );
}

export function ViewerBadge({ owner }: { owner: string }) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  return (
    <View style={styles.bar}>
      <View style={[styles.pill, styles.viewerPill]}>
        <Eye size={13} color={theme.colors.foregroundMuted} />
        <Text numberOfLines={1} style={[styles.meta, styles.name]}>
          {t("sharing.permission.viewer")} · {owner}
        </Text>
      </View>
    </View>
  );
}

export function ReadOnlyNotice() {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  return (
    <View style={styles.rail}>
      <View style={styles.notice}>
        <Lock size={16} color={theme.colors.foregroundMuted} />
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.sectionHeaderTitle}>{t("sharing.readOnlyTitle")}</Text>
          <Text style={[styles.meta, styles.noticeBody]}>{t("sharing.readOnlyBody")}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  positive: { color: theme.colors.statusSuccess },
  link: { color: theme.colors.accentText },
  rail: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[4],
    marginVertical: theme.spacing[2],
  },
  banner: {
    alignSelf: "flex-start",
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: 12,
    paddingVertical: 4,
    backgroundColor: theme.colors.surface1,
  },
  active: { backgroundColor: theme.colors.surface1 },
  details: { padding: 14, gap: 12 },
  manageText: { fontWeight: theme.fontWeight.medium },
  grantList: { gap: 10 },
  grantRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  avatar: {
    height: 30,
    width: 30,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    flexShrink: 0,
  },
  avatarText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  round: {
    borderRadius: 15,
  },
  activity: {
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    gap: 6,
  },
  activityRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  eventTime: {
    fontVariant: ["tabular-nums"],
    color: theme.colors.foregroundExtraMuted,
    flexShrink: 0,
  },
  eventActor: { color: theme.colors.foreground },
  actorSlot: {
    flex: 1,
    minWidth: 0,
  },
  eventAction: {
    flexShrink: 0,
  },
  bar: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  ghostPill: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: "transparent",
    minHeight: CONTROL_HEIGHTS.tight,
    paddingHorizontal: 9,
    gap: 6,
    maxWidth: "100%",
  },
  ghostPillHover: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.border,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.borderRadius.lg,
    minHeight: CONTROL_HEIGHTS.tight,
    paddingHorizontal: 10,
    gap: 6,
    maxWidth: "100%",
  },
  viewerPill: {
    backgroundColor: theme.colors.surface1,
  },
  pillLabel: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.statusDotSuccess,
  },
  name: { flexShrink: 1 },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: theme.colors.foregroundExtraMuted,
    backgroundColor: theme.colors.surface1,
  },
  noticeBody: { marginTop: 2 },
  pressed: { opacity: 0.8 },
}));
