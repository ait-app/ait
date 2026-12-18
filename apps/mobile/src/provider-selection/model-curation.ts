import type { AgentModelDefinition } from "@ait/protocol/agent-types";

/**
 * The service a model is reached through inside a provider that fronts several (OMP, Pi,
 * OpenCode): the native provider the adapter reports, else the part of a `provider/model` id
 * before its first slash. Null for a provider whose ids name no service.
 */
export function modelSource(model: Pick<AgentModelDefinition, "id" | "metadata">): string | null {
  const native = model.metadata?.provider;
  if (typeof native === "string" && native.length > 0) return native;
  const slash = model.id.indexOf("/");
  return slash > 0 ? model.id.slice(0, slash) : null;
}

export interface ModelSourceCount {
  source: string;
  count: number;
}

/** Each service with its model count, largest first; empty unless there are two to choose from. */
export function countModelSources(
  models: readonly Pick<AgentModelDefinition, "id" | "metadata">[],
): ModelSourceCount[] {
  const counts = new Map<string, number>();
  for (const model of models) {
    const source = modelSource(model);
    if (source) counts.set(source, (counts.get(source) ?? 0) + 1);
  }
  if (counts.size < 2) return [];
  return [...counts]
    .map(([source, count]) => ({ source, count }))
    .sort((left, right) => right.count - left.count || left.source.localeCompare(right.source));
}

/** Checking a model adds it after the ones already picked; unchecking removes it. */
export function toggleShownModel(shownModels: readonly string[], modelId: string): string[] {
  return shownModels.includes(modelId)
    ? shownModels.filter((id) => id !== modelId)
    : [...shownModels, modelId];
}

/** The picked models the catalog still reports, in the order they were picked. */
export function pickShownModels<T>(
  items: readonly T[],
  shownModels: readonly string[] | undefined,
  idOf: (item: T) => string,
): T[] {
  if (!shownModels || shownModels.length === 0) return [];
  const itemsById = new Map(items.map((item) => [idOf(item), item]));
  return shownModels.flatMap((id) => {
    const item = itemsById.get(id);
    return item ? [item] : [];
  });
}

export interface ShownModelPartition<T> {
  /** What the picker lists: the picked models, plus the selected one if it was not picked. */
  primary: T[];
  /** Everything else, behind "Show all". */
  folded: T[];
}

/**
 * Splits a provider's picker rows by the user's shown models. Without a pick, or when none of the
 * picked models is still in the catalog, every row is primary.
 */
export function partitionShownModels<T>(
  items: readonly T[],
  shownModels: readonly string[] | undefined,
  selectedModelId: string,
  idOf: (item: T) => string,
): ShownModelPartition<T> {
  const picked = pickShownModels(items, shownModels, idOf);
  if (picked.length === 0) return { primary: [...items], folded: [] };
  const pickedIds = new Set(picked.map(idOf));
  const selected = pickedIds.has(selectedModelId)
    ? undefined
    : items.find((item) => idOf(item) === selectedModelId);
  const primary = selected ? [...picked, selected] : picked;
  const primaryIds = new Set(primary.map(idOf));
  return { primary, folded: items.filter((item) => !primaryIds.has(idOf(item))) };
}
