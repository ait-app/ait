import { View, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { formatDiffCount } from "@/git/file-header-presentation";

interface DiffStatProps {
  additions: number;
  deletions: number;
  testID?: string;
  /**
   * "muted" drops the green and red for one quiet grey in tabular figures — for places (the
   * sidebar's selected row) where the numbers are secondary information, not a state.
   */
  variant?: "default" | "muted";
}

export function DiffStat({ additions, deletions, testID, variant = "default" }: DiffStatProps) {
  const muted = variant === "muted";
  return (
    <View style={styles.row} testID={testID}>
      <Text style={muted ? styles.muted : styles.additions}>+{formatDiffCount(additions)}</Text>
      <Text style={muted ? styles.muted : styles.deletions}>-{formatDiffCount(deletions)}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    height: 20,
    gap: 4,
    flexShrink: 0,
  },
  additions: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.statusSuccess,
  },
  deletions: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.statusDanger,
  },
  muted: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundExtraMuted,
    fontVariant: ["tabular-nums"],
  },
}));
