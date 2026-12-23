import * as Clipboard from "expo-clipboard";
import { AlertTriangle, Check, Copy, FileText, Plus, RotateCw, Trash2 } from "lucide-react-native";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Pressable, type PressableStateCallbackType, Text, View } from "react-native";
import { StyleSheet, useUnistyles, withUnistyles } from "react-native-unistyles";
import { accentForegroundIconColorMapping } from "@/components/ui/icon-color";
import {
  AdaptiveModalSheet,
  AdaptiveTextInput,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ScrollableCodeSurface, SurfaceCard } from "@/components/ui/scrollable-code-surface";
import { Switch } from "@/components/ui/switch";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { refreshProviderPresetSettings } from "@/data/provider-presets";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import { resolveProviderLabel } from "@/utils/provider-definitions";
import { formatTimeAgo } from "@/utils/time";
import { compareMatchScores, scoreTextFields } from "@ait/protocol/search/text-match";
import type { AgentModelDefinition, AgentProvider } from "@ait/protocol/agent-types";
import type { ProviderProfileModel } from "@ait/protocol/provider-config";
import {
  resolveProviderDiscoveredModels,
  type ProviderDiscoveredModelsCache,
} from "./provider-diagnostic-models";
import {
  countModelSources,
  modelSource,
  pickShownModels,
  toggleShownModel,
  type ModelSourceCount,
} from "@/provider-selection/model-curation";
import { AitConnections } from "./ait-connections";

const ThemedCheck = withUnistyles(Check);
import { ProviderPresetsSection } from "./provider-presets-section";

interface ProviderDiagnosticSheetProps {
  provider: string;
  visible: boolean;
  onClose: () => void;
  serverId: string;
  cwd?: string;
}

function rankModels<T>(items: T[], query: string, fields: (item: T) => string[]): T[] {
  if (!query.trim()) return items;
  const scored = items
    .map((item) => ({ item, score: scoreTextFields(query, fields(item)) }))
    .filter(
      (entry): entry is { item: T; score: NonNullable<typeof entry.score> } => entry.score !== null,
    );
  scored.sort((a, b) => compareMatchScores(a.score, b.score));
  return scored.map((entry) => entry.item);
}

