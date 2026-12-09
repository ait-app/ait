import type { StyleProp, ViewStyle } from "react-native";

export const COMBOBOX_DESKTOP_MAX_HEIGHT = 400;

export interface DesktopFrameStyleInput {
  desktopMinWidth: number | undefined;
  desktopLockWidth: boolean;
  referenceWidth: number | null;
  desktopPositionStyle: StyleProp<ViewStyle>;
  shouldHideDesktopContent: boolean;
  availableHeight: number | undefined;
  nativePopover?: boolean;
  availableWidth?: number;
}

export function buildDesktopFrameStyle(input: DesktopFrameStyleInput): StyleProp<ViewStyle> {
  const {
    desktopMinWidth,
    desktopLockWidth,
    referenceWidth,
    desktopPositionStyle,
    shouldHideDesktopContent,
    availableHeight,
  } = input;
  const hiddenStyle = shouldHideDesktopContent ? { opacity: 0 } : null;
  const availableHeightStyle =
    typeof availableHeight === "number"
      ? { maxHeight: Math.min(availableHeight, COMBOBOX_DESKTOP_MAX_HEIGHT) }
      : null;
  const availableWidth = Math.max(0, input.availableWidth ?? Number.POSITIVE_INFINITY);
  const floor = Math.min(Math.max(desktopMinWidth ?? 0, referenceWidth ?? 200), availableWidth);
  // Native flex rows do not provide an intrinsic popover width. In particular,
  // a short badge anchor must not collapse the search field and option labels.
  const nativeWidth = Math.min(
    Math.max(desktopMinWidth ?? 240, referenceWidth ?? 0),
    availableWidth,
  );
  const widthStyle = input.nativePopover
    ? { width: nativeWidth, minWidth: nativeWidth, maxWidth: nativeWidth }
    : desktopLockWidth
      ? { width: floor, minWidth: floor, maxWidth: floor }
      : { minWidth: floor, maxWidth: Math.min(Math.max(400, floor), availableWidth) };
  return [
    {
      position: "absolute" as const,
      ...widthStyle,
    },
    desktopPositionStyle,
    hiddenStyle,
    availableHeightStyle,
  ];
}
