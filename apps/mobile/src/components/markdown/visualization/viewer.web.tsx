import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useUnistyles } from "react-native-unistyles";
import { FileHtmlPreview } from "@/file-pane/html-preview";
import { useGlobalWebOverlayLayer, useWebOverlayRegistration } from "@/lib/overlay-root";
import { ExpandButton, INITIAL_ZOOM, ViewerToolbar, type ViewerProps } from "./controls";

export function VisualizationViewer({ html, title, onContentHeight }: ViewerProps) {
  const { theme } = useUnistyles();
  const dialog = useRef<HTMLDialogElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState(INITIAL_ZOOM);
  const [expandedHeight, setExpandedHeight] = useState<number>();
  const layer = useGlobalWebOverlayLayer("modal", fullscreen);
  const setScope = useWebOverlayRegistration({
    active: fullscreen,
    layer,
    manageFocus: false, // The modal dialog owns focus, including the iframe.
    onKeyDown: (event) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      dialog.current?.close();
      return true;
    },
  });

  // Promote the same element to the top layer. Moving an iframe into a portal
  // reloads its document and loses the user's current scene and form values.
  useLayoutEffect(() => {
    // Wait for the toolbar so the first focus target is outside the sandbox.
    if (fullscreen) dialog.current?.showModal();
  }, [fullscreen]);

  function expand() {
    setZoom(INITIAL_ZOOM);
    setExpandedHeight(undefined);
    setFullscreen(true);
  }

  return (
    <>
      <dialog
        ref={dialog}
        aria-label={title}
        onClose={() => setFullscreen(false)}
        style={fullscreen ? { ...expanded, background: theme.colors.background } : inline}
      >
        <div ref={setScope} style={column}>
          {fullscreen ? (
            <ViewerToolbar
              title={title}
              zoom={zoom}
              onZoom={setZoom}
              onClose={() => dialog.current?.close()}
            />
          ) : null}
          <div
            style={
              fullscreen
                ? { ...column, zoom: zoom / 100, margin: "auto 2%", maxHeight: expandedHeight }
                : column
            }
          >
            <FileHtmlPreview
              html={html}
              title={title}
              testID="assistant-visualization"
              onContentHeight={fullscreen ? setExpandedHeight : onContentHeight}
            />
          </div>
        </div>
      </dialog>
      <ExpandButton onPress={expand} />
    </>
  );
}

const column: CSSProperties = { display: "flex", flexDirection: "column", minHeight: 0, flex: 1 };
const inline: CSSProperties = {
  ...column,
  position: "relative",
  height: "100%",
  background: "transparent",
  padding: 0,
  margin: 0,
  border: 0,
  minWidth: 0,
};
const expanded: CSSProperties = {
  ...inline,
  position: "fixed",
  inset: 0,
  width: "100%",
  maxWidth: "none",
  maxHeight: "none",
  overflow: "hidden",
  padding:
    "env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)",
};
