import { useId, useState } from "react";
import { Modal, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Portal, PortalHost } from "react-native-teleport";
import { StyleSheet } from "react-native-unistyles";
import { FileHtmlPreview } from "@/file-pane/html-preview";
import { useStableEvent } from "@/hooks/use-stable-event";
import { ExpandButton, INITIAL_ZOOM, ViewerToolbar, type ViewerProps } from "./controls";

export function VisualizationViewer({ html, title, onContentHeight, onFailure }: ViewerProps) {
  const host = useId();
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState(INITIAL_ZOOM);
  const close = () => setFullscreen(false);
  // Keep the measurement script in the document, but don't resize the message
  // while the WebView is measuring the wider or zoomed fullscreen layout.
  const measureInline = useStableEvent((height: number) => {
    if (!fullscreen) onContentHeight(height);
  });
  return (
    <>
      {/* Move the live native view. Recreating it loses the document's JS and input state. */}
      <View style={styles.fill}>
        <Portal hostName={fullscreen ? host : undefined} style={styles.fill}>
          <FileHtmlPreview
            html={html}
            title={title}
            onContentHeight={measureInline}
            onFailure={onFailure}
            testID="assistant-visualization"
          />
        </Portal>
      </View>
      <ExpandButton
        onPress={() => {
          setZoom(INITIAL_ZOOM);
          setFullscreen(true);
        }}
      />
      {fullscreen ? (
        <Modal visible animationType="fade" onRequestClose={close}>
          <SafeAreaView style={styles.screen}>
            <ViewerToolbar title={title} zoom={zoom} onZoom={setZoom} onClose={close} />
            <View style={styles.viewport}>
              <PortalHost name={host} style={styles.scaled(zoom / 100)} />
            </View>
          </SafeAreaView>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1 },
  screen: { flex: 1, backgroundColor: theme.colors.background },
  viewport: { flex: 1, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  scaled: (scale: number) => ({
    width: `${100 / scale}%`,
    height: `${100 / scale}%`,
    transform: [{ scale }],
  }),
}));
