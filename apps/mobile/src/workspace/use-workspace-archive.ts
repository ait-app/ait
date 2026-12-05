import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import {
  confirmRiskyWorktreeArchive,
  DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
  type WorktreeArchiveWarningLabels,
} from "@/git/worktree-archive-warning";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { archiveWorkspaceOptimistically } from "@/workspace/workspace-archive";
import { waitForArchiveUndo } from "@/workspace/workspace-archive-undo";

// A kept checkout is news the person may need to act on, so it stays up longer than a toast.
const RETAINED_CHECKOUT_TOAST_MS = 8000;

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
    async (discardUnsaved: boolean) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) {
        toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
        return;
      }
      onSetHiding?.(true);
      try {
        onArchiveStarted();
        const outcome = await archiveWorkspaceOptimistically({
          client,
          workspace: {
            serverId,
            workspaceId,
          },
          discardUnsaved,
          waitForUndo: () =>
            waitForArchiveUndo({
              toast,
              message: t("sidebar.workspace.toasts.archived", { name }),
              undoLabel: t("sidebar.workspace.toasts.undoArchive"),
            }),
        });
        if (outcome.kind === "undone") {
          return;
        }
        purgeArchivedWorkspaceState({ serverId, workspaceId });
        if (outcome.retainedCheckout) {
          toast.show(
            t("sidebar.workspace.toasts.checkoutKept", {
              files: outcome.retainedCheckout.uncommittedFiles,
              commits: outcome.retainedCheckout.unpushedCommits,
            }),
            { variant: "warning", durationMs: RETAINED_CHECKOUT_TOAST_MS },
          );
        }
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("sidebar.workspace.toasts.archiveFailed"),
        );
      } finally {
        onSetHiding?.(false);
      }
    },
    [name, onArchiveStarted, onSetHiding, serverId, t, toast, workspaceId],
  );

  const archive = useCallback(() => {
    void (async () => {
      if (workspaceKind !== "worktree") {
        await archiveWorkspaceRecord(false);
        return;
      }
      const decision = await confirmRiskyWorktreeArchive(
        {
          workspaceName: name,
          isDirty,
          aheadOfOrigin,
          diffStat,
        },
        warningLabels,
      );
      if (decision === "cancelled") {
        return;
      }
      await archiveWorkspaceRecord(decision === "discard");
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
