import React, { useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import { findModelByReference } from "@/provider-selection/model-catalog";
import type { BotExecution, BotPermissions, BotView, BotWakeScope } from "@ait/protocol/bot/types";
import { Button } from "@/components/ui/button";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { BotCheckbox } from "./allow-groups-checkbox";
import { BotWakeScopeField } from "./bot-notifications";
import { BotPermissionFields } from "./bot-permissions";
import { BotSelect } from "./bot-select";
import { botSessionNotes, defaultBotPermissions, type BotSessionNote } from "./permissions";
import { BotSettingsSection } from "./bot-settings-section";
import { botKeys, isBotConflict, setWorkspaceBot } from "./queries";
import { botStyles as styles } from "./styles";

/** Editable execution choice; an empty string stands for the provider default. */
export interface BotExecutionDraft {
  provider: string;
  model: string;
  modeId: string;
  thinking: string;
}

export function executionDraft(execution?: BotExecution): BotExecutionDraft {
  return {
    provider: execution?.provider ?? "",
    model: execution?.model ?? "",
    modeId: execution?.modeId ?? "",
    thinking: execution?.thinking ?? "",
  };
}

/** Ready providers the Bot can run on, from the host's provider snapshot. */
export function useBotProviders(serverId: string, cwd: string, enabled: boolean) {
  const snapshot = useProvidersSnapshot(serverId, { cwd, enabled });
  const providers = (snapshot.entries ?? []).filter(
    (entry) => entry.enabled && entry.status === "ready",
  );
  return { providers, error: snapshot.error };
}

const NOTE_KEYS: Record<BotSessionNote, string> = {
  instructionsInInput: "bots.noteInstructionsInInput",
  noReadOnlyMode: "bots.noteNoReadOnlyMode",
  toolsNeedApproval: "bots.noteToolsNeedApproval",
  noAitTools: "bots.noteNoAitTools",
};

/** Provider, model, optional permission mode and reasoning selectors shared by setup and settings. */
export function BotExecutionFields({
  providers,
  error,
  value,
  onChange,
  disabled,
  showMode = true,
}: {
  /**
   * Hosts with Bot permissions run the Bot in the strictest mode its provider offers, so Bot
   * screens hide the picker there; older hosts still honor the chosen mode.
   */
  showMode?: boolean;
  providers: ProviderSnapshotEntry[];
  error: string | null;
  value: BotExecutionDraft;
  onChange: (value: BotExecutionDraft) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const selectedProvider = value.provider || providers[0]?.provider || "";
  const entry = providers.find((candidate) => candidate.provider === selectedProvider);
  const defaultOption = { id: "", label: t("bots.defaultOption") };
  const notes = botSessionNotes(entry?.botSession);
  const models = (entry?.models ?? []).filter((item) => item.isSelectable !== false);
  const chosenModel = findModelByReference(models, value.model);
  const selectedModel = chosenModel ?? models.find((item) => item.isDefault);
  return (
    <>
      <BotSelect
        label={t("bots.provider")}
        value={selectedProvider}
        options={providers.map((item) => ({
          id: item.provider,
          label: item.label || item.provider,
        }))}
        onChange={(provider) => onChange({ provider, model: "", modeId: "", thinking: "" })}
        disabled={disabled}
        testID="bot-provider"
      />
      <BotSelect
        label={t("bots.model")}
        value={chosenModel?.id ?? value.model}
        options={[defaultOption, ...models]}
        onChange={(model) => onChange({ ...value, model, thinking: "" })}
        disabled={disabled}
        testID="bot-model"
      />
      {showMode ? (
        <BotSelect
          label={t("bots.mode")}
          value={value.modeId}
          options={[defaultOption, ...(entry?.modes ?? [])]}
          onChange={(modeId) => onChange({ ...value, modeId })}
          disabled={disabled}
          testID="bot-mode"
        />
      ) : (
        <Text style={styles.hint}>{t("bots.readOnlyHint")}</Text>
      )}
      {notes.map((note) => (
        <Text key={note} style={styles.hint} testID={`bot-note-${note}`}>
          {t(NOTE_KEYS[note])}
        </Text>
      ))}
      <BotSelect
        label={t("bots.thinking")}
        value={value.thinking}
        options={[defaultOption, ...(selectedModel?.thinkingOptions ?? [])]}
        onChange={(thinking) => onChange({ ...value, thinking })}
        disabled={disabled}
        testID="bot-thinking"
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </>
  );
}

/** Resolve a draft into the wire shape, falling back to the first ready provider. */
export function resolveExecution(
  draft: BotExecutionDraft,
  providers: ProviderSnapshotEntry[],
): BotExecution {
  return {
    provider: draft.provider || providers[0]?.provider || "",
    model: draft.model || null,
    modeId: draft.modeId || null,
    thinking: draft.thinking || null,
  };
}

export function BotSetup({
  serverId,
  workspaceId,
  cwd,
  interactive,
  onConfigured,
}: {
  serverId: string;
  workspaceId: string;
  cwd: string;
  interactive: boolean;
  onConfigured: (bot: BotView) => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const queryClient = useQueryClient();
  const [editingAgent, setEditingAgent] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [draft, setDraft] = useState(() => executionDraft());
  const [clearMemory, setClearMemory] = useState(false);
  const [permissionsDraft, setPermissionsDraft] = useState<BotPermissions | null>(null);
  const [wakeScope, setWakeScope] = useState<BotWakeScope>("own");
  const supportsPermissions = useHostFeature(serverId, "workspaceBotPermissions");
  const supportsNotifications = useHostFeature(serverId, "workspaceBotNotifications");
  const legacyGroups = !useHostFeature(serverId, "workspaceBotPermissionGroups");
  const manageScope = useHostFeature(serverId, "workspaceBotManageScope");
  const agentConfigs = useHostFeature(serverId, "workspaceBotAgentConfigs");
  const { providers, error } = useBotProviders(serverId, cwd, interactive && configuring);
  const execution = resolveExecution(draft, providers);
  const permissions =
    permissionsDraft ??
    defaultBotPermissions({
      legacyGroups,
      manageScope,
      agentConfigs,
    });
  const mutation = useMutation({
    mutationFn: async (clearingMemory: boolean) => {
      if (!client) throw new Error(t("bots.disconnected"));
      const { bot } = await client.botRequest("bot.setup.request", {
        workspaceId,
        execution,
        ...(supportsPermissions ? { permissions } : {}),
        ...(supportsNotifications ? { wakeScope } : {}),
        ...(clearingMemory ? { clearMemory: true } : {}),
      });
      return bot;
    },
    onSuccess: (bot, clearedMemory) => {
      // Conversation and channel caches are keyed by builtin channel; memory outlives a Bot.
      if (clearedMemory)
        queryClient.removeQueries({ queryKey: botKeys.memory(serverId, workspaceId) });
      setWorkspaceBot(queryClient, serverId, workspaceId, bot);
      if (bot.state.kind === "active") onConfigured(bot);
    },
    onError: (cause) => {
      // Another device configured a Bot first; show it instead of the wizard.
      if (isBotConflict(cause))
        void queryClient.invalidateQueries({ queryKey: botKeys.bot(serverId, workspaceId) });
    },
  });
  const disabled = mutation.isPending || !interactive;
  return (
    <BotSettingsSection
      enabled={configuring}
      disabled={disabled}
      onChange={(enabled) => {
        setConfiguring(enabled);
        setEditingAgent(false);
      }}
    >
      {configuring ? (
        <View style={styles.card} testID="bot-setup">
          <BotExecutionFields
            providers={providers}
            error={error}
            value={draft}
            onChange={setDraft}
            disabled={disabled}
            showMode={!supportsPermissions}
          />
          {supportsPermissions ? (
            <BotPermissionFields
              providers={providers}
              value={permissions}
              onChange={setPermissionsDraft}
              disabled={disabled}
              legacyGroups={legacyGroups}
              manageScope={manageScope}
              agentHost={agentConfigs ? { serverId, cwd } : undefined}
              onEditingAgent={setEditingAgent}
              collapsed
            />
          ) : null}
          {supportsNotifications ? (
            <BotWakeScopeField value={wakeScope} onChange={setWakeScope} disabled={disabled} />
          ) : null}
          <BotCheckbox
            checked={clearMemory}
            disabled={disabled}
            label={t("bots.clearMemory")}
            onPress={() => setClearMemory((checked) => !checked)}
            testID="bot-clear-memory"
          />
          {mutation.error ? (
            <Text style={styles.error} accessibilityRole="alert">
              {mutation.error.message}
            </Text>
          ) : null}
          <Button
            onPress={() => mutation.mutate(clearMemory)}
            disabled={disabled || editingAgent || !execution.provider}
            testID="bot-setup-submit"
          >
            {t("bots.setup")}
          </Button>
        </View>
      ) : null}
    </BotSettingsSection>
  );
}
