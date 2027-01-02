import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { themeColorWithAlpha } from "@/utils/color";
import { openExternalUrl } from "@/utils/open-external-url";
import { deriveAvatarColor } from "./data";
import { displayInitial } from "@/utils/display-initial";

export function useGithubText() {
  const { i18n } = useTranslation();
  return (en: string, zh: string) => (i18n.language.startsWith("zh") ? zh : en);
}

export function followLink(url: string) {
  void openExternalUrl(url);
  return false;
}
export function Person({ name }: { name: string }) {
  return (
    <View style={ui.person}>
      <View style={[ui.dot, { backgroundColor: deriveAvatarColor(name) }]}>
        <Text style={ui.initial}>{displayInitial(name)}</Text>
      </View>
      <Text style={ui.strong} numberOfLines={1}>
        {name}
      </Text>
    </View>
  );
}
export function Choice({
  label,
  active,
  onPress,
  testID,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      testID={testID}
      style={[ui.choice, active && ui.active]}
    >
      <Text style={active ? ui.strong : ui.muted}>{label}</Text>
    </Pressable>
  );
}

export const ui = StyleSheet.create((theme) => ({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  wrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  column: { gap: 12, minWidth: 0 },
  pad: { padding: 14, gap: 12 },
  card: {
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  bar: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  prose: { fontSize: theme.fontSize.base, lineHeight: 21 },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, flexShrink: 1 },
  strong: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
    flexShrink: 1,
  },
  mono: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
    flexShrink: 1,
  },
  muted: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted, flexShrink: 1 },
  danger: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  success: { color: theme.colors.statusSuccess, fontSize: theme.fontSize.sm },
  warning: { color: theme.colors.statusWarning, fontSize: theme.fontSize.sm },
  person: { flexDirection: "row", gap: 6, alignItems: "center", flexShrink: 1 },
  dot: { width: 19, height: 19, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  initial: { color: "#fff", fontWeight: "600", fontSize: 11 },
  pill: {
    borderRadius: 6,
    backgroundColor: theme.colors.surface2,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  choices: {
    backgroundColor: theme.colors.surface1,
    borderRadius: 8,
    flexDirection: "row",
    padding: 3,
    alignItems: "stretch",
    flexWrap: "wrap",
  },
  choice: {
    minHeight: 28,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 8,
    flexGrow: 1,
    borderRadius: 6,
  },
  active: { backgroundColor: theme.colors.surface2 },
  input: {
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderRadius: 7,
    borderColor: theme.colors.border,
    padding: 8,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  plus: { backgroundColor: themeColorWithAlpha(theme.colors.statusSuccess, 0.13) },
  minus: { backgroundColor: themeColorWithAlpha(theme.colors.statusDanger, 0.12) },
  hunk: { backgroundColor: themeColorWithAlpha(theme.colors.terminal.blue, 0.13) },
}));
