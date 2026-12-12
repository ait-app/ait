import { getFeatureIconColor } from "./utils";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronRight, Monitor, Plug, Settings2, Terminal } from "lucide-react-native";
import type { AgentFeature } from "@ait/protocol/agent-types";
import { isPresetOwnedFeature } from "@/agent-controls/model-presets";
import { getAgentFeatureIcon } from "@/agent-controls/icons";
import { presentFeature, presentFeatureCommand } from "@/agent-controls/feature-menu-labels";
import { AgentControlTrigger } from "./control";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import type { AutocompleteOption } from "@/components/ui/autocomplete";
import { useAgentAutocomplete, type AgentAutocompleteOption } from "@/hooks/use-agent-autocomplete";
import type { DraftCommandConfig } from "@/hooks/use-agent-commands-query";
import type { DraftComputerUseControl } from "@/composer/computer-use";
import type { DraftMcpServers } from "@/composer/draft/managed-mcp";
import { DraftMcpMenu } from "@/composer/draft/managed-mcp-menu";

interface FeatureCommandsContextValue {
  computerUse?: DraftComputerUseControl;
  managedMcp?: DraftMcpServers;
  serverId: string;
  agentId: string;
  draftConfig?: DraftCommandConfig;
  setUserInput: (text: string) => void;
}

const FeatureCommandsContext = createContext<FeatureCommandsContextValue | null>(null);
export const ComposerFeatureCommandsProvider = FeatureCommandsContext.Provider;

interface FeaturesControlProps {
  provider?: string;
  features?: AgentFeature[];
  onSetFeature?: (id: string, value: unknown) => void;
  disabled?: boolean;
  onClose?: () => void;
  surface?: "toolbar" | "sheet";
}

export function AgentFeaturesControl({ onClose, ...props }: FeaturesControlProps) {
  const context = useContext(FeatureCommandsContext);
  const [open, setOpen] = useState(false);
  const changeOpen = useCallback(
    (next: boolean) => {
      setOpen(next);
      if (!next) onClose?.();
    },
    [onClose],
  );
  const menuProps = { ...props, open, changeOpen };
  return context ? (
    <ConnectedFeaturesMenu {...menuProps} context={context} />
  ) : (
    <FeaturesMenu {...menuProps} />
  );
}

interface FeaturesMenuProps extends FeaturesControlProps {
  open: boolean;
  changeOpen: (open: boolean) => void;
  commands?: AgentAutocompleteOption[];
  onSelectCommand?: (option: AutocompleteOption) => void;
  computerUse?: DraftComputerUseControl;
  managedMcp?: DraftMcpServers;
  commandStatus?: string;
}

function ConnectedFeaturesMenu({
  context,
  ...props
}: FeaturesMenuProps & { context: FeatureCommandsContextValue }) {
  // Reuse the slash menu's catalog, ownership checks and BTW routing. Commands are inserted
  // for the user to submit; opening this menu never executes a command or archives a session.
  const commands = useAgentAutocomplete({
    ...context,
    userInput: props.open ? "/" : "",
    cursorIndex: props.open ? 1 : 0,
    canExecuteClientSlashCommand: false,
  });
  return (
    <FeaturesMenu
      {...props}
      computerUse={context.computerUse}
      managedMcp={context.managedMcp}
      commands={commands.options}
      onSelectCommand={commands.onSelectOption}
      commandStatus={
        commands.errorMessage ?? (commands.isLoading ? commands.loadingText : undefined)
      }
    />
  );
}

