import React, { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import invariant from "tiny-invariant";
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import {
  BotExecutionFields,
  executionDraft,
  resolveExecution,
  useBotProviders,
  type BotExecutionDraft,
} from "@/bots/bot-setup";
import { botStyles as styles } from "@/bots/styles";
import { Button } from "@/components/ui/button";
import { PaneContentToolbar } from "@/components/ui/pane-content-toolbar";
import { useAppSettings } from "@/hooks/use-settings";
import { canManageBackgroundTasks } from "@/hosts/background-task-access";
import { AgentPanelContent } from "@/panels/agent-panel";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import { definePanel } from "@/panels/panel-registry";
import { workspaceManagerPanelPresentation } from "@/panels/panel-presentations";
import { RetainedChatContent } from "@/panels/retained-chat-content";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceFields } from "@/stores/session-store-hooks";
import {
  buildWorkspaceManagerCreateRequest,
  selectWorkspaceManagerAgent,
} from "@/workspace-manager/manager-agent";

function newIdempotencyKey(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// The Bot fields show Bot-only provider notes; the manager is an ordinary Agent, so drop them.
function withoutBotNotes(providers: ProviderSnapshotEntry[]): ProviderSnapshotEntry[] {
  return providers.map((entry) => ({ ...entry, botSession: undefined }));
}

function WorkspaceManagerPanel() {
  const { t } = useTranslation();
  const { serverId, workspaceId, target, retargetCurrentTab } = usePaneContext();
  invariant(target.kind === "workspace_manager", "WorkspaceManagerPanel requires its target");
  const {
    settings: { experimentalFeatures },
  } = useAppSettings();
  const connected = useHostRuntimeIsConnected(serverId);
  const cwd = useWorkspaceFields(
    serverId,
    workspaceId,
    (workspace) => workspace.workspaceDirectory,
  );
  const projectId = useWorkspaceFields(serverId, workspaceId, (workspace) => workspace.projectId);
  const message = !experimentalFeatures
    ? t("panels.workspaceManager.disabled")
    : !connected
      ? t("bots.disconnected")
      : !cwd
        ? t("panels.file.directoryMissing")
        : null;
  if (message || !cwd)
    return (
      <View style={styles.empty}>
        <Text style={styles.hint}>{message}</Text>
      </View>
    );
  return (
    <WorkspaceManagerContent
      serverId={serverId}
      workspaceId={workspaceId}
      cwd={cwd}
      projectId={projectId || null}
      view={target.view}
      onChat={() => retargetCurrentTab({ kind: "workspace_manager" })}
      onSettings={() => retargetCurrentTab({ kind: "workspace_manager", view: "settings" })}
    />
  );
}

interface WorkspaceManagerContentProps {
  serverId: string;
  workspaceId: string;
  cwd: string;
  projectId: string | null;
  view?: "settings";
  onChat: () => void;
  onSettings: () => void;
}

function WorkspaceManagerContent(props: WorkspaceManagerContentProps) {
  const { serverId, workspaceId, view, onChat, onSettings } = props;
  const { t } = useTranslation();
  const { isInteractive } = usePaneFocus();
  const { openFileInWorkspace } = usePaneContext();
  const manager = useSessionStore((state) =>
    selectWorkspaceManagerAgent(state.sessions[serverId]?.agents, workspaceId),
  );
  // A just-created manager shows before the directory reports it.
  const [createdAgentId, setCreatedAgentId] = useState<string | null>(null);
  const managerId = manager?.id ?? createdAgentId;
  const showSettings = !managerId || view === "settings";
  return (
    <View style={styles.root} testID="workspace-manager-tab">
      {managerId ? (
        <PaneContentToolbar>
          <View style={styles.viewSwitch}>
            <Button
              variant={showSettings ? "ghost" : "outline"}
              size="sm"
              onPress={onChat}
              testID="workspace-manager-show-chat"
            >
              {t("bots.chat")}
            </Button>
            <Button
              variant={showSettings ? "outline" : "ghost"}
              size="sm"
              onPress={onSettings}
              testID="workspace-manager-show-settings"
            >
              {t("bots.settings")}
            </Button>
          </View>
        </PaneContentToolbar>
      ) : null}
      {showSettings ? (
        <ScrollView contentContainerStyle={styles.content}>
          <WorkspaceManagerSettings
            {...props}
            interactive={isInteractive}
            currentAgentId={managerId}
            currentExecution={
              manager
                ? {
                    provider: manager.provider,
                    model: manager.model ?? "",
                    modeId: manager.currentModeId ?? "",
                    thinking: manager.thinkingOptionId ?? "",
                  }
                : null
            }
            onStarted={(agentId) => {
              setCreatedAgentId(agentId);
              onChat();
            }}
          />
        </ScrollView>
      ) : (
        <RetainedChatContent>
          <AgentPanelContent
            serverId={serverId}
            workspaceId={workspaceId}
            agentId={managerId}
            isPaneFocused={isInteractive}
            onOpenWorkspaceFile={openFileInWorkspace}
          />
        </RetainedChatContent>
      )}
    </View>
  );
}

function WorkspaceManagerSettings({
  serverId,
  workspaceId,
  cwd,
  projectId,
  interactive,
  currentAgentId,
  currentExecution,
  onStarted,
}: WorkspaceManagerContentProps & {
  interactive: boolean;
  currentAgentId: string | null;
  currentExecution: BotExecutionDraft | null;
  onStarted: (agentId: string) => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [draft, setDraft] = useState<BotExecutionDraft>(() => currentExecution ?? executionDraft());
  const { providers, error } = useBotProviders(serverId, cwd, interactive);
  const execution = resolveExecution(draft, providers);
  const start = useMutation({
    mutationFn: async () => {
      if (!client) throw new Error(t("bots.disconnected"));
      // A new provider needs a new session: retire the old manager before starting the next.
      if (currentAgentId) await client.archiveAgent(currentAgentId);
      const agent = await client.createAgent(
        buildWorkspaceManagerCreateRequest({
          workspaceId,
          projectId,
          cwd,
          execution,
          idempotencyKey: newIdempotencyKey(),
        }),
      );
      return agent.id;
    },
    onSuccess: onStarted,
  });
  const readOnly = !canManageBackgroundTasks(serverId);
  const disabled = readOnly || start.isPending || !interactive;
  return (
    <View style={styles.card} testID="workspace-manager-settings">
      <Text style={styles.title}>{t("panels.workspaceManager.label")}</Text>
      <Text style={styles.hint}>
        {t(
          currentAgentId
            ? "panels.workspaceManager.switchHint"
            : "panels.workspaceManager.setupHint",
        )}
      </Text>
      <BotExecutionFields
        providers={withoutBotNotes(providers)}
        error={error}
        value={draft}
        onChange={setDraft}
        disabled={disabled}
      />
      {start.error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {start.error.message}
        </Text>
      ) : null}
      {!readOnly ? (
        <Button
          onPress={() => start.mutate()}
          disabled={disabled || !execution.provider}
          testID="workspace-manager-start"
        >
          {t(currentAgentId ? "panels.workspaceManager.switch" : "panels.workspaceManager.start")}
        </Button>
      ) : null}
    </View>
  );
}

export const workspaceManagerPanelRegistration = definePanel("workspace_manager", {
  component: WorkspaceManagerPanel,
  presentation: workspaceManagerPanelPresentation,
});
