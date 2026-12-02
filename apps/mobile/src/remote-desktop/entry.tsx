import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import { useAppSettings } from "@/hooks/use-settings";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import type { HostProfile } from "@/types/host-connection";

export function DesktopEntry({
  host,
  onOpen,
}: {
  host: Pick<HostProfile, "label" | "serverId">;
  onOpen: (route: `/h/${string}/desktop`) => void;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const connected = useHostRuntimeIsConnected(host.serverId);
  const supported = useHostFeature(host.serverId, "remoteDesktop");
  if (!isWeb || !settings.experimentalFeatures) return null;
  return (
    <SettingsSection title={t("remoteDesktop.title")}>
      <SettingsCard>
        <SettingsRow
          label={host.label}
          hint={t(
            !connected
              ? "remoteDesktop.offline"
              : supported
                ? "remoteDesktop.consent"
                : "remoteDesktop.unsupported",
          )}
        >
          <Button
            variant="outline"
            size="sm"
            disabled={!connected || !supported}
            onPress={() => onOpen(`/h/${encodeURIComponent(host.serverId)}/desktop`)}
            testID="open-host-desktop"
          >
            {t("remoteDesktop.open")}
          </Button>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
