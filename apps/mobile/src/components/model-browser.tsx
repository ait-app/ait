import { createContext, useCallback, useContext, useMemo, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type AccessibilityActionEvent,
  type GestureResponderEvent,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  FlatList as SheetFlatList,
  ScrollView as SheetScrollView,
} from "@/components/ui/scroll-view";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AlertTriangle, Check, ChevronRight, Pencil, Search, Settings } from "lucide-react-native";
import type { AgentOrchestrationConfiguration, AgentProvider } from "@ait/protocol/agent-types";
import { buildOrchestrationConfigRows } from "@/agent-controls/orchestration";
import {
  AgentProfileGlyph,
  type AgentProfilePicker,
  type AgentProfilePickerRow as AgentProfilePickerRowModel,
} from "@/agent-profiles";
import type { SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { extraMutedIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import { getProviderIcon } from "@/components/provider-icons";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import {
  buildProviderQualifiedDescription,
  filterAndRankModelRows,
  getProviderModelRows,
  resolveSelectedModelLabel,
  type ProviderSelectionModelRow,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { isModelReference } from "@/provider-selection/model-catalog";
import { partitionShownModels } from "@/provider-selection/model-curation";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { useCurrentOverlayLayer } from "@/lib/overlay-root";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import {
  groupModelRows,
  type ModelConnection,
  resolveInitialModelBrowserView,
  resolveDesktopFixedHeight,
  resolveModelBrowserAllView,
  type ModelBrowserView,
} from "@/components/model-browser-view";
import {
  ProviderModelPresets,
  useProviderModelPresetChoices,
} from "@/components/provider-model-presets";
import type { ModelPresetControls } from "@/agent-controls/model-presets";

const ThemedAlertTriangle = withUnistyles(AlertTriangle);
const ThemedCheck = withUnistyles(Check);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const ThemedPencil = withUnistyles(Pencil);
const ThemedSearch = withUnistyles(Search);
const ThemedSettings = withUnistyles(Settings);

function ProviderSettingsAction({
  accessibilityLabel,
  provider,
  serverId,
  cwd,
}: {
  accessibilityLabel: string;
  provider: string;
  serverId: string | null;
  cwd?: string | null;
}) {
  const overlayParentLayer = useCurrentOverlayLayer();
  const handlePress = useCallback(() => {
    if (!serverId) return;
    useProviderSettingsStore
      .getState()
      .open({ serverId, provider, cwd: cwd ?? undefined, overlayParentLayer });
  }, [cwd, overlayParentLayer, provider, serverId]);

  return (
    <Pressable
      onPress={handlePress}
      disabled={!serverId}
      hitSlop={8}
      style={iconButtonStyle}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      testID={`selector-header-settings-${provider}`}
    >
      <HeaderSettingsIcon disabled={!serverId} />
    </Pressable>
  );
}

function AgentProfilesEditAction({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Tooltip delayDuration={250} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <Pressable
          onPress={onPress}
          hitSlop={8}
          style={iconButtonStyle}
          accessibilityRole="button"
          accessibilityLabel={t("modelSelector.editProfilesLabel")}
          testID="model-profiles-edit"
        >
          <ThemedPencil size={ICON_SIZE.xs} uniProps={extraMutedIconColorMapping} />
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{t("modelSelector.editProfilesLabel")}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

const IndependentScrollGestureContext = createContext<ReturnType<typeof Gesture.Native> | null>(
  null,
);

const headerSettingsMapping = (disabled: boolean) => (theme: Theme) => ({
  color: disabled ? theme.colors.border : theme.colors.foregroundMuted,
});

interface ModelBrowserInput {
  providers: ProviderSelectorProvider[];
  selectedProvider: string;
  selectedModel: string;
  isLoading: boolean;
  autoFocusSearch?: boolean;
  /** Pinned above the provider list on the root view. `null` hides the section. */
  profiles?: AgentProfilePicker | null;
  serverId?: string | null;
  cwd?: string | null;
}

export interface ModelBrowserState {
  serverId: string | null;
  providers: ProviderSelectorProvider[];
  /** True until the host has answered which providers it offers. */
  isLoading: boolean;
  selectedProvider: string;
  selectedModel: string;
  profiles: AgentProfilePicker | null;
  view: ModelBrowserView;
  searchQuery: string;
  isSearchFocused: boolean;
  header: SheetHeader;
  selectedModelLabel: string;
  triggerLabel: string;
  desktopFixedHeight: number | undefined;
  isProviderView: boolean;
  prepareToOpen: () => void;
  showAll: () => void;
  reset: () => void;
  drillDown: (providerId: string, providerLabel: string, connection?: ModelConnection) => void;
}

interface ModelBrowserProps {
  state: ModelBrowserState;
  onSelect: (provider: string, modelId: string) => void;
  /** Applying a profile resolves the pick and dismisses, exactly like a model row. */
  onApplyProfile?: (profileId: string) => void;
  modelPresets?: ModelPresetControls;
  onEditProfiles?: () => void;
  onRetryProvider?: (provider: AgentProvider) => void;
  isRetryingProvider?: boolean;
  scrolling?: "sheet" | "independent";
  /** Empty focused search shows all model rows instead of the browse root. */
  searchAllOnFocus?: boolean;
  /** Replaces provider rows only while the all-provider search is empty. */
  rootBrowseContent?: React.ReactNode;
  /** Hide the pinned Profiles section while still using rows for model matching. */
  showProfilesSection?: boolean;
  /** Readonly planner/executor configuration reported by the host; absent means never guess. */
  orchestrationConfig?: AgentOrchestrationConfiguration | null;
}

type ProviderGlyphTone = "muted" | "foreground";

export function ModelProviderGlyph({
  provider,
  serverId,
  size,
  tone = "muted",
}: {
  provider: string;
  serverId: string | null;
  size: number;
  tone?: ProviderGlyphTone;
}) {
  const Icon = getProviderIcon(provider, serverId);
  const color =
    tone === "foreground" ? styles.providerIconForeground.color : styles.providerIconMuted.color;
  return <Icon size={size} color={color} />;
}

function HeaderSettingsIcon({ disabled }: { disabled: boolean }) {
  const uniProps = useMemo(() => headerSettingsMapping(disabled), [disabled]);
  return <ThemedSettings size={ICON_SIZE.sm} uniProps={uniProps} />;
}

function iconButtonStyle({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) {
  return [
    styles.rowIconButton,
    Boolean(hovered) && styles.rowIconButtonHovered,
    pressed && styles.rowIconButtonPressed,
  ];
}

export function useModelBrowser({
  providers,
  selectedProvider,
  selectedModel,
  isLoading,
  autoFocusSearch = isWeb,
  profiles = null,
  serverId = null,
  cwd,
}: ModelBrowserInput): ModelBrowserState {
  const { t } = useTranslation();
  const [view, setView] = useState<ModelBrowserView>({ kind: "all" });
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [searchResetKey, bumpSearchResetKey] = useReducer((key: number) => key + 1, 0);
  const hasProfiles = (profiles?.rows.length ?? 0) > 0;

  const initialView = useMemo(
    () =>
      resolveInitialModelBrowserView({
        providers,
        selectedProvider,
        selectedModel,
        hasProfiles,
      }),
    [hasProfiles, providers, selectedModel, selectedProvider],
  );

  const prepareToOpen = useCallback(() => {
    setView(initialView);
  }, [initialView]);

  const reset = useCallback(() => {
    setSearchQuery("");
    setIsSearchFocused(false);
    bumpSearchResetKey();
  }, []);

  const showAll = useCallback(() => {
    setView({ kind: "all" });
    reset();
  }, [reset]);

  const drillDown = useCallback(
    (providerId: string, providerLabel: string, connection?: ModelConnection) => {
      setView({ kind: "provider", providerId, providerLabel, connection });
      reset();
    },
    [reset],
  );

  const singleProviderView = providers.length === 1;
  const header = useMemo<SheetHeader>(() => {
    if (view.kind === "all") {
      return {
        title: t("modelSelector.title"),
        search: {
          onChange: setSearchQuery,
          onFocus: () => setIsSearchFocused(true),
          onBlur: () => setIsSearchFocused(false),
          resetKey: `all:${searchResetKey}`,
          placeholder: t("modelSelector.searchAllPlaceholder"),
          autoFocus: autoFocusSearch,
          testID: "model-search-all-input",
        },
      };
    }
    return {
      title: view.connection?.name ?? view.providerLabel,
      leading: (
        <ModelProviderGlyph
          provider={view.providerId}
          serverId={serverId}
          size={ICON_SIZE.md}
          tone="foreground"
        />
      ),
      back: view.connection
        ? { onPress: () => drillDown(view.providerId, view.providerLabel) }
        : singleProviderView
          ? undefined
          : { onPress: showAll },
      actions: (
        <View style={styles.headerActionRow}>
          <ProviderSettingsAction
            serverId={serverId}
            cwd={cwd}
            provider={view.providerId}
            accessibilityLabel={t("modelSelector.openProviderSettings", {
              provider: view.providerLabel,
            })}
          />
        </View>
      ),
      search: {
        onChange: setSearchQuery,
        onFocus: () => setIsSearchFocused(true),
        onBlur: () => setIsSearchFocused(false),
        resetKey: `${view.providerId}:${searchResetKey}`,
        placeholder: t("modelSelector.searchPlaceholder"),
        autoFocus: autoFocusSearch,
        testID: "model-search-input",
      },
    };
  }, [
    autoFocusSearch,
    cwd,
    drillDown,
    searchResetKey,
    serverId,
    singleProviderView,
    showAll,
    t,
    view,
  ]);

  const selectedModelLabel = useMemo(
    () =>
      resolveSelectedModelLabel({
        providers,
        selectedProvider,
        selectedModel,
        isLoading,
      }),
    [isLoading, providers, selectedModel, selectedProvider],
  );

  const isSearching = normalizeSearchQuery(searchQuery).length > 0;
  const profileRows = profiles ? profiles.rows : null;
  const desktopFixedHeight = useMemo(
    () => resolveDesktopFixedHeight({ view, providers, profileRows, isSearching }),
    [isSearching, profileRows, providers, view],
  );

  return {
    serverId,
    providers,
    isLoading,
    selectedProvider,
    selectedModel,
    profiles,
    view,
    searchQuery,
    isSearchFocused,
    header,
    selectedModelLabel,
    triggerLabel: selectedModelLabel,
    desktopFixedHeight,
    isProviderView: view.kind === "provider",
    prepareToOpen,
    showAll,
    reset,
    drillDown,
  };
}

function normalizeSearchQuery(value: string): string {
  return value.trim().toLowerCase();
}

interface ModelBrowserPressableProps {
  children: React.ReactNode | ((state: PressableStateCallbackType) => React.ReactNode);
  style?:
    | StyleProp<ViewStyle>
    | ((state: PressableStateCallbackType & { hovered?: boolean }) => StyleProp<ViewStyle>);
  onPress: () => void;
  disabled?: boolean;
  hitSlop?: number;
  accessibilityLabel?: string;
  /** Only rows that can express selection pass this; the rest stay unannotated. */
  accessibilitySelected?: boolean;
  testID?: string;
}

function ModelBrowserPressable({
  children,
  style,
  onPress,
  disabled = false,
  hitSlop,
  accessibilityLabel,
  accessibilitySelected,
  testID,
}: ModelBrowserPressableProps) {
  const independentScrollGesture = useContext(IndependentScrollGestureContext);
  const [pressed, setPressed] = useState(false);
  // Android's scroll handler must keep the pointer stream until release so a
  // fling survives leaving the short viewport. A simultaneous Tap keeps rows
  // interactive, while maxDistance makes a real scroll fail instead of select.
  const tapGesture = useMemo(() => {
    const gesture = Gesture.Tap()
      .enabled(!disabled)
      .maxDistance(8)
      .shouldCancelWhenOutside(true)
      .runOnJS(true)
      .onBegin(() => setPressed(true))
      .onEnd((_event, success) => {
        if (success && !disabled) onPress();
      })
      .onFinalize(() => setPressed(false));
    if (hitSlop !== undefined) gesture.hitSlop(hitSlop);
    if (independentScrollGesture) {
      gesture.simultaneousWithExternalGesture(independentScrollGesture);
    }
    return gesture;
  }, [disabled, hitSlop, independentScrollGesture, onPress]);
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      if (!disabled) onPress();
    },
    [disabled, onPress],
  );
  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      if (!disabled && event.nativeEvent.actionName === "activate") onPress();
    },
    [disabled, onPress],
  );
  const accessibilityState = useMemo(
    () =>
      accessibilitySelected === undefined && !disabled
        ? undefined
        : {
            ...(accessibilitySelected === undefined ? {} : { selected: accessibilitySelected }),
            ...(disabled ? { disabled: true } : {}),
          },
    [accessibilitySelected, disabled],
  );

  if (!independentScrollGesture) {
    return (
      <Pressable
        onPress={handlePress}
        disabled={disabled}
        hitSlop={hitSlop}
        style={style}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        aria-selected={accessibilitySelected}
        testID={testID}
      >
        {children}
      </Pressable>
    );
  }

  const state = { pressed };
  const resolvedStyle = typeof style === "function" ? style(state) : style;
  const resolvedChildren = typeof children === "function" ? children(state) : children;
  return (
    <GestureDetector gesture={tapGesture}>
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        aria-selected={accessibilitySelected}
        accessibilityActions={[{ name: "activate" }]}
        onAccessibilityAction={handleAccessibilityAction}
        style={resolvedStyle}
        testID={testID}
      >
        {resolvedChildren}
      </View>
    </GestureDetector>
  );
}

type ModelBrowserRowTone = "default" | "elevated" | "drillDown";

function ModelBrowserRow({
  label,
  description,
  leadingSlot,
  trailingSlot,
  selected = false,
  selectionIndicator = false,
  tone = "default",
  labelMuted = false,
  spacing = "model",
  onPress,
  disabled = false,
  testID,
}: {
  label: string;
  description?: string;
  leadingSlot: React.ReactNode;
  trailingSlot?: React.ReactNode;
  selected?: boolean;
  selectionIndicator?: boolean;
  tone?: ModelBrowserRowTone;
  /** For rows that offer an action rather than name a thing you can pick. */
  labelMuted?: boolean;
  spacing?: "model" | "provider";
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
}) {
  const pressableStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.browserRow,
      spacing === "model" && styles.browserModelRow,
      Boolean(hovered) &&
        (tone === "elevated" ? styles.browserRowHoveredElevated : styles.browserRowHovered),
      pressed && (tone === "default" ? styles.browserRowPressed : styles.browserRowPressedElevated),
      disabled && styles.browserRowDisabled,
    ],
    [disabled, spacing, tone],
  );
  const contentStyle = useMemo(
    () => [styles.browserRowText, description && styles.browserRowTextInline],
    [description],
  );
  const hasTrailing = selected || trailingSlot;

  return (
    <ModelBrowserPressable
      onPress={onPress}
      disabled={disabled}
      style={pressableStyle}
      // A profile row is an action, not a selection, so it carries no selection
      // state at all — only rows that draw the checkmark claim one.
      accessibilitySelected={selectionIndicator ? selected : undefined}
      testID={testID}
    >
      <View style={styles.browserRowContent}>
        <View style={styles.browserRowLeading}>{leadingSlot}</View>
        <View style={contentStyle}>
          <Text
            numberOfLines={1}
            style={labelMuted ? styles.browserRowLabelMuted : styles.browserRowLabel}
          >
            {label}
          </Text>
          {description ? (
            <Text numberOfLines={1} style={styles.browserRowDescription}>
              {description}
            </Text>
          ) : null}
        </View>
        {hasTrailing ? (
          <View style={styles.browserRowTrailing}>
            {selectionIndicator ? (
              <View style={styles.browserRowSelection}>
                {selected ? (
                  <ThemedCheck size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
                ) : null}
              </View>
            ) : null}
            {trailingSlot}
          </View>
        ) : null}
      </View>
    </ModelBrowserPressable>
  );
}

