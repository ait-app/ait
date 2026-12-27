import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { router } from "expo-router";
import { Lock } from "lucide-react-native";
import { View, Text, Keyboard, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import { AgentFeaturesControl } from "./features-menu";
import {
  getAgentFeatureIcon,
  getAgentFeatureValueIcon,
  ThinkingIcon,
} from "@/agent-controls/icons";
import { formatAgentFeatureLabel, formatThinkingOptionLabel } from "@/agent-controls/labels";
import { readOrchestrationRuntimeInfo } from "@/agent-controls/orchestration";
import { usePresetPermissionDenied } from "@/agent-controls/preset-permission";
import {
  CombinedModelSelector,
  type ModelPickerFooterState,
} from "@/components/combined-model-selector";
import {
  buildProviderSelectorProviders,
  buildSelectableProviderSelectorProviders,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { filterSelectableModels, findModelByReference } from "@/provider-selection/model-catalog";
import { useSessionStore } from "@/stores/session-store";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { resolveProviderDefinition } from "@/utils/provider-definitions";
import { mergeProviderPreferences, useFormPreferences } from "@/hooks/use-form-preferences";
import {
  Combobox,
  ComboboxItem,
  type ComboboxOption,
  type ComboboxProps,
} from "@/components/ui/combobox";
import {
  AgentModeControl,
  useLiveAgentModeControl,
  type AgentModeControlValue,
} from "@/composer/agent-controls/mode-control";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type {
  AgentFeature,
  AgentMode,
  AgentModelDefinition,
  AgentOrchestrationConfiguration,
  AgentProvider,
} from "@ait/protocol/agent-types";
import type { AgentProviderDefinition } from "@ait/protocol/provider-manifest";
import {
  getFeatureIconColor,
  getFeatureTooltip,
  getAgentControlHintKey,
  resolveAgentModelSelection,
} from "@/composer/agent-controls/utils";
import { useIsCompactFormFactor } from "@/constants/layout";
import { readMeasuredWidth } from "@/hooks/use-container-width";
import { useToast } from "@/contexts/toast-context";
import { showProviderNoticeToast } from "@/utils/provider-notice-toast";
import { showConfigRequestError, useConfigMutationGate } from "@/agent-controls/config-mutation";
import { useAgentPresetContext } from "@/agent-controls/preset-context";
import {
  useAgentControlCommandCenterActions,
  type AgentControlCommandCenterSource,
} from "@/command-center/agent-control-registration";
import { useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { isNative } from "@/constants/platform";
import {
  resolveComposerControlDensity,
  resolveComposerControlPresentation,
  resolveComposerToolbarGlyphSize,
  type ComposerControlDensity,
  type ComposerControlPresentation,
} from "@/composer/agent-controls/layout";
import { ComposerControlLayoutProvider } from "@/composer/agent-controls/layout-context";
import { AgentControlTrigger } from "@/composer/agent-controls/control";
import { SpeedToggle } from "@/composer/agent-controls/speed-toggle";
import { SPEED_FEATURE_ID } from "@/agent-controls/policy";
import { modelPickAwaitsThinking } from "@/composer/agent-controls/model-pick-thinking";
import { CompactModelSheet } from "@/composer/agent-controls/model-sheet";
import { ThinkingFooter } from "@/composer/agent-controls/thinking-footer";
import {
  useAgentProfilePicker,
  type AgentProfileApplyTarget,
  type AgentProfilePicker,
  type DraftAgentProfileControls,
} from "@/agent-profiles";
import { isPresetOwnedFeature, type ModelPresetControls } from "@/agent-controls/model-presets";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

interface AgentControlOption {
  id: string;
  label: string;
}

type AgentControlSelector = "thinking" | `feature-${string}`;

const EMPTY_AGENT_PROVIDER_DEFINITIONS: AgentProviderDefinition[] = [];

interface ControlledAgentControlsProps {
  provider: string;
  selectedModelId?: string;
  fixedModel?: ReactElement;
  onSelectModel?: (modelId: string) => void;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void;
  thinkingOptions?: AgentControlOption[];
  selectedThinkingOptionId?: string;
  onSelectThinkingOption?: (thinkingOptionId: string) => void;
  disabled?: boolean;
  isModelLoading?: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  agentProfiles?: AgentProfilePicker | null;
  onApplyAgentProfile?: (profileId: string) => void;
  modelPresets?: ModelPresetControls;
  orchestrationConfig?: AgentOrchestrationConfiguration | null;
  onEditAgentProfiles?: () => void;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider?: boolean;
  modeControl?: AgentModeControlValue | null;
  modelSelectorServerId?: string | null;
  isCompactLayout?: boolean;
}

export interface DraftAgentControlsProps {
  cloudEnvironmentEditor?: { initialValue: string; close: () => void };
  providerDefinitions: AgentProviderDefinition[];
  selectedProvider: AgentProvider | null;
  modeOptions: AgentMode[];
  selectedMode: string;
  onSelectMode: (modeId: string) => void;
  selectedModel: string;
  onSelectModel: (modelId: string) => void;
  modelSelectorProviders: ProviderSelectorProvider[];
  isAllModelsLoading: boolean;
  onSelectProviderAndModel: (provider: AgentProvider, modelId: string) => void;
  thinkingOptions: NonNullable<AgentModelDefinition["thinkingOptions"]>;
  selectedThinkingOptionId: string;
  onSelectThinkingOption: (thinkingOptionId: string) => void;
  onApplyAgentProfile: DraftAgentProfileControls["applyProfile"];
  onApplyModelPreset?: ModelPresetControls["apply"];
  selectedModelPreset?: ModelPresetControls["selected"];
  supportsModelPresetSelection?: boolean;
  presetPermissionDenied?: boolean;
  modelPresetPending?: boolean;
  modelSelectorCwd?: string | null;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider?: boolean;
  disabled?: boolean;
  modelSelectorServerId?: string | null;
  isCompactLayout?: boolean;
}

interface AgentControlsProps {
  agentId: string;
  serverId: string;
  onDropdownClose?: () => void;
  isCompactLayout?: boolean;
}

function AgentControlCommandCenterRegistration({
  sourceId,
  enabled,
  controls,
}: {
  sourceId: string;
  enabled: boolean;
  controls: AgentControlCommandCenterSource;
}) {
  const { isActiveComposer } = useComposerKeyboardScope();
  useAgentControlCommandCenterActions({
    sourceId,
    enabled: enabled && isActiveComposer,
    controls,
  });
  return null;
}

function findOptionLabel(
  options: AgentControlOption[] | undefined,
  selectedId: string | undefined,
  fallback: string,
) {
  if (!options || options.length === 0) {
    return fallback;
  }
  const selected = options.find((option) => option.id === selectedId);
  return selected?.label ?? fallback;
}

function toCommandCenterModes(modeControl: AgentModeControlValue | null) {
  if (!modeControl) return undefined;
  return {
    options: modeControl.modeOptions,
    selectedId: modeControl.selectedModeId,
    select: modeControl.onSelectMode,
  };
}

function getModeProviderDefinitions(modeControl: AgentModeControlValue | null) {
  return modeControl?.providerDefinitions ?? EMPTY_AGENT_PROVIDER_DEFINITIONS;
}

type ActiveSheet = "thinking" | null;

function resolveHasAnyControl({
  hasModel,
  thinkingOptions,
  features,
  hasMode,
}: {
  hasModel: boolean;
  thinkingOptions: AgentControlOption[] | undefined;
  features: AgentFeature[] | undefined;
  hasMode: boolean;
}) {
  return hasModel || Boolean(thinkingOptions?.length) || Boolean(features?.length) || hasMode;
}

function toComboboxOptions(options: AgentControlOption[] | undefined): ComboboxOption[] {
  return (options ?? []).map((o) => ({ id: o.id, label: o.label }));
}

function toThinkingControlOptions(
  options: AgentControlOption[] | undefined,
  t: TFunction,
): AgentControlOption[] {
  return (options ?? []).map((option) => ({
    id: option.id,
    label: formatThinkingOptionLabel(option, t),
  }));
}

/**
 * The picker's edit shortcut. Agent profiles are host config, so it lands on the
 * host settings section that owns the list.
 */
function useEditAgentProfilesNavigation(
  serverId: string | null,
  isSupported: boolean,
): (() => void) | undefined {
  const handleEdit = useCallback(() => {
    if (!serverId) return;
    router.push(buildSettingsHostSectionRoute(serverId, "agents"));
  }, [serverId]);
  return serverId && isSupported ? handleEdit : undefined;
}

function pickSheetModel({
  nextProviderId,
  modelId,
  onSelectProviderAndModel,
  onSelectModel,
}: {
  nextProviderId: string;
  modelId: string;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void;
  onSelectModel?: (modelId: string) => void;
}) {
  if (onSelectProviderAndModel) {
    onSelectProviderAndModel(nextProviderId, modelId);
    return;
  }
  onSelectModel?.(modelId);
}

function pickDesktopModel({
  nextProviderId,
  modelId,
  currentProvider,
  onSelectModel,
  onSelectProviderAndModel,
}: {
  nextProviderId: string;
  modelId: string;
  currentProvider: string;
  onSelectModel?: (modelId: string) => void;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void;
}) {
  if (onSelectProviderAndModel) {
    onSelectProviderAndModel(nextProviderId, modelId);
    return;
  }
  if (nextProviderId === currentProvider) {
    onSelectModel?.(modelId);
  }
}

type AgentControlsSlice = {
  provider: string;
  cloudModelLocked: boolean;
  cwd: string | null;
  runtimeModelId: string | null;
  runtimeThinkingOptionId: string | null;
  model: string | null | undefined;
  features: AgentFeature[] | undefined;
  thinkingOptionId: string | null | undefined;
  modelPresetRevision: number | undefined;
  hasSelectedModelPreset: boolean | undefined;
  rawRuntimeInfo: { extra?: Record<string, unknown> } | null;
} | null;

function selectAgentControlsSlice(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string,
): AgentControlsSlice {
  const currentAgent = state.sessions[serverId]?.agents?.get(agentId) ?? null;
  if (!currentAgent) {
    return null;
  }
  const sessionId = currentAgent.runtimeInfo?.sessionId ?? currentAgent.persistence?.sessionId;
  return {
    provider: currentAgent.provider,
    // Cloud exec accepts a model only when creating the thread. Empty drafts can still change it.
    cloudModelLocked:
      currentAgent.provider === "codex-cloud" &&
      (currentAgent.status === "running" || Boolean(sessionId && !sessionId.startsWith("draft:"))),
    cwd: currentAgent.cwd,
    runtimeModelId: currentAgent.runtimeInfo?.model ?? null,
    runtimeThinkingOptionId: currentAgent.runtimeInfo?.thinkingOptionId ?? null,
    model: currentAgent.model,
    features: currentAgent.features,
    thinkingOptionId: currentAgent.thinkingOptionId,
    modelPresetRevision: currentAgent.modelPresetRevision,
    hasSelectedModelPreset: currentAgent.hasSelectedModelPreset,
    rawRuntimeInfo: currentAgent.runtimeInfo ?? null,
  };
}

function resolveSnapshotSelectedEntry(
  snapshotEntries: ReturnType<typeof useProvidersSnapshot>["entries"],
  agentProvider: string | undefined,
) {
  if (!snapshotEntries || !agentProvider) {
    return null;
  }
  return snapshotEntries.find((e) => e.provider === agentProvider) ?? null;
}

function resolveSnapshotModeIds(
  entry: ReturnType<typeof resolveSnapshotSelectedEntry>,
): string[] | null {
  if (entry?.status !== "ready" || !entry.modes) {
    return null;
  }
  return entry.modes.map((mode) => mode.id);
}

function buildAgentProviderDefinitions(
  agentProvider: string | undefined,
  snapshotEntries: ReturnType<typeof useProvidersSnapshot>["entries"],
): AgentProviderDefinition[] {
  const definition = agentProvider
    ? resolveProviderDefinition(agentProvider, snapshotEntries)
    : undefined;
  return definition ? [definition] : [];
}

function buildAgentProviderModels(
  agentProvider: string | undefined,
  models: AgentModelDefinition[] | null,
): Map<string, AgentModelDefinition[]> {
  const map = new Map<string, AgentModelDefinition[]>();
  if (agentProvider && models) {
    map.set(agentProvider, models);
  }
  return map;
}

function buildOpenChangeHandler(
  selector: AgentControlSelector,
  setOpenSelector: (next: AgentControlSelector | null) => void,
  onDropdownClose?: () => void,
) {
  return (nextOpen: boolean) => {
    setOpenSelector(nextOpen ? selector : null);
    if (!nextOpen) {
      onDropdownClose?.();
    }
  };
}

function ControlledAgentControls({
  provider,
  selectedModelId,
  fixedModel,
  onSelectModel,
  onSelectProviderAndModel,
  thinkingOptions,
  selectedThinkingOptionId,
  onSelectThinkingOption,
  disabled = false,
  isModelLoading = false,
  modelSelectorProviders,
  agentProfiles = null,
  onApplyAgentProfile,
  modelPresets,
  orchestrationConfig,
  onEditAgentProfiles,
  features: nativeFeatures,
  onSetFeature,
  onDropdownClose,
  onModelSelectorOpen,
  onRetryModelProvider,
  isRetryingModelProvider = false,
  modeControl,
  modelSelectorServerId = null,
  isCompactLayout,
}: ControlledAgentControlsProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const features = useMemo(
    () =>
      nativeFeatures
        ?.filter((feature) => !isPresetOwnedFeature(feature.id))
        .map((feature) => {
          const label = formatAgentFeatureLabel(feature, t);
          return label === feature.label ? feature : { ...feature, label };
        }),
    [nativeFeatures, t],
  );
  const isCompactFormFactor = useIsCompactFormFactor();
  const isCompact = isCompactLayout ?? isCompactFormFactor;
  const { fontScale } = useWindowDimensions();
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>(null);
  const [openSelector, setOpenSelector] = useState<AgentControlSelector | null>(null);
  const initialDensity: ComposerControlDensity = isCompact ? "tight" : "full";
  const [density, setDensity] = useState<ComposerControlDensity>(initialDensity);
  const densityRef = useRef<ComposerControlDensity>(initialDensity);
  const availableWidthRef = useRef(0);

  const thinkingAnchorRef = useRef<View>(null);

  const canSelectModel = Boolean(onSelectModel);
  const hasModel = canSelectModel || Boolean(fixedModel);
  const canSelectThinking = Boolean(
    (onSelectThinkingOption && thinkingOptions && thinkingOptions.length > 0) ||
    selectedThinkingOptionId,
  );

  const formattedThinkingOptions = useMemo(
    () => toThinkingControlOptions(thinkingOptions, t),
    [thinkingOptions, t],
  );
  const displayThinking = findOptionLabel(
    formattedThinkingOptions,
    selectedThinkingOptionId,
    selectedThinkingOptionId ||
      formattedThinkingOptions[0]?.label ||
      t("agentControls.thinking.unknown"),
  );

  const hasAnyControl = resolveHasAnyControl({
    hasModel,
    thinkingOptions,
    features,
    hasMode: modeControl !== null && modeControl !== undefined,
  });
  const featureControls = useMemo(
    () =>
      (features ?? [])
        .filter((feature) => !feature.id.startsWith("modelRole."))
        .map((feature) => {
          if (feature.type === "toggle") return { type: "toggle" as const };
          const selectedOption = feature.options.find((option) => option.id === feature.value);
          return {
            type: "select" as const,
            label: selectedOption?.label ?? feature.label,
          };
        }),
    [features],
  );
  const controlPresence = useMemo(
    () => ({
      hasModel,
      hasThinking: canSelectThinking,
      hasMode: modeControl !== null && modeControl !== undefined,
      features: featureControls,
      fontScale,
    }),
    [hasModel, canSelectThinking, featureControls, fontScale, modeControl],
  );
  const presentation = useMemo(() => resolveComposerControlPresentation(density), [density]);
  const layoutContextValue = useMemo(
    () => ({
      glyphSize: resolveComposerToolbarGlyphSize(isNative ? "native" : "web"),
      presentation,
    }),
    [presentation],
  );

  const updateDensityForWidth = useCallback(
    (availableWidth: number) => {
      const nextDensity = resolveComposerControlDensity({
        availableWidth,
        currentDensity: densityRef.current,
        controls: controlPresence,
      });
      if (nextDensity === densityRef.current) return;
      densityRef.current = nextDensity;
      setDensity(nextDensity);
    },
    [controlPresence],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const availableWidth = readMeasuredWidth(event);
      if (availableWidth === null) return;
      availableWidthRef.current = availableWidth;
      updateDensityForWidth(availableWidth);
    },
    [updateDensityForWidth],
  );

  useEffect(() => {
    if (availableWidthRef.current > 0) {
      updateDensityForWidth(availableWidthRef.current);
    }
  }, [updateDensityForWidth]);

  const comboboxThinkingOptions = useMemo<ComboboxOption[]>(
    () => toComboboxOptions(formattedThinkingOptions),
    [formattedThinkingOptions],
  );

  const renderThinkingOption = useCallback(
    (args: { option: ComboboxOption; selected: boolean; active: boolean; onPress: () => void }) => (
      <ThinkingComboboxOption
        option={args.option}
        selected={args.selected}
        active={args.active}
        onPress={args.onPress}
        iconColor={theme.colors.foreground}
      />
    ),
    [theme.colors.foreground],
  );

  const handleOpenChange = useCallback(
    (selector: AgentControlSelector) =>
      buildOpenChangeHandler(selector, setOpenSelector, onDropdownClose),
    [onDropdownClose],
  );
  const handleThinkingPress = useCallback(() => {
    handleOpenChange("thinking")(openSelector !== "thinking");
  }, [handleOpenChange, openSelector]);

  const handleThinkingOpenChange = useMemo(() => handleOpenChange("thinking"), [handleOpenChange]);

  const handleThinkingSelect = useCallback(
    (id: string) => onSelectThinkingOption?.(id),
    [onSelectThinkingOption],
  );

  const handleDesktopModelSelect = useCallback(
    (nextProviderId: string, modelId: string) => {
      pickDesktopModel({
        nextProviderId,
        modelId,
        currentProvider: provider,
        onSelectModel,
        onSelectProviderAndModel,
      });
    },
    [onSelectModel, onSelectProviderAndModel, provider],
  );

  const canSwitchProvider = Boolean(onSelectProviderAndModel);
  const presetInForce = Boolean(
    modelPresets?.selected?.provider === provider || modelPresets?.presetActive,
  );
  const presetSelectionKnown = modelPresets?.selectionKnown !== false;
  // A pick that changes nothing here, or whose level cannot be chosen afterwards, closes the
  // picker as before.
  const desktopModelPickAwaitsThinking = useCallback(
    (nextProviderId: string, modelId: string) => {
      if (!onSelectThinkingOption || !presetSelectionKnown) return false;
      if (!canSwitchProvider && nextProviderId !== provider) return false;
      return modelPickAwaitsThinking({
        providers: modelSelectorProviders,
        selected: presetInForce || !selectedModelId ? null : { provider, modelId: selectedModelId },
        next: { provider: nextProviderId, modelId },
      });
    },
    [
      canSwitchProvider,
      modelSelectorProviders,
      onSelectThinkingOption,
      presetInForce,
      presetSelectionKnown,
      provider,
      selectedModelId,
    ],
  );

  const handleOpenSheet = useCallback((sheet: Exclude<ActiveSheet, null>) => {
    Keyboard.dismiss();
    setActiveSheet(sheet);
  }, []);

  const handleCloseSheet = useCallback(() => {
    setActiveSheet(null);
    if (!isCompact) onDropdownClose?.();
  }, [isCompact, onDropdownClose]);

  const handleSelectThinkingAndClose = useCallback(
    (thinkingOptionId: string) => {
      onSelectThinkingOption?.(thinkingOptionId);
      setActiveSheet(null);
    },
    [onSelectThinkingOption],
  );

  const handleSheetModelSelect = useCallback(
    (nextProviderId: string, modelId: string) => {
      pickSheetModel({
        nextProviderId,
        modelId,
        onSelectProviderAndModel,
        onSelectModel,
      });
    },
    [onSelectModel, onSelectProviderAndModel],
  );

  if (!hasAnyControl) {
    return null;
  }

  return (
    <ComposerControlLayoutProvider value={layoutContextValue}>
      <View style={styles.container} onLayout={handleLayout}>
        {fixedModel}
        {!isCompact || fixedModel ? (
          <DesktopAgentControlsContent
            provider={provider}
            selectedModelId={selectedModelId}
            thinkingOptions={formattedThinkingOptions}
            selectedThinkingOptionId={selectedThinkingOptionId}
            features={features}
            onSetFeature={onSetFeature}
            onApplyAgentProfile={onApplyAgentProfile}
            modelPresets={modelPresets}
            orchestrationConfig={orchestrationConfig}
            onEditAgentProfiles={onEditAgentProfiles}
            onDropdownClose={onDropdownClose}
            onModelSelectorOpen={onModelSelectorOpen}
            onRetryModelProvider={onRetryModelProvider}
            isRetryingModelProvider={isRetryingModelProvider}
            agentProfiles={agentProfiles}
            disabled={disabled}
            isModelLoading={isModelLoading}
            canSelectModel={canSelectModel}
            canSelectThinking={canSelectThinking}
            modelSelectorProviders={modelSelectorProviders}
            comboboxThinkingOptions={comboboxThinkingOptions}
            displayThinking={displayThinking}
            openSelector={openSelector}
            thinkingAnchorRef={thinkingAnchorRef}
            handleThinkingPress={handleThinkingPress}
            handleThinkingSelect={handleThinkingSelect}
            handleDesktopModelSelect={handleDesktopModelSelect}
            desktopModelPickAwaitsThinking={desktopModelPickAwaitsThinking}
            handleThinkingOpenChange={handleThinkingOpenChange}
            handleOpenChange={handleOpenChange}
            renderThinkingOption={renderThinkingOption}
            modeControl={modeControl}
            presentation={presentation}
            glyphSize={layoutContextValue.glyphSize}
            modelSelectorServerId={modelSelectorServerId}
          />
        ) : (
          <SheetAgentControlsContent
            provider={provider}
            selectedModelId={selectedModelId}
            selectedThinkingOptionId={selectedThinkingOptionId}
            features={features}
            onSetFeature={onSetFeature}
            onApplyAgentProfile={onApplyAgentProfile}
            modelPresets={modelPresets}
            orchestrationConfig={orchestrationConfig}
            onEditAgentProfiles={onEditAgentProfiles}
            onDropdownClose={onDropdownClose}
            onModelSelectorOpen={onModelSelectorOpen}
            onRetryModelProvider={onRetryModelProvider}
            isRetryingModelProvider={isRetryingModelProvider}
            agentProfiles={agentProfiles}
            disabled={disabled}
            isModelLoading={isModelLoading}
            canSelectModel={canSelectModel}
            canSelectThinking={canSelectThinking}
            modelSelectorProviders={modelSelectorProviders}
            comboboxThinkingOptions={comboboxThinkingOptions}
            displayThinking={displayThinking}
            activeSheet={activeSheet}
            handleOpenSheet={handleOpenSheet}
            handleCloseSheet={handleCloseSheet}
            handleSheetModelSelect={handleSheetModelSelect}
            handleSelectThinkingAndClose={handleSelectThinkingAndClose}
            renderThinkingOption={renderThinkingOption}
            modeControl={modeControl}
            glyphSize={layoutContextValue.glyphSize}
            modelSelectorServerId={modelSelectorServerId}
            canSwitchProvider={canSwitchProvider}
          />
        )}
      </View>
    </ComposerControlLayoutProvider>
  );
}

interface DesktopAgentControlsContentProps {
  provider: string;
  selectedModelId?: string;
  thinkingOptions?: AgentControlOption[];
  selectedThinkingOptionId?: string;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onApplyAgentProfile?: (profileId: string) => void;
  modelPresets?: ModelPresetControls;
  orchestrationConfig?: AgentOrchestrationConfiguration | null;
  onEditAgentProfiles?: () => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider: boolean;
  agentProfiles: AgentProfilePicker | null;
  disabled: boolean;
  isModelLoading: boolean;
  canSelectModel: boolean;
  canSelectThinking: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  comboboxThinkingOptions: ComboboxOption[];
  displayThinking: string;
  openSelector: AgentControlSelector | null;
  thinkingAnchorRef: RefObject<View | null>;
  handleThinkingPress: () => void;
  handleThinkingSelect: (id: string) => void;
  handleDesktopModelSelect: (providerId: string, modelId: string) => void;
  desktopModelPickAwaitsThinking: (providerId: string, modelId: string) => boolean;
  handleThinkingOpenChange: (open: boolean) => void;
  handleOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  renderThinkingOption: (args: {
    option: ComboboxOption;
    selected: boolean;
    active: boolean;
    onPress: () => void;
  }) => ReactElement;
  modeControl?: AgentModeControlValue | null;
  presentation: ComposerControlPresentation;
  glyphSize: number;
  modelSelectorServerId: string | null;
}

const DESKTOP_SEARCH_THRESHOLD = 6;

function DesktopAgentControlsContent(props: DesktopAgentControlsContentProps) {
  const { t } = useTranslation();
  const {
    provider,
    selectedModelId,
    thinkingOptions,
    selectedThinkingOptionId,
    features,
    onSetFeature,
    onApplyAgentProfile,
    modelPresets,
    orchestrationConfig,
    onEditAgentProfiles,
    onDropdownClose,
    onModelSelectorOpen,
    onRetryModelProvider,
    isRetryingModelProvider,
    agentProfiles,
    disabled,
    isModelLoading,
    canSelectModel,
    canSelectThinking,
    modelSelectorProviders,
    comboboxThinkingOptions,
    displayThinking,
    openSelector,
    thinkingAnchorRef,
    handleThinkingPress,
    handleThinkingSelect,
    handleDesktopModelSelect,
    desktopModelPickAwaitsThinking,
    handleThinkingOpenChange,
    handleOpenChange,
    renderThinkingOption,
    modeControl,
    presentation,
    glyphSize,
    modelSelectorServerId,
  } = props;
  const modelToolbar = useMemo(
    () => ({ glyphSize, showCaret: presentation.showCarets }),
    [glyphSize, presentation.showCarets],
  );
  const hasThinkingOptions = Boolean(thinkingOptions && thinkingOptions.length > 0);
  // With a model picker, the effort is chosen in its last row and named on its trigger.
  const thinkingInModelPicker = canSelectModel && hasThinkingOptions;
  const thinkingDisabled =
    disabled ||
    !canSelectThinking ||
    Boolean(
      modelPresets?.selected ||
      modelPresets?.presetActive ||
      modelPresets?.selectionKnown === false,
    );
  const thinkingAccessibilityLabel = modelPresets?.selected
    ? `${t("agentControls.thinking.title")}. ${t("modelSelector.presetEditInSettings")}`
    : t("agentControls.thinking.selectWithValue", { value: displayThinking });
  const thinkingSelectedId = selectedThinkingOptionId || thinkingOptions?.[0]?.id || "";
  // After a model pick left the picker open for the level, choosing one finishes the pick.
  const renderThinkingFooter = useCallback(
    ({ awaitingChoice, close }: ModelPickerFooterState) => (
      <ThinkingFooter
        options={thinkingOptions ?? []}
        selectedId={thinkingSelectedId}
        disabled={thinkingDisabled}
        accessibilityLabel={thinkingAccessibilityLabel}
        onSelect={(id) => {
          handleThinkingSelect(id);
          if (awaitingChoice) close();
        }}
        onReselect={awaitingChoice ? close : undefined}
      />
    ),
    [
      handleThinkingSelect,
      thinkingAccessibilityLabel,
      thinkingDisabled,
      thinkingOptions,
      thinkingSelectedId,
    ],
  );
  return (
    <>
      {canSelectModel ? (
        <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
          <TooltipTrigger asChild triggerRefProp="ref">
            <View style={styles.modelControl}>
              <CombinedModelSelector
                providers={modelSelectorProviders}
                selectedProvider={provider}
                selectedModel={selectedModelId ?? ""}
                onSelect={handleDesktopModelSelect}
                profiles={agentProfiles}
                onApplyProfile={onApplyAgentProfile}
                modelPresets={modelPresets}
                orchestrationConfig={orchestrationConfig}
                onEditProfiles={onEditAgentProfiles}
                isLoading={isModelLoading}
                disabled={disabled}
                onOpen={onModelSelectorOpen}
                onClose={onDropdownClose}
                onRetryProvider={onRetryModelProvider}
                isRetryingProvider={isRetryingModelProvider}
                serverId={modelSelectorServerId}
                desktopPlacement="top-start"
                desktopMinWidth={360}
                toolbar={modelToolbar}
                triggerDetail={thinkingInModelPicker ? displayThinking : null}
                footer={thinkingInModelPicker ? renderThinkingFooter : undefined}
                awaitsFooterChoice={desktopModelPickAwaitsThinking}
              />
            </View>
          </TooltipTrigger>
          <TooltipContent side="top" align="center" offset={8}>
            <Text style={styles.tooltipText}>{t(getAgentControlHintKey("model"))}</Text>
          </TooltipContent>
        </Tooltip>
      ) : null}

      {hasThinkingOptions && !thinkingInModelPicker ? (
        <>
          <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
            <TooltipTrigger asChild triggerRefProp="ref">
              <AgentControlTrigger
                ref={thinkingAnchorRef}
                icon={ThinkingIcon}
                surface="toolbar"
                label={t("agentControls.thinking.title")}
                value={displayThinking}
                showToolbarLabel={presentation.showThinkingLabel}
                showCaret={presentation.showCarets}
                open={openSelector === "thinking"}
                disabled={thinkingDisabled}
                onPress={handleThinkingPress}
                accessibilityLabel={thinkingAccessibilityLabel}
                testID="agent-thinking-selector"
              />
            </TooltipTrigger>
            <TooltipContent side="top" align="center" offset={8}>
              <Text style={styles.tooltipText}>{t(getAgentControlHintKey("thinking"))}</Text>
            </TooltipContent>
          </Tooltip>
          <Combobox
            options={comboboxThinkingOptions}
            value={selectedThinkingOptionId ?? ""}
            onSelect={handleThinkingSelect}
            searchable={comboboxThinkingOptions.length > DESKTOP_SEARCH_THRESHOLD}
            open={openSelector === "thinking"}
            onOpenChange={handleThinkingOpenChange}
            anchorRef={thinkingAnchorRef}
            desktopPlacement="top-start"
            desktopMinWidth={200}
            renderOption={renderThinkingOption}
          />
        </>
      ) : null}

      {modeControl ? <AgentModeControl {...modeControl} onClose={onDropdownClose} /> : null}

      {(presentation.aggregateFeatures ? [] : (features ?? [])).map((feature) => (
        <DesktopFeatureItem
          key={`feature-${feature.id}`}
          feature={feature}
          disabled={disabled}
          openSelector={openSelector}
          handleOpenChange={handleOpenChange}
          onSetFeature={onSetFeature}
          onActionComplete={onDropdownClose}
        />
      ))}
      <AgentFeaturesControl
        provider={provider}
        features={features}
        onSetFeature={onSetFeature}
        disabled={disabled}
        onClose={onDropdownClose}
      />
    </>
  );
}

interface SheetAgentControlsContentProps {
  provider: string;
  selectedModelId?: string;
  selectedThinkingOptionId?: string;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onApplyAgentProfile?: (profileId: string) => void;
  modelPresets?: ModelPresetControls;
  orchestrationConfig?: AgentOrchestrationConfiguration | null;
  onEditAgentProfiles?: () => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider: boolean;
  agentProfiles: AgentProfilePicker | null;
  disabled: boolean;
  isModelLoading: boolean;
  canSelectModel: boolean;
  canSelectThinking: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  comboboxThinkingOptions: ComboboxOption[];
  displayThinking: string;
  activeSheet: ActiveSheet;
  handleOpenSheet: (sheet: Exclude<ActiveSheet, null>) => void;
  handleCloseSheet: () => void;
  handleSheetModelSelect: (providerId: string, modelId: string) => void;
  handleSelectThinkingAndClose: (thinkingOptionId: string) => void;
  renderThinkingOption: (args: {
    option: ComboboxOption;
    selected: boolean;
    active: boolean;
    onPress: () => void;
  }) => ReactElement;
  modeControl?: AgentModeControlValue | null;
  glyphSize: number;
  modelSelectorServerId: string | null;
  canSwitchProvider: boolean;
}

function SheetAgentControlsContent(props: SheetAgentControlsContentProps) {
  const { t } = useTranslation();
  const {
    provider,
    selectedModelId,
    selectedThinkingOptionId,
    features,
    onSetFeature,
    onApplyAgentProfile,
    modelPresets,
    orchestrationConfig,
    onEditAgentProfiles,
    onDropdownClose,
    onModelSelectorOpen,
    onRetryModelProvider,
    isRetryingModelProvider,
    agentProfiles,
    disabled,
    isModelLoading,
    canSelectModel,
    canSelectThinking,
    modelSelectorProviders,
    comboboxThinkingOptions,
    displayThinking,
    activeSheet,
    handleOpenSheet,
    handleCloseSheet,
    handleSheetModelSelect,
    handleSelectThinkingAndClose,
    renderThinkingOption,
    modeControl,
    glyphSize,
    modelSelectorServerId,
    canSwitchProvider,
  } = props;

  const thinkingAnchorRef = useRef<View | null>(null);

  const hasThinking = comboboxThinkingOptions.length > 0 || Boolean(selectedThinkingOptionId);

  const handleOpenThinking = useCallback(() => handleOpenSheet("thinking"), [handleOpenSheet]);
  const handleThinkingSheetOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        handleOpenSheet("thinking");
      } else {
        handleCloseSheet();
      }
    },
    [handleCloseSheet, handleOpenSheet],
  );

  const sheetControls = (
    <View style={styles.combinedSheetControls} testID="agent-controls-combined-sheet-controls">
      {hasThinking ? (
        <>
          <AgentControlTrigger
            ref={thinkingAnchorRef}
            icon={ThinkingIcon}
            surface="sheet"
            label={t("agentControls.thinking.title")}
            value={displayThinking}
            open={activeSheet === "thinking"}
            onPress={handleOpenThinking}
            disabled={
              disabled ||
              !canSelectThinking ||
              Boolean(
                modelPresets?.selected ||
                modelPresets?.presetActive ||
                modelPresets?.selectionKnown === false,
              )
            }
            accessibilityLabel={
              modelPresets?.selected ||
              modelPresets?.presetActive ||
              modelPresets?.selectionKnown === false
                ? `${t("agentControls.thinking.title")}. ${t("modelSelector.presetEditInSettings")}`
                : t("agentControls.thinking.selectWithValue", { value: displayThinking })
            }
            testID="agent-controls-thinking"
          />
          <Combobox
            options={comboboxThinkingOptions}
            value={selectedThinkingOptionId ?? ""}
            onSelect={handleSelectThinkingAndClose}
            searchable={false}
            title={t("agentControls.thinking.title")}
            open={activeSheet === "thinking"}
            onOpenChange={handleThinkingSheetOpenChange}
            anchorRef={thinkingAnchorRef}
            renderOption={renderThinkingOption}
            presentation="push"
          />
        </>
      ) : null}

      {modeControl ? <AgentModeControl {...modeControl} surface="sheet" /> : null}

      <AgentFeaturesControl
        provider={provider}
        features={features}
        onSetFeature={onSetFeature}
        disabled={disabled}
        onClose={onDropdownClose}
        surface="sheet"
      />
    </View>
  );

  return canSelectModel ? (
    <CompactModelSheet
      providers={modelSelectorProviders}
      selectedProvider={provider}
      selectedModel={selectedModelId ?? ""}
      thinkingLabel={hasThinking ? displayThinking : null}
      onSelect={handleSheetModelSelect}
      profiles={agentProfiles}
      onApplyProfile={onApplyAgentProfile}
      modelPresets={modelPresets}
      orchestrationConfig={orchestrationConfig}
      onEditProfiles={onEditAgentProfiles}
      isLoading={isModelLoading}
      disabled={disabled}
      onOpen={onModelSelectorOpen}
      onClose={onDropdownClose}
      onRetryProvider={onRetryModelProvider}
      isRetryingProvider={isRetryingModelProvider}
      serverId={modelSelectorServerId}
      glyphSize={glyphSize}
      canSwitchProvider={canSwitchProvider}
    >
      {sheetControls}
    </CompactModelSheet>
  ) : null;
}

