import type { ReactElement, ReactNode } from "react";
import { Text, View } from "react-native";
import { ChevronDown } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AdaptiveTextInput } from "@/components/adaptive-text-input";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { ICON_SIZE } from "@/styles/theme";

const ThemedChevronDown = withUnistyles(ChevronDown);

export interface SchedulePromptBoxProps {
  initialValue: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  accessibilityLabel: string;
  /** Controls shown along the bottom edge, like the agent composer's toolbar. */
  toolbar?: ReactNode;
  testID?: string;
}

/**
 * The prompt the schedule sends, in the same chrome as the agent composer: a rounded surface
 * with the text on top and the agent controls along the bottom, sized for a longer prompt.
 */
export function SchedulePromptBox({
  initialValue,
  onChangeText,
  placeholder,
  accessibilityLabel,
  toolbar,
  testID,
}: SchedulePromptBoxProps): ReactElement {
  return (
    <View style={styles.box} testID="schedule-prompt-box">
      <AdaptiveTextInput
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        initialValue={initialValue}
        onChangeText={onChangeText}
        placeholder={placeholder}
        multiline
        numberOfLines={10}
        textAlignVertical="top"
        style={styles.input}
      />
      {toolbar ? <View style={styles.toolbar}>{toolbar}</View> : null}
    </View>
  );
}

export interface PromptToolbarPillProps {
  label: string;
  leading?: ReactNode;
  hovered?: boolean;
  active?: boolean;
  disabled?: boolean;
  placeholder?: boolean;
  testID?: string;
}

/** A compact trigger in the prompt box toolbar, matching the composer's model and mode pills. */
export function PromptToolbarPill({
  label,
  leading,
  hovered = false,
  active = false,
  disabled = false,
  placeholder = false,
  testID,
}: PromptToolbarPillProps): ReactElement {
  return (
    <View
      pointerEvents="none"
      testID={testID}
      style={[
        styles.pill,
        hovered && styles.pillHovered,
        active && styles.pillActive,
        disabled && styles.pillDisabled,
      ]}
    >
      {leading}
      <Text
        style={[styles.pillLabel, (hovered || active) && styles.pillLabelActive]}
        numberOfLines={1}
      >
        {label}
      </Text>
      {placeholder ? null : (
        <ThemedChevronDown size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  box: {
    gap: theme.spacing[3],
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius["2xl"],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  input: {
    minHeight: 240,
    padding: 0,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.5),
    backgroundColor: "transparent",
    borderWidth: 0,
  },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
    marginHorizontal: -theme.spacing[1.5],
  },
  pill: {
    height: 28,
    maxWidth: 280,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius["2xl"],
    backgroundColor: "transparent",
  },
  pillHovered: {
    backgroundColor: theme.colors.surface2,
  },
  pillActive: {
    backgroundColor: theme.colors.surface3,
  },
  pillDisabled: {
    opacity: theme.opacity[50],
  },
  pillLabel: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  pillLabelActive: {
    color: theme.colors.foreground,
  },
}));
