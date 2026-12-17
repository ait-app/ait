import { VisitorName } from "./visitor-name";
import type { MessageAuthor } from "@ait/protocol/agent-types";
import type { HubShare } from "@ait/client/internal/hub";
import { View, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { authorLabel, visitorName } from "@/sharing/author";

export function AuthorLine({
  author,
  owner,
  ownerHost,
  duplicates,
}: {
  author: MessageAuthor;
  owner?: HubShare["owner"];
  ownerHost?: string;
  duplicates?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  if (author.kind === "agent") {
    const label = authorLabel(author, owner, t);
    return (
      <View accessible accessibilityLabel={label} style={styles.line}>
        <View style={styles.roleBadge}>
          <Text selectable style={styles.roleText}>
            {label}
          </Text>
        </View>
      </View>
    );
  }
  const guest = author.kind === "guest";
  const name = guest
    ? author.displayName?.trim() && duplicates
      ? visitorName(author, duplicates, t)
      : author.displayName?.trim()
    : owner?.displayName || owner?.username;
  const detail = guest
    ? [author.groupName, author.deviceName || t("sharing.unnamedDevice")]
    : [ownerHost];
  const initial = name && Array.from(name)[0];
  return (
    <View accessible accessibilityLabel={authorLabel(author, owner, t)} style={styles.line}>
      {initial ? (
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{initial}</Text>
        </View>
      ) : null}
      {name && (
        <VisitorName userId={guest ? author.userId : undefined} name={name} style={styles.nameSlot}>
          <Text numberOfLines={1} style={[styles.name, !guest && styles.nameSlot]}>
            {name}
          </Text>
        </VisitorName>
      )}
      {detail.some(Boolean) && (
        <Text selectable style={styles.detail}>
          {name ? "· " : ""}
          {detail.filter(Boolean).join(" · ")}
        </Text>
      )}
      <VisitorName name={t("sharing.guest")} userId={guest && !name ? author.userId : undefined}>
        <View style={[styles.roleBadge, guest && styles.guestBadge]}>
          <Text selectable style={[styles.roleText, guest && styles.guestText]}>
            {guest ? t("sharing.guest") : t("sharing.owner")}
          </Text>
        </View>
      </VisitorName>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  line: {
    marginTop: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    flexWrap: "wrap",
  },
  avatar: {
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  avatarText: {
    color: theme.colors.foregroundMuted,
    fontSize: 10,
    fontWeight: theme.fontWeight.semibold,
    lineHeight: 12,
  },
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  nameSlot: { maxWidth: "52%" },
  detail: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, flexShrink: 1 },
  roleBadge: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.base,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  roleText: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 15,
  },
  guestBadge: { borderColor: theme.colors.linkChip, backgroundColor: theme.colors.surface1 },
  guestText: { color: theme.colors.accentText },
}));
