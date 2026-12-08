import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SettingsInfoTip } from "./settings-info-tip";

interface SettingsGroupProps {
  title: string;
  info?: ReactNode;
  /** One sentence under the title. */
  description?: string;
  trailing?: ReactNode;
  testID?: string;
  children: ReactNode;
}

/**
 * Top-level grouping above one or more SettingsSection blocks. Use when a
 * settings screen has more than one logical area — the group title carries the
 * category, the optional info tooltip explains it, and the inner sections keep
 * their muted iOS-style labels.
 */
export function SettingsGroup({
  title,
  info,
  description,
  trailing,
  testID,
  children,
}: SettingsGroupProps) {
  return (
    <View style={styles.group} testID={testID}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{title}</Text>
          {info ? (
            <SettingsInfoTip
              title={title}
              info={info}
              testID={testID ? `${testID}-info` : undefined}
            />
          ) : null}
        </View>
        {trailing}
      </View>
      {description ? <Text style={styles.description}>{description}</Text> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  group: {
    marginBottom: theme.spacing[8],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    marginBottom: theme.spacing[4],
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: -theme.spacing[2],
    marginBottom: theme.spacing[4],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
}));
