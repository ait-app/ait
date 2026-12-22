import { useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";

interface ThinkingFooterOption {
  id: string;
  label: string;
}

interface ThinkingFooterProps {
  options: readonly ThinkingFooterOption[];
  /** The level in force; the first option stands in when the selection is not known yet. */
  selectedId: string;
  disabled: boolean;
  accessibilityLabel: string;
  onSelect: (id: string) => void;
  /** A press on the level already in force; the picker takes it as accepting that level. */
  onReselect?: () => void;
}

/**
 * The thinking level as the last row of the model picker, so model and effort are chosen in one
 * place. Picking a level leaves the picker open, unless the picker stayed open for it after a
 * model pick: then the level, or a press on the one in force, closes it.
 */
export function ThinkingFooter({
  options,
  selectedId,
  disabled,
  accessibilityLabel,
  onSelect,
  onReselect,
}: ThinkingFooterProps) {
  const { t } = useTranslation();
  const segments = useMemo<SegmentedControlOption<string>[]>(
    () =>
      options.map((option) => ({
        value: option.id,
        label: option.label,
        disabled,
        testID: `agent-thinking-option-${option.id}`,
      })),
    [disabled, options],
  );
  return (
    <View
      style={styles.row}
      testID="agent-thinking-selector"
      accessibilityLabel={accessibilityLabel}
      aria-disabled={disabled}
    >
      <Text style={styles.label}>{t("agentControls.thinking.title")}</Text>
      <SegmentedControl
        options={segments}
        value={selectedId}
        onValueChange={onSelect}
        onSelectedPress={onReselect}
        size="sm"
        style={styles.segments}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
  label: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundExtraMuted,
  },
  segments: {
    flexWrap: "wrap",
    flexShrink: 1,
    backgroundColor: theme.colors.surface0,
    borderRadius: theme.borderRadius.lg,
  },
}));
