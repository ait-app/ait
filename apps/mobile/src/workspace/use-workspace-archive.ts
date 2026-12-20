import type { ArchiveWarning } from "@ait/protocol/messages";
import { confirmDialog } from "@/utils/confirm-dialog";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import {
  confirmRiskyWorktreeArchive,
  DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
  hasUncommittedArchiveRisk,
  type WorktreeArchiveWarningLabels,
} from "@/git/worktree-archive-warning";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { archiveWorkspaceOptimistically } from "@/workspace/workspace-archive";

function purgeArchivedWorkspaceState(input: { serverId: string; workspaceId: string }): void {
  const workspaceKey = buildWorkspaceTabPersistenceKey(input);
  if (workspaceKey) {
    useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
  }
}

interface ArchiveWorkspaceInput {
  serverId: string;
  workspaceId: string;
  workspaceKind: WorkspaceDescriptor["workspaceKind"];
  name: string;
  isDirty?: boolean | null;
  aheadOfOrigin?: number | null;
  diffStat?: { additions: number; deletions: number } | null;
  warningLabels?: WorktreeArchiveWarningLabels;
  onArchiveStarted: () => void;
  onSetHiding?: (hiding: boolean) => void;
}

interface WorkspaceArchiveController {
  archive: () => void;
}

export function useWorkspaceArchive(input: ArchiveWorkspaceInput): WorkspaceArchiveController {
  const {
    serverId,
    workspaceId,
    workspaceKind,
    name,
    isDirty,
    aheadOfOrigin,
    diffStat,
    warningLabels = DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
    onArchiveStarted,
    onSetHiding,
  } = input;
  const { t } = useTranslation();
  const toast = useToast();

  const archiveWorkspaceRecord = useCallback(
    async (dirtyConfirmed: boolean) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) {
        toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
        return;
      }
      onSetHiding?.(true);
      try {
        onArchiveStarted();
        let confirmedWarnings: ArchiveWarning[] | undefined = dirtyConfirmed
          ? [{ kind: "uncommittedChanges" }]
          : undefined;
        for (;;) {
          const warnings = await archiveWorkspaceOptimistically({
            client,
            workspace: { serverId, workspaceId },
            ...(confirmedWarnings ? { confirmedWarnings } : {}),
          });
          if (!warnings?.length) break;
          const message = warnings
            .map((warning) => {
              if (warning.kind === "uncommittedChanges") return warningLabels.uncommittedChanges;
              return t(
                `workspace.git.actions.archiveWarning.${warning.kind}`,
                "count" in warning ? { count: warning.count } : {},
              );
            })
            .join("\n");
          if (
            !(await confirmDialog({
              title: warningLabels.title(name),
              message,
              confirmLabel: warningLabels.confirm,
              cancelLabel: warningLabels.cancel,
              destructive: true,
            }))
          )
            return;
          confirmedWarnings = warnings;
        }
        purgeArchivedWorkspaceState({ serverId, workspaceId });
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("sidebar.workspace.toasts.archiveFailed"),
        );
      } finally {
        onSetHiding?.(false);
      }
    },
    [name, onArchiveStarted, onSetHiding, serverId, t, toast, warningLabels, workspaceId],
  );

  const archive = useCallback(() => {
    void (async () => {
      let dirtyConfirmed = false;
      if (workspaceKind === "worktree") {
        const confirmed = await confirmRiskyWorktreeArchive(
          {
            workspaceName: name,
            isDirty,
            aheadOfOrigin,
            diffStat,
          },
          warningLabels,
        );
        if (!confirmed) {
          return;
        }
        dirtyConfirmed = hasUncommittedArchiveRisk({ isDirty, aheadOfOrigin, diffStat });
      }
      await archiveWorkspaceRecord(dirtyConfirmed);
    })();
  }, [
    aheadOfOrigin,
    archiveWorkspaceRecord,
    diffStat,
    isDirty,
    name,
    warningLabels,
    workspaceKind,
  ]);

  return {
    archive,
  };
}
