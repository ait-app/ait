import { useMutation, useMutationState } from "@tanstack/react-query";
import { History, Split } from "lucide-react-native";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { canManageWorkspaces } from "@/hosts/workspace-management-access";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { normalizeWorkspaceDescriptor } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";

/** The workspace whose files the turns of a stream changed. */
export interface CheckpointWorkspace {
  serverId: string;
  workspaceId: string;
}

interface CheckpointUse {
  kind: "rewind" | "fork";
  commit: string;
}

/**
 * Rewinds one workspace or forks it. `pending` is the use in flight, whichever turn's card
 * started it, also when that card was unmounted since.
 */
function useCheckpointMutation({ serverId, workspaceId }: CheckpointWorkspace) {
  const { t } = useTranslation();
  const toast = useToast();
  const mutationKey = ["turn-checkpoint", serverId, workspaceId];
  const [pending = null] = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (mutation) => mutation.state.variables as CheckpointUse,
  });
  const { mutate } = useMutation({
    mutationKey,
    retry: false,
    // The host may be reachable without the internet.
    networkMode: "always",
    mutationFn: async ({ kind, commit }: CheckpointUse) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) throw new Error(t("sidebar.workspace.toasts.hostDisconnected"));
      if (kind === "rewind") {
        const payload = await client.rewindWorkspaceTurn({ workspaceId, commit });
        if (payload.errorCode === "workspace_busy") {
          throw new Error(t("turnChanges.checkpoint.busy"));
        }
        if (payload.error || payload.commit === null) {
          throw new Error(payload.error ?? t("turnChanges.checkpoint.rewindFailed"));
        }
        toast.show(t("turnChanges.checkpoint.rewound"), { variant: "success" });
        return;
      }
      const payload = await client.forkWorkspaceTurn({ sourceWorkspaceId: workspaceId, commit });
      if (payload.error || !payload.workspace) {
        throw new Error(payload.error ?? t("turnChanges.checkpoint.forkFailed"));
      }
      const workspace = normalizeWorkspaceDescriptor(payload.workspace);
      getHostRuntimeStore().acceptWorkspaceSnapshots(serverId, [workspace]);
      navigateToWorkspace({ serverId, workspaceId: workspace.id });
    },
    onError: (error) => toast.error(toErrorMessage(error)),
  });
  return { pending, mutate };
}

/**
 * Goes back to the files a turn left behind, or starts another workspace from them. Renders
 * nothing where the host cannot do it or the user may not.
 */
export function TurnCheckpointActions({
  workspace,
  commit,
}: {
  workspace: CheckpointWorkspace;
  commit: string;
}) {
  const { t } = useTranslation();
  const { serverId } = workspace;
  const supported = useHostFeature(serverId, "workspaceTurnCheckpoints");
  const allowed = canManageWorkspaces(useHosts().find((host) => host.serverId === serverId));
  const { pending, mutate } = useCheckpointMutation(workspace);
  const handleRewind = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: t("turnChanges.checkpoint.rewindTitle"),
      message: t("turnChanges.checkpoint.rewindMessage"),
      confirmLabel: t("turnChanges.checkpoint.rewindConfirm"),
      cancelLabel: t("common.actions.cancel"),
      destructive: true,
    });
    if (confirmed) mutate({ kind: "rewind", commit });
  }, [commit, mutate, t]);
  const handleFork = useCallback(() => mutate({ kind: "fork", commit }), [commit, mutate]);
  if (!supported || !allowed) return null;
  const isPending = (kind: CheckpointUse["kind"]) =>
    pending?.kind === kind && pending.commit === commit;
  return (
    <View style={styles.actions} testID="turn-checkpoint-actions">
      <Button
        variant="ghost"
        size="xs"
        leftIcon={History}
        disabled={pending !== null}
        loading={isPending("rewind")}
        onPress={handleRewind}
        testID="turn-checkpoint-rewind"
      >
        {t("turnChanges.checkpoint.rewind")}
      </Button>
      <Button
        variant="ghost"
        size="xs"
        leftIcon={Split}
        disabled={pending !== null}
        loading={isPending("fork")}
        onPress={handleFork}
        testID="turn-checkpoint-fork"
      >
        {t("turnChanges.checkpoint.fork")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
  },
}));
