import type { AgentFeature, AgentSelectOption } from "@ait/protocol/agent-types";
import type { ListProviderFeaturesResponseMessage } from "@ait/protocol/messages";

type ListProviderFeaturesPayload = ListProviderFeaturesResponseMessage["payload"];

/** Materialize concrete `:effort` choices from a base model option's effort metadata. */
function expandOption(
  option: AgentSelectOption,
  existing: ReadonlySet<string>,
): AgentSelectOption[] {
  const efforts = option.metadata?.efforts;
  if (!Array.isArray(efforts)) {
    return [option];
  }
  const options: AgentSelectOption[] = [option];
  for (const effort of efforts) {
    if (typeof effort !== "string" || !effort) {
      continue;
    }
    const id = `${option.id}:${effort}`;
    if (existing.has(id)) {
      continue;
    }
    options.push({ id, label: `${option.label} (${effort})` });
  }
  return options;
}

function expandFeature(feature: AgentFeature): AgentFeature {
  if (feature.type !== "select") {
    return feature;
  }
  const existing = new Set(feature.options.map((option) => option.id));
  let changed = false;
  const options: AgentSelectOption[] = [];
  for (const option of feature.options) {
    const expanded = expandOption(option, existing);
    if (expanded.length > 1) {
      changed = true;
    }
    options.push(...expanded);
  }
  return changed ? { ...feature, options } : feature;
}

/**
 * COMPAT(provider-features): older daemons expanded every `:effort` role option inline;
 * newer daemons keep the wire payload within the response budget and describe supported
 * efforts on each base model option. Expand them back so every feature consumer sees one shape.
 */
export function normalizeListProviderFeaturesPayload(
  payload: ListProviderFeaturesPayload,
): ListProviderFeaturesPayload {
  const features = payload.features;
  if (!features) {
    return payload;
  }
  let changed = false;
  const normalized = features.map((feature) => {
    const next = expandFeature(feature);
    changed ||= next !== feature;
    return next;
  });
  return changed ? { ...payload, features: normalized } : payload;
}
