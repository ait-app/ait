import { describe, expect, it } from "vitest";
import { ASSISTANT_MESSAGE_RENDER_CHARACTER_LIMIT } from "./assistant-message-render-limit";
import {
  capAssistantMessageForRender,
  getUtf8ByteLength,
} from "./assistant-message-render-limit.native";

describe("assistant message render limit on native", () => {
  it("renders a message past the web limit whole, so every paragraph stays selectable", () => {
    const message = "a".repeat(ASSISTANT_MESSAGE_RENDER_CHARACTER_LIMIT + 500);
    expect(capAssistantMessageForRender(message)).toEqual({ text: message, capped: false });
  });

  it("leaves short and empty messages unchanged", () => {
    expect(capAssistantMessageForRender("")).toEqual({ text: "", capped: false });
    expect(capAssistantMessageForRender("héllo 👋")).toEqual({ text: "héllo 👋", capped: false });
  });

  it("measures UTF-8 bytes the same way as the other platforms", () => {
    expect(getUtf8ByteLength("aé😀")).toBe(new TextEncoder().encode("aé😀").length);
  });
});
