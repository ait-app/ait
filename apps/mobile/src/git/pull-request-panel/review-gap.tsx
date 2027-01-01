import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react-native";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { themeColorWithAlpha } from "@/utils/color";
import { isWeb } from "@/constants/platform";
import { CONTEXT_LINES, gapDirections, type Direction, type Gap } from "./review-diff";

export const UNIFIED_GUTTER = 40;
export const SPLIT_GUTTER = 36;
const icons = { up: ArrowUp, down: ArrowDown, all: ChevronsUpDown };
const labels = {
  up: "workspace.git.pr.reviewPage.expandUp",
  down: "workspace.git.pr.reviewPage.expandDown",
  all: "workspace.git.pr.reviewPage.expand",
} as const;

export function ReviewGap({
  row,
  split,
  disabled,
  pending,
  expand,
}: {
  row: Gap;
  split: boolean;
  disabled: boolean;
  pending?: Direction;
  expand: (direction: Direction) => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const [focus, setFocus] = useState<Direction>();
  const directions = gapDirections(row);
  const tail = !row.header;
  const stacked = split && directions.length === 2;
  const count = Math.min(CONTEXT_LINES, row.count ?? CONTEXT_LINES);
  return (
    <View style={[styles.row, tail && styles.tail, stacked && styles.double]}>
      <View style={[styles.slot, split && styles.split, directions.length > 0 && styles.controls]}>
        {directions.map((direction, index) => {
          const label = t(labels[direction], { count });
          const Icon = icons[direction];
          const focused = focus === direction;
          const busy = pending === direction;
          return (
            <Tooltip key={direction} delayDuration={250} enabledOnDesktop enabledOnMobile={false}>
              <TooltipTrigger asChild>
                <Pressable
                  testID={"pr-expand-" + direction}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{ disabled, busy }}
                  disabled={disabled}
                  onFocus={() => setFocus(direction)}
                  onBlur={() => setFocus(undefined)}
                  onPress={() => expand(direction)}
                  style={({ hovered, pressed }) => [
                    styles.control,
                    index > 0 && (stacked ? styles.topRule : styles.sideRule),
                    (hovered || pressed || focused) && styles.active,
                    focused && styles.focused,
                  ]}
                >
                  {({ hovered, pressed }) =>
                    busy ? (
                      <LoadingSpinner size={12} color={theme.colors.link} />
                    ) : (
                      <Icon
                        size={14}
                        strokeWidth={1.8}
                        color={
                          hovered || pressed || focused
                            ? theme.colors.link
                            : theme.colors.foregroundMuted
                        }
                      />
                    )
                  }
                </Pressable>
              </TooltipTrigger>
              <TooltipContent side={tail ? "right" : "top"} offset={5}>
                <Text style={styles.hint}>{label}</Text>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </View>
      {row.header ? (
        <Text dataSet={CODE_SURFACE_DATASET} style={styles.header} numberOfLines={1}>
          {row.header}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    height: isWeb ? 24 : 36,
    backgroundColor: themeColorWithAlpha(theme.colors.terminal.blue, 0.06),
  },
  tail: {
    height: isWeb ? 22 : 36,
    backgroundColor: "transparent",
    borderTopWidth: 1,
    borderColor: theme.colors.border,
  },
  double: { height: isWeb ? 28 : 64 },
  slot: { width: UNIFIED_GUTTER * 2, alignSelf: "stretch", flexDirection: "row" },
  split: { width: SPLIT_GUTTER, flexDirection: "column" },
  controls: { backgroundColor: themeColorWithAlpha(theme.colors.terminal.blue, 0.04) },
  control: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderColor: theme.colors.border,
  },
  sideRule: { borderLeftWidth: 1 },
  topRule: { borderTopWidth: 1 },
  active: { backgroundColor: themeColorWithAlpha(theme.colors.terminal.blue, 0.14) },
  focused: {
    outlineWidth: 1.5,
    outlineColor: theme.colors.link,
    outlineStyle: "solid",
    outlineOffset: -1.5,
  },
  header: {
    paddingHorizontal: 10,
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
    lineHeight: 20,
    color: theme.colors.foregroundMuted,
  },
  hint: { fontSize: 12, color: theme.colors.foreground },
}));
