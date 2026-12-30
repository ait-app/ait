import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import {
  confirmIsolatedDirectoryArchive,
  confirmRiskyWorktreeArchive,
  confirmSuperWorkspaceArchive,
  DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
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

/**
 * Archive one Workspace on a connected host and drop its saved layout. The Workspace leaves the
 * lists at once and returns if the host refuses. Asks nothing: callers confirm first.
 */
export async function archiveConfirmedWorkspace(input: {
  client: Parameters<typeof archiveWorkspaceOptimistically>[0]["client"];
  serverId: string;
  workspaceId: string;
}): Promise<void> {
  const { client, serverId, workspaceId } = input;
  await archiveWorkspaceOptimistically({ client, workspace: { serverId, workspaceId } });
  purgeArchivedWorkspaceState({ serverId, workspaceId });
}

interface ArchiveWorkspaceInput {
  serverId: string;
  workspaceId: string;
  workspaceKind: WorkspaceDescriptor["workspaceKind"];
  /** Required so that no caller can archive a super workspace without the warning. */
  superWorkspace: WorkspaceDescriptor["superWorkspace"];
  /** Required for the same reason: its changes may not be in the original directory yet. */
  isolatedDirectory: WorkspaceDescriptor["isolatedDirectory"];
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
    superWorkspace,
    isolatedDirectory,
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

  const archiveWorkspaceRecord = useCallback(async () => {
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) {
      toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
      return;
    }
    onSetHiding?.(true);
    try {
      onArchiveStarted();
      await archiveConfirmedWorkspace({ client, serverId, workspaceId });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t("sidebar.workspace.toasts.archiveFailed"),
      );
    } finally {
      onSetHiding?.(false);
    }
  }, [onArchiveStarted, onSetHiding, serverId, t, toast, workspaceId]);

  const archive = useCallback(() => {
    void (async () => {
      if (superWorkspace) {
        const confirmed = await confirmSuperWorkspaceArchive(
          { workspaceName: name, members: superWorkspace.members },
          warningLabels,
        );
        if (!confirmed) {
          return;
        }
      } else if (isolatedDirectory) {
        const confirmed = await confirmIsolatedDirectoryArchive(
          { workspaceName: name, sourceDirectory: isolatedDirectory.sourceDirectory },
          warningLabels,
        );
        if (!confirmed) {
          return;
        }
      } else if (workspaceKind === "worktree") {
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
      }
      await archiveWorkspaceRecord();
    })();
  }, [
    aheadOfOrigin,
    archiveWorkspaceRecord,
    diffStat,
    isDirty,
    isolatedDirectory,
    name,
    superWorkspace,
    warningLabels,
    workspaceKind,
  ]);

  return {
    archive,
  };
}
