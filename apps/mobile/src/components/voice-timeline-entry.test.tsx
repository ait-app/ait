// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { VoiceTimelineItem } from "@ait/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { VoiceTimelineEntry } from "./voice-timeline-entry";
import { VoiceTranscript } from "./voice-transcript";

const base = { type: "voice", id: "item", sessionId: "session" } as const;

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("VoiceTranscript", () => {
  it("lays out what each side said, in order, as one excerpt", () => {
    render(
      <VoiceTranscript
        entries={[
          { role: "user", text: "What changed?" },
          { role: "assistant", text: "Two files." },
          { role: "user", text: "Show me." },
        ]}
      />,
    );
    const transcript = screen.getByTestId("voice-transcript");
    expect(
      Array.from(transcript.children, (entry) => [
        entry.getAttribute("data-testid"),
        entry.textContent,
      ]),
    ).toEqual([
      ["voice-transcript-user", "What changed?"],
      ["voice-transcript-assistant", "Two files."],
      ["voice-transcript-user", "Show me."],
    ]);
  });

  it("renders an empty excerpt without entries", () => {
    render(<VoiceTranscript entries={[]} disableOuterSpacing />);
    expect(screen.getByTestId("voice-transcript").childElementCount).toBe(0);
  });
});

describe("VoiceTimelineEntry", () => {
  it.each(["user", "assistant"] as const)("shows a %s utterance as a transcript", (role) => {
    const item: VoiceTimelineItem = {
      ...base,
      kind: "transcript",
      role,
      text: "Hello there",
      status: "completed",
    };
    render(<VoiceTimelineEntry item={item} />);
    expect(screen.getByTestId(`voice-transcript-${role}`).textContent).toBe("Hello there");
    expect(screen.queryByTestId("voice-session-marker")).toBeNull();
  });

  it("shows nothing for an utterance that has no text yet", () => {
    const item: VoiceTimelineItem = {
      ...base,
      kind: "transcript",
      role: "assistant",
      text: "",
      status: "streaming",
    };
    const view = render(<VoiceTimelineEntry item={item} />);
    expect(view.container.childElementCount).toBe(0);
  });

  it.each([
    ["started", "Voice conversation started"],
    ["ended", "Voice conversation ended"],
    ["failed", "Voice conversation interrupted"],
  ] as const)("marks where a voice session %s", (status, label) => {
    render(<VoiceTimelineEntry item={{ ...base, kind: "session", status }} />);
    expect(screen.getByTestId("voice-session-marker").textContent).toBe(label);
    expect(screen.queryByTestId("voice-transcript")).toBeNull();
  });
});
