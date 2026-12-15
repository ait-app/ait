import type { AgentModelDefinition, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { BotExecution } from "@ait/protocol/bot/types";
import { filterSelectableModels, findModelByReference } from "@/provider-selection/model-catalog";

/**
 * The model a Bot's execution runs. A null model means the provider default, so this names the
 * default it resolves to instead of nothing; an unknown model keeps its id.
 */
export function resolveBotExecutionSelection(
  execution: BotExecution,
  entry: ProviderSnapshotEntry | undefined,
): { model: AgentModelDefinition | null; modelId: string } {
  const models = filterSelectableModels(entry?.models ?? null) ?? [];
  const model =
    findModelByReference(models, execution.model ?? "") ??
    (execution.model ? null : (models.find((item) => item.isDefault) ?? null));
  return { model, modelId: model?.id ?? execution.model ?? "" };
}