function DiscoveredModelRow({
  model,
  shown,
  onToggleShown,
}: {
  model: AgentModelDefinition;
  shown: boolean;
  /** Absent when the host's configuration is read-only. */
  onToggleShown?: (modelId: string) => void;
}) {
  const { t } = useTranslation();
  const handleToggle = useCallback(() => onToggleShown?.(model.id), [model.id, onToggleShown]);
  const rowStyle = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      sheetStyles.modelRow,
      Boolean(hovered) && onToggleShown ? sheetStyles.modelRowHovered : null,
    ],
    [onToggleShown],
  );
  return (
    <Pressable
      style={rowStyle}
      onPress={handleToggle}
      disabled={!onToggleShown}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: shown, disabled: !onToggleShown }}
      aria-checked={shown}
      accessibilityLabel={t("settings.providers.models.showInPicker", { name: model.label })}
      testID={`provider-model-shown-${model.id}`}
    >
      {onToggleShown ? (
        <View style={[sheetStyles.checkbox, shown ? sheetStyles.checkboxChecked : null]}>
          {shown ? <ThemedCheck size={14} uniProps={accentForegroundIconColorMapping} /> : null}
        </View>
      ) : null}
      <Text style={sheetStyles.modelTitle} numberOfLines={1}>
        {model.label}
      </Text>
      {model.provider !== "ait-agent" ? (
        <Text
          style={sheetStyles.monoHint}
          numberOfLines={1}
          selectable
          dataSet={CODE_SURFACE_DATASET}
        >
          {model.id}
        </Text>
      ) : null}
      {model.description && model.description !== model.id ? (
        <Text style={sheetStyles.descriptionInline} numberOfLines={1}>
          {model.description}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** Narrows the list to one service of a provider that fronts several (OMP, Pi). */
function ModelSourceFilter({
  sources,
  total,
  selected,
  onSelect,
}: {
  sources: ModelSourceCount[];
  total: number;
  selected: string | null;
  onSelect: (source: string | null) => void;
}) {
  const { t } = useTranslation();
  const chips: { key: string; source: string | null; label: string; count: number }[] = [
    { key: "*", source: null, label: t("settings.providers.models.allSources"), count: total },
    ...sources.map(({ source, count }) => ({ key: source, source, label: source, count })),
  ];
  return (
    <View style={sheetStyles.sourceChips} testID="provider-model-sources">
      {chips.map((chip) => {
        const active = chip.source === selected;
        return (
          <Pressable
            key={chip.key}
            onPress={() => onSelect(chip.source)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
              sheetStyles.sourceChip,
              active
                ? sheetStyles.sourceChipActive
                : hovered
                  ? sheetStyles.sourceChipHovered
                  : null,
            ]}
            testID={`provider-model-source-${chip.key}`}
          >
            <Text style={active ? sheetStyles.sourceChipTextActive : sheetStyles.sourceChipText}>
              {chip.label}
            </Text>
            <Text style={sheetStyles.sourceChipCount}>{chip.count}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function CustomModelRow({
  model,
  deleting,
  onDelete,
}: {
  model: ProviderProfileModel;
  deleting: boolean;
  onDelete: (modelId: string) => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const handleDelete = useCallback(() => onDelete(model.id), [model.id, onDelete]);
  const deleteButtonStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      sheetStyles.iconButton,
      (Boolean(hovered) || pressed) && sheetStyles.iconButtonHovered,
      deleting ? sheetStyles.disabled : null,
    ],
    [deleting],
  );

  return (
    <View style={sheetStyles.modelRow}>
      <Text style={sheetStyles.modelTitle} numberOfLines={1}>
        {model.label}
      </Text>
      <Text
        style={sheetStyles.monoHint}
        numberOfLines={1}
        selectable
        dataSet={CODE_SURFACE_DATASET}
      >
        {model.id}
      </Text>
      <View style={sheetStyles.modelRowFiller} />
      <Pressable
        onPress={handleDelete}
        disabled={deleting}
        hitSlop={8}
        style={deleteButtonStyle}
        accessibilityRole="button"
        accessibilityLabel={t("settings.providers.models.removeModel", {
          id: model.id,
        })}
      >
        <Trash2 size={theme.iconSize.sm} color={theme.colors.destructive} />
      </Pressable>
    </View>
  );
}

function SectionHeader({
  title,
  count,
  action,
}: {
  title: string;
  count: number;
  action?: { label: string; onPress: () => void; testID: string } | null;
}) {
  return (
    <View style={sheetStyles.sectionHeader}>
      <Text style={settingsStyles.sectionHeaderTitle}>{title}</Text>
      <View style={sheetStyles.sectionHeaderMeta}>
        {action ? (
          <Button variant="ghost" size="sm" onPress={action.onPress} testID={action.testID}>
            {action.label}
          </Button>
        ) : null}
        <Text style={settingsStyles.sectionHeaderTitle}>{count}</Text>
      </View>
    </View>
  );
}

function AddCustomModelSubSheet({
  provider,
  serverId,
  visible,
  onClose,
  refresh,
}: {
  provider: string;
  serverId: string;
  visible: boolean;
  onClose: () => void;
  refresh: (providers?: AgentProvider[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const { config, patchConfig } = useDaemonConfig(serverId);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const additionalModels = useMemo(
    () => config?.providers?.[provider]?.additionalModels ?? [],
    [config?.providers, provider],
  );
  const trimmed = input.trim();
  const canAdd = trimmed.length > 0 && !additionalModels.some((model) => model.id === trimmed);

  useEffect(() => {
    if (!visible) {
      setInput("");
      setError(null);
    }
  }, [visible]);

  const handleAdd = useCallback(() => {
    if (!canAdd) return;
    setError(null);
    setSaving(true);
    void patchConfig({
      providers: {
        [provider]: {
          additionalModels: [...additionalModels, { id: trimmed, label: trimmed }],
        },
      },
    })
      .then(() => refresh([provider]))
      .then(() => onClose())
      .catch((err) => {
        setError(err instanceof Error ? err.message : t("settings.providers.models.failedToSave"));
      })
      .finally(() => setSaving(false));
  }, [additionalModels, canAdd, onClose, patchConfig, provider, refresh, t, trimmed]);

  const header = useMemo<SheetHeader>(
    () => ({ title: t("settings.providers.models.addCustomTitle") }),
    [t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      desktopMaxWidth={420}
      snapPoints={ADD_SNAP_POINTS}
      testID="add-custom-model-sheet"
    >
      <View style={sheetStyles.formGroup}>
        <Text style={sheetStyles.formLabel}>{t("settings.providers.models.modelId")}</Text>
        <AdaptiveTextInput
          initialValue={input}
          resetKey={`add-custom-${visible}`}
          onChangeText={setInput}
          onSubmitEditing={handleAdd}
          placeholder={t("settings.providers.models.modelIdPlaceholder")}
          placeholderTextColor={theme.colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          // @ts-expect-error - outlineStyle is web-only
          style={[sheetStyles.formInput, isWeb && { outlineStyle: "none" }]}
        />
        {error ? <Text style={sheetStyles.errorText}>{error}</Text> : null}
        <View style={sheetStyles.formActions}>
          <Button variant="secondary" size="sm" onPress={onClose} disabled={saving}>
            {t("common.actions.cancel")}
          </Button>
          <Button variant="default" size="sm" onPress={handleAdd} disabled={!canAdd || saving}>
            {saving ? t("settings.providers.models.adding") : t("settings.providers.models.add")}
          </Button>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

function DiagnosticSubSheet({
  provider,
  serverId,
  visible,
  onClose,
}: {
  provider: string;
  serverId: string;
  visible: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const toast = useToast();
  const client = useHostRuntimeClient(serverId);
  const [diagnostic, setDiagnostic] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const fetchDiagnostic = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    try {
      const result = await client.getProviderDiagnostic(provider);
      setDiagnostic(result.diagnostic);
    } catch (err) {
      setDiagnostic(
        err instanceof Error ? err.message : t("settings.providers.diagnostic.failedToFetch"),
      );
    } finally {
      setLoading(false);
    }
  }, [client, provider, t]);

  useEffect(() => {
    if (visible) {
      void fetchDiagnostic();
    } else {
      setDiagnostic(null);
    }
  }, [visible, fetchDiagnostic]);

  const refreshButtonStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      sheetStyles.iconButton,
      (Boolean(hovered) || pressed) && sheetStyles.iconButtonHovered,
      loading ? sheetStyles.disabled : null,
    ],
    [loading],
  );

  const handleRefreshPress = useCallback(() => {
    void fetchDiagnostic();
  }, [fetchDiagnostic]);

  const copyButtonStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      sheetStyles.iconButton,
      (Boolean(hovered) || pressed) && Boolean(diagnostic) && sheetStyles.iconButtonHovered,
      diagnostic ? null : sheetStyles.disabled,
    ],
    [diagnostic],
  );

  const handleCopyPress = useCallback(() => {
    if (!diagnostic) return;
    void Clipboard.setStringAsync(diagnostic)
      .then(() => toast.copied(t("settings.providers.diagnostic.copyLabel")))
      .catch(() => toast.error(t("settings.providers.diagnostic.copyFailed")));
  }, [diagnostic, t, toast]);

  const header = useMemo<SheetHeader>(
    () => ({
      title: t("settings.providers.diagnostic.title"),
      actions: (
        <View style={sheetStyles.headerActions}>
          <Pressable
            onPress={handleCopyPress}
            disabled={!diagnostic}
            hitSlop={8}
            style={copyButtonStyle}
            accessibilityRole="button"
            accessibilityLabel={t("settings.providers.diagnostic.copyAccessibility")}
          >
            <Copy size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
          </Pressable>
          <Pressable
            onPress={handleRefreshPress}
            disabled={loading}
            hitSlop={8}
            style={refreshButtonStyle}
            accessibilityRole="button"
            accessibilityLabel={
              loading
                ? t("settings.providers.diagnostic.refreshingAccessibility")
                : t("settings.providers.diagnostic.refreshAccessibility")
            }
          >
            {loading ? (
              <LoadingSpinner size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
            ) : (
              <RotateCw size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
            )}
          </Pressable>
        </View>
      ),
    }),
    [
      copyButtonStyle,
      diagnostic,
      handleCopyPress,
      handleRefreshPress,
      loading,
      refreshButtonStyle,
      t,
      theme.colors.foregroundMuted,
      theme.iconSize.sm,
    ],
  );

  let body: React.ReactNode;
  if (loading && !diagnostic) {
    body = (
      <SurfaceCard key={visible ? "visible" : "hidden"}>
        <View style={sheetStyles.codeBlockLoading}>
          <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
          <Text style={sheetStyles.mutedText}>{t("settings.providers.diagnostic.running")}</Text>
        </View>
      </SurfaceCard>
    );
  } else if (diagnostic) {
    body = (
      <ScrollableCodeSurface key={visible ? "visible" : "hidden"} maxHeight={480}>
        {diagnostic}
      </ScrollableCodeSurface>
    );
  } else {
    body = (
      <SurfaceCard key={visible ? "visible" : "hidden"}>
        <View style={sheetStyles.codeBlockLoading}>
          <Text style={sheetStyles.mutedText}>{t("settings.providers.diagnostic.none")}</Text>
        </View>
      </SurfaceCard>
    );
  }

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      snapPoints={DIAGNOSTIC_SNAP_POINTS}
      scrollable={false}
      testID="provider-diagnostic-sheet"
    >
      {body}
    </AdaptiveModalSheet>
  );
}

interface ProviderModalBodyProps {
  discoveredCount: number;
  additionalCount: number;
  providerSnapshotRefreshing: boolean;
  providerErrorMessage: string | null;
  modelsRefreshing: boolean;
  searchActive: boolean;
  filteredDiscovered: AgentModelDefinition[];
  filteredCustom: ProviderProfileModel[];
  shownModels: readonly string[];
  sources: ModelSourceCount[];
  selectedSource: string | null;
  onSelectSource: (source: string | null) => void;
  /** Absent when the host's configuration is read-only. */
  curation: {
    onToggleShown: (modelId: string) => void;
    onResetShown: () => void;
    onShowAll: (modelIds: string[]) => void;
  } | null;
  deletingModelId: string | null;
  onRefresh: () => void;
  onDeleteCustom: (modelId: string) => void;
  theme: { iconSize: { md: number }; colors: { foregroundMuted: string } };
}

interface ProviderSheetFooterInput {
  canConfigure: boolean;
  fetchedAtLabel: string | null;
  isCompact: boolean;
  modelsRefreshing: boolean;
  t: TFunction;
  onOpenAddSheet: () => void;
  onOpenDiagSheet: () => void;
  onRefreshModels: () => void;
}

function renderProviderSheetFooter({
  canConfigure,
  fetchedAtLabel,
  isCompact,
  modelsRefreshing,
  t,
  onOpenAddSheet,
  onOpenDiagSheet,
  onRefreshModels,
}: ProviderSheetFooterInput) {
  const contentStyle = isCompact ? sheetStyles.compactFooterContent : sheetStyles.footerContent;
  const actionsStyle = isCompact ? sheetStyles.compactFooterActions : sheetStyles.footerActions;
  const buttonStyle = isCompact ? sheetStyles.compactFooterButton : null;
  const metaStyle = isCompact
    ? [sheetStyles.footerMeta, sheetStyles.compactFooterMeta]
    : sheetStyles.footerMeta;

  return (
    <View style={contentStyle}>
      {fetchedAtLabel || !isCompact ? (
        <Text style={metaStyle} numberOfLines={1}>
          {fetchedAtLabel
            ? t("settings.providers.models.updated", {
                time: fetchedAtLabel,
              })
            : ""}
        </Text>
      ) : null}
      <View style={actionsStyle}>
        {canConfigure ? (
          <Button
            variant="secondary"
            size="sm"
            leftIcon={Plus}
            onPress={onOpenAddSheet}
            style={buttonStyle}
          >
            {t("settings.providers.models.addModel")}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          leftIcon={FileText}
          onPress={onOpenDiagSheet}
          style={buttonStyle}
        >
          {t("settings.providers.diagnostic.button")}
        </Button>
        <Button
          variant="default"
          size="sm"
          leftIcon={modelsRefreshing ? undefined : RotateCw}
          onPress={onRefreshModels}
          disabled={modelsRefreshing}
          style={buttonStyle}
        >
          {modelsRefreshing
            ? t("settings.providers.diagnostic.refreshing")
            : t("settings.providers.diagnostic.refresh")}
        </Button>
      </View>
    </View>
  );
}

function DeepSeekLaunchCommand({
  saved,
  onSave,
  onRefresh,
}: {
  saved: string;
  onSave: (command: string) => Promise<unknown>;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [draft, setDraft] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const value = draft ?? saved;
  const next = value.trim();
  const canSave = !saving && next !== saved;
  const label = t("settings.providers.launchCommand.title");
  const automatic = t("settings.providers.launchCommand.automatic");

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave(next);
      setDraft(null);
      setRevision((current) => current + 1);
      onRefresh();
    } catch {
      toast.error(t("settings.providers.launchCommand.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={[sheetStyles.section, settingsStyles.panel, sheetStyles.launchForm]}>
      <Field label={label} hint={t("settings.providers.launchCommand.hint")}>
        <FormTextInput
          key={`${revision}-${saved}`}
          testID="provider-launch-command"
          accessibilityLabel={label}
          initialValue={value}
          placeholder={automatic}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          editable={!saving}
          maxLength={4096}
          onChangeText={setDraft}
          onSubmitEditing={save}
          returnKeyType="done"
        />
      </Field>
      <View style={sheetStyles.launchActions}>
        {["", "dsh", "npx @deepseek-ai/dsh"].map((command) => (
          <Button
            key={command}
            size="sm"
            variant={value === command ? "secondary" : "outline"}
            disabled={saving}
            onPress={() => {
              setDraft(command);
              setRevision((current) => current + 1);
            }}
          >
            {command || automatic}
          </Button>
        ))}
        <Button size="sm" onPress={save} disabled={!canSave} loading={saving}>
          {t("common.actions.save")}
        </Button>
      </View>
    </View>
  );
}

function ProviderPromptSuggestionsSection({
  provider,
  providerLabel,
  hostEnabled,
  providerEnabled,
  onToggle,
}: {
  provider: string;
  providerLabel: string;
  hostEnabled: boolean;
  providerEnabled: boolean;
  onToggle: (next: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={sheetStyles.section} testID={`provider-prompt-suggestions-card-${provider}`}>
      <View style={settingsStyles.panel}>
        <View style={sheetStyles.settingRow}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>
              {t("settings.providers.promptSuggestions.title")}
            </Text>
            <Text style={settingsStyles.rowHint}>
              {hostEnabled
                ? t("settings.providers.promptSuggestions.hint")
                : t("settings.providers.promptSuggestions.hostDisabledHint")}
            </Text>
          </View>
          <Switch
            value={hostEnabled && providerEnabled}
            onValueChange={onToggle}
            disabled={!hostEnabled}
            accessibilityLabel={t("settings.providers.promptSuggestions.accessibilityLabel", {
              name: providerLabel,
            })}
            testID={`provider-prompt-suggestions-switch-${provider}`}
          />
        </View>
      </View>
    </View>
  );
}

function ProviderModalBody(props: ProviderModalBodyProps) {
  const { t } = useTranslation();
  const {
    discoveredCount,
    additionalCount,
    providerSnapshotRefreshing,
    providerErrorMessage,
    modelsRefreshing,
    searchActive,
    filteredDiscovered,
    filteredCustom,
    shownModels,
    sources,
    selectedSource,
    onSelectSource,
    curation,
    deletingModelId,
    onRefresh,
    onDeleteCustom,
    theme,
  } = props;
  const shownIds = new Set(shownModels);
  const shownRows = pickShownModels(filteredDiscovered, shownModels, (model) => model.id);
  const restRows = filteredDiscovered.filter((model) => !shownIds.has(model.id));
  const sourceFilter =
    sources.length > 0 ? (
      <ModelSourceFilter
        sources={sources}
        total={discoveredCount}
        selected={selectedSource}
        onSelect={onSelectSource}
      />
    ) : null;

  if (discoveredCount === 0 && additionalCount === 0 && providerSnapshotRefreshing) {
    return (
      <View style={sheetStyles.emptyState}>
        <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
        <Text style={sheetStyles.mutedText}>{t("settings.providers.models.loading")}</Text>
      </View>
    );
  }
  if (discoveredCount === 0 && additionalCount === 0 && providerErrorMessage) {
    return (
      <View style={sheetStyles.emptyState}>
        <AlertTriangle size={theme.iconSize.md} color={theme.colors.foregroundMuted} />
        <Text style={sheetStyles.mutedText}>{providerErrorMessage}</Text>
        <Button variant="default" size="sm" onPress={onRefresh} disabled={modelsRefreshing}>
          {modelsRefreshing
            ? t("settings.providers.models.retrying")
            : t("settings.providers.models.retry")}
        </Button>
      </View>
    );
  }
  if (filteredDiscovered.length === 0 && filteredCustom.length === 0 && searchActive) {
    return (
      <>
        {sourceFilter}
        <View style={sheetStyles.emptyState}>
          <Text style={sheetStyles.mutedText}>
            {t("settings.providers.models.noSearchMatches")}
          </Text>
        </View>
      </>
    );
  }
  if (discoveredCount === 0 && additionalCount === 0) {
    return (
      <View style={sheetStyles.emptyState}>
        <Text style={sheetStyles.mutedText}>{t("settings.providers.models.noneDetected")}</Text>
      </View>
    );
  }
  return (
    <>
      {sourceFilter}
      {curation && discoveredCount > 0 ? (
        <Text style={sheetStyles.curationHint}>{t("settings.providers.models.shownHint")}</Text>
      ) : null}
      {shownRows.length > 0 ? (
        <View style={sheetStyles.section} testID="provider-models-shown">
          <SectionHeader
            title={t("settings.providers.models.shown")}
            count={shownRows.length}
            action={
              curation
                ? {
                    label: t("settings.providers.models.resetShown"),
                    onPress: curation.onResetShown,
                    testID: "provider-models-shown-reset",
                  }
                : null
            }
          />
          <View style={settingsStyles.panel}>
            {shownRows.map((model) => (
              <DiscoveredModelRow
                key={model.id}
                model={model}
                shown
                onToggleShown={curation?.onToggleShown}
              />
            ))}
          </View>
        </View>
      ) : null}
      {restRows.length > 0 ? (
        <View style={sheetStyles.section}>
          <SectionHeader
            title={
              selectedSource
                ? t("settings.providers.models.fromSource", { source: selectedSource })
                : t("settings.providers.models.discovered")
            }
            count={restRows.length}
            action={
              curation && selectedSource
                ? {
                    label: t("settings.providers.models.showAllFromSource"),
                    onPress: () => curation.onShowAll(restRows.map((model) => model.id)),
                    testID: "provider-models-show-source",
                  }
                : null
            }
          />
          <View style={settingsStyles.panel}>
            {restRows.map((model) => (
              <DiscoveredModelRow
                key={model.id}
                model={model}
                shown={false}
                onToggleShown={curation?.onToggleShown}
              />
            ))}
          </View>
        </View>
      ) : null}
      {filteredCustom.length > 0 ? (
        <View style={sheetStyles.section}>
          <SectionHeader
            title={t("settings.providers.models.custom")}
            count={filteredCustom.length}
          />
          <View style={settingsStyles.panel}>
            {filteredCustom.map((model) => (
              <CustomModelRow
                key={model.id}
                model={model}
                deleting={deletingModelId === model.id}
                onDelete={onDeleteCustom}
              />
            ))}
          </View>
        </View>
      ) : null}
    </>
  );
}

export function ProviderDiagnosticSheet({
  provider,
  visible,
  onClose,
  serverId,
  cwd,
}: ProviderDiagnosticSheetProps) {
  const supportsConnections = useHostFeature(serverId, "providerConnections");
  const canConfigure = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerConfiguration !== false,
  );
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const toast = useToast();
  const queryClient = useQueryClient();
  const isCompact = useIsCompactFormFactor();
  const {
    entries: snapshotEntries,
    refresh,
    isRefreshing,
  } = useProvidersSnapshot(serverId, { cwd });
  const { config, patchConfig } = useDaemonConfig(serverId);
  const [query, setQuery] = useState("");
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [diagSheetOpen, setDiagSheetOpen] = useState(false);
  const [deletingModelId, setDeletingModelId] = useState<string | null>(null);
  const [presetRefreshing, setPresetRefreshing] = useState(false);

  const providerLabel = resolveProviderLabel(provider, snapshotEntries);
  const providerEntry = useMemo(
    () => snapshotEntries?.find((entry) => entry.provider === provider),
    [snapshotEntries, provider],
  );
  const additionalModels = useMemo(
    () => config?.providers?.[provider]?.additionalModels ?? [],
    [config?.providers, provider],
  );
  const hostPromptSuggestionsEnabled = config?.promptSuggestions !== false;
  const providerPromptSuggestionsEnabled =
    config?.providers?.[provider]?.promptSuggestions !== false;
  // A daemon-config setting, shown once the loaded config carries the key. It must not use
  // `providerConfiguration`: that flags the generic provider editor, false on every Ait host.
  const showPromptSuggestionsToggle =
    providerEntry?.supportsPromptSuggestions === true && config?.promptSuggestions !== undefined;
  const providerSnapshotRefreshing = providerEntry?.status === "loading";
  const providerErrorMessage =
    providerEntry?.status === "error" ||
    (providerEntry?.status === "unavailable" &&
      providerEntry.supportsLaunchCommand &&
      providerEntry.error)
      ? (providerEntry.error ?? t("settings.providers.diagnostic.unknownError"))
      : null;
  const modelsRefreshing = isRefreshing || providerSnapshotRefreshing || presetRefreshing;

  const stableDiscoveredRef = useRef<ProviderDiscoveredModelsCache | null>(null);
  const previousCwd = useRef(cwd);
  if (previousCwd.current !== cwd) {
    stableDiscoveredRef.current = null;
    previousCwd.current = cwd;
  }
  const currentModels = providerEntry?.models;
  const { models: discoveredModels, cache: nextDiscoveredCache } = resolveProviderDiscoveredModels({
    serverId,
    provider,
    currentModels,
    providerSnapshotRefreshing,
    previousCache: stableDiscoveredRef.current,
  });
  stableDiscoveredRef.current = nextDiscoveredCache;

  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const id = setInterval(() => setClockTick((tick) => tick + 1), 10_000);
    return () => clearInterval(id);
  }, [visible]);
  const fetchedAtLabel = useMemo(() => {
    if (!providerEntry?.fetchedAt) return null;
    void clockTick;
    return formatTimeAgo(new Date(providerEntry.fetchedAt));
  }, [providerEntry?.fetchedAt, clockTick]);

  useEffect(() => {
    if (!visible) {
      setQuery("");
      setSelectedSource(null);
      setAddSheetOpen(false);
      setDiagSheetOpen(false);
    }
  }, [visible]);

  const q = query.trim();
  const [selectedSource, setSelectedSource] = useState<string | null>(null);
  const sources = useMemo(() => countModelSources(discoveredModels), [discoveredModels]);
  const activeSource = sources.some(({ source }) => source === selectedSource)
    ? selectedSource
    : null;
  const filteredDiscovered = useMemo(
    () =>
      rankModels(
        activeSource
          ? discoveredModels.filter((model) => modelSource(model) === activeSource)
          : discoveredModels,
        q,
        (m) => [m.label, m.id, m.description ?? ""],
      ),
    [activeSource, discoveredModels, q],
  );
  const shownModels = useMemo(
    () => config?.providers?.[provider]?.shownModels ?? [],
    [config?.providers, provider],
  );
  // `patchConfig` shows the change at once and rolls it back if the host refuses it.
  const saveShownModels = useCallback(
    (next: string[]) => {
      void patchConfig({ providers: { [provider]: { shownModels: next } } }).catch((err) => {
        toast.error(
          err instanceof Error ? err.message : t("settings.providers.models.failedToSave"),
        );
      });
    },
    [patchConfig, provider, t, toast],
  );
  const curation = useMemo(
    () =>
      canConfigure
        ? {
            onToggleShown: (modelId: string) =>
              saveShownModels(toggleShownModel(shownModels, modelId)),
            onResetShown: () => saveShownModels([]),
            onShowAll: (modelIds: string[]) =>
              saveShownModels([
                ...shownModels,
                ...modelIds.filter((id) => !shownModels.includes(id)),
              ]),
          }
        : null,
    [canConfigure, saveShownModels, shownModels],
  );
  const filteredCustom = useMemo(
    () => rankModels(additionalModels, q, (m) => [m.label, m.id]),
    [additionalModels, q],
  );

  const handleRefreshModels = useCallback(() => {
    setPresetRefreshing(true);
    void refreshProviderPresetSettings(
      queryClient,
      { serverId, provider, cwd },
      refresh([provider]),
    )
      .catch((cause: unknown) => {
        toast.error(
          cause instanceof Error ? cause.message : t("settings.providers.diagnostic.unknownError"),
        );
      })
      .finally(() => setPresetRefreshing(false));
  }, [cwd, provider, queryClient, refresh, serverId, t, toast]);

  const handleOpenAddSheet = useCallback(() => setAddSheetOpen(true), []);
  const handleCloseAddSheet = useCallback(() => setAddSheetOpen(false), []);
  const handleOpenDiagSheet = useCallback(() => setDiagSheetOpen(true), []);
  const handleCloseDiagSheet = useCallback(() => setDiagSheetOpen(false), []);

  const handleTogglePromptSuggestions = useCallback(
    (next: boolean) => {
      void patchConfig({
        providers: {
          [provider]: {
            promptSuggestions: next,
          },
        },
      }).catch((err) => {
        toast.error(
          err instanceof Error
            ? err.message
            : t("settings.providers.promptSuggestions.updateFailed"),
        );
      });
    },
    [patchConfig, provider, t, toast],
  );

  const handleDeleteCustom = useCallback(
    (modelId: string) => {
      setDeletingModelId(modelId);
      void patchConfig({
        providers: {
          [provider]: {
            additionalModels: additionalModels.filter((model) => model.id !== modelId),
          },
        },
      })
        .then(() => refresh([provider]))
        .catch((err) => {
          toast.error(
            err instanceof Error ? err.message : t("settings.providers.models.failedToSave"),
          );
        })
        .finally(() => {
          setDeletingModelId((current) => (current === modelId ? null : current));
        });
    },
    [additionalModels, patchConfig, provider, refresh, t, toast],
  );

  const sheetHeader = useMemo<SheetHeader>(
    () => ({
      title: providerLabel,
      search: {
        onChange: setQuery,
        placeholder: t("settings.providers.models.searchPlaceholder"),
        testID: "provider-settings-search",
      },
    }),
    [providerLabel, t],
  );

  return (
    <>
      <AdaptiveModalSheet
        header={sheetHeader}
        visible={visible}
        onClose={onClose}
        testID="provider-settings-sheet"
        footer={renderProviderSheetFooter({
          canConfigure,
          fetchedAtLabel,
          isCompact,
          modelsRefreshing,
          t,
          onOpenAddSheet: handleOpenAddSheet,
          onOpenDiagSheet: handleOpenDiagSheet,
          onRefreshModels: handleRefreshModels,
        })}
        snapPoints={MAIN_SNAP_POINTS}
      >
        {visible &&
        supportsConnections &&
        provider === "ait-agent" &&
        providerEntry?.source === "builtin" ? (
          <AitConnections
            key={serverId}
            serverId={serverId}
            onChanged={() => refresh([provider])}
          />
        ) : null}
        {visible &&
        provider === "deepseek-harness" &&
        providerEntry?.supportsLaunchCommand &&
        config ? (
          <DeepSeekLaunchCommand
            key={serverId}
            saved={config.providers?.[provider]?.launchCommand ?? ""}
            onSave={(launchCommand) =>
              patchConfig({ providers: { [provider]: { launchCommand } } })
            }
            onRefresh={handleRefreshModels}
          />
        ) : null}
        {showPromptSuggestionsToggle ? (
          <ProviderPromptSuggestionsSection
            provider={provider}
            providerLabel={providerLabel}
            hostEnabled={hostPromptSuggestionsEnabled}
            providerEnabled={providerPromptSuggestionsEnabled}
            onToggle={handleTogglePromptSuggestions}
          />
        ) : null}
        <ProviderPresetsSection
          provider={provider}
          serverId={serverId}
          cwd={cwd}
          models={discoveredModels}
        />
        <ProviderModalBody
          discoveredCount={discoveredModels.length}
          additionalCount={additionalModels.length}
          providerSnapshotRefreshing={providerSnapshotRefreshing}
          providerErrorMessage={providerErrorMessage}
          modelsRefreshing={modelsRefreshing}
          searchActive={Boolean(q) || activeSource !== null}
          filteredDiscovered={filteredDiscovered}
          filteredCustom={filteredCustom}
          shownModels={shownModels}
          sources={sources}
          selectedSource={activeSource}
          onSelectSource={setSelectedSource}
          curation={curation}
          deletingModelId={deletingModelId}
          onRefresh={handleRefreshModels}
          onDeleteCustom={handleDeleteCustom}
          theme={theme}
        />
      </AdaptiveModalSheet>
      <AddCustomModelSubSheet
        provider={provider}
        serverId={serverId}
        visible={addSheetOpen}
        onClose={handleCloseAddSheet}
        refresh={refresh}
      />
      <DiagnosticSubSheet
        provider={provider}
        serverId={serverId}
        visible={diagSheetOpen}
        onClose={handleCloseDiagSheet}
      />
    </>
  );
}

const sheetStyles = StyleSheet.create((theme) => ({
  mutedText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  monoHint: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
  },
  descriptionInline: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  errorText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.destructive,
  },
  formInput: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    color: theme.colors.foreground,
    borderWidth: 1,
    borderColor: theme.colors.border,
    fontSize: theme.fontSize.base,
  },
  iconButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  iconButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  disabled: {
    opacity: 0.5,
  },
  section: {
    marginBottom: theme.spacing[4],
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    marginBottom: theme.spacing[2],
    marginLeft: theme.spacing[1],
  },
  sectionHeaderMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  modelRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    gap: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  modelRowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  checkboxChecked: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  sourceChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1.5],
    marginBottom: theme.spacing[3],
  },
  sourceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  sourceChipHovered: { backgroundColor: theme.colors.surface2 },
  sourceChipActive: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.borderAccent,
  },
  sourceChipText: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  sourceChipTextActive: { fontSize: theme.fontSize.sm, color: theme.colors.foreground },
  sourceChipCount: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  curationHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    marginBottom: theme.spacing[3],
    marginLeft: theme.spacing[1],
  },
  modelTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    flexShrink: 0,
  },
  modelRowFiller: {
    flex: 1,
  },
  emptyState: {
    paddingVertical: theme.spacing[8],
    alignItems: "center",
    gap: theme.spacing[3],
  },
  footerContent: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  compactFooterContent: {
    flex: 1,
    gap: theme.spacing[2],
  },
  footerMeta: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  compactFooterMeta: {
    flex: 0,
  },
  footerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  compactFooterActions: {
    gap: theme.spacing[2],
  },
  compactFooterButton: {
    alignSelf: "stretch",
  },
  formGroup: {
    gap: theme.spacing[3],
  },
  launchForm: {
    padding: theme.spacing[4],
    gap: theme.spacing[3],
  },
  launchActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  formLabel: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  formActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  codeBlockLoading: {
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));

const MAIN_SNAP_POINTS = ["65%", "92%"];
const ADD_SNAP_POINTS = ["40%"];
const DIAGNOSTIC_SNAP_POINTS = ["50%", "85%"];
