import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { withUnistyles } from "react-native-unistyles";
import { Monitor } from "lucide-react-native";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { composerPillStyles } from "@/composer/pill-styles";
import { useHosts } from "@/runtime/host-runtime";

export interface DraftComputerUseControl {
  enabled: boolean;
  available: boolean;
  host: string;
  setEnabled: (enabled: boolean) => void;
}

export function useComputerUseHostLabel(serverId: string) {
  return (
    useHosts()
      .find((host) => host.serverId === serverId)
      ?.label?.trim() || serverId
  );
}

const DesktopIcon = withUnistyles(Monitor);

export function ComputerUsePill({ host }: { host: string }) {
  const { t } = useTranslation();
  return (
    <View style={composerPillStyles.body} testID="computer-use-host">
      <DesktopIcon size={14} uniProps={mutedIconColorMapping} />
      <Text numberOfLines={1} style={composerPillStyles.label}>
        {t("workspace.computerUse.pill", { host })}
      </Text>
    </View>
  );
}