function ModelRow({
  row,
  serverId,
  isSelected,
  showProviderLabel = false,
  onSelect,
}: {
  row: ProviderSelectionModelRow;
  serverId: string | null;
  isSelected: boolean;
  showProviderLabel?: boolean;
  onSelect: (provider: string, modelId: string) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(row.provider, row.modelId);
  }, [onSelect, row.modelId, row.provider]);
  const leadingSlot = useMemo(
    () => <ModelProviderGlyph provider={row.provider} serverId={serverId} size={ICON_SIZE.sm} />,
    [row.provider, serverId],
  );

  const description = showProviderLabel ? buildProviderQualifiedDescription(row) : row.description;

  const pressableStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.browserRow,
      styles.browserModelRow,
      Boolean(hovered) && styles.browserRowHovered,
      pressed && styles.browserRowPressed,
    ],
    [],
  );

  return (
    <ModelBrowserPressable
      onPress={handlePress}
      style={pressableStyle}
      accessibilitySelected={isSelected}
      testID={`model-row-${row.provider}-${row.modelId}`}
    >
      <View style={styles.browserRowContent}>
        <View style={styles.browserRowLeading}>{leadingSlot}</View>
        <View style={[styles.browserRowText, description && styles.browserRowTextInline]}>
          {/* Gateway models share a long provider prefix; keep both ends visible. */}
          <Text numberOfLines={1} ellipsizeMode="middle" style={styles.browserRowLabel}>
            {row.modelLabel}
          </Text>
          {description ? (
            <Text numberOfLines={1} style={styles.browserRowDescription}>
              {description}
            </Text>
          ) : null}
        </View>
        <View style={styles.browserRowTrailing}>
          <View style={styles.browserRowSelection}>
            {isSelected ? (
              <ThemedCheck size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
            ) : null}
          </View>
        </View>
      </View>
    </ModelBrowserPressable>
  );
}