function FeaturesMenu({
  provider,
  features,
  onSetFeature,
  disabled = false,
  surface = "toolbar",
  open,
  changeOpen,
  computerUse,
  managedMcp,
  commands = [],
  onSelectCommand,
  commandStatus,
}: FeaturesMenuProps) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const anchorRef = useRef<View>(null);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const availableFeatures = useMemo(
    () => (features ?? []).filter((feature) => !isPresetOwnedFeature(feature.id)),
    [features],
  );
  const selectedFeature = availableFeatures.find(
    (feature) => `feature:${feature.id}` === selectedFeatureId,
  );
  const options = useMemo<ComboboxOption[]>(() => {
    if (selectedFeature?.type === "select") return selectedFeature.options;
    return [
      ...(managedMcp
        ? [
            {
              id: "mcp-servers",
              label: t("settings.hostSections.mcp"),
              description: t("workspace.managedMcp.hint"),
              searchTerms: managedMcp.items.map((item) => item.name),
            },
          ]
        : []),
      ...(computerUse
        ? [
            {
              id: "computer-use",
              label: t("workspace.computerUse.label"),
              description: t(
                computerUse.available
                  ? "workspace.computerUse.hint"
                  : "workspace.computerUse.unavailable",
                { host: computerUse.host },
              ),
            },
          ]
        : []),
      ...availableFeatures.map((feature) => ({
        id: `feature:${feature.id}`,
        ...presentFeature(feature, provider, t),
      })),
      ...commands.flatMap((command) => {
        const presentation = presentFeatureCommand(command, provider, t);
        return presentation ? [{ id: `command:${command.id}`, ...presentation }] : [];
      }),
    ];
  }, [availableFeatures, commands, computerUse, managedMcp, provider, selectedFeature, t]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setSelectedFeatureId(null);
      changeOpen(next);
    },
    [changeOpen],
  );
  const handleSelect = useCallback(
    (id: string) => {
      if (disabled) return;
      if (selectedFeature?.type === "select") {
        onSetFeature?.(selectedFeature.id, id);
        setSelectedFeatureId(null);
        return;
      }
      if (id === "mcp-servers" && managedMcp) {
        setSelectedFeatureId(id);
        return;
      }
      if (id === "computer-use" && computerUse) {
        if (computerUse.available) computerUse.setEnabled(!computerUse.enabled);
        return;
      }
      const feature = availableFeatures.find((item) => id === `feature:${item.id}`);
      if (feature) {
        if (!onSetFeature) return;
        if (feature.type === "toggle") onSetFeature(feature.id, !feature.value);
        else setSelectedFeatureId(id);
        return;
      }
      const command = commands.find((item) => id === `command:${item.id}`);
      if (command) {
        onSelectCommand?.(command);
        handleOpenChange(false);
      }
    },
    [
      availableFeatures,
      commands,
      computerUse,
      managedMcp,
      disabled,
      handleOpenChange,
      onSelectCommand,
      onSetFeature,
      selectedFeature,
    ],
  );
  const renderOption = useCallback(
    ({
      option,
      selected,
      active,
      onPress,
    }: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => {
      const feature = availableFeatures.find((item) => option.id === `feature:${item.id}`);
      if (option.id === "mcp-servers" && managedMcp && !selectedFeature) {
        return (
          <ComboboxItem
            label={option.label}
            description={option.description}
            descriptionBelow
            active={active}
            disabled={disabled}
            onPress={onPress}
            leadingSlot={<Plug size={16} color={theme.colors.foreground} />}
            trailingSlot={
              <View style={styles.value}>
                <Text style={styles.valueText}>
                  {managedMcp.items.filter((item) => item.enabled).length}/{managedMcp.items.length}
                </Text>
                <ChevronRight size={16} color={theme.colors.foregroundMuted} />
              </View>
            }
            testID="mcp-servers"
          />
        );
      }
      if (option.id === "computer-use" && computerUse) {
        return (
          <ComboboxItem
            label={option.label}
            description={option.description}
            descriptionBelow
            selected={computerUse.enabled}
            disabled={disabled || !computerUse.available}
            active={active}
            onPress={onPress}
            leadingSlot={<Monitor size={16} color={theme.colors.foreground} />}
            testID="computer-use"
          />
        );
      }
      const Icon = feature ? getAgentFeatureIcon(feature.icon, feature.id) : Terminal;
      const value =
        feature?.type === "select"
          ? feature.options.find((item) => item.id === feature.value)?.label
          : undefined;
      return (
        <ComboboxItem
          label={option.label}
          description={option.description}
          selected={feature?.type === "toggle" ? feature.value : selected}
          active={active}
          onPress={onPress}
          disabled={disabled || Boolean(feature && !onSetFeature)}
          leadingSlot={
            <Icon
              size={16}
              color={feature ? getFeatureIconColor(feature, theme.colors) : theme.colors.foreground}
            />
          }
          trailingSlot={
            feature?.type === "select" ? (
              <View style={styles.value}>
                <Text numberOfLines={1} style={styles.valueText}>
                  {value}
                </Text>
                <ChevronRight size={16} color={theme.colors.foregroundMuted} />
              </View>
            ) : undefined
          }
          testID={feature ? `agent-feature-${feature.id}` : option.id}
        />
      );
    },
    [
      availableFeatures,
      computerUse,
      disabled,
      managedMcp,
      onSetFeature,
      selectedFeature,
      theme.colors,
    ],
  );

  if (!availableFeatures.length && !onSelectCommand) return null;
  return (
    <>
      <AgentControlTrigger
        ref={anchorRef}
        icon={Settings2}
        surface={surface}
        label={t("agentControls.features.title")}
        value={
          surface === "sheet"
            ? availableFeatures
                .filter((feature) => feature.type === "toggle" && feature.value)
                .map((feature) => presentFeature(feature, provider, t).label)
                .join(", ")
            : undefined
        }
        showToolbarLabel={false}
        open={open}
        disabled={disabled}
        onPress={() => handleOpenChange(!open)}
        accessibilityLabel={t("agentControls.features.open")}
        testID="agent-controls-features"
      />
      {selectedFeatureId === "mcp-servers" && managedMcp ? (
        <DraftMcpMenu
          control={managedMcp}
          disabled={disabled}
          open={open}
          onOpenChange={handleOpenChange}
          onBack={() => setSelectedFeatureId(null)}
          anchorRef={anchorRef}
        />
      ) : (
        <Combobox
          key={selectedFeatureId ?? "features"}
          options={options}
          value={selectedFeature?.type === "select" ? (selectedFeature.value ?? "") : ""}
          onSelect={handleSelect}
          open={open}
          onOpenChange={handleOpenChange}
          anchorRef={anchorRef}
          desktopPlacement="top-start"
          desktopMinWidth={260}
          searchPlaceholder={t("agentControls.features.searchPlaceholder")}
          keepOpenOnSelect
          renderOption={renderOption}
          header={
            selectedFeature
              ? {
                  title: presentFeature(selectedFeature, provider, t).label,
                  back: { onPress: () => setSelectedFeatureId(null) },
                }
              : undefined
          }
          footer={commandStatus ? <Text style={styles.status}>{commandStatus}</Text> : undefined}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  value: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2], maxWidth: 160 },
  valueText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base, flexShrink: 1 },
  status: {
    color: theme.colors.foregroundMuted,
    padding: theme.spacing[3],
    fontSize: theme.fontSize.sm,
  },
}));
