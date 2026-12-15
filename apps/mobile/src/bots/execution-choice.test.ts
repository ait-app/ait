import { describe, expect, it } from "vitest";
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { BotExecution } from "@ait/protocol/bot/types";
import {
  resolveBotExecutionSelection,
  withBotProfile,
  withBotProviderAndModel,
} from "./execution-choice";

const execution: BotExecution = {
  provider: "claude",
  model: "opus",
  modeId: "default",
  thinking: "high",
};
const entry = {
  provider: "claude",
  enabled: true,
  status: "ready",
  defaultModeId: "default",
  models: [
    {
      provider: "claude",
      id: "sonnet",
      label: "Sonnet",
      isDefault: true,
      defaultThinkingOptionId: "medium",
      thinkingOptions: [{ id: "medium", label: "Medium" }],
    },
    { provider: "claude", id: "opus", label: "Opus" },
  ],
} as unknown as ProviderSnapshotEntry;

describe("Bot execution choices", () => {
  it("names the provider defaults a blank choice resolves to", () => {
    const selection = resolveBotExecutionSelection(
      { provider: "claude", model: null, modeId: null, thinking: null },
      entry,
    );
    expect(selection).toMatchObject({
      modelId: "sonnet",
      thinkingOptionId: "medium",
      modeId: "default",
    });
  });

  it("keeps an unknown model as named rather than showing the default", () => {
    expect(resolveBotExecutionSelection({ ...execution, model: "gone" }, entry).modelId).toBe(
      "gone",
    );
  });

  it("starts another model from its own thinking default and another provider from its own mode", () => {
    expect(withBotProviderAndModel(execution, "claude", "sonnet")).toEqual({
      provider: "claude",
      model: "sonnet",
      modeId: "default",
      thinking: null,
    });
    expect(withBotProviderAndModel(execution, "codex", "")).toEqual({
      provider: "codex",
      model: null,
      modeId: null,
      thinking: null,
    });
  });

  it("applies what a profile names and keeps the model when it names none", () => {
    expect(
      withBotProfile(execution, {
        provider: "claude",
        modelId: "",
        modeId: "",
        thinkingOptionId: "low",
        featureValues: {},
      }),
    ).toEqual({ provider: "claude", model: "opus", modeId: "default", thinking: "low" });
  });
});
