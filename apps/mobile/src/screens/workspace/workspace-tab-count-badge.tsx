import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function WorkspaceTabCountBadge({ count }: { count: number }) {
  return (
    <View style={styles.tabCountBadge}>
      <Text style={styles.tabCountText}>{count}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Sized and stroked like the 16px header glyphs beside it (1.5 stroke on a 24 viewbox = 1px).
  tabCountBadge: {
    minWidth: 16,
    height: 16,
    paddingHorizontal: 2,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.sm,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.foregroundMuted,
  },
  // Android pads text above the ascender by default, which pushes the digit below center.
  tabCountText: {
    fontSize: 10,
    lineHeight: 12,
    includeFontPadding: false,
    textAlign: "center",
    textAlignVertical: "center",
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
}));
