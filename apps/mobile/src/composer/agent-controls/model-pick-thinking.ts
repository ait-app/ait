import { findModelByReference, isModelReference } from "@/provider-selection/model-catalog";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";

interface ModelPick {
  provider: string;
  modelId: string;
}

/**
 * Whether a model pick leaves the picker open for the model's thinking level: the pick changes
 * the model, and the new model offers more than one level to choose from.
 */
export function modelPickAwaitsThinking({
  providers,
  selected,
  next,
}: {
  providers: readonly ProviderSelectorProvider[];
  /** The row the picker marks as selected; null when it marks none (a preset is in force). */
  selected: ModelPick | null;
  next: ModelPick;
}): boolean {
  if (
    selected &&
    selected.provider === next.provider &&
    isModelReference(next.modelId, selected.modelId)
  ) {
    return false;
  }
  const models = providers.find((entry) => entry.id === next.provider)?.modelDefinitions ?? null;
  return (findModelByReference(models, next.modelId)?.thinkingOptions?.length ?? 0) > 1;
}
