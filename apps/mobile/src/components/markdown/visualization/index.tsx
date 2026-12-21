import { memo, useId, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useAssistantFileLinkEnvironment } from "@/assistant-file-links";
import { getFileNameFromPath } from "@/attachments/utils";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useFetchQuery } from "@/data/query";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import type { MarkdownImageContext } from "../images";
import { visualizationDocument } from "./document";
import type { Visualization } from "./segments";
import { VisualizationViewer } from "./viewer";

const MAX_BYTES = 1024 * 1024;
const CODEX_VISUALIZATIONS = "~/.codex/visualizations";

function previewRoot(path: string, workspaceRoot?: string) {
  // Keep the Host's canonical path and symlink checks scoped to an output directory.
  // Other absolute HTML paths remain explicit file links.
  const target = resolveFilePreviewReadTarget({ path, workspaceRoot });
  if (workspaceRoot && target?.cwd === workspaceRoot) return workspaceRoot;
  return /\/\.codex\/visualizations\/[^/]+\/[^/]+$/.test(path.replaceAll("\\", "/"))
    ? CODEX_VISUALIZATIONS
    : null;
}

export const VisualizationPreview = memo(function VisualizationPreview({
  path,
  title,
  wide,
  client,
  workspaceRoot,
  serverId,
}: Pick<MarkdownImageContext, "client" | "workspaceRoot" | "serverId"> & Visualization) {
  const { theme } = useUnistyles();
  const { onOpenWorkspaceFile } = useAssistantFileLinkEnvironment();
  const occurrence = useId();
  const [height, setHeight] = useState(240);
  const [failedPath, setFailedPath] = useState<string>();
  const cwd = previewRoot(path, workspaceRoot);
  const canPreview = !!client && !!cwd;
  const result = useFetchQuery({
    queryKey: ["assistantVisualization", serverId, workspaceRoot, path, occurrence],
    enabled: canPreview,
    dataShape: "value",
    immutableWhen: () => true,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      if (!client || !cwd) return null;
      const file = await client.readFile(cwd, path, undefined, MAX_BYTES);
      if (file.kind !== "text" || file.size > MAX_BYTES || file.bytes.byteLength > MAX_BYTES)
        return null;
      return new TextDecoder().decode(file.bytes);
    },
  });
  const html = useMemo(
    () => (result.data?.trim() ? visualizationDocument(result.data, theme) : null),
    [result.data, theme],
  );
  const label = title || getFileNameFromPath(path) || path;
  if (canPreview && result.isPending)
    return <LoadingSpinner color={theme.colors.foregroundMuted} />;
  if (!canPreview || !html || failedPath === path) {
    if (!onOpenWorkspaceFile) return <Text selectable>{path}</Text>;
    return (
      <Text
        accessibilityRole="link"
        style={styles.link}
        onPress={() => onOpenWorkspaceFile({ raw: path, path }, "preferred")}
      >
        {label}
      </Text>
    );
  }
  return (
    <View style={styles.frame(height, wide)}>
      <VisualizationViewer
        html={html}
        title={label}
        onContentHeight={setHeight}
        onFailure={() => setFailedPath(path)}
      />
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  frame: (height: number, wide: boolean) => ({
    flexDirection: "row",
    width: "100%",
    maxWidth: wide ? 1024 : 736,
    height,
  }),
  link: { color: theme.colors.link, fontSize: theme.fontSize.content },
}));
