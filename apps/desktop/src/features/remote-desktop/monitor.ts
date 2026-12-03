type CaptureSource = Pick<Electron.DesktopCapturerSource, "id" | "display_id">;
type Monitor = Pick<Electron.Display, "id" | "bounds" | "scaleFactor">;

export function sourceDisplayId(source: CaptureSource, platform: NodeJS.Platform) {
  // Electron's macOS capturer uses CGDirectDisplayID in both APIs. X11 uses an
  // XRandR atom here and PipeWire uses an opaque portal selection token.
  return (
    source.display_id ||
    (platform === "darwin" ? /^screen:(\d+):0$/.exec(source.id)?.[1] : undefined)
  );
}

export function displayForSource<T extends Pick<Electron.Display, "id">>(
  source: CaptureSource,
  sourceCount: number,
  displays: T[],
  platform: NodeJS.Platform,
): T | "needs-frame" | undefined {
  const id = sourceDisplayId(source, platform);
  if (id) {
    const matches = displays.filter(
      (item) => item.id !== -1 && item.id !== -10 && String(item.id) === id,
    );
    return matches.length === 1 ? matches[0] : undefined;
  }
  if (sourceCount === 1 && displays.length === 1) return displays[0];
  // A whole-desktop source or an incomplete display inventory cannot establish
  // one monitor, even if the X11 root image happens to match its dimensions.
  if (source.id === "screen:-1:0" || sourceCount > displays.length) return undefined;
  return "needs-frame";
}

export interface CaptureFrame {
  displaySurface?: string;
  resizeMode?: string;
  width?: number;
  height?: number;
  frameWidth: number;
  frameHeight: number;
}

export function displayForCapture<T extends Monitor>(
  displays: T[],
  frame?: CaptureFrame,
): T | undefined {
  if (!frame || frame.displaySurface !== "monitor" || frame.resizeMode !== "none") return;
  const { width, height } = frame;
  if (
    !width ||
    !height ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width !== frame.frameWidth ||
    height !== frame.frameHeight
  )
    return;

  // Some backends can scale before the track adapter. Reject any other display
  // with compatible proportions, including rounding in DIP and even-sized frames.
  if (
    displays.some(
      ({ id, bounds, scaleFactor }) =>
        id === -1 || id === -10 || bounds.width < 2 || bounds.height < 2 || !(scaleFactor > 0),
    )
  )
    return;
  const possible = displays.filter(
    ({ bounds }) =>
      (width + 2) / (height - 2) >= (bounds.width - 1) / (bounds.height + 1) &&
      (width - 2) / (height + 2) <= (bounds.width + 1) / (bounds.height - 1),
  );
  if (possible.length !== 1) return;
  const [display] = possible;
  const { x, y, width: w, height: h } = display.bounds;
  if (
    Math.round(w * display.scaleFactor) !== width ||
    Math.round(h * display.scaleFactor) !== height
  )
    return;
  // Mirrored or overlapping outputs cannot be addressed independently.
  if (
    displays.some(
      (other) =>
        other !== display &&
        x < other.bounds.x + other.bounds.width &&
        x + w > other.bounds.x &&
        y < other.bounds.y + other.bounds.height &&
        y + h > other.bounds.y,
    )
  )
    return;
  return display;
}
