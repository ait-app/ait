import { useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AGENT_PROVIDER_DEFINITIONS } from "@ait/protocol/provider-manifest";
import { getProviderIcon } from "@/components/provider-icons";
import { foregroundIconColorMapping } from "@/components/ui/icon-color";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE } from "@/styles/theme";

export function mcpProviderLabel(id: string): string {
  return AGENT_PROVIDER_DEFINITIONS.find((definition) => definition.id === id)?.label ?? id;
}

function Icon({
  provider,
  serverId,
  color,
}: {
  provider: string;
  serverId: string;
  color?: string;
}) {
  const Component = useMemo(() => getProviderIcon(provider, serverId), [provider, serverId]);
  return <Component size={ICON_SIZE.md} color={color ?? ""} />;
}

const ThemedIcon = withUnistyles(Icon);

/** A settings row that turns one CLI on or off. */
export function ProviderSwitchRow({
  provider,
  serverId,
  hint,
  value,
  disabled,
  separated,
  accessibilityLabel,
  onValueChange,
  testID,
}: {
  provider: string;
  serverId: string;
  hint: string | null;
  value: boolean;
  disabled: boolean;
  separated: boolean;
  accessibilityLabel: string;
  onValueChange: (value: boolean) => void;
  testID: string;
}) {
  return (
    <View style={[settingsStyles.row, separated && settingsStyles.rowBorder, styles.row]}>
      <ThemedIcon provider={provider} serverId={serverId} uniProps={foregroundIconColorMapping} />
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{mcpProviderLabel(provider)}</Text>
        {hint ? <Text style={settingsStyles.rowHint}>{hint}</Text> : null}
      </View>
      <Switch
        value={value}
        disabled={disabled}
        accessibilityLabel={accessibilityLabel}
        onValueChange={onValueChange}
        testID={testID}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { gap: theme.spacing[2], minHeight: 56 },
}));