function useFeatureOptionRenderer(feature: AgentFeature, iconColor: string) {
  return useCallback(
    ({
      option,
      selected,
      active,
      onPress,
    }: Parameters<NonNullable<ComboboxProps["renderOption"]>>[0]) => {
      const Icon = getAgentFeatureValueIcon(feature, option.id);
      return (
        <ComboboxItem
          label={option.label}
          selected={selected}
          active={active}
          onPress={onPress}
          leadingSlot={<Icon size={16} color={iconColor} />}
        />
      );
    },
    [feature, iconColor],
  );
}

function DesktopFeatureItem({
  feature,
  disabled,
  lockedReason,
  openSelector,
  handleOpenChange,
  onSetFeature,
  onActionComplete,
}: {
  feature: AgentFeature;
  disabled: boolean;
  lockedReason?: string;
  openSelector: AgentControlSelector | null;
  handleOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  onSetFeature?: (featureId: string, value: unknown) => void;
  onActionComplete?: () => void;
}) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const isDisabled = disabled || !onSetFeature;
  const featureSelector: AgentControlSelector = `feature-${feature.id}`;
  const featureAnchorRef = useRef<View>(null);
  const renderFeatureOption = useFeatureOptionRenderer(feature, theme.colors.foreground);

  const handleFeatureOpenChange = useMemo(
    () => handleOpenChange(featureSelector),
    [handleOpenChange, featureSelector],
  );
  const handleSelectPress = useCallback(
    () => handleFeatureOpenChange(openSelector !== featureSelector),
    [featureSelector, handleFeatureOpenChange, openSelector],
  );

  const handleTogglePress = useCallback(() => {
    if (!isDisabled && feature.type === "toggle") {
      onSetFeature?.(feature.id, !feature.value);
      onActionComplete?.();
    }
  }, [feature, isDisabled, onActionComplete, onSetFeature]);

  const handleSelectOption = useCallback(
    (optionId: string) => {
      onSetFeature?.(feature.id, optionId);
    },
    [feature.id, onSetFeature],
  );
  const comboboxOptions = useMemo<ComboboxOption[]>(
    () =>
      feature.type === "select"
        ? feature.options.map((option) => ({ id: option.id, label: option.label }))
        : [],
    [feature],
  );

  if (feature.type === "select" && feature.id === SPEED_FEATURE_ID) {
    return (
      <SpeedToggle
        feature={feature}
        surface="toolbar"
        disabled={isDisabled}
        onSetFeature={onSetFeature}
        onActionComplete={onActionComplete}
      />
    );
  }

  if (feature.type === "toggle") {
    const FeatureIcon = getAgentFeatureIcon(feature.icon, feature.id);
    const statusLabel = t("agentControls.features.withValue", {
      label: getFeatureTooltip(feature),
      status: t(feature.value ? "agentControls.features.on" : "agentControls.features.off"),
    });
    return (
      <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild triggerRefProp="ref">
          <AgentControlTrigger
            icon={FeatureIcon}
            iconColor={getFeatureIconColor(feature, theme.colors)}
            surface="toolbar"
            label={feature.label}
            showToolbarLabel={false}
            disabled={isDisabled}
            onPress={handleTogglePress}
            accessibilityLabel={lockedReason ? `${statusLabel}. ${lockedReason}` : statusLabel}
            accessibilityState={{ selected: feature.value, disabled: isDisabled }}
            testID={`agent-feature-${feature.id}`}
          />
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.tooltipText}>
            {lockedReason ? `${statusLabel}. ${lockedReason}` : statusLabel}
          </Text>
        </TooltipContent>
      </Tooltip>
    );
  }

  if (feature.type === "select") {
    const FeatureIcon = getAgentFeatureValueIcon(feature, feature.value);
    const selectedOption = feature.options.find((o) => o.id === feature.value);
    const iconOnly = feature.desktopTrigger === "icon";
    const tooltip = iconOnly
      ? `${feature.label}: ${selectedOption?.label ?? feature.label}`
      : getFeatureTooltip(feature);
    return (
      <>
        <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
          <TooltipTrigger asChild triggerRefProp="ref">
            <AgentControlTrigger
              ref={featureAnchorRef}
              icon={FeatureIcon}
              iconColor={getFeatureIconColor(feature, theme.colors)}
              surface="toolbar"
              label={feature.label}
              value={selectedOption?.label ?? feature.label}
              showToolbarLabel={!iconOnly}
              open={openSelector === featureSelector}
              disabled={isDisabled}
              onPress={handleSelectPress}
              accessibilityLabel={lockedReason ? `${tooltip}. ${lockedReason}` : tooltip}
              testID={`agent-feature-${feature.id}`}
            />
          </TooltipTrigger>
          <TooltipContent side="top" align="center" offset={8}>
            <Text style={styles.tooltipText}>{tooltip}</Text>
          </TooltipContent>
        </Tooltip>
        <Combobox
          options={comboboxOptions}
          value={String(feature.value)}
          onSelect={handleSelectOption}
          open={openSelector === featureSelector}
          onOpenChange={handleFeatureOpenChange}
          anchorRef={featureAnchorRef}
          desktopPlacement="top-start"
          renderOption={feature.id === "permission" ? renderFeatureOption : undefined}
        />
      </>
    );
  }

  return null;
}

