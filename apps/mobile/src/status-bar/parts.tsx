import { createContext, useContext, type ReactNode } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { DropdownMenuTrigger, type DropdownMenuTriggerProps } from "@/components/ui/dropdown-menu";
import { BAR_HEIGHT, BAR_HEIGHT_COARSE } from "./metrics";

/** The bar is taller under a touch pointer, so each item stays a comfortable target. */
export const StatusBarCoarseContext = createContext(false);

export type StatusBarZone = "left" | "right";

export type CardTone = "warning" | "danger";

export interface CardLine {
  text: string;
  /** Only the line that describes a problem takes that problem's colour. */
  tone?: CardTone | null;
}

/** A hover card's three parts: the conclusion, the details, and what a click does. */
export function StatusBarCard({
  headline,
  lines = [],
  action,
}: {
  headline: string;
  lines?: readonly (CardLine | null | false)[];
  action?: string | null;
}) {
  const shown = lines.filter((line): line is CardLine => Boolean(line));
  return (
    <>
      <Text style={styles.headline}>{headline}</Text>
      {shown.map((line, index) => (
        <Text key={index} style={[styles.line, toneStyle(line.tone)]}>
          {line.text}
        </Text>
      ))}
      {action ? (
        <View style={styles.action}>
          <Text style={styles.line}>{action}</Text>
        </View>
      ) : null}
    </>
  );
}

function toneStyle(tone: CardTone | null | undefined) {
  if (tone === "danger") return styles.toneDanger;
  if (tone === "warning") return styles.toneWarning;
  return null;
}

type ItemStyleState = { hovered?: boolean; open?: boolean };

interface StatusBarItemProps {
  /** Names the item's test IDs: `status-bar-<id>` and its card `status-bar-card-<id>`. */
  id: string;
  zone: StatusBarZone;
  accessibilityLabel: string;
  onPress?: () => void;
  /** The card itself is this item's click action. */
  openCardOnClick?: boolean;
  /** Gives up width before anything else, ellipsizing its text. */
  shrink?: boolean;
  /** Renders as the trigger of the enclosing `DropdownMenu`, which anchors to it. */
  menuTrigger?: boolean;
  /** Keeps the card closed, as while the item's own menu is open. */
  cardDisabled?: boolean;
  content: ReactNode;
  children: ReactNode;
}

/**
 * One icon-and-number item. Its card opens above it after a short rest and aligns to the side
 * of the bar it sits on, so it never leaves the window.
 */
export function StatusBarItem({
  id,
  zone,
  accessibilityLabel,
  onPress,
  openCardOnClick,
  shrink = false,
  menuTrigger = false,
  cardDisabled = false,
  content,
  children,
}: StatusBarItemProps) {
  const coarse = useContext(StatusBarCoarseContext);
  const itemStyle = ({ hovered, open }: ItemStyleState) => [
    styles.item,
    coarse && styles.itemCoarse,
    shrink && styles.itemShrink,
    (hovered || open) && styles.itemActive,
  ];
  const testID = `status-bar-${id}`;
  const pressable = menuTrigger ? (
    <DropdownMenuTrigger
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      style={itemStyle as DropdownMenuTriggerProps["style"]}
    >
      {children}
    </DropdownMenuTrigger>
  ) : (
    <Pressable
      testID={testID}
      accessibilityRole={onPress || openCardOnClick ? "button" : undefined}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={itemStyle as (state: PressableStateCallbackType) => ReturnType<typeof itemStyle>}
    >
      {children}
    </Pressable>
  );
  return (
    <View style={shrink ? styles.slotShrink : styles.slot}>
      <HoverCard openDelayMs={400} openOnClick={openCardOnClick} canOpen={() => !cardDisabled}>
        <HoverCardTrigger>{pressable}</HoverCardTrigger>
        <HoverCardContent
          placement="top"
          align={zone === "left" ? "start" : "end"}
          offset={6}
          testID={`status-bar-card-${id}`}
          style={styles.card}
        >
          {content}
        </HoverCardContent>
      </HoverCard>
    </View>
  );
}

export function StatusBarSeparator() {
  return <View style={styles.separator} />;
}

export function StatusBarValue({
  children,
  tone,
  muted = false,
  strong = false,
  testID,
}: {
  children: ReactNode;
  tone?: CardTone | null;
  muted?: boolean;
  strong?: boolean;
  testID?: string;
}) {
  return (
    <Text
      numberOfLines={1}
      testID={testID}
      style={[
        styles.value,
        strong && styles.valueStrong,
        muted && styles.valueMuted,
        toneStyle(tone),
      ]}
    >
      {children}
    </Text>
  );
}

export const ICON_SIZE = 13;
/** Floor for shrinkable items (padding + icon + gap + truncated label) so they never collapse. */
export const SHRINK_MIN_WIDTH = 72;

const styles = StyleSheet.create((theme) => ({
  slot: { flexShrink: 0 },
  slotShrink: { flexShrink: 1, minWidth: SHRINK_MIN_WIDTH, overflow: "hidden" },
  item: {
    height: BAR_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    userSelect: "none",
  },
  itemCoarse: { height: BAR_HEIGHT_COARSE },
  itemShrink: { minWidth: 0, overflow: "hidden" },
  itemActive: { backgroundColor: theme.colors.surfaceSidebarHover },
  value: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  valueMuted: { color: theme.colors.foregroundMuted },
  valueStrong: { fontWeight: theme.fontWeight.medium },
  separator: {
    width: 1,
    height: 12,
    marginHorizontal: 4,
    flexShrink: 0,
    backgroundColor: theme.colors.borderAccent,
  },
  card: {
    maxWidth: 360,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    gap: 2,
  },
  headline: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 18,
  },
  line: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  action: {
    marginTop: theme.spacing[1.5],
    paddingTop: theme.spacing[1.5],
    borderTopWidth: 1,
    borderColor: theme.colors.border,
  },
  toneWarning: { color: theme.colors.statusWarning },
  toneDanger: { color: theme.colors.statusDanger },
}));
