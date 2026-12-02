export function usagePopoverBounds(
  anchor: Electron.Rectangle,
  area: Electron.Rectangle,
  contentHeight: number,
): Electron.Rectangle {
  const width = Math.min(390, area.width);
  const top = Math.max(area.y, Math.min(anchor.y + anchor.height + 5, area.y + area.height - 1));
  return {
    width,
    height: Math.max(1, Math.min(Math.ceil(contentHeight), area.y + area.height - top - 8)),
    x: Math.max(area.x, Math.min(anchor.x + anchor.width - width, area.x + area.width - width)),
    y: top,
  };
}
