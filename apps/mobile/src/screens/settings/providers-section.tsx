import { useCallback, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type PressableStateCallbackType,
} from "react-native";
import { showAlert } from "@/utils/show-alert";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { settingsStyles } from "@/styles/settings";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useHostFeature } from "@/runtime/host-features";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { buildProviderDefinitions } from "@/utils/provider-definitions";
import {
  buildAcpProviderConfigPatch,
  type AcpProviderCatalogItem,
} from "@/hooks/use-acp-provider-catalog";
import { ProviderCatalogList } from "@/components/provider-catalog-list";
import { getProviderIcon } from "@/components/provider-icons";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import { toErrorMessage } from "@/utils/error-messages";
import { ChevronRight, CircleAlert, MoreHorizontal, Trash2 } from "lucide-react-native";

import { AitConnections } from "./ait-connections";

type ProviderDefinition = ReturnType<typeof buildProviderDefinitions>[number];
type ProviderEntry = NonNullable<ReturnType<typeof useProvidersSnapshot>["entries"]>[number];

const GROUP_ORDER: ProviderGroupId[] = ["attention", "available", "notInstalled"];

type StatusTone = "danger" | "muted" | "loading" | "none";
type ProviderGroupId = "attention" | "available" | "notInstalled";

interface ProviderStatus {
  tone: StatusTone;
  /** Shown beside the name; the group heading already says "Available" and "Not installed". */
  label: string | null;
}

/**
 * Groups a provider by what the user can do about it. A disabled provider is
 * listed as available so its switch stays reachable; the daemon reports no
 * install state for it.
 */
export function getProviderGroup(status: string, enabled: boolean): ProviderGroupId {
  if (!enabled) return "available";
  if (status === "error") return "attention";
  if (status === "ready" || status === "loading") return "available";
  return "notInstalled";
}

function getProviderStatus(status: string, enabled: boolean, t: TFunction): ProviderStatus {
  if (!enabled) return { tone: "muted", label: t("settings.providers.statuses.disabled") };
  if (status === "loading") {
    return { tone: "loading", label: t("settings.providers.statuses.loading") };
  }
  if (status === "error") return { tone: "danger", label: null };
  return { tone: "none", label: null };
}

interface ProviderRowProps {
  serverId: string;
  def: ProviderDefinition;
  entry: ProviderEntry;
  enabled: boolean;
  isToggling: boolean;
  isRemoving: boolean;
  canRemove: boolean;
  canConfigure: boolean;
  isFirst: boolean;
  onPress: (providerId: string) => void;
  onToggleEnabled: (providerId: string, enabled: boolean) => void;
  onRemove: (providerId: string, providerLabel: string) => void;
}

function stopPressInPropagation(event: GestureResponderEvent) {
  event.stopPropagation();
}

interface ProviderActionsMenuProps {
  providerId: string;
  providerLabel: string;
  isRemoving: boolean;
  iconSize: number;
  foregroundColor: string;
  foregroundMutedColor: string;
  dangerColor: string;
  onRemove: (providerId: string, providerLabel: string) => void;
}

