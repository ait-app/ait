import type { AgentModelDefinition, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { BotExecution } from "@ait/protocol/bot/types";
import type { MaterializedAgentProfile } from "@/agent-profiles";
import { filterSelectableModels, findModelByReference } from "@/provider-selection/model-catalog";

/**
 * What the composer shows for a Bot's execution. A null model or thinking choice means the
 * provider default, so the picker names the default it resolves to instead of nothing.
 */
export interface BotExecutionSelection {
  model: AgentModelDefinition | null;
  modelId: string;
  thinkingOptionId: string;
  modeId: string;
}

export function resolveBotExecutionSelection(
  execution: BotExecution,
  entry: ProviderSnapshotEntry | undefined,
): BotExecutionSelection {
  const models = filterSelectableModels(entry?.models ?? null) ?? [];
  const model =
    findModelByReference(models, execution.model ?? "") ??
    (execution.model ? null : (models.find((item) => item.isDefault) ?? null));
  const defaultThinking =
    model?.defaultThinkingOptionId ??
    model?.thinkingOptions?.find((option) => option.isDefault)?.id ??
    "";
  return {
    model,
    modelId: model?.id ?? execution.model ?? "",
    thinkingOptionId: execution.thinking ?? defaultThinking,
    modeId: execution.modeId ?? entry?.defaultModeId ?? "",
  };
}

/** Another provider starts from its own defaults; the same provider keeps its mode. */
export function withBotProviderAndModel(
  execution: BotExecution,
  provider: string,
  modelId: string,
): BotExecution {
  const sameProvider = provider === execution.provider;
  return {
    provider,
    model: modelId || null,
    modeId: sameProvider ? execution.modeId : null,
    // Thinking levels belong to a model, so a new model starts from its default.
    thinking: sameProvider && modelId === execution.model ? execution.thinking : null,
  };
}

export function withBotThinking(execution: BotExecution, thinking: string): BotExecution {
  return { ...execution, thinking: thinking || null };
}

export function withBotMode(execution: BotExecution, modeId: string): BotExecution {
  return { ...execution, modeId: modeId || null };
}

/** A profile sets what it names; a profile with no model leaves the model to the provider. */
export function withBotProfile(
  execution: BotExecution,
  profile: MaterializedAgentProfile,
): BotExecution {
  const provider = profile.provider || execution.provider;
  const base = withBotProviderAndModel(
    execution,
    provider,
    profile.modelId || (provider === execution.provider ? (execution.model ?? "") : ""),
  );
  return {
    ...base,
    modeId: profile.modeId || base.modeId,
    thinking: profile.thinkingOptionId || base.thinking,
  };
}

export function sameBotExecution(left: BotExecution, right: BotExecution): boolean {
  return (
    left.provider === right.provider &&
    left.model === right.model &&
    left.modeId === right.modeId &&
    left.thinking === right.thinking
  );
}
