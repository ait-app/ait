import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MenuHeader } from "@/components/headers/menu-header";
import { getIsElectron } from "@/constants/platform";
import { useAppSettings } from "@/hooks/use-settings";
import { useAccountState } from "@/runtime/account-state";
import { accountDesktopClient, useAccountDesktops } from "./account";
import { DesktopViewer } from "./viewer";

function DeviceScreen({ nodeId }: { nodeId: string }) {
  const { t } = useTranslation();
  const list = useAccountDesktops();
  const device = list.data?.devices.find((item) => item.nodeId === nodeId);
  const client = useMemo(() => accountDesktopClient(nodeId), [nodeId]);
  return (
    <View style={styles.screen}>
      <MenuHeader
        title={
          device ? `${t("remoteDesktop.title")} · ${device.displayName}` : t("remoteDesktop.title")
        }
      />
      {device ? (
        <DesktopViewer nodeId={nodeId} client={client} />
      ) : (
        <Text style={styles.notice}>
          {t(list.isLoading ? "remoteDesktop.loading" : "remoteDesktop.unavailable")}
        </Text>
      )}
    </View>
  );
}

export function DesktopScreen({ nodeId }: { nodeId: string }) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const { status, center, accountId } = useAccountState();
  if (getIsElectron() && settings.experimentalFeatures && status === "online") {
    return <DeviceScreen key={JSON.stringify([center, accountId, nodeId])} nodeId={nodeId} />;
  }
  return (
    <View style={styles.screen}>
      <MenuHeader title={t("remoteDesktop.title")} />
      <Text style={styles.notice}>
        {t(
          !getIsElectron()
            ? "remoteDesktop.desktopRequired"
            : !settings.experimentalFeatures
              ? "remoteDesktop.disabled"
              : "remoteDesktop.restricted",
        )}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  notice: { padding: theme.spacing[4], color: theme.colors.foregroundMuted },
}));
