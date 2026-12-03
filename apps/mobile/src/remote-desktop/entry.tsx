import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { getIsElectron } from "@/constants/platform";
import { useAppSettings } from "@/hooks/use-settings";
import { useAccountState } from "@/runtime/account-state";
import { useAccountDesktops } from "./account";

function DeviceList() {
  const { t } = useTranslation();
  const router = useRouter();
  const list = useAccountDesktops();
  const devices = list.data?.devices ?? [];
  return (
    <SettingsSection
      title={t("remoteDesktop.title")}
      trailing={
        <Button
          variant="outline"
          size="sm"
          disabled={list.isFetching}
          onPress={() => void list.refetch()}
        >
          {t("onlineService.refresh")}
        </Button>
      }
    >
      <SettingsCard>
        {devices.map(({ nodeId, displayName }) => (
          <SettingsRow key={nodeId} label={displayName}>
            <Button
              variant="outline"
              size="sm"
              onPress={() => router.push(`/desktop/${encodeURIComponent(nodeId)}`)}
            >
              {t("remoteDesktop.open")}
            </Button>
          </SettingsRow>
        ))}
        {devices.length === 0 ? (
          <SettingsRow
            label={t(
              list.isLoading
                ? "remoteDesktop.loading"
                : list.isError
                  ? "remoteDesktop.unavailable"
                  : "remoteDesktop.noDevices",
            )}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

export function DesktopEntry() {
  const { settings } = useAppSettings();
  const status = useAccountState((state) => state.status);
  return getIsElectron() && settings.experimentalFeatures && status === "online" ? (
    <DeviceList />
  ) : null;
}
