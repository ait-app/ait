import type { DesktopViewerProps } from "./session";

// Native clients currently link to this route only via an external deep link.
// Metro selects viewer.web.tsx for the browser and Electron.
export function DesktopViewer(_props: DesktopViewerProps) {
  return null;
}
