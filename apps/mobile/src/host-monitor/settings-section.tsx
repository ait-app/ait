import { useCallback } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useHostStats } from "./queries";
import { HostMonitorPanel } from "./view";

/**
 * The host's CPU, memory, network and disks in its own settings, read while the page is shown.
 * Phones have no status bar to open them from; a share scoped to projects or workspaces may not
 * read them at all, so it shows nothing.
 */
export function HostMonitorSettingsSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const query = useHostStats(serverId, true, true);
  const refetch = query.refetch;
  const onRetry = useCallback(() => {
    void refetch();
  }, [refetch]);
  if (query.restricted) return null;
  return (
    <SettingsSection title={t("hostMonitor.title")} testID="host-page-monitor">
      <View style={settingsStyles.panel}>
        <HostMonitorPanel
          connected={query.connected}
          supported={query.supported}
          restricted={query.restricted}
          failed={query.isError}
          snapshot={query.data}
          onRetry={onRetry}
        />
      </View>
    </SettingsSection>
  );
}