function AgentProfilePickerRowView({
  row,
  onApply,
}: {
  row: AgentProfilePickerRowModel;
  onApply: (profileId: string) => void;
}) {
  const handlePress = useCallback(() => onApply(row.id), [onApply, row.id]);
  const leadingSlot = useMemo(
    () => <AgentProfileGlyph icon={row.icon} color={row.color} size={ICON_SIZE.sm} />,
    [row.color, row.icon],
  );
  return (
    <ModelBrowserRow
      label={row.name}
      description={row.summary}
      tone="elevated"
      onPress={handlePress}
      leadingSlot={leadingSlot}
      testID={`model-profile-row-${row.id}`}
    />
  );
}

/**
 * Pinned above the provider list. Rows are actions, not selections: applying a
 * profile writes its values into the composer and nothing stays bound to it, so
 * there is no checkmark and no active row to show.
 */
function AgentProfilesPickerSection({
  rows,
  onApplyProfile,
  onEditProfiles,
}: {
  rows: AgentProfilePickerRowModel[];
  onApplyProfile?: (profileId: string) => void;
  onEditProfiles?: () => void;
}) {
  const { t } = useTranslation();
  const handleApply = useCallback(
    (profileId: string) => onApplyProfile?.(profileId),
    [onApplyProfile],
  );
  return (
    <View style={styles.profilesContainer}>
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionHeadingText}>{t("modelSelector.profiles")}</Text>
        {onEditProfiles ? (
          <View style={styles.sectionHeadingAction}>
            <AgentProfilesEditAction onPress={onEditProfiles} />
          </View>
        ) : null}
      </View>
      {rows.map((row) => (
        <AgentProfilePickerRowView key={row.id} row={row} onApply={handleApply} />
      ))}
    </View>
  );
}

