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
import { Eye, Lock, Users, Shield } from "lucide-react-native";
import { ui } from "./share-ui";

export function OwnerSharing({
  serverId,
  agentId,
  onPress,
}: {
  serverId: string;
  agentId: string;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const shares = useAgentShares(serverId, agentId);
  const [open, setOpen] = useState(false);
  if (!shares.length)
    return (
      <View style={styles.bar}>
        <Pressable
          onPress={onPress}
          style={styles.pill}
          accessibilityRole="button"
          accessibilityLabel={t("sharing.action")}
        >
          <Users size={14} color={theme.colors.foregroundMuted} />
          <Text style={ui.meta}>{t("sharing.action")}</Text>
        </Pressable>
      </View>
    );
  return (
    <View style={styles.bar}>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) refreshOutgoingShares(serverId);
        }}
      >
        <DropdownMenuTrigger
          accessibilityRole="button"
          accessibilityLabel={t("sharing.sharedNow")}
          style={[styles.pill, styles.active]}
        >
          <Users size={14} color={theme.colors.accentBright} />
          <Text style={[ui.meta, ui.positive]}>
            {t("sharing.sharedNow")} · {shares.length}
          </Text>
        </DropdownMenuTrigger>
        <DropdownMenuContent width={320} side="bottom" align="end">
          {open && (
            <SharingDetails
              shares={shares}
              serverId={serverId}
              agentId={agentId}
              onManage={() => {
                setOpen(false);
                onPress();
              }}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </View>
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
  agentId: string;
  onManage: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { theme } = useUnistyles();
  const tail = useSessionStore((state) => state.sessions[serverId]?.agentStreamTail?.get(agentId));
  const events = shares.flatMap((row) =>
    row.visits.map((visit) => ({
      at: new Date(visit.openedAt),
      name: visit.displayName || t("sharing.guestBy", { id: visit.userId.slice(0, 8) }),
      device: visit.deviceName,
      action: t("sharing.opened"),
    })),
  );
  if (tail) {
    const ids = new Set(shares.map((s) => s.setting.shareId));
    for (let i = tail.length - 1, found = 0; i >= 0 && found < 4; i--) {
      const item = tail[i];
      if (
        item.kind !== "user_message" ||
        item.author?.kind !== "guest" ||
        !ids.has(item.author.shareId)
      )
        continue;
      events.push({
        at: item.timestamp,
        name:
          item.author.displayName || t("sharing.guestBy", { id: item.author.userId.slice(0, 8) }),
        device: item.author.deviceName,
        action: t("sharing.sent"),
      });
      found++;
    }
  }
  events.sort((a, b) => b.at.getTime() - a.at.getTime());
  return (
    <View style={styles.details}>
      <View style={ui.row}>
        <Text style={[ui.heading, ui.fill]}>{t("sharing.sharedNow")}</Text>
        <Pressable accessibilityRole="button" hitSlop={6} onPress={onManage}>
          <Text style={[ui.meta, ui.positive]}>{t("sharing.manage")}…</Text>
        </Pressable>
      </View>
      {shares.map((row) => {
        const first = row.visits[0];
        const name = row.groupName ?? first?.displayName ?? t("sharing.direct");
        return (
          <View style={ui.row} key={row.setting.settingId}>
            <View style={[styles.avatar, !row.groupName && styles.round]}>
              {row.groupName ? (
                <Users size={14} color={theme.colors.foregroundMuted} />
              ) : (
                <Text style={ui.positive}>{Array.from(name)[0]}</Text>
              )}
            </View>
            <View style={ui.fill}>
              <Text style={ui.text}>{name}</Text>
              {row.visits.map((visit) => (
                <Text key={visit.openedAt + visit.userId} style={[ui.meta, ui.positive]}>
                  {[
                    row.groupName || visit !== first ? visit.displayName : null,
                    t("common.connectionStatus.online"),
                    visit.deviceName,
                    visit.userId.slice(0, 8),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              ))}
            </View>
            <Text style={ui.meta}>{t(`sharing.permission.${row.setting.permission}`)}</Text>
          </View>
        );
      })}
      {events.length > 0 && (
        <View style={styles.activity}>
          {events.slice(0, 4).map((event, i) => (
            <View key={i} style={ui.row}>
              <Text style={ui.meta}>
                {event.at.toLocaleTimeString(i18n.resolvedLanguage, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </Text>
              <Text style={[ui.meta, ui.fill]}>
                {[event.name, event.device].filter(Boolean).join(" · ")}　{event.action}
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
  if (!shares.some((s) => s.setting.permission === "read_write")) return null;
  return (
    <View style={styles.rail}>
      <View style={[styles.pill, styles.active, styles.banner]}>
        <Shield size={13} color={theme.colors.accentBright} />
        <Text style={[ui.meta, ui.positive, styles.name]}>{t("sharing.sharedWrite")}</Text>
      </View>
    </View>
  );
}

export function ViewerBadge({ owner }: { owner: string }) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  return (
    <View style={styles.bar}>
      <View style={styles.pill}>
        <Eye size={14} color={theme.colors.foregroundMuted} />
        <Text numberOfLines={1} style={[ui.meta, styles.name]}>
          {t("sharing.permission.read")} · {owner}
        </Text>
      </View>
    </View>
  );
}

export function ReadOnlyNotice() {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  return (
    <View style={styles.notice}>
      <Lock size={16} color={theme.colors.foregroundMuted} />
      <View style={ui.fill}>
        <Text style={ui.heading}>{t("sharing.readOnlyTitle")}</Text>
        <Text style={ui.meta}>{t("sharing.readOnlyBody")}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  rail: { width: "95%", maxWidth: theme.contentMaxWidth, alignSelf: "center", marginVertical: 8 },
  banner: { alignSelf: "flex-start", borderRadius: 16, paddingVertical: 4 },
  active: { backgroundColor: theme.colors.linkChip, borderColor: theme.colors.accent },
  details: { padding: 12, gap: 12 },
  avatar: {
    height: 28,
    width: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface3,
    borderRadius: 8,
  },
  round: { borderRadius: 14, backgroundColor: theme.colors.linkChip },
  activity: {
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderAccent,
    gap: 6,
  },
  bar: {
    flexDirection: "row",
    gap: 10,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    borderColor: theme.colors.borderAccent,
    borderWidth: 1,
    borderRadius: 8,
    minHeight: 28,
    paddingHorizontal: 10,
    gap: 6,
    maxWidth: "100%",
  },
  name: { flexShrink: 1 },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 18,
    minHeight: 94,
    marginVertical: 12,
    alignSelf: "center",
    width: "95%",
    maxWidth: theme.contentMaxWidth,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: theme.colors.surface3,
    backgroundColor: theme.colors.surface1,
  },
}));
