export type WorkspaceTabCloseButtonPolicy = "all";

export interface WorkspaceTabLayoutMetrics {
  rowHorizontalInset: number;
  actionsReservedWidth: number;
  rowPaddingHorizontal: number;
  tabGap: number;
  minTabWidth: number;
  maxTabWidth: number;
  tabIconWidth: number;
  tabContentGap: number;
  tabHorizontalPadding: number;
  closeButtonWidth: number;
}

export interface WorkspaceTabLayoutInput {
  viewportWidth: number;
  tabLabelWidths: number[];
  metrics: WorkspaceTabLayoutMetrics;
}

export interface WorkspaceTabLayoutItem {
  width: number;
  showLabel: boolean;
}

export interface WorkspaceTabLayoutResult {
  items: WorkspaceTabLayoutItem[];
  closeButtonPolicy: WorkspaceTabCloseButtonPolicy;
  requiresHorizontalScrollFallback: boolean;
}

export function retainWorkspaceTabMeasuredWidth(
  currentWidth: number,
  measuredWidth: number,
): number {
  return measuredWidth > 0 ? measuredWidth : currentWidth;
}

export function computeWorkspaceTabLayout(
  input: WorkspaceTabLayoutInput,
): WorkspaceTabLayoutResult {
  const tabCount = input.tabLabelWidths.length;
  if (tabCount === 0) {
    return {
      items: [],
      closeButtonPolicy: "all",
      requiresHorizontalScrollFallback: false,
    };
  }

  const availableWidth = Math.max(
    0,
    input.viewportWidth - input.metrics.rowHorizontalInset * 2 - input.metrics.actionsReservedWidth,
  );
  // Each tab slot has half the gap on both sides, including the outermost slots.
  const rowOverhead = input.metrics.rowPaddingHorizontal * 2 + tabCount * input.metrics.tabGap;
  const availableTabsWidth = Math.max(0, Math.floor(availableWidth - rowOverhead));
  const tabChromeWidth =
    input.metrics.tabIconWidth +
    input.metrics.tabContentGap +
    input.metrics.tabHorizontalPadding * 2 +
    input.metrics.closeButtonWidth;
  const naturalWidths = input.tabLabelWidths.map((labelWidth) =>
    Math.min(tabChromeWidth + labelWidth, input.metrics.maxTabWidth),
  );
  // The minimum is how far a long title may be cut. A title that fits in less keeps its own width:
  // it is neither padded out to the minimum nor shrunk.
  const floorWidths = naturalWidths.map((width) => Math.min(width, input.metrics.minTabWidth));
  const naturalTotalWidth = naturalWidths.reduce((total, width) => total + width, 0);
  const floorTotalWidth = floorWidths.reduce((total, width) => total + width, 0);
  const requiresHorizontalScrollFallback = availableTabsWidth < floorTotalWidth;

  let resolvedWidths = naturalWidths;
  if (requiresHorizontalScrollFallback) {
    resolvedWidths = floorWidths;
  } else if (naturalTotalWidth > availableTabsWidth) {
    const widthToRemove = naturalTotalWidth - availableTabsWidth;
    const shrinkCapacity = naturalTotalWidth - floorTotalWidth;
    const shrinkRatio = widthToRemove / shrinkCapacity;
    resolvedWidths = naturalWidths.map(
      (width, index) => width - (width - floorWidths[index]) * shrinkRatio,
    );
  }

  // Round shared edges so fractional pixels don't accumulate across a crowded row.
  let edge = 0;
  return {
    items: resolvedWidths.map((resolvedWidth) => {
      const start = Math.round(edge);
      edge += resolvedWidth;
      const width = Math.round(edge) - start;
      return { width, showLabel: width > tabChromeWidth };
    }),
    closeButtonPolicy: "all",
    requiresHorizontalScrollFallback,
  };
}
