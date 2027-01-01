import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { GitMerge, GitPullRequest, GitPullRequestClosed } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { useCheckoutGitActionsStore } from "@/git/actions-store";
import { listGitControlActions } from "@/git/control";
import { getForgePresentation } from "@/git/forge";
import { useGitActions } from "@/git/use-actions";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { PrPaneData } from "./data";

export function PullRequestActions({
  serverId,
  cwd,
  data,
  placement = "all",
}: {
  placement?: "all" | "primary" | "secondary";
  serverId: string;
  cwd: string;
  data: PrPaneData;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const connected = useHostRuntimeIsConnected(serverId);
  const { gitControl, pullRequestUrl, pendingPrAction } = useGitActions({ serverId, cwd });
  const merge =
    pullRequestUrl === data.url
      ? listGitControlActions(gitControl).find((action) => action.id === "merge-pr")
      : undefined;
  const updatePr = useCheckoutGitActionsStore((s) => s.updatePr);
  const [confirming, setConfirming] = useState(false);
  const disabled = !connected || confirming || pendingPrAction !== null;
  const draft = data.state === "draft";
  const presentation = getForgePresentation(data.forge);
  const noun = presentation.changeRequestAbbrev;
  const ref = `${noun} ${presentation.numberPrefix}${data.number}`;
  const closeLabel = t("workspace.git.pr.actions.close", { noun });
  const run = useCallback(
    async (action: "ready" | "close" | "merge") => {
      if (disabled) return;
      if (action === "merge" && (!merge || merge.disabled || merge.unavailableReason)) return;
      try {
        if (action !== "ready") {
          const closing = action === "close";
          setConfirming(true);
          const confirmed = await confirmDialog({
            title: closing
              ? t("workspace.git.pr.actions.confirmClose", { ref })
              : t("workspace.git.pr.actions.confirmMerge", { ref }),
            message: data.title,
            confirmLabel: closing ? closeLabel : merge?.label,
            cancelLabel: t("common.actions.cancel"),
            destructive: closing,
          });
          if (!confirmed) return;
        }
        if (action === "merge") {
          merge?.handler();
          return;
        }
        await updatePr({ serverId, cwd, expectedUrl: data.url, action });
        toast.show(
          action === "ready"
            ? t("workspace.git.pr.actions.readySuccess", { ref })
            : t("workspace.git.pr.actions.closeSuccess", { ref }),
          { variant: "success" },
        );
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("workspace.git.pr.errors.updateFailed"),
        );
      } finally {
        setConfirming(false);
      }
    },
    [closeLabel, cwd, data.title, data.url, disabled, merge, ref, serverId, t, toast, updatePr],
  );

  const handleReady = useCallback(() => void run("ready"), [run]);
  const handleClose = useCallback(() => void run("close"), [run]);
  const handleMerge = useCallback(() => void run("merge"), [run]);
  return (
    <View style={placement === "all" ? styles.container : styles.inline}>
      <View style={styles.buttons}>
        {placement === "secondary" ? null : draft ? (
          <Button
            testID="pr-pane-ready"
            variant="default"
            size="xs"
            leftIcon={GitPullRequest}
            disabled={disabled}
            loading={pendingPrAction === "ready"}
            onPress={handleReady}
          >
            {t("workspace.git.pr.actions.ready")}
          </Button>
        ) : merge ? (
          <Button
            testID="pr-pane-merge"
            variant="default"
            size="xs"
            leftIcon={GitMerge}
            disabled={disabled || merge.disabled || !!merge.unavailableReason}
            loading={merge.status === "pending"}
            onPress={handleMerge}
          >
            {merge.status === "pending" ? merge.pendingLabel : merge.label}
          </Button>
        ) : null}
        {placement !== "primary" ? (
          <Button
            testID="pr-pane-close"
            variant="outline"
            size="xs"
            leftIcon={GitPullRequestClosed}
            disabled={disabled}
            loading={pendingPrAction === "close"}
            onPress={handleClose}
          >
            {closeLabel}
          </Button>
        ) : null}
      </View>
      {placement !== "primary" && !draft && merge?.unavailableReason ? (
        <Text style={styles.reason}>{merge.unavailableReason}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  inline: { flexShrink: 1, gap: 4 },
  container: {
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[3],
    gap: theme.spacing[1],
  },
  buttons: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  reason: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