function ThinkingComboboxOption({
  option,
  selected,
  active,
  onPress,
  iconColor,
}: {
  option: ComboboxOption;
  selected: boolean;
  active: boolean;
  onPress: () => void;
  iconColor: string;
}) {
  const leadingSlot = useMemo(() => <ThinkingIcon size={16} color={iconColor} />, [iconColor]);
  return (
    <ComboboxItem
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

export const AgentControls = memo(function AgentControls({
  agentId,
  serverId,
  onDropdownClose,
  isCompactLayout,
}: AgentControlsProps) {
  const { t } = useTranslation();
  const { updatePreferences } = useFormPreferences();
  const agent = useSessionStore(
    useShallow((state) => selectAgentControlsSlice(state, serverId, agentId)),
  );
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const toast = useToast();
  const gate = useConfigMutationGate();
  const modeControl = useLiveAgentModeControl(serverId, agentId, gate);
  const supportsPresetSelection = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentModelPresetSelection === true,
  );
  const supportsConfigApply = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentConfigApply === true,
  );
  const commandCenterModes = toCommandCenterModes(modeControl);
  const modeProviderDefinitions = getModeProviderDefinitions(modeControl);
  const presetPermissionDenied = usePresetPermissionDenied(serverId);
  const presetContext = useAgentPresetContext({
    serverId,
    agentId,
    revision: agent?.modelPresetRevision,
    enabled: Boolean(agent && supportsPresetSelection && !presetPermissionDenied),
  });
  const presetContextValid = Boolean(
    presetContext.data &&
    !presetContext.isError &&
    !presetContext.data.error &&
    presetContext.data.provider === agent?.provider,
  );
  const selectedPreset = presetContextValid
    ? (presetContext.data?.selectedModelPreset ?? null)
    : null;
  const presetRestricted = presetPermissionDenied
    ? agent?.hasSelectedModelPreset === true
    : supportsPresetSelection && (!presetContextValid || Boolean(selectedPreset));
  const refreshPresetContext = presetContext.refetch;

  const {
    entries: snapshotEntries,
    isLoading: snapshotIsLoading,
    isRefreshing: snapshotIsRefreshing,
    refresh: refreshSnapshot,
    refetchIfStale: refetchSnapshotIfStale,
  } = useProvidersSnapshot(serverId, { cwd: agent?.cwd });

  const snapshotSelectedEntry = useMemo(
    () => resolveSnapshotSelectedEntry(snapshotEntries, agent?.provider),
    [snapshotEntries, agent?.provider],
  );

  const models = useMemo(
    () => filterSelectableModels(snapshotSelectedEntry?.models ?? null),
    [snapshotSelectedEntry?.models],
  );
  const selectedProviderIsLoading = snapshotSelectedEntry?.status === "loading";

  const agentProviderDefinitions = useMemo(
    () => buildAgentProviderDefinitions(agent?.provider, snapshotEntries),
    [agent?.provider, snapshotEntries],
  );

  const agentProviderModels = useMemo(
    () => buildAgentProviderModels(agent?.provider, models),
    [agent?.provider, models],
  );
  const agentModelSelectorProviders = useMemo(() => {
    if (snapshotSelectedEntry) {
      return buildSelectableProviderSelectorProviders([snapshotSelectedEntry]);
    }
    return buildProviderSelectorProviders({
      providerDefinitions: agentProviderDefinitions,
      modelsByProvider: agentProviderModels,
    });
  }, [agentProviderDefinitions, agentProviderModels, snapshotSelectedEntry]);

  const modelSelection = resolveAgentModelSelection({
    models,
    runtimeModelId: agent?.runtimeModelId,
    runtimeThinkingOptionId: agent?.runtimeThinkingOptionId,
    configuredModelId: agent?.model,
    explicitThinkingOptionId: agent?.thinkingOptionId,
  });

  const thinkingOptions = useMemo<AgentControlOption[]>(() => {
    return (modelSelection.thinkingOptions ?? []).map((option) => ({
      id: option.id,
      label: formatThinkingOptionLabel(option, t),
    }));
  }, [modelSelection.thinkingOptions, t]);

  const agentProvider = agent?.provider;
  const activeModelId = modelSelection.activeModelId;

  const handleSelectModel = useCallback(
    async (modelId: string) => {
      if (!client || !agentProvider || agent?.cloudModelLocked) {
        return;
      }
      await gate.run(async () => {
        try {
          const target = findModelByReference(models, modelId);
          // Reset an explicit effort when the target model does not offer it. Providers emit
          // `thinkingOptions: []` or omit the field for models without selectable efforts.
          const resetEffort =
            supportsConfigApply &&
            agent?.thinkingOptionId &&
            target &&
            !target.thinkingOptions?.some((option) => option.id === agent.thinkingOptionId);
          const defaultEffort =
            target?.defaultThinkingOptionId &&
            target.thinkingOptions?.some((option) => option.id === target.defaultThinkingOptionId)
              ? target.defaultThinkingOptionId
              : null;
          const effort = resetEffort ? defaultEffort : undefined;
          const notice =
            effort === undefined
              ? await client.setAgentModel(agentId, modelId)
              : await client.applyAgentConfig(agentId, { modelId, thinkingOptionId: effort });
          showProviderNoticeToast(toast, notice);
          if (supportsPresetSelection && !presetPermissionDenied) void refreshPresetContext();
          await updatePreferences((current) =>
            mergeProviderPreferences({
              preferences: current,
              provider: agentProvider,
              updates: {
                model: modelId,
                ...(effort ? { thinkingByModel: { [modelId]: effort } } : {}),
              },
            }),
          );
        } catch (error) {
          showConfigRequestError(toast, t, error, serverId);
        }
      });
    },
    [
      agentId,
      agentProvider,
      agent?.cloudModelLocked,
      agent?.thinkingOptionId,
      models,
      supportsConfigApply,
      client,
      gate,
      serverId,
      supportsPresetSelection,
      presetPermissionDenied,
      refreshPresetContext,
      t,
      toast,
      updatePreferences,
    ],
  );
  const handleSelectCommandCenterModel = useCallback(
    (_provider: AgentProvider, modelId: string) => handleSelectModel(modelId),
    [handleSelectModel],
  );

  // A running agent is one provider's process, so only that provider's profiles
  // can apply to it.
  const profileProviders = useMemo(() => (agentProvider ? [agentProvider] : []), [agentProvider]);
  const profileModeIds = useMemo(
    () => resolveSnapshotModeIds(snapshotSelectedEntry),
    [snapshotSelectedEntry],
  );
  const profileTarget = useMemo<AgentProfileApplyTarget>(
    () => ({ kind: "agent", agentId, availableModeIds: profileModeIds }),
    [agentId, profileModeIds],
  );
  const agentProfiles = useAgentProfilePicker({
    serverId,
    availableProviders: profileProviders,
    target: profileTarget,
    gate,
  });
  const handleEditAgentProfiles = useEditAgentProfilesNavigation(serverId, agentProfiles !== null);

  const modelPresets = useMemo<ModelPresetControls>(
    () => ({
      cwd: agent?.cwd,
      contextAgentId: agentId,
      contextRevision: agent?.modelPresetRevision,
      selectionKnown: presetPermissionDenied
        ? true
        : !supportsPresetSelection || presetContextValid,
      presetActive: presetPermissionDenied && agent?.hasSelectedModelPreset === true,
      supported: supportsPresetSelection && !presetPermissionDenied,
      permissionDenied: presetPermissionDenied,
      selected:
        selectedPreset && agentProvider ? { ...selectedPreset, provider: agentProvider } : null,
      apply: (provider, _configuration, preset) => {
        if (
          !client ||
          provider !== agentProvider ||
          !preset.source ||
          !supportsPresetSelection ||
          presetPermissionDenied
        )
          return;
        void gate.run(async () => {
          try {
            const notice = await client.selectAgentModelPreset(agentId, {
              name: preset.name,
              source: preset.source!,
            });
            showProviderNoticeToast(toast, notice);
            void refreshPresetContext();
          } catch (error) {
            showConfigRequestError(toast, t, error, serverId);
          }
        });
      },
    }),
    [
      agent?.cwd,
      agent?.modelPresetRevision,
      agent?.hasSelectedModelPreset,
      agentId,
      agentProvider,
      client,
      gate,
      serverId,
      supportsPresetSelection,
      presetPermissionDenied,
      presetContextValid,
      selectedPreset,
      refreshPresetContext,
      t,
      toast,
    ],
  );

  const handleSelectThinkingOption = useCallback(
    (thinkingOptionId: string) => {
      if (!client || !agentProvider || presetRestricted) return;
      void gate.run(async () => {
        try {
          const notice = await client.setAgentThinkingOption(agentId, thinkingOptionId);
          showProviderNoticeToast(toast, notice);
          if (activeModelId)
            await updatePreferences((current) =>
              mergeProviderPreferences({
                preferences: current,
                provider: agentProvider,
                updates: {
                  model: activeModelId,
                  thinkingByModel: { [activeModelId]: thinkingOptionId },
                },
              }),
            );
        } catch (error) {
          showConfigRequestError(toast, t, error, serverId);
        }
      });
    },
    [
      activeModelId,
      presetRestricted,
      agentId,
      agentProvider,
      client,
      gate,
      serverId,
      t,
      toast,
      updatePreferences,
    ],
  );

  const handleSetFeature = useCallback(
    (featureId: string, value: unknown) => {
      if (!client || !agentProvider || (presetRestricted && isPresetOwnedFeature(featureId)))
        return;
      void gate.run(async () => {
        try {
          await client.setAgentFeature(agentId, featureId, value);
          await updatePreferences((current) =>
            mergeProviderPreferences({
              preferences: current,
              provider: agentProvider,
              updates: { featureValues: { [featureId]: value } },
            }),
          );
        } catch (error) {
          showConfigRequestError(toast, t, error, serverId);
        }
      });
    },
    [presetRestricted, agentId, agentProvider, client, gate, serverId, t, toast, updatePreferences],
  );

  const commandCenterControls = useMemo<AgentControlCommandCenterSource>(
    () => ({
      serverId,
      ownerKey: agentId,
      provider: agentProvider,
      providerDefinitions: modeProviderDefinitions,
      models: {
        providers: agent?.cloudModelLocked ? [] : agentModelSelectorProviders,
        selectedProvider: agentProvider,
        selectedModelId: presetRestricted ? null : activeModelId,
        select: handleSelectCommandCenterModel,
      },
      thinking: {
        options: presetRestricted ? [] : modelSelection.thinkingOptions,
        selectedId: modelSelection.selectedThinkingId,
        select: handleSelectThinkingOption,
      },
      modes: commandCenterModes,
      features: {
        list: presetRestricted
          ? agent?.features?.filter((feature) => !isPresetOwnedFeature(feature.id))
          : agent?.features,
        set: handleSetFeature,
      },
    }),
    [
      activeModelId,
      agent?.cloudModelLocked,
      agent?.features,
      agentId,
      agentModelSelectorProviders,
      agentProvider,
      commandCenterModes,
      handleSelectCommandCenterModel,
      handleSelectThinkingOption,
      handleSetFeature,
      modeProviderDefinitions,
      modelSelection.selectedThinkingId,
      modelSelection.thinkingOptions,
      presetRestricted,
      serverId,
    ],
  );

  const commandCenterRegistration = (
    <AgentControlCommandCenterRegistration
      sourceId={`agent:${serverId}:${agentId}`}
      enabled={Boolean(client) && !gate.busy}
      controls={commandCenterControls}
    />
  );

  const handleModelSelectorOpen = useCallback(() => {
    refetchSnapshotIfStale(agentProvider);
  }, [agentProvider, refetchSnapshotIfStale]);

  const handleRetryModelProvider = useCallback(
    (provider: AgentProvider) => {
      void refreshSnapshot([provider]);
    },
    [refreshSnapshot],
  );

  const orchestrationConfig = useMemo(
    () => readOrchestrationRuntimeInfo(agent?.rawRuntimeInfo)?.configuration ?? null,
    [agent?.rawRuntimeInfo],
  );

  if (!agent) {
    return null;
  }

  const modelHint = agent.cloudModelLocked ? t("agentControls.cloud.modelLocked") : null;
  return (
    <>
      {commandCenterRegistration}
      <ControlledAgentControls
        provider={agent.provider}
        modelSelectorProviders={agentModelSelectorProviders}
        selectedModelId={modelSelection.activeModelId ?? undefined}
        modelPresets={modelPresets}
        orchestrationConfig={orchestrationConfig}
        fixedModel={
          modelHint ? (
            <AgentControlTrigger
              icon={Lock}
              surface="toolbar"
              label={modelSelection.displayModel}
              accessibilityLabel={`${modelSelection.displayModel}. ${modelHint}`}
              onPress={() => toast.show(modelHint, { variant: "info" })}
            />
          ) : undefined
        }
        onSelectModel={agent.cloudModelLocked ? undefined : handleSelectModel}
        agentProfiles={agentProfiles}
        onApplyAgentProfile={agentProfiles?.applyProfile}
        onEditAgentProfiles={handleEditAgentProfiles}
        thinkingOptions={thinkingOptions.length > 0 ? thinkingOptions : undefined}
        selectedThinkingOptionId={modelSelection.selectedThinkingId ?? undefined}
        onSelectThinkingOption={handleSelectThinkingOption}
        features={agent.features}
        onSetFeature={handleSetFeature}
        isModelLoading={snapshotIsLoading || selectedProviderIsLoading}
        onModelSelectorOpen={handleModelSelectorOpen}
        onRetryModelProvider={handleRetryModelProvider}
        isRetryingModelProvider={snapshotIsRefreshing}
        onDropdownClose={onDropdownClose}
        disabled={!client || gate.busy}
        modeControl={modeControl}
        modelSelectorServerId={serverId}
        isCompactLayout={isCompactLayout}
      />
    </>
  );
});

