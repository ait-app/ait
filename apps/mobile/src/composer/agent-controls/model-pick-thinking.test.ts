import { describe, expect, it } from "vitest";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { modelPickAwaitsThinking } from "./model-pick-thinking";

function levels(...ids: string[]) {
  return ids.map((id) => ({ id, label: id }));
}

const providers = [
  {
    id: "claude",
    label: "Claude Code",
    modelDefinitions: [
      { provider: "claude", id: "sonnet", label: "Sonnet", thinkingOptions: levels("low", "high") },
      { provider: "claude", id: "opus", label: "Opus", thinkingOptions: levels("low", "max") },
      { provider: "claude", id: "haiku", label: "Haiku" },
    ],
    modelSelection: { kind: "models", rows: [] },
  },
  {
    id: "omp",
    label: "Oh My Pi",
    modelDefinitions: [
      {
        provider: "omp",
        id: "anthropic/sonnet",
        label: "Sonnet",
        aliases: ["sonnet-latest"],
        thinkingOptions: levels("off", "low", "high"),
      },
      { provider: "omp", id: "local/tiny", label: "Tiny", thinkingOptions: levels("off") },
      { provider: "omp", id: "local/plain", label: "Plain", thinkingOptions: [] },
    ],
    modelSelection: { kind: "models", rows: [] },
  },
  { id: "codex", label: "Codex", modelSelection: { kind: "loading" } },
] as ProviderSelectorProvider[];

const selected = { provider: "claude", modelId: "sonnet" };

describe("model pick awaiting a thinking level", () => {
  it("waits when the pick changes to a model with more than one level", () => {
    expect(
      modelPickAwaitsThinking({
        providers,
        selected,
        next: { provider: "claude", modelId: "opus" },
      }),
    ).toBe(true);
    expect(
      modelPickAwaitsThinking({
        providers,
        selected,
        next: { provider: "omp", modelId: "anthropic/sonnet" },
      }),
    ).toBe(true);
  });

  it("does not wait for a model with one level, none, or an unknown catalog", () => {
    for (const next of [
      { provider: "claude", modelId: "haiku" },
      { provider: "omp", modelId: "local/tiny" },
      { provider: "omp", modelId: "local/plain" },
      { provider: "omp", modelId: "missing" },
      { provider: "codex", modelId: "gpt" },
      { provider: "unknown", modelId: "sonnet" },
    ]) {
      expect(modelPickAwaitsThinking({ providers, selected, next })).toBe(false);
    }
  });

  it("does not wait when the pick is the model already selected", () => {
    expect(modelPickAwaitsThinking({ providers, selected, next: selected })).toBe(false);
    // A selection stored as a JSON route names the same model as its current id.
    expect(
      modelPickAwaitsThinking({
        providers,
        selected: { provider: "omp", modelId: '["anthropic","sonnet"]' },
        next: { provider: "omp", modelId: "anthropic/sonnet" },
      }),
    ).toBe(false);
  });

  it("treats the same model id under another provider, or no selected row, as a change", () => {
    expect(
      modelPickAwaitsThinking({
        providers,
        selected: { provider: "omp", modelId: "sonnet" },
        next: { provider: "claude", modelId: "sonnet" },
      }),
    ).toBe(true);
    expect(modelPickAwaitsThinking({ providers, selected: null, next: selected })).toBe(true);
  });
});
