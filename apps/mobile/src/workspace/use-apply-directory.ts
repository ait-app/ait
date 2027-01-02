import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useWorkspaceFields } from "@/stores/session-store-hooks";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";

/** Conflicting files a dialog names one by one; the rest are counted. */
const MAX_LISTED_CONFLICTS = 10;

interface ApplyDirectoryController {
  /** The workspace is an isolated copy of a directory and its host can write the changes back. */
  isAvailable: boolean;
  isApplying: boolean;
  apply: () => void;
}

/**
 * Writes the changes of an isolated directory to the directory it was copied from. Files that
 * changed on both sides stop it before anything is written; the user then decides whether to
 * overwrite them.
 */
export function useApplyDirectory({
  serverId,
  workspaceId,
}: {
  serverId: string;
  workspaceId: string;
}): ApplyDirectoryController {
  const { t } = useTranslation();
  const toast = useToast();
  const supported = useHostFeature(serverId, "workspaceDirectoryApply");
  const isolated = useWorkspaceFields(serverId, workspaceId, (workspace) =>
    Boolean(workspace.isolatedDirectory && !workspace.readOnly),
  );
  const [isApplying, setIsApplying] = useState(false);

  const run = useCallback(async () => {
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) throw new Error(t("sidebar.workspace.toasts.hostDisconnected"));
    const request = async (force: boolean) => {
      const result = await client.applyWorkspaceDirectory({ workspaceId, force });
      if (result.error) throw new Error(result.error);
      return result;
    };
    let result = await request(false);
    if (result.conflicts.length > 0) {
      const listed = result.conflicts.slice(0, MAX_LISTED_CONFLICTS);
      const hidden = result.conflicts.length - listed.length;
      if (hidden > 0) listed.push(t("workspace.applyDirectory.moreConflicts", { count: hidden }));
      const overwrite = await confirmDialog({
        title: t("workspace.applyDirectory.conflictTitle"),
        message: t("workspace.applyDirectory.conflictMessage", { files: listed.join("\n") }),
        confirmLabel: t("workspace.applyDirectory.overwrite"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!overwrite) return;
      result = await request(true);
    }
    const { written, deleted } = result;
    toast.show(
      written + deleted === 0
        ? t("workspace.applyDirectory.nothing")
        : t("workspace.applyDirectory.applied", { written, deleted }),
      { variant: "success" },
    );
  }, [serverId, t, toast, workspaceId]);

  const apply = useCallback(() => {
    setIsApplying(true);
    void run()
      .catch((error) => toast.error(toErrorMessage(error)))
      .finally(() => setIsApplying(false));
  }, [run, toast]);

  return { isAvailable: supported && isolated === true, isApplying, apply };
}