export function DraftAgentControls({
  cloudEnvironmentEditor,
  providerDefinitions,
  selectedProvider,
  modeOptions,
  selectedMode,
  onSelectMode,
  selectedModel,
  onSelectModel,
  modelSelectorProviders,
  isAllModelsLoading,
  onSelectProviderAndModel,
  thinkingOptions,
  selectedThinkingOptionId,
  onSelectThinkingOption,
  onApplyAgentProfile,
  onApplyModelPreset,
  selectedModelPreset,
  supportsModelPresetSelection,
  presetPermissionDenied,
  modelPresetPending,
  modelSelectorCwd,
  features,
  onSetFeature,
  onDropdownClose,
  onModelSelectorOpen,
  onRetryModelProvider,
  isRetryingModelProvider = false,
  disabled = false,
  modelSelectorServerId = null,
  isCompactLayout,
}: DraftAgentControlsProps) {
  const { t } = useTranslation();
  const mappedThinkingOptions = useMemo<AgentControlOption[]>(() => {
    return toThinkingControlOptions(thinkingOptions, t);
  }, [thinkingOptions, t]);

  const effectiveSelectedThinkingOption =
    selectedThinkingOptionId || mappedThinkingOptions[0]?.id || undefined;

  // The draft form is the one surface that can switch provider, so every profile
  // the host can actually run is offered here.
  const profileProviders = useMemo(
    () => modelSelectorProviders.map((entry) => entry.id),
    [modelSelectorProviders],
  );
  const profileTarget = useMemo<AgentProfileApplyTarget>(
    () => ({
      kind: "draft",
      controls: {
        applyProfile: onApplyAgentProfile,
      },
    }),
    [onApplyAgentProfile],
  );
  const agentProfiles = useAgentProfilePicker({
    serverId: modelSelectorServerId,
    availableProviders: profileProviders,
    target: profileTarget,
  });
  const handleEditAgentProfiles = useEditAgentProfilesNavigation(
    modelSelectorServerId,
    agentProfiles !== null,
  );

  const modelPresets = useMemo<ModelPresetControls | undefined>(
    () =>
      onApplyModelPreset
        ? {
            cwd: modelSelectorCwd,
            selected: selectedModelPreset,
            supported: supportsModelPresetSelection,
            permissionDenied: presetPermissionDenied,
            selectionKnown: !modelPresetPending,
            apply: onApplyModelPreset,
          }
        : undefined,
    [
      modelSelectorCwd,
      onApplyModelPreset,
      selectedModelPreset,
      supportsModelPresetSelection,
      presetPermissionDenied,
      modelPresetPending,
    ],
  );

  const modeControl = useMemo<AgentModeControlValue | null>(
    () =>
      selectedProvider && modeOptions.length > 0
        ? {
            provider: selectedProvider,
            providerDefinitions,
            modeOptions,
            selectedModeId: selectedMode,
            onSelectMode,
            disabled,
          }
        : null,
    [selectedProvider, providerDefinitions, modeOptions, selectedMode, onSelectMode, disabled],
  );

  return (
    <>
      {cloudEnvironmentEditor && selectedProvider === "codex-cloud" && (
        <AdaptiveRenameModal
          visible
          title={t("agentControls.cloud.title")}
          submitLabel={t("common.actions.save")}
          initialValue={cloudEnvironmentEditor.initialValue}
          testID="cloud-environment"
          maxLength={256}
          onClose={cloudEnvironmentEditor.close}
          onSubmit={(input) => {
            const id = input.trim();
            if (
              !/^[a-z0-9_.][a-z0-9_.-]{0,255}$/i.test(id) ||
              id === "auto" ||
              id === "__enter__"
            ) {
              throw new Error(t("agentControls.cloud.invalid"));
            }
            onSetFeature?.("environmentId", id);
          }}
        />
      )}
      <ControlledAgentControls
        provider={selectedProvider ?? ""}
        modelSelectorProviders={modelSelectorProviders}
        selectedModelId={selectedModel}
        onSelectModel={onSelectModel}
        onSelectProviderAndModel={onSelectProviderAndModel}
        isModelLoading={isAllModelsLoading}
        agentProfiles={agentProfiles}
        modelPresets={modelPresets}
        onApplyAgentProfile={agentProfiles?.applyProfile}
        onEditAgentProfiles={handleEditAgentProfiles}
        thinkingOptions={mappedThinkingOptions.length > 0 ? mappedThinkingOptions : undefined}
        selectedThinkingOptionId={effectiveSelectedThinkingOption}
        onSelectThinkingOption={onSelectThinkingOption}
        features={features}
        onSetFeature={onSetFeature}
        onDropdownClose={onDropdownClose}
        onModelSelectorOpen={onModelSelectorOpen}
        onRetryModelProvider={onRetryModelProvider}
        isRetryingModelProvider={isRetryingModelProvider}
        disabled={disabled}
        modeControl={modeControl}
        modelSelectorServerId={modelSelectorServerId}
        isCompactLayout={isCompactLayout}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    minWidth: 0,
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    overflow: "hidden",
  },
  // The model name is the longest label in the row, so it absorbs the squeeze
  // first; sibling labels like the mode only shrink once it hits its floor.
  modelControl: {
    minWidth: 64,
    flexShrink: 100,
  },
  modeIconBadge: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 0,
    flexShrink: 0,
    backgroundColor: "transparent",
    borderRadius: theme.borderRadius.full,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: theme.fontSize.base * 1.4,
  },
  combinedSheetControls: {
    gap: theme.spacing[1],
  },
}));
