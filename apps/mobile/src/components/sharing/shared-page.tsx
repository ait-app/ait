import { sharedHostLabel } from "@/sharing/host-label";
import type { ReactNode } from "react";
import type { HubShare } from "@ait/client/internal/hub";
import { KeyboardAvoidingView, Platform, Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronLeft } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { settingsStyles } from "@/styles/settings";
import { PermissionBadge } from "./share-ui";

export function SharedPage({
  share,
  onBack,
  children,
}: {
  share: HubShare;
  onBack: () => void;
  children: ReactNode;
}) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.container}
    >
      <View style={styles.header}>
        <Pressable
          hitSlop={8}
          accessibilityLabel={t("common.back")}
          accessibilityRole="button"
          onPress={onBack}
        >
          <ChevronLeft size={20} color={theme.colors.foreground} />
        </Pressable>
        <View style={settingsStyles.rowContent}>
          <Text numberOfLines={2} style={styles.title}>
            {share.displayName || share.hostName}
          </Text>
          <Text numberOfLines={2} style={settingsStyles.rowHint}>
            {sharedHostLabel(share, t)} · {t("sharing.title")}
          </Text>
        </View>
        <PermissionBadge permission={share.permission} />
      </View>
      <View style={styles.body}>{children}</View>
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, backgroundColor: theme.colors.surface0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  title: {
    fontWeight: theme.fontWeight.semibold,
    fontSize: theme.fontSize.lg,
    color: theme.colors.foreground,
  },
  body: { width: "100%", maxWidth: theme.contentMaxWidth, alignSelf: "center", flex: 1 },
}));

export const composerStyles = StyleSheet.create((theme) => ({
  compose: {
    padding: 12,
    gap: 10,
    borderRadius: theme.borderRadius["2xl"],
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  composeFocused: {
    borderColor: theme.colors.foregroundMuted,
  },
  input: {
    backgroundColor: "transparent",
    borderWidth: 0,
    minHeight: 46,
    maxHeight: 148,
    paddingHorizontal: 4,
    paddingVertical: 3,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
    textAlignVertical: "top",
  },
  send: {
    height: 34,
    width: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.accent,
  },
  sendDisabled: {
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
}));
