import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Terminal } from "lucide-react-native";
import { Text, View } from "react-native";
import invariant from "tiny-invariant";
import type { ListTerminalsResponse } from "@ait/protocol/messages";
import { deriveTerminalActivityStatusBucket } from "@ait/protocol/terminal-activity";
import { TerminalPane } from "@/components/terminal-pane";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import { definePanel, type PanelDescriptor } from "@/panels/panel-registry";
import { queryClient } from "@/data/query-client";
import { buildTerminalsQueryKey } from "@/screens/workspace/terminals/state";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceDirectory, useWorkspaceFields } from "@/stores/session-store-hooks";
import { canDriveResource } from "@/sharing/resource-access";
import { useAccountState } from "@/runtime/account-state";
import { useHosts } from "@/runtime/host-runtime";
import { trimNonEmpty } from "@/utils/string";

type ListTerminalsPayload = ListTerminalsResponse["payload"];

const CENTERED_PADDED_STYLE = {
  flex: 1,
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
} as const;

function useTerminalPanelDescriptor(
  target: { kind: "terminal"; terminalId: string },
  context: { serverId: string; workspaceId: string },
): PanelDescriptor {
  const { t } = useTranslation();
  const { terminal, loading, readOnly } = usePanelTerminal(
    context.serverId,
    context.workspaceId,
    target.terminalId,
  );
  const label =
    trimNonEmpty(terminal?.title ?? terminal?.name ?? null) ??
    t("workspace.tabs.fallback.terminal");

  return {
    label,
    subtitle: readOnly ? t("taskBoard.readOnly") : t("workspace.tabs.fallback.terminal"),
    tooltip: label,
    titleState: loading ? "loading" : "ready",
    icon: Terminal,
    statusBucket: deriveTerminalActivityStatusBucket(terminal?.activity),
  };
}

function usePanelTerminal(serverId: string, workspaceId: string, terminalId: string) {
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const workspaceDirectory = useWorkspaceDirectory(serverId, workspaceId);
  const terminalsQuery = useQuery(
    {
      queryKey: buildTerminalsQueryKey(serverId, workspaceDirectory, workspaceId || null),
      enabled: Boolean(client && workspaceDirectory),
      queryFn: async (): Promise<ListTerminalsPayload> => {
        if (!client || !workspaceDirectory) {
          throw new Error("Workspace directory not found");
        }
        return client.listTerminals(workspaceDirectory, undefined, {
          workspaceId: workspaceId || undefined,
        });
      },
      staleTime: 5_000,
    },
    queryClient,
  );
  const terminal = terminalsQuery.data?.terminals.find((entry) => entry.id === terminalId) ?? null;
  const account = useAccountState();
  const host = useHosts().find((item) => item.serverId === serverId);
  const connection = host?.connections.find(
    (item) => item.type === "accountRelay" && item.shareId && serverId === `shared:${item.shareId}`,
  );
  const readOnly =
    serverId.startsWith("shared:") &&
    !canDriveResource(
      connection,
      account,
      terminal?.createdBy,
      client?.getLastServerInfoMessage()?.shareCapabilities?.terminalInput === true,
    );
  return { terminal, loading: terminalsQuery.isPending, readOnly };
}

function TerminalPanel() {
  const { t } = useTranslation();
  const { serverId, workspaceId, target, openFileInWorkspace } = usePaneContext();
  const { isWorkspaceFocused, isPaneFocused } = usePaneFocus();
  const workspaceFields = useWorkspaceFields(serverId, workspaceId, (w) => ({
    workspaceDirectory: w.workspaceDirectory,
    isGitCheckout: w.projectKind === "git",
  }));
  const workspaceDirectory = workspaceFields?.workspaceDirectory || null;
  const isGitCheckout = workspaceFields?.isGitCheckout ?? false;
  const openCompactFileExplorer = usePanelStore((state) => state.openCompactFileExplorer);
  const handleOpenFileExplorer = useCallback(() => {
    if (!workspaceDirectory) {
      return;
    }
    openCompactFileExplorer({ serverId, cwd: workspaceDirectory, isGit: isGitCheckout });
  }, [isGitCheckout, openCompactFileExplorer, serverId, workspaceDirectory]);
  invariant(target.kind === "terminal", "TerminalPanel requires terminal target");

  const { readOnly } = usePanelTerminal(serverId, workspaceId, target.terminalId);
  if (!workspaceDirectory) {
    return (
      <View style={CENTERED_PADDED_STYLE}>
        <Text>{t("panels.file.directoryMissing")}</Text>
      </View>
    );
  }

  return (
    <TerminalPane
      readOnly={readOnly}
      serverId={serverId}
      cwd={workspaceDirectory}
      terminalId={target.terminalId}
      isWorkspaceFocused={isWorkspaceFocused}
      isPaneFocused={isPaneFocused}
      onOpenFileExplorer={handleOpenFileExplorer}
      onOpenWorkspaceFile={openFileInWorkspace}
    />
  );
}

export const terminalPanelRegistration = definePanel("terminal", {
  component: TerminalPanel,
  useDescriptor: useTerminalPanelDescriptor,
});