function ProviderActionsMenu({
  providerId,
  providerLabel,
  isRemoving,
  iconSize,
  foregroundColor,
  foregroundMutedColor,
  dangerColor,
  onRemove,
}: ProviderActionsMenuProps) {
  const { t } = useTranslation();
  const handleRemove = useCallback(() => {
    onRemove(providerId, providerLabel);
  }, [onRemove, providerId, providerLabel]);
  const triggerStyle = useCallback(
    ({
      pressed,
      hovered,
      open,
    }: PressableStateCallbackType & { hovered?: boolean; open?: boolean }) => [
      styles.menuButton,
      (hovered || open) && styles.menuButtonHovered,
      pressed && styles.menuButtonPressed,
    ],
    [],
  );
  const trashLeading = useMemo(() => <Trash2 size={16} color={dangerColor} />, [dangerColor]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={isRemoving}
        hitSlop={8}
        onPressIn={stopPressInPropagation}
        style={triggerStyle}
        accessibilityRole="button"
        accessibilityLabel={t("settings.providers.actions.menu", { name: providerLabel })}
        testID={`provider-actions-${providerId}`}
      >
        {({ hovered, open }) => (
          <MoreHorizontal
            size={iconSize}
            color={hovered || open ? foregroundColor : foregroundMutedColor}
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width={220}>
        <DropdownMenuItem
          destructive
          leading={trashLeading}
          onSelect={handleRemove}
          status={isRemoving ? "pending" : "idle"}
          pendingLabel={t("settings.providers.actions.removing")}
          testID={`provider-remove-${providerId}`}
        >
          {t("settings.providers.actions.remove")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProviderRow({
  serverId,
  def,
  entry,
  enabled,
  isToggling,
  isRemoving,
  canRemove,
  canConfigure,
  isFirst,
  onPress,
  onToggleEnabled,
  onRemove,
}: ProviderRowProps) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const ProviderIcon = getProviderIcon(def.id, serverId);
  const providerError =
    enabled &&
    entry.status === "error" &&
    typeof entry.error === "string" &&
    entry.error.trim().length > 0
      ? entry.error.trim()
      : null;
  const selectableModels = filterSelectableModels(entry.models ?? null) ?? [];
  const modelCount = selectableModels.length;
  const defaultModelLabel = selectableModels.find((model) => model.isDefault)?.label ?? null;
  const providerStatus = getProviderStatus(entry.status, enabled, t);
  const detail = providerError
    ? null
    : buildModelDetail(entry.status === "ready" && enabled ? modelCount : 0, defaultModelLabel, t);

  const handlePress = useCallback(() => {
    onPress(def.id);
  }, [def.id, onPress]);
  const handleToggleValueChange = useCallback(
    (value: boolean) => {
      onToggleEnabled(def.id, value);
    },
    [def.id, onToggleEnabled],
  );
  const rowStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      settingsStyles.row,
      !isFirst && settingsStyles.rowBorder,
      styles.row,
      hovered && styles.rowHovered,
      pressed && styles.rowPressed,
    ],
    [isFirst],
  );

  return (
    <Pressable
      style={rowStyle}
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={t("settings.providers.providerDetails", { name: def.label })}
    >
      {({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => (
        <>
          <View style={styles.rowContent}>
            <ProviderIcon size={theme.iconSize.md} color={theme.colors.foreground} />
            <View style={styles.textColumn}>
              <View style={styles.titleRow}>
                <Text style={settingsStyles.rowTitle} numberOfLines={1}>
                  {def.label}
                </Text>
                <StatusIndicator status={providerStatus} />
              </View>
              {providerError ? (
                <Text style={styles.errorText} numberOfLines={3}>
                  {providerError}
                </Text>
              ) : null}
              {detail ? (
                <Text style={styles.detailText} numberOfLines={1}>
                  {detail}
                </Text>
              ) : null}
            </View>
          </View>
          <View style={styles.trailingControls}>
            {canConfigure ? (
              <Switch
                value={enabled}
                onValueChange={handleToggleValueChange}
                disabled={isToggling || isRemoving}
                accessibilityLabel={t("settings.providers.enableProvider", { name: def.label })}
              />
            ) : null}
            <View style={styles.menuSlot}>
              {canRemove ? (
                <ProviderActionsMenu
                  providerId={def.id}
                  providerLabel={def.label}
                  isRemoving={isRemoving}
                  iconSize={theme.iconSize.sm}
                  foregroundColor={theme.colors.foreground}
                  foregroundMutedColor={theme.colors.foregroundMuted}
                  dangerColor={theme.colors.statusDanger}
                  onRemove={onRemove}
                />
              ) : null}
            </View>
            <ChevronRight
              size={theme.iconSize.sm}
              color={hovered ? theme.colors.foreground : theme.colors.foregroundMuted}
            />
          </View>
        </>
      )}
    </Pressable>
  );
}

function buildModelDetail(
  modelCount: number,
  defaultModelLabel: string | null,
  t: TFunction,
): string | null {
  if (modelCount === 0) return null;
  const count =
    modelCount === 1
      ? t("settings.providers.models.one")
      : t("settings.providers.models.many", { count: modelCount });
  return defaultModelLabel
    ? `${count} · ${t("settings.providers.defaultModel", { name: defaultModelLabel })}`
    : count;
}

function StatusIndicator({ status }: { status: ProviderStatus }) {
  const { theme } = useUnistyles();
  if (status.tone === "none") return null;
  if (status.tone === "danger") {
    return <CircleAlert size={theme.iconSize.sm} color={theme.colors.statusDanger} />;
  }
  return (
    <View style={styles.statusRow}>
      {status.tone === "loading" ? (
        <LoadingSpinner size={10} color={theme.colors.foregroundMuted} />
      ) : null}
      {status.label ? <Text style={styles.statusLabel}>{status.label}</Text> : null}
    </View>
  );
}

export interface ProvidersSectionProps {
  serverId: string;
}

export function ProvidersSection({ serverId }: ProvidersSectionProps) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supportsProviderRemoval = useHostFeature(serverId, "providerRemoval");
  const canConfigure = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerConfiguration !== false,
  );
  const { entries, isLoading, error, refresh } = useProvidersSnapshot(serverId);
  // A retry always re-discovers, however recently the failed catalog was read.
  const handleRetry = useCallback(() => {
    void refresh().catch(() => {
      // The snapshot keeps the last good catalog and shows the failure.
    });
  }, [refresh]);
  const { patchConfig } = useDaemonConfig(serverId);
  const openProviderSettings = useProviderSettingsStore((state) => state.open);
  const [pendingProviderId, setPendingProviderId] = useState<string | null>(null);
  const [removingProviderId, setRemovingProviderId] = useState<string | null>(null);
  const removingProviderIdRef = useRef<string | null>(null);
  const [installingProviderId, setInstallingProviderId] = useState<string | null>(null);

  const providerDefinitions = useMemo(() => buildProviderDefinitions(entries), [entries]);
  const hasServer = serverId.length > 0;

  const handleOpenProviderSettings = useCallback(
    (providerId: string) => {
      openProviderSettings({ serverId, provider: providerId });
    },
    [openProviderSettings, serverId],
  );

  const handleToggleEnabled = useCallback(
    async (providerId: string, enabled: boolean) => {
      setPendingProviderId(providerId);
      try {
        await patchConfig({ providers: { [providerId]: { enabled } } });
      } catch (error) {
        showAlert(t("settings.providers.updateErrorTitle"), toErrorMessage(error));
      } finally {
        setPendingProviderId((current) => (current === providerId ? null : current));
      }
    },
    [patchConfig, t],
  );

  const handleRemoveProvider = useCallback(
    async (providerId: string, providerLabel: string) => {
      if (removingProviderIdRef.current) return;
      removingProviderIdRef.current = providerId;
      setRemovingProviderId(providerId);
      try {
        const confirmed = await confirmDialog({
          title: t("settings.providers.remove.confirmTitle", { name: providerLabel }),
          message: t("settings.providers.remove.confirmMessage"),
          confirmLabel: t("settings.providers.remove.confirm"),
          destructive: true,
        });
        if (!confirmed) {
          return;
        }

        await patchConfig({ removeProviders: [providerId] });
      } catch (error) {
        showAlert(t("settings.providers.remove.errorTitle"), toErrorMessage(error));
      } finally {
        if (removingProviderIdRef.current === providerId) {
          removingProviderIdRef.current = null;
        }
        setRemovingProviderId((current) => (current === providerId ? null : current));
      }
    },
    [patchConfig, t],
  );

  const handleInstall = useCallback(
    async (entry: AcpProviderCatalogItem) => {
      if (installingProviderId) return;
      setInstallingProviderId(entry.id);
      try {
        await patchConfig(buildAcpProviderConfigPatch(entry));
        await refresh([entry.id]);
      } catch (error) {
        showAlert(t("settings.providers.addErrorTitle"), toErrorMessage(error));
      } finally {
        setInstallingProviderId((current) => (current === entry.id ? null : current));
      }
    },
    [installingProviderId, patchConfig, refresh, t],
  );

  const groups = useMemo(() => {
    const result: Record<ProviderGroupId, { def: ProviderDefinition; entry: ProviderEntry }[]> = {
      attention: [],
      available: [],
      notInstalled: [],
    };
    for (const def of providerDefinitions) {
      const entry = entries?.find((candidate) => candidate.provider === def.id);
      if (!entry) continue;
      const group =
        entry.provider === "ait-agent" && entry.status === "unavailable"
          ? "attention"
          : getProviderGroup(entry.status, entry.enabled ?? true);
      result[group].push({ def, entry });
    }
    return result;
  }, [entries, providerDefinitions]);
  const showList = hasServer && isConnected && !isLoading && providerDefinitions.length > 0;
  const description = useMemo(() => {
    if (!showList) return undefined;
    const parts = [
      groups.available.length > 0
        ? t("settings.providers.summary.available", { count: groups.available.length })
        : null,
      groups.attention.length > 0
        ? t("settings.providers.summary.attention", { count: groups.attention.length })
        : null,
    ].filter((part) => part !== null);
    return parts.length > 0 ? parts.join(", ") : undefined;
  }, [groups, showList, t]);

  const renderGroup = (id: ProviderGroupId) => {
    const items = groups[id];
    if (items.length === 0) return null;
    return (
      <SettingsSection
        key={id}
        title={t(`settings.providers.groups.${id}`)}
        testID={`host-page-providers-${id}`}
        style={styles.sectionSpacing}
      >
        <View style={settingsStyles.card}>
          {items.map(({ def, entry }, index) => (
            <ProviderRow
              key={def.id}
              serverId={serverId}
              def={def}
              entry={entry}
              enabled={entry.enabled ?? true}
              isToggling={pendingProviderId === def.id}
              isRemoving={removingProviderId === def.id}
              canConfigure={canConfigure}
              canRemove={canConfigure && supportsProviderRemoval && entry.source === "custom"}
              isFirst={index === 0}
              onPress={handleOpenProviderSettings}
              onToggleEnabled={handleToggleEnabled}
              onRemove={handleRemoveProvider}
            />
          ))}
        </View>
      </SettingsSection>
    );
  };

  return (
    <>
      <SettingsSection
        title={t("settings.providers.title")}
        description={description}
        testID="host-page-providers-card"
        style={styles.sectionSpacing}
      >
        {!hasServer || !isConnected ? (
          <View style={[settingsStyles.panel, styles.emptyCard]}>
            <Text style={styles.emptyText}>{t("settings.providers.unavailable")}</Text>
          </View>
        ) : null}
        {error ? (
          <View testID="providers-load-error">
            <Text style={settingsStyles.rowError}>{error}</Text>
            <Button variant="outline" size="sm" onPress={handleRetry}>
              {t("common.actions.retry")}
            </Button>
          </View>
        ) : null}
        {hasServer && isConnected && isLoading ? (
          <View style={[settingsStyles.panel, styles.emptyCard]}>
            <Text style={styles.emptyText}>{t("settings.providers.loading")}</Text>
          </View>
        ) : null}
      </SettingsSection>
      {hasServer &&
      isConnected &&
      canConfigure &&
      entries?.some((entry) => entry.provider === "ait-agent" && entry.source === "builtin") ? (
        <AitConnections
          key={serverId}
          serverId={serverId}
          onChanged={() => refresh(["ait-agent"])}
        />
      ) : null}
      {showList ? GROUP_ORDER.map(renderGroup) : null}

      {hasServer && isConnected && canConfigure ? (
        <SettingsSection
          title={t("settings.providers.addProvider")}
          testID="host-page-add-provider-card"
          style={styles.addProviderSection}
        >
          <ProviderCatalogList
            serverId={serverId}
            installingProviderId={installingProviderId}
            onInstall={handleInstall}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  sectionSpacing: {
    marginBottom: theme.spacing[4],
  },
  addProviderSection: {
    marginTop: theme.spacing[4],
  },
  emptyCard: {
    padding: theme.spacing[4],
    alignItems: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  row: {
    gap: theme.spacing[3],
    minHeight: 56,
  },
  rowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface3,
  },
  rowContent: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  statusLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  detailText: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  errorText: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  trailingControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  menuButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  menuSlot: {
    width: 32,
    height: 32,
  },
  menuButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  menuButtonPressed: {
    backgroundColor: theme.colors.surface3,
  },
}));
