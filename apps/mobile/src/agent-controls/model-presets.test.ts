import { describe, expect, it } from "vitest";
import type {
  AgentFeature,
  AgentFeatureSelect,
  AgentModelDefinition,
} from "@ait/protocol/agent-types";
import {
  expandRoleOptions,
  mergeModelPresetFeatureValues,
  modelPresetConfiguration,
  supportsModelFallbacks,
  supportsModelRoles,
  withModelPresetRoleDefaults,
} from "./model-presets";

const features: AgentFeature[] = [
  {
    type: "select",
    id: "modelRole.advisor",
    label: "Advisor",
    value: "old-model",
    options: [{ id: "native", label: "Inherit", isDefault: true }],
  },
  {
    type: "select",
    id: "modelRole.worker",
    label: "Worker",
    value: "old-model",
    options: [{ id: "native", label: "Inherit", isDefault: true }],
  },
  { type: "toggle", id: "autoRetry", label: "Retry", value: true },
];

const fallbackFeatures: AgentFeature[] = [
  {
    type: "select",
    id: "modelRole.default",
    label: "Default",
    value: "old-default",
    options: [
      { id: "native", label: "Inherit", isDefault: true, metadata: { supportsFallbacks: true } },
    ],
  },
  {
    type: "select",
    id: "modelRole.worker",
    label: "Worker",
    value: "old-model",
    options: [
      { id: "native", label: "Inherit", isDefault: true, metadata: { supportsFallbacks: true } },
    ],
  },
];

describe("provider model preset snapshots", () => {
  it("clears an older agent's unresolved roles before the daemon merges the new snapshot", () => {
    const snapshot = modelPresetConfiguration(
      { name: "Quick", model: "fast", featureValues: { "modelRole.worker": "unset" } },
      features,
    );
    const complete = withModelPresetRoleDefaults(snapshot, [
      ...features,
      { type: "select", id: "modelRole.obsolete", label: "Obsolete", value: "old", options: [] },
    ]);
    expect(complete.featureValues).toEqual({
      "modelRole.worker": "unset",
      "modelRole.advisor": "native",
      "modelRole.obsolete": "native",
    });
    expect(complete).not.toHaveProperty("modeId");
  });

  it("canonicalizes model aliases, resets modelRole.default to native and carries fallback chains", () => {
    const models: AgentModelDefinition[] = [
      { provider: "omp", id: '["openai-codex","gpt-6-astra"]', aliases: ["astra"], label: "Astra" },
    ];
    expect(supportsModelFallbacks(fallbackFeatures)).toBe(true);
    expect(supportsModelFallbacks(features)).toBe(false);

    expect(
      modelPresetConfiguration(
        {
          name: "GPT",
          model: "astra",
          thinkingOptionId: "auto",
          featureValues: {
            "modelRole.default": "stale/default",
            "modelRole.worker": "unset",
            "modelFallback.default": ["tokencake-2/deepseek-v4:auto"],
            autoRetry: false,
          },
        },
        fallbackFeatures,
        models,
      ),
    ).toEqual({
      modelId: '["openai-codex","gpt-6-astra"]',
      thinkingOptionId: "auto",
      featureValues: {
        "modelRole.default": "native",
        "modelRole.worker": "unset",
        "modelFallback.default": ["tokencake-2/deepseek-v4:auto"],
        "modelFallback.worker": "native",
      },
    });
  });

  it("preserves unrelated current settings and removes stale roles, fallbacks and private markers", () => {
    const configuration = modelPresetConfiguration(
      {
        name: "Work",
        model: "large",
        thinkingOptionId: "high",
        featureValues: {
          "modelRole.advisor": "large",
          "modelFallback.default": ["backup/model"],
        },
      },
      features,
    );
    expect(
      mergeModelPresetFeatureValues(
        {
          autoRetry: true,
          tools: "restricted",
          "modelRole.obsolete": "old",
          "modelFallback.obsolete": ["stale/fallback"],
          modelPreset: "previous",
          modelPresetRoles: "private",
          modelPresetFallbacks: "private",
        },
        configuration,
      ),
    ).toEqual({
      autoRetry: true,
      tools: "restricted",
      "modelRole.advisor": "large",
      "modelRole.worker": "native",
      "modelFallback.default": ["backup/model"],
    });
    expect(configuration.thinkingOptionId).toBe("high");
  });

  it("uses the discovered inheritance default instead of guessing a provider's role choices", () => {
    expect(
      modelPresetConfiguration({ name: "Work", model: "large" }, [
        {
          type: "select",
          id: "modelRole.worker",
          label: "Worker",
          value: "old",
          options: [{ id: "inherit", label: "Inherit", isDefault: true }],
        },
      ]).featureValues,
    ).toEqual({ "modelRole.worker": "inherit" });
    expect(supportsModelRoles(features)).toBe(true);
    expect(supportsModelRoles([features[2]])).toBe(false);
    expect(supportsModelRoles(undefined)).toBe(false);
  });
});

describe("expandRoleOptions", () => {
  const roleFeature = (id: string, options: AgentFeatureSelect["options"]): AgentFeatureSelect => ({
    type: "select",
    id,
    label: "Task model (task)",
    value: "native",
    options,
  });

  it("lists each effort of a role model right after the model", () => {
    const feature = roleFeature("modelRole.task", [
      { id: "native", label: "Native", metadata: { nativeSelector: "test/model:high" } },
      {
        id: "test/model",
        label: "Model · test/model",
        metadata: { provider: "test", efforts: ["low", "high"] },
      },
      { id: "test/plain", label: "Plain · test/plain", metadata: { efforts: [] } },
    ]);

    expect(expandRoleOptions(feature).map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "native", label: "Native" },
      { id: "test/model", label: "Model · test/model" },
      { id: "test/model:low", label: "Model · test/model (low)" },
      { id: "test/model:high", label: "Model · test/model (high)" },
      { id: "test/plain", label: "Plain · test/plain" },
    ]);
  });

  it("adds no effort an older daemon already lists as its own option", () => {
    const feature = roleFeature("modelRole.task", [
      { id: "test/model", label: "Model · test/model", metadata: { efforts: ["low", "high"] } },
      { id: "test/model:low", label: "Model · test/model (low)" },
      { id: "test/model:high", label: "Model · test/model (high)" },
    ]);

    expect(expandRoleOptions(feature).map((option) => option.id)).toEqual([
      "test/model",
      "test/model:low",
      "test/model:high",
    ]);
  });

  it("leaves features other than role controls as they are", () => {
    const feature = roleFeature("sandbox", [
      { id: "workspace", label: "Workspace", metadata: { efforts: ["low"] } },
    ]);

    expect(expandRoleOptions(feature)).toBe(feature.options);
  });
});
