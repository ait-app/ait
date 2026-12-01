import type { AgentModelDefinition } from "@ait/protocol/agent-types";

/** A serialized `[provider, model]` route, or null for ordinary aliases and qualified names. */
export function parseModelRoute(model: string): [string, string] | null {
  if (!model.startsWith("[")) return null;
  try {
    const route: unknown = JSON.parse(model);
    if (
      Array.isArray(route) &&
      route.length === 2 &&
      route.every((part) => typeof part === "string" && part.length > 0)
    ) {
      return [route[0]!, route[1]!];
    }
  } catch {
    // Providers also use ordinary aliases and qualified model names.
  }
  return null;
}

// COMPAT(modelRouteIds): OMP and DeepSeek Harness model ids were `["provider","model"]` JSON
// arrays until ADR-329 made them `provider/model`. Saved profiles, favourites and hosts older
// than that still hold the array; remove after 2027-06-01.
/** The current `provider/model` id of a model reference stored as a JSON route, else null. */
export function modelRouteId(reference: string): string | null {
  const route = parseModelRoute(reference);
  return route ? `${route[0]}/${route[1]}` : null;
}

/** The JSON route a `provider/model` id was stored as before ADR-329, else null. */
export function storedModelRoute(modelId: string): string | null {
  const slash = modelId.indexOf("/");
  return slash > 0 && slash < modelId.length - 1
    ? JSON.stringify([modelId.slice(0, slash), modelId.slice(slash + 1)])
    : null;
}

/** Whether `reference`, a current id or a stored JSON route, names the model `modelId`. */
export function isModelReference(modelId: string, reference: string): boolean {
  return modelId === reference || modelId === modelRouteId(reference);
}

export function findModelByReference(
  models: readonly AgentModelDefinition[] | null,
  modelId: string,
): AgentModelDefinition | null {
  if (!models || models.length === 0) return null;
  const normalizedModelId = modelId.trim();
  if (!normalizedModelId) return null;
  const routeId = modelRouteId(normalizedModelId);
  return (
    models.find((model) => model.id === normalizedModelId) ??
    models.find((model) => model.aliases?.includes(normalizedModelId)) ??
    (routeId ? models.find((model) => model.id === routeId) : undefined) ??
    null
  );
}

export function filterSelectableModels(
  models: AgentModelDefinition[] | null,
): AgentModelDefinition[] | null {
  return models?.filter((model) => model.isSelectable !== false) ?? null;
}