function GroupProviderButton({
  provider,
  serverId,
  onDrillDown,
}: {
  provider: ProviderSelectorProvider;
  serverId: string | null;
  onDrillDown: (providerId: string, providerLabel: string) => void;
}) {
  const { t } = useTranslation();
  const selection = provider.modelSelection;
  const handlePress = useCallback(() => {
    onDrillDown(provider.id, provider.label);
  }, [onDrillDown, provider.id, provider.label]);

  const stateNode = useMemo(() => {
    if (selection.kind === "models" && !selection.error) {
      const count = selection.rows.length;
      return (
        <Text style={styles.drillDownCount}>
          {t(count === 1 ? "modelSelector.modelCount" : "modelSelector.modelCountPlural", {
            count,
          })}
        </Text>
      );
    }
    if (selection.kind === "loading") {
      return (
        <View style={styles.rowStateInline}>
          <View style={styles.rowSpinner}>
            <ThemedLoadingSpinner size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
          </View>
          <Text style={styles.drillDownCount}>{t("modelSelector.loadingShort")}</Text>
        </View>
      );
    }
    return (
      <View style={styles.rowStateInline}>
        <ThemedAlertTriangle size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
        <Text style={styles.drillDownCount}>{t("modelSelector.error")}</Text>
      </View>
    );
  }, [selection, t]);
  const leadingSlot = useMemo(
    () => <ModelProviderGlyph provider={provider.id} serverId={serverId} size={ICON_SIZE.sm} />,
    [provider.id, serverId],
  );
  const trailingSlot = useMemo(
    () => (
      <View style={styles.drillDownTrailing}>
        {stateNode}
        <ThemedChevronRight size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
      </View>
    ),
    [stateNode],
  );

  return (
    <ModelBrowserRow
      label={provider.label}
      leadingSlot={leadingSlot}
      trailingSlot={trailingSlot}
      tone="drillDown"
      spacing="provider"
      onPress={handlePress}
      testID={`model-provider-${provider.id}`}
    />
  );
}

