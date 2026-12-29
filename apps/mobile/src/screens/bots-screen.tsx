import { useIsFocused } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { MessageSquare, Settings } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { BotDirectoryRow } from "@/bots/bot-directory";
import { useBotDirectory, type BotDirectory } from "@/bots/use-bot-directory";
import { MenuHeader } from "@/components/headers/menu-header";
import { HostFilter } from "@/components/hosts/host-filter";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker-constants";
import { getProviderIcon } from "@/components/provider-icons";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { PageHeader } from "@/components/page-header";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import type { MenuTriggerState } from "@/components/ui/menu";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { useIsCompactFormFactor } from "@/constants/layout";
import { getHostGroupServerIds, groupHosts } from "@/hosts/host-groups";
import { useAppSettings } from "@/hooks/use-settings";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { settingsStyles } from "@/styles/settings";
import { OpenWorkspaceMenuItems } from "@/workspace/open-workspace/menu-items";
import type { TFunction } from "i18next";

const PROVIDER_ICON_SIZE = 16;
const MENU_ICON_SIZE = 14;
const ThemedMessageSquare = withUnistyles(MessageSquare);
const ThemedSettings = withUnistyles(Settings);
const chatLeading = <ThemedMessageSquare size={MENU_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const settingsLeading = <ThemedSettings size={MENU_ICON_SIZE} uniProps={mutedIconColorMapping} />;

/**
 * Every workspace Bot across the connected hosts. Unfocused, it renders nothing and so
 * asks hosts nothing: the list costs one request per workspace.
 */
export function BotsScreen(): ReactElement {
  const isFocused = useIsFocused();

  if (!isFocused) {
    return <View style={styles.container} />;
  }

  return <BotsScreenContent />;
}

function BotsScreenContent(): ReactElement {
  const { t } = useTranslation();
  const {
    settings: { experimentalFeatures },
  } = useAppSettings();
  const directory = useBotDirectory(experimentalFeatures);
  // Only the hosts that can have Bots: a filter entry that can never list one is noise.
  const { hosts } = directory;
  const [selectedHost, setSelectedHost] = useState(ALL_HOSTS_OPTION_ID);

  useEffect(() => {
    if (
      selectedHost !== ALL_HOSTS_OPTION_ID &&
      !hosts.some((host) => host.serverId === selectedHost)
    ) {
      setSelectedHost(ALL_HOSTS_OPTION_ID);
    }
  }, [hosts, selectedHost]);

  const hostGroupCount = useMemo(() => groupHosts(hosts).length, [hosts]);
  const rows = useMemo(() => {
    if (selectedHost === ALL_HOSTS_OPTION_ID) return directory.rows;
    const serverIds = new Set(getHostGroupServerIds(hosts, selectedHost));
    return directory.rows.filter((row) => serverIds.has(row.serverId));
  }, [directory.rows, hosts, selectedHost]);

  return (
    <View style={styles.container}>
      <MenuHeader section={t("schedules.form.workspace")} title={t("bots.directory.title")} />
      {experimentalFeatures ? (
        <BotsScreenBody
          status={directory.status}
          rows={rows}
          failed={directory.failed}
          unreachable={directory.unreachable}
          hosts={hosts}
          showHostFilter={hostGroupCount > 1}
          showHostNames={hostGroupCount > 1 && selectedHost === ALL_HOSTS_OPTION_ID}
          selectedHost={selectedHost}
          onSelectHost={setSelectedHost}
        />
      ) : (
        <View style={styles.centered}>
          <Text style={styles.message}>{t("bots.disabled")}</Text>
        </View>
      )}
    </View>
  );
}

function BotsScreenBody({
  status,
  rows,
  failed,
  unreachable,
  hosts,
  showHostFilter,
  showHostNames,
  selectedHost,
  onSelectHost,
}: {
  status: BotDirectory["status"];
  rows: BotDirectoryRow[];
  failed: number;
  unreachable: number;
  hosts: BotDirectory["hosts"];
  showHostFilter: boolean;
  showHostNames: boolean;
  selectedHost: string;
  onSelectHost: (serverId: string) => void;
}): ReactElement {
  const { t } = useTranslation();

  if (status === "loading") {
    return (
      <View style={styles.centered} testID="bots-loading">
        <LoadingSpinner size="large" color={styles.spinner.color} />
      </View>
    );
  }

  return (
    <View style={styles.body}>
      <PageHeader
        title={t("bots.directory.title")}
        description={t("bots.directory.pageDescription")}
        testID="bots-page-header"
      />
      {showHostFilter ? (
        <View style={styles.filterRow}>
          <HostFilter
            hosts={hosts}
            selectedHost={selectedHost}
            onSelectHost={onSelectHost}
            triggerTestID="bots-host-filter-trigger"
          />
        </View>
      ) : null}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        testID="bots-list"
      >
        {rows.length ? (
          <View style={settingsStyles.card}>
            {rows.map((row, index) => (
              <BotRow
                key={`${row.serverId}:${row.workspaceId}`}
                row={row}
                isFirst={index === 0}
                showHostName={showHostNames}
              />
            ))}
          </View>
        ) : unreachable === 0 ? (
          <SettingsCard>
            <SettingsRow
              label={t("bots.directory.empty")}
              hint={t("bots.directory.emptyDescription")}
              testID="bots-empty"
            />
          </SettingsCard>
        ) : null}
        {unreachable > 0 ? (
          <Text style={styles.note} testID="bots-unreachable">
            {t("bots.directory.unreachable", { count: unreachable })}
          </Text>
        ) : null}
        {failed > 0 ? (
          <Text style={styles.note} testID="bots-failed">
            {t("bots.directory.failed", { count: failed })}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

function stateBadge(
  row: BotDirectoryRow,
  t: TFunction,
): { label: string; variant: StatusBadgeVariant } {
  const { state } = row.bot;
  if (state.kind === "active") return { label: t("bots.directory.active"), variant: "success" };
  if (state.kind === "paused" && state.reason === "directory_missing") {
    return { label: t("bots.directory.directoryMissing"), variant: "error" };
  }
  return { label: t("bots.paused"), variant: "muted" };
}

/** Reads the icon color off a StyleSheet object so the dynamic icon needs no useUnistyles. */
function ProviderGlyph({ provider, serverId }: { provider: string; serverId: string }) {
  const Icon = getProviderIcon(provider, serverId);
  return <Icon size={PROVIDER_ICON_SIZE} color={styles.providerIcon.color} />;
}

/** One workspace's Bot. Paused Bots open their controls in workspace settings. */
function BotRow({
  row,
  isFirst,
  showHostName,
}: {
  row: BotDirectoryRow;
  isFirst: boolean;
  showHostName: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const { serverId, workspaceId } = row;

  const openChat = useCallback(() => {
    navigateToWorkspace({ serverId, workspaceId, target: { kind: "bot" } });
  }, [serverId, workspaceId]);
  const openSettings = useCallback(() => {
    navigateToWorkspace({
      serverId,
      workspaceId,
      target: { kind: "settings", botFocusRequestId: Date.now() },
    });
  }, [serverId, workspaceId]);
  const handlePress = row.active ? openChat : openSettings;

  const rowStyle = useCallback(
    ({ pressed, hovered }: MenuTriggerState) => [
      settingsStyles.row,
      styles.row,
      !isFirst && settingsStyles.rowBorder,
      hovered && !isCompact && styles.rowHovered,
      pressed && styles.rowPressed,
    ],
    [isCompact, isFirst],
  );

  const badge = stateBadge(row, t);
  const meta = [
    row.projectName,
    showHostName ? row.serverName : null,
    row.bot.execution.model ?? t("bots.defaultOption"),
  ]
    .filter(Boolean)
    .join(" · ");

  const rowKey = `${serverId}:${workspaceId}`;
  return (
    <ContextMenu>
      <ContextMenuTrigger
        style={rowStyle}
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityLabel={t("bots.directory.open", { workspace: row.name })}
        testID={`bots-row-${rowKey}`}
      >
        <View style={styles.leading}>
          <ProviderGlyph provider={row.bot.execution.provider} serverId={serverId} />
        </View>
        <View style={styles.textGroup}>
          <Text
            style={[settingsStyles.rowTitle, !row.active && styles.titlePaused]}
            numberOfLines={1}
          >
            {row.name}
          </Text>
          <Text style={settingsStyles.rowHint} numberOfLines={1}>
            {meta}
          </Text>
        </View>
        <StatusBadge label={badge.label} variant={badge.variant} />
      </ContextMenuTrigger>
      <ContextMenuContent align="start" width={240} testID={`bots-context-menu-${rowKey}`}>
        {row.active ? (
          <ContextMenuItem
            leading={chatLeading}
            onSelect={openChat}
            testID={`bots-menu-${rowKey}-open-chat`}
          >
            {t("bots.directory.openChat")}
          </ContextMenuItem>
        ) : null}
        <OpenWorkspaceMenuItems
          surface="context"
          serverId={serverId}
          workspaceId={workspaceId}
          testIDPrefix={`bots-menu-${rowKey}`}
        />
        <ContextMenuSeparator />
        <ContextMenuItem
          leading={settingsLeading}
          onSelect={openSettings}
          testID={`bots-menu-${rowKey}-settings`}
        >
          {t("bots.directory.openSettings")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  body: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: {
      xs: theme.spacing[3],
      md: theme.spacing[6],
    },
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[4],
    width: "100%",
    maxWidth: 960,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: theme.spacing[6],
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: theme.spacing[4],
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
    gap: theme.spacing[3],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  row: {
    gap: theme.spacing[3],
  },
  rowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface3,
  },
  leading: {
    // Sits beside the title line while the badge centres on the whole row.
    alignSelf: "flex-start",
    width: PROVIDER_ICON_SIZE,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  textGroup: {
    flex: 1,
    minWidth: 0,
  },
  titlePaused: {
    color: theme.colors.foregroundMuted,
  },
  // Static color holders read by the dynamic provider icon and the spinner.
  providerIcon: {
    color: theme.colors.foregroundMuted,
  },
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));
