import type { ReactElement, ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";

interface PageHeaderProps {
  title: string;
  description?: string;
  /** Right-aligned controls, e.g. the page's one primary button. */
  actions?: ReactNode;
  testID?: string;
}

/**
 * The title, one sentence of description and the actions at the top of a page's content.
 * On compact layouts the window header already names the page, so only the description
 * and the actions render there.
 */
export function PageHeader({
  title,
  description,
  actions,
  testID = "page-header",
}: PageHeaderProps): ReactElement | null {
  const compact = useIsCompactFormFactor();
  const showTitle = !compact;
  if (!showTitle && !description && !actions) return null;
  return (
    <View style={styles.container} testID={testID}>
      <View style={styles.text}>
        {showTitle ? (
          <Text style={styles.title} accessibilityRole="header" testID={`${testID}-title`}>
            {title}
          </Text>
        ) : null}
        {description ? (
          <Text style={styles.description} testID={`${testID}-description`}>
            {description}
          </Text>
        ) : null}
      </View>
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "space-between",
    columnGap: theme.spacing[4],
    rowGap: theme.spacing[3],
  },
  text: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 240,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.medium,
    letterSpacing: -0.3,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginLeft: "auto",
  },
}));
