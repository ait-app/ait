import { Text, Pressable } from "react-native";
import { useTranslation } from "react-i18next";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import { StyleSheet } from "react-native-unistyles";

export function ArchiveNotice({
  serverId,
  workspaceId,
  at,
}: {
  serverId: string;
  workspaceId: string;
  at: number;
}) {
  const { i18n } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const toast = useToast();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={(e) => {
        e.stopPropagation();
        void client
          ?.workspacePrFollowSet({ workspaceId, cancelArchive: true })
          .catch((error) => toast.error(String(error)));
      }}
    >
      <Text style={ui.warning}>
        {new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ·{" "}
        {i18n.language.startsWith("zh") ? "撤销归档" : "Cancel archive"}
      </Text>
    </Pressable>
  );
}
const ui = StyleSheet.create((theme) => ({
  warning: { fontSize: theme.fontSize.sm, color: theme.colors.statusWarning },
}));
