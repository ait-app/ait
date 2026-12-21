import { Maximize2, X, ZoomIn, ZoomOut } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";

export interface ViewerProps {
  html: string;
  title: string;
  onContentHeight: (height: number) => void;
  onFailure: () => void;
}

export const INITIAL_ZOOM = 125;

export function ExpandButton({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      size="sm"
      style={styles.icon}
      leftIcon={Maximize2}
      accessibilityLabel={t("message.diagram.fullscreen")}
      onPress={onPress}
      testID="visualization-fullscreen"
    />
  );
}

export function ViewerToolbar({
  title,
  zoom,
  onZoom,
  onClose,
}: {
  title: string;
  zoom: number;
  onZoom: (zoom: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.toolbar}>
      <Text style={styles.title} numberOfLines={1}>
        {title}
      </Text>
      <Button
        variant="ghost"
        size="sm"
        style={styles.icon}
        leftIcon={ZoomOut}
        accessibilityLabel={t("message.diagram.zoomOut")}
        disabled={zoom <= 50}
        onPress={() => onZoom(zoom - 25)}
        testID="visualization-zoom-out"
      />
      <Button
        variant="ghost"
        size="sm"
        accessibilityLabel={t("message.diagram.resetZoom")}
        onPress={() => onZoom(100)}
        testID="visualization-zoom-reset"
      >
        {zoom}%
      </Button>
      <Button
        variant="ghost"
        size="sm"
        style={styles.icon}
        leftIcon={ZoomIn}
        accessibilityLabel={t("message.diagram.zoomIn")}
        disabled={zoom >= 200}
        onPress={() => onZoom(zoom + 25)}
        testID="visualization-zoom-in"
      />
      <Button
        variant="ghost"
        size="sm"
        style={styles.icon}
        leftIcon={X}
        accessibilityLabel={t("common.actions.close")}
        onPress={onClose}
        testID="visualization-close"
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  icon: { width: 32, height: 32, padding: 0 },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  title: { flex: 1, fontSize: theme.fontSize.content, color: theme.colors.foreground },
}));
