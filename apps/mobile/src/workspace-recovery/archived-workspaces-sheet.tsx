import { useMemo } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArchiveRestore, RotateCw } from "lucide-react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { ArchivedWorkspaceEntry } from "@ait/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { formatTimeAgo } from "@/utils/time";

const ARCHIVED_WORKSPACES_LIMIT = 50;
const ARCHIVED_SHEET_SNAP_POINTS = ["60%", "90%"];

export function ArchivedWorkspacesSheet({
  visible,
  serverId,
  onClose,
}: {
  visible: boolean;
  serverId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const header = useMemo<SheetHeader>(
    () => ({
      title: t("workspace.archivedList.title"),
      leading: <ArchiveRestore size={18} />,
    }),
    [t],
  );

  return (
    <AdaptiveModalSheet
      visible={visible}
      header={header}
      onClose={onClose}
      snapPoints={ARCHIVED_SHEET_SNAP_POINTS}
      testID="archived-workspaces-sheet"
    >
      {visible && serverId ? (
        <ArchivedWorkspacesContent key={serverId} serverId={serverId} onClose={onClose} />
      ) : null}
    </AdaptiveModalSheet>
  );
}

function ArchivedWorkspacesContent({
  serverId,
  onClose,
}: {
  serverId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const serverInfo = useSessionStore((store) => store.sessions[serverId]?.serverInfo ?? null);
  const supportsList = serverInfo?.features?.workspaceRecoveryList === true;
  const listQuery = useFetchQuery({
    queryKey: ["archivedWorkspaces", serverId],
    dataShape: "value",
    staleTimeMs: 2_000,
    enabled: client !== null && isConnected && supportsList,
    queryFn: async (): Promise<ArchivedWorkspaceEntry[]> => {
      if (!client) {
        throw new Error(t("workspace.archivedList.hostDisconnected"));
      }
      return client.listArchivedWorkspaces(ARCHIVED_WORKSPACES_LIMIT);
    },
    retry: false,
  });

  const restoreMutation = useMutation({
    mutationFn: async (workspaceId: string) => {
      if (!client || !isConnected) {
        throw new Error(t("workspace.archivedList.hostDisconnected"));
      }
      await client.restoreWorkspace(workspaceId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["archivedWorkspaces", serverId] });
    },
  });

  const restore = (workspaceId: string) => {
    // Only the mounted observer may dismiss the sheet or navigate after a restore.
    restoreMutation.mutate(workspaceId, {
      onSuccess: () => {
        onClose();
        router.push(buildHostWorkspaceRoute(serverId, workspaceId));
      },
    });
  };

  const restoreError = restoreMutation.isError ? toErrorMessage(restoreMutation.error) : null;
  const restoringId = restoreMutation.isPending ? restoreMutation.variables : null;
  const canRestore = isConnected && !restoreMutation.isPending;

  let content: React.ReactNode = null;
  if (!isConnected) {
    content = <StatusText>{t("workspace.archivedList.hostDisconnected")}</StatusText>;
  } else if (serverInfo === null) {
    content = <LoadingRow label={t("workspace.archivedList.loading")} />;
  } else if (!supportsList) {
    content = <StatusText>{t("workspace.archivedList.needsHostUpgrade")}</StatusText>;
  } else if (listQuery.isPending) {
    content = <LoadingRow label={t("workspace.archivedList.loading")} />;
  } else if (listQuery.isError) {
    content = (
      <View style={styles.errorBlock}>
        <Text style={styles.errorText} testID="archived-workspaces-load-error">
          {toErrorMessage(listQuery.error)}
        </Text>
        <Button size="sm" variant="outline" onPress={() => void listQuery.refetch()}>
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  } else if (!listQuery.data || listQuery.data.length === 0) {
    content = (
      <StatusText testID="archived-workspaces-empty">
        {t("workspace.archivedList.empty")}
      </StatusText>
    );
  } else {
    content = (
      <View style={styles.list}>
        {listQuery.data.map((entry) => {
          const isRestoring = restoringId === entry.workspaceId;
          return (
            <ArchivedWorkspaceRow
              key={entry.workspaceId}
              entry={entry}
              disabled={!canRestore}
              restoring={isRestoring}
              onRestore={() => restore(entry.workspaceId)}
            />
          );
        })}
      </View>
    );
  }

  return (
    <View style={styles.body}>
      {restoreError ? (
        <Text style={styles.errorText} testID="archived-workspaces-restore-error">
          {restoreError}
        </Text>
      ) : null}
      {content}
    </View>
  );
}

function ArchivedWorkspaceRow({
  entry,
  disabled,
  restoring,
  onRestore,
}: {
  entry: ArchivedWorkspaceEntry;
  disabled: boolean;
  restoring: boolean;
  onRestore: () => void;
}) {
  const { t } = useTranslation();
  const archivedAt = useMemo(() => {
    const date = new Date(entry.archivedAt);
    return Number.isNaN(date.getTime()) ? null : date;
  }, [entry.archivedAt]);
  const actionLabel =
    entry.action === "restore"
      ? t("workspace.route.recovery.restoreAction")
      : t("workspace.route.recovery.unarchiveAction");
  return (
    <View style={styles.row} testID={`archived-workspace-${entry.workspaceId}`}>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {entry.workspaceName}
        </Text>
        <Text style={styles.rowSubtitle} numberOfLines={1}>
          {entry.projectName}
          {entry.branch ? ` · ${entry.branch}` : ""}
          {archivedAt ? ` · ${formatTimeAgo(archivedAt)}` : ""}
        </Text>
      </View>
      <Button
        size="sm"
        variant="outline"
        leftIcon={restoring ? undefined : RotateCw}
        loading={restoring}
        disabled={disabled}
        onPress={onRestore}
        testID={`archived-workspace-restore-${entry.workspaceId}`}
      >
        {restoring ? t("workspace.route.recovery.restoringAction") : actionLabel}
      </Button>
    </View>
  );
}

function LoadingRow({ label }: { label: string }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.loadingRow}>
      <LoadingSpinner color={theme.colors.foregroundMuted} />
      <StatusText>{label}</StatusText>
    </View>
  );
}

function StatusText({ children, testID }: { children: React.ReactNode; testID?: string }) {
  return (
    <Text style={styles.statusText} testID={testID}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  list: {
    gap: theme.spacing[2],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[0.5],
  },
  rowTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  rowSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  statusText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  errorBlock: {
    gap: theme.spacing[2],
    alignItems: "flex-start",
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
}));
