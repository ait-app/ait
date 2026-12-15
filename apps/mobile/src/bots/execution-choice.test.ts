import { describe, expect, it } from "vitest";
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { BotExecution } from "@ait/protocol/bot/types";
import { resolveBotExecutionSelection } from "./execution-choice";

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

describe("Bot execution model", () => {
  it("names the provider defaults a blank choice resolves to", () => {
    const selection = resolveBotExecutionSelection(
      { provider: "claude", model: null, modeId: null, thinking: null },
      entry,
    );
    expect(selection.modelId).toBe("sonnet");
  });

  it("keeps an unknown model as named rather than showing the default", () => {
    expect(resolveBotExecutionSelection({ ...execution, model: "gone" }, entry).modelId).toBe(
      "gone",
    );
  });
});
