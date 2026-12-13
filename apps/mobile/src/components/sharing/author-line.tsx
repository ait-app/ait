import type { MessageAuthor } from "@ait/protocol/agent-types";
import type { HubShare } from "@ait/client/internal/hub";
import { View, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { authorLabel } from "@/sharing/author";

export function AuthorLine({
  author,
  owner,
}: {
  author: MessageAuthor;
  owner?: HubShare["owner"];
}) {
  const { t } = useTranslation();
  const guest = author.kind === "guest";
  const name = guest ? author.displayName : owner?.displayName || owner?.username;
  const detail = guest
    ? [
        author.groupName || author.groupId?.slice(0, 8),
        author.deviceName || author.deviceId?.slice(0, 8),
      ]
    : [owner?.userId.slice(0, 8)];
  const initial = name && Array.from(name)[0];
  return (
    <View accessible accessibilityLabel={authorLabel(author, owner, t)} style={styles.line}>
      {initial ? <Text style={[styles.avatar, guest && styles.guest]}>{initial}</Text> : null}
      {name && (
        <Text numberOfLines={1} style={styles.name}>
          {name}
        </Text>
      )}
      {detail.some(Boolean) && (
        <Text selectable style={styles.detail}>
          {detail.filter(Boolean).join(" · ")}
        </Text>
      )}
      <Text selectable style={[styles.role, guest && styles.guest]}>
        {guest ? t("sharing.guestBy", { id: author.userId.slice(0, 8) }) : t("sharing.owner")}
      </Text>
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
    backgroundColor: theme.colors.surface3,
    color: theme.colors.foreground,
    width: 16,
    lineHeight: 16,
    fontSize: 10,
    textAlign: "center",
    borderRadius: 8,
    overflow: "hidden",
  },
  name: { color: theme.colors.foreground, fontSize: 12, maxWidth: "52%" },
  detail: { color: theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 },
  role: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    lineHeight: 15,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    borderRadius: 4,
    paddingHorizontal: 5,
  },
  guest: { color: theme.colors.accentBright, borderColor: theme.colors.accent },
}));