function GroupedProviderRows({
  providers,
  serverId,
  onDrillDown,
}: {
  providers: ProviderSelectorProvider[];
  serverId: string | null;
  onDrillDown: (providerId: string, providerLabel: string) => void;
}) {
  return (
    <View>
      {providers.map((provider, index) => (
        <View key={provider.id}>
          {index > 0 ? <View style={styles.separator} /> : null}
          <GroupProviderButton provider={provider} serverId={serverId} onDrillDown={onDrillDown} />
        </View>
      ))}
    </View>
  );
}

function IndependentScrollBoundary({ children }: { children: React.ReactElement }) {
  // Prevent the parent sheet from cancelling Android's native scroll when the
  // finger crosses this viewport; receiving ACTION_UP is what preserves fling.
  const nativeScrollGesture = useMemo(
    () =>
      Gesture.Native()
        .shouldActivateOnStart(true)
        .shouldCancelWhenOutside(false)
        .disallowInterruption(true),
    [],
  );

  if (Platform.OS !== "android") {
    return children;
  }

  return (
    <IndependentScrollGestureContext.Provider value={nativeScrollGesture}>
      <GestureDetector gesture={nativeScrollGesture}>{children}</GestureDetector>
    </IndependentScrollGestureContext.Provider>
  );
}

function getModelRowKey(row: ProviderSelectionModelRow): string {
  return row.favoriteKey;
}

function IndependentProviderList({ children }: { children: React.ReactNode }) {
  return (
    <IndependentScrollBoundary>
      <ScrollView
        style={styles.virtualizedModelList}
        contentContainerStyle={[
          styles.virtualizedModelListContent,
          styles.virtualizedProviderListContent,
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled
        testID="compact-provider-list"
      >
        {children}
      </ScrollView>
    </IndependentScrollBoundary>
  );
}

function ModelRowList({
  rows,
  serverId,
  selectedProvider,
  selectedModel,
  onSelect,
  showProviderLabel = false,
  header,
  footer,
  scrolling,
}: {
  rows: ProviderSelectionModelRow[];
  serverId: string | null;
  selectedProvider: string;
  selectedModel: string;
  onSelect: (provider: string, modelId: string) => void;
  showProviderLabel?: boolean;
  header?: React.ReactElement;
  footer?: React.ReactElement;
  scrolling: "sheet" | "independent";
}) {
  const isCompact = useIsCompactFormFactor();
  const renderItem = useCallback(
    ({ item }: { item: ProviderSelectionModelRow }) => (
      <ModelRow
        row={item}
        serverId={serverId}
        isSelected={
          item.provider === selectedProvider && isModelReference(item.modelId, selectedModel)
        }
        showProviderLabel={showProviderLabel}
        onSelect={onSelect}
      />
    ),
    [onSelect, selectedModel, selectedProvider, serverId, showProviderLabel],
  );
  if (scrolling === "independent") {
    return (
      <IndependentScrollBoundary>
        <FlatList
          data={rows}
          renderItem={renderItem}
          ListHeaderComponent={header}
          ListFooterComponent={footer}
          keyExtractor={getModelRowKey}
          style={styles.virtualizedModelList}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.virtualizedModelListContent}
          nestedScrollEnabled
          testID="compact-model-list"
        />
      </IndependentScrollBoundary>
    );
  }

  if (isCompact && isNative) {
    return (
      <SheetFlatList
        data={rows}
        renderItem={renderItem}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        keyExtractor={getModelRowKey}
        style={styles.virtualizedModelList}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.virtualizedModelListContent}
      />
    );
  }

  return (
    <View>
      {header}
      {rows.map((row) => (
        <View key={row.favoriteKey}>{renderItem({ item: row })}</View>
      ))}
      {footer}
    </View>
  );
}

function ProviderErrorEmptyState({
  providerId,
  message,
  onRetryProvider,
  isRetryingProvider,
}: {
  providerId: string;
  message: string;
  onRetryProvider?: (provider: AgentProvider) => void;
  isRetryingProvider: boolean;
}) {
  const { t } = useTranslation();
  const handleRetry = useCallback(() => {
    onRetryProvider?.(providerId);
  }, [onRetryProvider, providerId]);
  return (
    <View style={styles.emptyState}>
      <ThemedAlertTriangle size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
      <Text style={styles.emptyStateText}>{message}</Text>
      {onRetryProvider ? (
        <Button variant="default" size="sm" onPress={handleRetry} disabled={isRetryingProvider}>
          {isRetryingProvider ? t("modelSelector.retrying") : t("modelSelector.retry")}
        </Button>
      ) : null}
    </View>
  );
}

/** The host answered and offers no provider: say why the list is empty and what fixes it. */
function NoProvidersEmptyState() {
  const { t } = useTranslation();
  return (
    <View style={styles.emptyState} testID="model-browser-no-providers">
      <ThemedAlertTriangle size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
      <Text style={styles.emptyStateText}>{t("modelSelector.noProviders")}</Text>
      <Text style={styles.emptyStateHint}>{t("modelSelector.noProvidersHint")}</Text>
    </View>
  );
}

function ModelSearchEmptyState() {
  const { t } = useTranslation();
  return (
    <View style={styles.emptyState}>
      <ThemedSearch size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
      <Text style={styles.emptyStateText}>{t("modelSelector.noMatches")}</Text>
    </View>
  );
}

