import React, { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { BotExecution, BotView } from "@ait/protocol/bot/types";
import type { MaterializedAgentProfile } from "@/agent-profiles";
import { DraftAgentControls } from "@/composer/agent-controls";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { buildProviderDefinitions } from "@/utils/provider-definitions";
import {
  resolveBotExecutionSelection,
  sameBotExecution,
  withBotMode,
  withBotProfile,
  withBotProviderAndModel,
  withBotThinking,
} from "./execution-choice";
import { botKeys } from "./queries";

const NO_MODES: never[] = [];

/**
 * The session composer's model, reasoning and (on hosts without Bot permissions) mode pickers,
 * bound to the Bot's execution. A choice is saved at once and, like the settings page, reaches
 * the conversation when it is next reset.
 */
export function useBotExecutionControls({
  serverId,
  workspaceId,
  cwd,
  bot,
  enabled,
  onSaved,
}: {
  serverId: string;
  workspaceId: string;
  cwd: string;
  bot: BotView;
  enabled: boolean;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const queryClient = useQueryClient();
  // Hosts with Bot permissions run the Bot in its provider's strictest mode and ignore a choice.
  const showMode = !useHostFeature(serverId, "workspaceBotPermissions");
  const snapshot = useProvidersSnapshot(serverId, { cwd, enabled });
  const entries = snapshot.entries;
  const providerDefinitions = useMemo(() => buildProviderDefinitions(entries), [entries]);
  const modelSelectorProviders = useMemo(
    () => buildSelectableProviderSelectorProviders(entries),
    [entries],
  );
  const entry = entries?.find((item) => item.provider === bot.execution.provider);
  const selection = resolveBotExecutionSelection(bot.execution, entry);
  const save = useMutation({
    mutationFn: async (execution: BotExecution) => {
      if (!client) throw new Error(t("bots.disconnected"));
      return (await client.botRequest("bot.update.request", { workspaceId, execution })).bot;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(botKeys.bot(serverId, workspaceId), updated);
      onSaved();
    },
  });
  // Read the latest execution at call time, so two quick choices build on each other.
  const execution = useRef(bot.execution);
  execution.current = bot.execution;
  const choose = useCallback(
    (next: BotExecution) => {
      if (sameBotExecution(next, execution.current)) return;
      save.mutate(next);
    },
    [save],
  );
  const definition = providerDefinitions.find((item) => item.id === bot.execution.provider);
  const controls = (
    <DraftAgentControls
      providerDefinitions={providerDefinitions}
      selectedProvider={bot.execution.provider}
      modeOptions={showMode ? (definition?.modes ?? NO_MODES) : NO_MODES}
      selectedMode={selection.modeId}
      onSelectMode={(modeId) => choose(withBotMode(execution.current, modeId))}
      selectedModel={selection.modelId}
      onSelectModel={(modelId) =>
        choose(withBotProviderAndModel(execution.current, execution.current.provider, modelId))
      }
      modelSelectorProviders={modelSelectorProviders}
      isAllModelsLoading={snapshot.isLoading}
      onSelectProviderAndModel={(provider, modelId) =>
        choose(withBotProviderAndModel(execution.current, provider, modelId))
      }
      thinkingOptions={selection.model?.thinkingOptions ?? NO_MODES}
      selectedThinkingOptionId={selection.thinkingOptionId}
      onSelectThinkingOption={(thinking) => choose(withBotThinking(execution.current, thinking))}
      onApplyAgentProfile={(profile: MaterializedAgentProfile) =>
        choose(withBotProfile(execution.current, profile))
      }
      modelSelectorCwd={cwd}
      modelSelectorServerId={serverId}
      onRetryModelProvider={(provider) => void snapshot.refresh([provider])}
      isRetryingModelProvider={snapshot.isRefreshing}
      disabled={save.isPending}
    />
  );
  return { controls, error: save.error };
}
