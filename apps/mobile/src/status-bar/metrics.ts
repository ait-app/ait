import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useHasFinePointer } from "@/hooks/use-fine-pointer";

/** One row of the bar under a fine pointer: every item is this tall. */
export const BAR_HEIGHT = 28;
/** The row under a touch pointer, so each item stays a comfortable target. */
export const BAR_HEIGHT_COARSE = 36;
/** The hairline along the bar's top edge, counted in its height. */
export const BAR_BORDER_WIDTH = 1;

/**
 * The bar's height, which anything lined up with it shares: the desktop sidebar footer beside
 * it is exactly this tall so their top borders run as one line along the window bottom.
 */
export interface StatusBarMetrics {
  coarse: boolean;
  /** The height of one row of items, without the border. */
  rowHeight: number;
  /** The row and top border, excluding the system navigation inset. */
  height: number;
}

export function resolveStatusBarMetrics(coarse: boolean): StatusBarMetrics {
  const rowHeight = coarse ? BAR_HEIGHT_COARSE : BAR_HEIGHT;
  return { coarse, rowHeight, height: rowHeight + BAR_BORDER_WIDTH };
}

/** The touch row already has space below its icons. Reuse at most 8 dp of it,
 * while keeping at least two thirds of the reported bottom inset below the row. */
export function resolveStatusBarBottomPadding(coarse: boolean, bottom: number): number {
  return coarse ? bottom - Math.min(8, Math.floor(bottom / 3)) : bottom;
}

export function useStatusBarMetrics() {
  const metrics = resolveStatusBarMetrics(!useHasFinePointer());
  const { bottom } = useSafeAreaInsets();
  const paddingBottom = resolveStatusBarBottomPadding(metrics.coarse, bottom);
  const height = metrics.height + paddingBottom;
  return {
    ...metrics,
    frameStyle: { height, paddingBottom },
    // Keyboard shift already subtracts the full system inset.
    keyboardClearance: height - bottom,
  };
}
