import { useCallback, useMemo, type ReactNode } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { LucideIcon } from "lucide-react-native";
import { HEADER_INNER_HEIGHT, HEADER_INNER_HEIGHT_MOBILE } from "@/constants/layout";
import { ICON_SIZE } from "@/styles/theme";
import { Shortcut } from "@/components/ui/shortcut";
import { foregroundIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import type { ShortcutKey } from "@/utils/format-shortcut";

type SidebarHeaderRowVariant = "header" | "compact" | "button";

interface SidebarHeaderRowProps {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  isActive?: boolean;
  testID?: string;
  trailingText?: string | null;
  trailing?: ReactNode;
  /**
   * "header" (default): a sidebar-height row with its own bottom separator —
   * the lone header at the top of a sidebar (settings "Back to workspace").
   * "compact": a workspace-row-height row with no separator, for entries that
   * sit in a header group whose wrapper owns the single divider.
   * "button": the compact row drawn as a bordered button, for the one entry that creates
   * something (New project) rather than navigating somewhere.
   */
  variant?: SidebarHeaderRowVariant;
  shortcutKeys?: ShortcutKey[][] | null;
}

export function SidebarHeaderRow({
  icon: Icon,
  label,
  onPress,
  isActive = false,
  testID,
  trailingText = null,
  trailing,
  variant = "header",
  shortcutKeys = null,
}: SidebarHeaderRowProps) {
  const ThemedIcon = useMemo(() => withUnistyles(Icon), [Icon]);

  const containerStyle = useMemo(
    () => (variant === "header" ? styles.container : styles.containerCompact),
    [variant],
  );
  const isButton = variant === "button";

  const buttonStyle = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => {
      const highlighted = Boolean(hovered) || isActive;
      if (isButton) {
        return [
          styles.button,
          styles.buttonCompact,
          styles.buttonBordered,
          highlighted && styles.buttonBorderedHovered,
        ];
      }
      return [
        styles.button,
        variant === "compact" && styles.buttonCompact,
        highlighted && styles.buttonHovered,
      ];
    },
    [isActive, isButton, variant],
  );

  const renderChildren = useCallback(
    (state: PressableStateCallbackType & { hovered?: boolean }) => {
      // A button reads at full strength at rest; nav rows brighten only when hovered or active.
      const isHighlighted = Boolean(state.hovered) || isActive || isButton;
      return (
        <>
          <ThemedIcon
            size={ICON_SIZE.sm}
            uniProps={isHighlighted ? foregroundIconColorMapping : mutedIconColorMapping}
          />
          <SidebarHeaderRowLabel label={label} isHighlighted={isHighlighted} />
          {trailingText ? <Text style={styles.trailingText}>{trailingText}</Text> : null}
          {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
          {shortcutKeys && Boolean(state.hovered) ? (
            // Overlay the hover-only badge so it never changes the row height:
            // with taller fallback fonts (Noto Sans CJK on Linux) the badge
            // outgrows the label and the whole sidebar below shifts on hover.
            <View style={styles.shortcutSlot} pointerEvents="none">
              <Shortcut chord={shortcutKeys} />
            </View>
          ) : null}
        </>
      );
    },
    [ThemedIcon, isActive, isButton, label, shortcutKeys, trailingText, trailing],
  );

  return (
    <View style={containerStyle}>
      <Pressable
        onPress={onPress}
        testID={testID}
        accessible
        accessibilityRole="button"
        accessibilityLabel={label}
        style={buttonStyle}
      >
        {renderChildren}
      </Pressable>
    </View>
  );
}

function SidebarHeaderRowLabel({
  label,
  isHighlighted,
}: {
  label: string;
  isHighlighted: boolean;
}) {
  const labelStyle = useMemo(
    () => [styles.label, isHighlighted && styles.labelHighlighted],
    [isHighlighted],
  );
  return <Text style={labelStyle}>{label}</Text>;
}

const styles = StyleSheet.create((theme) => ({
  trailing: { marginLeft: "auto", flexShrink: 0 },
  container: {
    height: {
      xs: HEADER_INNER_HEIGHT_MOBILE,
      md: HEADER_INNER_HEIGHT,
    },
    paddingHorizontal: theme.spacing[2],
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    userSelect: "none",
  },
  containerCompact: {
    paddingHorizontal: theme.spacing[2],
    justifyContent: "center",
    userSelect: "none",
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    // Match the sidebar workspace-row shape (height, padding, radius) so the
    // compact header entries sit tight against the workspace list below.
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
  },
  // Compact header entries (New project, Search, Schedules) sit tighter than the
  // workspace-row shape the base button mirrors.
  buttonCompact: {
    minHeight: 32,
    paddingVertical: theme.spacing[1.5],
    // Match the project rows' inner padding so the icons align on one vertical
    // edge with the workspace list below (base button uses a wider spacing[3]).
    paddingHorizontal: theme.spacing[2],
  },
  buttonHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  buttonBordered: {
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    // The border takes a point from each side, so the padding gives it back and the icon stays
    // on the same rail as the nav rows' icons.
    paddingVertical: theme.spacing[1.5] - 1,
    paddingHorizontal: theme.spacing[2] - 1,
  },
  buttonBorderedHovered: {
    backgroundColor: theme.colors.surface2,
  },
  label: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  labelHighlighted: {
    color: theme.colors.foreground,
  },
  trailingText: {
    marginLeft: "auto",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  shortcutSlot: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: theme.spacing[2],
    justifyContent: "center",
  },
}));
