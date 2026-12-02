import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MenuHeader } from "@/components/headers/menu-header";
import { isWeb } from "@/constants/platform";
import { useAppSettings } from "@/hooks/use-settings";
import {
  isSharedResourceHost,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHosts,
} from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { DesktopViewer } from "./viewer";

export function DesktopScreen({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const host = useHosts().find((host) => host.serverId === serverId);
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "remoteDesktop");
  const eligible = host && !isSharedResourceHost(host);
  return (
    <View style={styles.screen}>
      <MenuHeader title={`${t("remoteDesktop.title")} · ${host?.label ?? serverId}`} />
      {!settings.experimentalFeatures ? (
        <Text style={styles.notice}>{t("remoteDesktop.disabled")}</Text>
      ) : isWeb && eligible && client && connected && supported ? (
        <DesktopViewer serverId={serverId} client={client} />
      ) : (
        <Text style={styles.notice}>
          {t(
            !isWeb
              ? "remoteDesktop.browser"
              : !eligible
                ? "remoteDesktop.restricted"
                : !connected
                  ? "remoteDesktop.offline"
                  : "remoteDesktop.unsupported",
          )}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  notice: { padding: theme.spacing[4], color: theme.colors.foregroundMuted },
}));
