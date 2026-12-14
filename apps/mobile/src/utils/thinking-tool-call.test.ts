import { describe, expect, it } from "vitest";
import { isThinkingToolCall } from "./thinking-tool-call";

describe("isThinkingToolCall", () => {
  it("recognizes thinking calls without a canonical detail", () => {
    expect(isThinkingToolCall("thinking")).toBe(true);
    expect(isThinkingToolCall(" Thinking ", { type: "unknown", input: null, output: null })).toBe(
      true,
    );
  });

  it("leaves other calls and canonical details alone", () => {
    expect(isThinkingToolCall("think")).toBe(false);
    expect(isThinkingToolCall("Bash", { type: "shell", command: "ls" })).toBe(false);
    expect(isThinkingToolCall("thinking", { type: "plain_text", text: "hmm" })).toBe(false);
  });
});
