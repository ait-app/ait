import { useMemo } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { RotateCcw } from "lucide-react-native";
import { Combobox, ComboboxItem, type ComboboxProps } from "@/components/ui/combobox";
import type { DraftMcpServers } from "./managed-mcp";

interface DraftMcpMenuProps extends Pick<ComboboxProps, "anchorRef" | "open" | "onOpenChange"> {
  control: DraftMcpServers;
  disabled: boolean;
  onBack: () => void;
}

export function DraftMcpMenu({ control, disabled, onBack, ...menu }: DraftMcpMenuProps) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const { items, overrides, toggle, reset } = control;
  const servers = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const options = useMemo(() => {
    const rows = items.map(({ id, name, type, available, defaultEnabled }) => ({
      id,
      label: name,
      description: `${type} · ${t(
        !available
          ? "workspace.managedMcp.unsupported"
          : defaultEnabled
            ? "workspace.managedMcp.defaultOn"
            : "workspace.managedMcp.defaultOff",
      )}`,
    }));
    return overrides ? [...rows, { id: "reset", label: t("workspace.managedMcp.reset") }] : rows;
  }, [items, overrides, t]);

  return (
    <Combobox
      {...menu}
      options={options}
      value=""
      desktopPlacement="top-start"
      desktopMinWidth={280}
      searchPlaceholder={t("common.placeholders.search")}
      keepOpenOnSelect
      keepActiveIndexOnOptionsChange
      header={{ title: t("settings.hostSections.mcp"), back: { onPress: onBack } }}
      onSelect={(id) => {
        if (disabled) return;
        if (id === "reset") reset();
        else if (servers.get(id)?.available) toggle(id);
      }}
      renderOption={({ option, active, onPress }) => {
        const item = servers.get(option.id);
        const status = item?.available
          ? t(item.enabled ? "agentControls.features.on" : "agentControls.features.off")
          : option.description;
        return (
          <ComboboxItem
            label={option.label}
            accessibilityLabel={
              status
                ? t("agentControls.features.withValue", { label: option.label, status })
                : option.label
            }
            description={option.description}
            descriptionBelow
            active={active}
            selected={item?.enabled}
            disabled={disabled || item?.available === false}
            leadingSlot={item ? undefined : <RotateCcw size={16} color={theme.colors.foreground} />}
            trailingSlot={
              item?.available ? (
                <Text style={item.enabled ? styles.on : styles.off}>{status}</Text>
              ) : undefined
            }
            onPress={onPress}
            testID={`mcp-server-${option.id}`}
          />
        );
      }}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  on: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  off: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
