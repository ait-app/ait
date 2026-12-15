import type { ReactNode } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/components/settings";
import { Switch } from "@/components/ui/switch";
import { botStyles as styles } from "./styles";

export function BotSettingsSection({
  enabled,
  disabled,
  onChange,
  children,
}: {
  enabled: boolean;
  disabled: boolean;
  onChange?: (enabled: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <SettingsSection
      title={t("bots.title")}
      flush
      trailing={
        <Switch
          testID="bot-toggle-state"
          accessibilityLabel={t("bots.enable")}
          value={enabled}
          disabled={disabled}
          onValueChange={onChange}
        />
      }
    >
      <View style={styles.content}>{children}</View>
    </SettingsSection>
  );
}
