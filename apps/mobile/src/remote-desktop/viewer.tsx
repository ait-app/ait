import type { DesktopViewerProps } from "./session";

// The desktop renderer uses viewer.web.tsx. Mobile has no remote desktop viewer.
export function DesktopViewer(_props: DesktopViewerProps) {
  return null;
}