function OrchestrationConfigSection({
  configuration,
}: {
  configuration: AgentOrchestrationConfiguration;
}) {
  const { t } = useTranslation();
  const rows = buildOrchestrationConfigRows(configuration, t);
  if (rows.length === 0) return null;
  return (
    <View style={styles.orchestrationSection} testID="model-selector-orchestration-config">
      <View style={styles.orchestrationDivider} />
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionHeadingText}>
          {t("modelSelector.orchestrationConfigHeading")}
        </Text>
      </View>
      {rows.map((row) => (
        <View
          key={row.role}
          style={styles.orchestrationRow}
          accessible
          accessibilityRole="text"
          testID={`model-selector-orchestration-${row.role}`}
        >
          <Text style={styles.orchestrationRoleLabel} numberOfLines={1}>
            {row.label}
          </Text>
          <Text style={styles.orchestrationRoleValue} numberOfLines={1}>
            {row.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

function ProviderModelBrowserContent({
  serverId,
  view,
  drillDown,
  provider,
  profiles,
  selectedProvider,
  selectedModel,
  normalizedQuery,
  onSelect,
  onApplyProfile,
  modelPresets,
  onEditProfiles,
  showProfilesSection = true,
  orchestrationConfig,
  onRetryProvider,
  isRetryingProvider,
  scrolling,
}: {
  serverId: string | null;
  drillDown: ModelBrowserState["drillDown"];
  view: Extract<ModelBrowserView, { kind: "provider" }>;
  provider: ProviderSelectorProvider | null;
  profiles: AgentProfilePicker | null;
  selectedProvider: string;
  selectedModel: string;
  normalizedQuery: string;
  onSelect: (provider: string, modelId: string) => void;
  onApplyProfile?: (profileId: string) => void;
  modelPresets?: ModelPresetControls;
  onEditProfiles?: () => void;
  showProfilesSection?: boolean;
  orchestrationConfig?: AgentOrchestrationConfiguration | null;
  onRetryProvider?: (provider: AgentProvider) => void;
  isRetryingProvider: boolean;
  scrolling: "sheet" | "independent";
}) {
  const { t } = useTranslation();
  const { config } = useDaemonConfig(serverId);
  const shownModels = config?.providers?.[view.providerId]?.shownModels;
  const [showAllModels, setShowAllModels] = useState(false);
  // The models the user picked in Settings lead; the rest stay one press (or a search) away.
  const { primary: shownRows, folded: foldedRows } = useMemo(
    () =>
      partitionShownModels(
        provider ? getProviderModelRows(provider) : [],
        shownModels,
        view.providerId === selectedProvider ? selectedModel : "",
        (row) => row.modelId,
      ),
    [provider, selectedModel, selectedProvider, shownModels, view.providerId],
  );
  const folding = foldedRows.length > 0 && normalizedQuery.length === 0 && !view.connection;
  const { rows: visibleRows, connections } = useMemo(
    () =>
      groupModelRows(
        provider
          ? filterAndRankModelRows(
              folding && !showAllModels ? shownRows : getProviderModelRows(provider),
              normalizedQuery,
            )
          : [],
        view.connection,
      ),
    [folding, normalizedQuery, provider, showAllModels, shownRows, view.connection],
  );
  const providerProfileRows = useMemo(
    () => profiles?.rows.filter((row) => row.provider === view.providerId) ?? [],
    [profiles, view.providerId],
  );
  const presetChoices = useProviderModelPresetChoices({
    serverId,
    provider: view.providerId,
    cwd: modelPresets?.cwd,
    contextAgentId: modelPresets?.contextAgentId,
    contextRevision: modelPresets?.contextRevision,
    supportsSelection: modelPresets?.supported,
    enabled: Boolean(provider && modelPresets && !modelPresets.permissionDenied),
  });
  const profileHeader = useMemo(
    () =>
      normalizedQuery.length === 0 && showProfilesSection && profiles ? (
        <AgentProfilesPickerSection
          rows={providerProfileRows}
          onApplyProfile={onApplyProfile}
          onEditProfiles={onEditProfiles}
        />
      ) : undefined,
    [
      normalizedQuery,
      onApplyProfile,
      onEditProfiles,
      profiles,
      providerProfileRows,
      showProfilesSection,
    ],
  );

  if (!provider) return <ModelSearchEmptyState />;
  const selection = provider.modelSelection;
  if (selection.kind === "loading") {
    return (
      <View style={styles.emptyState}>
        <View style={styles.rowSpinner}>
          <ThemedLoadingSpinner size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
        </View>
        <Text style={styles.emptyStateText}>{t("modelSelector.loadingShort")}</Text>
      </View>
    );
  }
  if (selection.kind === "error") {
    return (
      <ProviderErrorEmptyState
        providerId={view.providerId}
        message={selection.message}
        onRetryProvider={onRetryProvider}
        isRetryingProvider={isRetryingProvider}
      />
    );
  }
  const presetSection = modelPresets ? (
    <ProviderModelPresets
      choices={presetChoices}
      provider={view.providerId}
      controls={modelPresets}
      models={provider.modelDefinitions ?? []}
      renderRow={(row) => (
        <ModelBrowserRow
          label={row.name}
          description={row.modelLabel}
          leadingSlot={
            <ModelProviderGlyph
              provider={view.providerId}
              serverId={serverId}
              size={ICON_SIZE.sm}
            />
          }
          onPress={row.onPress}
          disabled={row.disabled}
          selected={row.selected}
          selectionIndicator
          testID={row.testID}
        />
      )}
      query={normalizedQuery}
    />
  ) : undefined;
  const modelRowsHeading =
    !view.connection && visibleRows.length > 0 && presetChoices.presets.length > 0 ? (
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionHeadingText}>{t("modelSelector.defaultModelHeading")}</Text>
      </View>
    ) : null;
  const header = (
    <>
      {selection.error ? (
        <ProviderErrorEmptyState
          providerId={view.providerId}
          message={selection.error}
          onRetryProvider={onRetryProvider}
          isRetryingProvider={isRetryingProvider}
        />
      ) : null}
      {!view.connection && (connections.length === 0 || providerProfileRows.length > 0)
        ? profileHeader
        : null}
      {!view.connection ? presetSection : null}
      {modelRowsHeading}
      {connections.map(({ id, name, count }) => (
        <ModelBrowserRow
          key={id}
          label={name}
          leadingSlot={
            <ModelProviderGlyph
              provider={view.providerId}
              serverId={serverId}
              size={ICON_SIZE.sm}
            />
          }
          trailingSlot={
            <View style={styles.drillDownTrailing}>
              <Text style={styles.drillDownCount}>
                {t(count === 1 ? "modelSelector.modelCount" : "modelSelector.modelCountPlural", {
                  count,
                })}
              </Text>
              <ThemedChevronRight size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
            </View>
          }
          tone="drillDown"
          spacing="provider"
          onPress={() => drillDown(view.providerId, view.providerLabel, { id, name })}
          testID={`model-connection-${id}`}
        />
      ))}
    </>
  );
  const foldToggle = folding ? (
    <ModelBrowserRow
      label={
        showAllModels
          ? t("modelSelector.showShownModels")
          : t("modelSelector.showAllModels", { count: foldedRows.length })
      }
      labelMuted
      leadingSlot={<ThemedChevronRight size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />}
      onPress={() => setShowAllModels((value) => !value)}
      testID="model-browser-toggle-folded"
    />
  ) : null;
  const orchestrationFooter =
    foldToggle ||
    (normalizedQuery.length === 0 &&
      view.providerId === selectedProvider &&
      orchestrationConfig) ? (
      <>
        {foldToggle}
        {normalizedQuery.length === 0 &&
        view.providerId === selectedProvider &&
        orchestrationConfig ? (
          <OrchestrationConfigSection configuration={orchestrationConfig} />
        ) : null}
      </>
    ) : undefined;
  if (visibleRows.length === 0) {
    const content = (
      <View>
        {header}
        {orchestrationFooter}
        {view.connection ? <ModelSearchEmptyState /> : null}
      </View>
    );
    return connections.length > 0 && scrolling === "independent" ? (
      <IndependentProviderList>{content}</IndependentProviderList>
    ) : (
      content
    );
  }
  return (
    <ModelRowList
      serverId={serverId}
      rows={visibleRows}
      selectedProvider={selectedProvider}
      selectedModel={
        modelPresets?.selected?.provider === selectedProvider ||
        modelPresets?.selectionKnown === false ||
        modelPresets?.presetActive
          ? ""
          : selectedModel
      }
      onSelect={onSelect}
      header={header}
      footer={orchestrationFooter}
      scrolling={scrolling}
    />
  );
}

export function ModelBrowser({
  state,
  onSelect,
  onApplyProfile,
  modelPresets,
  onEditProfiles,
  onRetryProvider,
  isRetryingProvider = false,
  scrolling = "sheet",
  searchAllOnFocus = false,
  rootBrowseContent,
  showProfilesSection = true,
  orchestrationConfig,
}: ModelBrowserProps) {
  const {
    serverId,
    view,
    providers,
    selectedProvider,
    selectedModel,
    searchQuery,
    isSearchFocused,
    profiles,
    drillDown,
  } = state;
  const { t } = useTranslation();
  const onDrillDown = useCallback(
    (providerId: string, providerLabel: string) => {
      drillDown(providerId, providerLabel);
      onRetryProvider?.(providerId);
    },
    [onRetryProvider, drillDown],
  );
  const normalizedQuery = useMemo(() => normalizeSearchQuery(searchQuery), [searchQuery]);
  const selectedViewProvider = useMemo(
    () =>
      view.kind === "provider"
        ? (providers.find((provider) => provider.id === view.providerId) ?? null)
        : null,
    [providers, view],
  );
  const allView = useMemo(
    () =>
      resolveModelBrowserAllView({
        providers,
        normalizedQuery,
        isSearchFocused: searchAllOnFocus && isSearchFocused,
      }),
    [isSearchFocused, normalizedQuery, providers, searchAllOnFocus],
  );
  const hasResults = profiles !== null || providers.length > 0 || rootBrowseContent != null;
  const noProviders = !state.isLoading && providers.length === 0 && rootBrowseContent == null;

  if (view.kind === "provider") {
    return (
      <ProviderModelBrowserContent
        serverId={serverId}
        view={view}
        drillDown={drillDown}
        provider={selectedViewProvider}
        profiles={profiles}
        selectedProvider={selectedProvider}
        selectedModel={selectedModel}
        normalizedQuery={normalizedQuery}
        onSelect={onSelect}
        onApplyProfile={onApplyProfile}
        modelPresets={view.connection ? undefined : modelPresets}
        onEditProfiles={onEditProfiles}
        showProfilesSection={showProfilesSection}
        orchestrationConfig={orchestrationConfig}
        onRetryProvider={onRetryProvider}
        isRetryingProvider={isRetryingProvider}
        scrolling={scrolling}
      />
    );
  }

  if (allView.kind === "noSearchMatches") {
    return (
      <View style={styles.emptyState} testID="model-search-empty">
        <ThemedSearch size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
        <Text style={styles.emptyStateText}>
          {t("modelSelector.noMatchesForQuery", { query: searchQuery.trim() })}
        </Text>
      </View>
    );
  }

  if (allView.kind === "searchResults") {
    return (
      <ModelRowList
        serverId={serverId}
        rows={allView.rows}
        selectedProvider={selectedProvider}
        selectedModel={
          modelPresets?.selected?.provider === selectedProvider ||
          modelPresets?.selectionKnown === false ||
          modelPresets?.presetActive
            ? ""
            : selectedModel
        }
        onSelect={onSelect}
        showProviderLabel
        scrolling={scrolling}
      />
    );
  }

  const allProvidersContent = (
    <View>
      {showProfilesSection && profiles ? (
        <AgentProfilesPickerSection
          rows={profiles.rows}
          onApplyProfile={onApplyProfile}
          onEditProfiles={onEditProfiles}
        />
      ) : null}
      {rootBrowseContent ??
        (providers.length > 0 ? (
          <View>
            {showProfilesSection && profiles ? (
              <View style={styles.sectionHeading}>
                <Text style={styles.sectionHeadingText}>{t("modelSelector.providers")}</Text>
              </View>
            ) : null}
            <GroupedProviderRows
              providers={providers}
              serverId={serverId}
              onDrillDown={onDrillDown}
            />
          </View>
        ) : null)}
      {noProviders ? <NoProvidersEmptyState /> : !hasResults ? <ModelSearchEmptyState /> : null}
    </View>
  );

  return scrolling === "independent" ? (
    <IndependentProviderList>{allProvidersContent}</IndependentProviderList>
  ) : (
    <SheetScrollView
      style={styles.virtualizedModelList}
      contentContainerStyle={[
        styles.virtualizedModelListContent,
        styles.virtualizedProviderListContent,
      ]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      showsVerticalScrollIndicator={false}
      testID="compact-provider-list"
    >
      {allProvidersContent}
    </SheetScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  browserRowDisabled: { opacity: 0.5 },
  headerActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  profilesContainer: {
    backgroundColor: theme.colors.surface1,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  separator: {
    height: 1,
    backgroundColor: theme.colors.border,
  },
  sectionHeading: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: isWeb ? theme.spacing[3] : theme.spacing[6],
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[1],
  },
  sectionHeadingAction: {
    position: "absolute",
    top: theme.spacing[1],
    right: isWeb ? theme.spacing[3] : theme.spacing[6],
  },
  sectionHeadingText: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  browserRow: {
    flexDirection: "row",
    paddingVertical: theme.spacing[2],
    minHeight: 36,
  },
  browserModelRow: isWeb ? {} : { marginBottom: theme.spacing[1] },
  browserRowHovered: {
    backgroundColor: theme.colors.surface1,
  },
  browserRowHoveredElevated: {
    backgroundColor: theme.colors.surface2,
  },
  browserRowPressed: {
    backgroundColor: theme.colors.surface1,
  },
  browserRowPressedElevated: {
    backgroundColor: theme.colors.surface2,
  },
  browserRowContent: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: isWeb ? theme.spacing[3] : theme.spacing[6],
  },
  browserRowLeading: {
    width: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  browserRowText: {
    flex: 1,
    flexShrink: 1,
  },
  browserRowTextInline: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: theme.spacing[2],
  },
  browserRowLabel: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
    flexShrink: 0,
  },
  browserRowLabelMuted: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
  },
  browserRowDescription: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  browserRowTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    marginLeft: "auto",
  },
  browserRowSelection: {
    width: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  drillDownTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  drillDownCount: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  rowStateInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 1,
    minWidth: 0,
  },
  rowIconButton: {
    width: 24,
    height: 24,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  rowSpinner: {
    transform: [{ scale: 0.7 }],
  },
  rowIconButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  rowIconButtonPressed: {
    backgroundColor: theme.colors.surface1,
  },
  emptyState: {
    paddingVertical: theme.spacing[4],
    alignItems: "center",
    gap: theme.spacing[2],
  },
  emptyStateText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  emptyStateHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
    paddingHorizontal: theme.spacing[4],
  },
  tooltipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  virtualizedModelList: {
    flex: 1,
  },
  virtualizedModelListContent: {
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[8],
  },
  virtualizedProviderListContent: {
    paddingTop: 0,
  },
  providerIconMuted: {
    color: theme.colors.foregroundMuted,
  },
  providerIconForeground: {
    color: theme.colors.foreground,
  },
  orchestrationSection: {
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[1],
    backgroundColor: "transparent",
  },
  orchestrationDivider: {
    height: 1,
    marginHorizontal: isWeb ? theme.spacing[3] : theme.spacing[6],
    backgroundColor: theme.colors.border,
  },
  orchestrationRow: {
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    paddingHorizontal: isWeb ? theme.spacing[3] : theme.spacing[6],
    paddingVertical: theme.spacing[1],
    backgroundColor: "transparent",
  },
  orchestrationRoleLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
  },
  orchestrationRoleValue: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
    textAlign: "right",
  },
}));
