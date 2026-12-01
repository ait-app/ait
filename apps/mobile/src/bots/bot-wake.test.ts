import { describe, expect, it, vi } from "vitest";
import type { BotTurn } from "@ait/protocol/bot/types";
import { notificationKindLabel, visibleBotMessages } from "./bot-wake";

vi.mock("./styles", () => ({ botStyles: {}, botChatStyles: {} }));

function turn(overrides: Partial<BotTurn>): BotTurn {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    conversationId: "00000000-0000-4000-8000-000000000002",
    messageId: "m",
    sequence: 1,
    generation: 0,
    text: "",
    replyTo: null,
    reply: null,
    messages: [],
    pendingPermissions: [],
    status: "completed",
    delivery: "delivered",
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as BotTurn;
}

const message = (id: string, text: string) => ({ id, text, status: "completed" as const });
const wake = { notifications: [] };

describe("visibleBotMessages", () => {
  it("shows every message of an ordinary turn, or its legacy reply", () => {
    const messages = [message("a", "NO_REPLY"), message("b", "hi")];
    expect(visibleBotMessages(turn({ messages }), false)).toBe(messages);
    expect(visibleBotMessages(turn({ reply: "legacy" }), false)).toEqual([
      { id: "legacy", text: "legacy", status: "completed" },
    ]);
    expect(visibleBotMessages(turn({}), false)).toEqual([]);
  });

  it("hides the silent sentinel of a wake turn", () => {
    const messages = [message("a", " NO_REPLY "), message("b", "Done")];
    expect(visibleBotMessages(turn({ wake, messages }), false)).toEqual([message("b", "Done")]);
    expect(
      visibleBotMessages(turn({ wake, messages, silent: true } as Partial<BotTurn>), false),
    ).toEqual([]);
  });

  it("holds back streaming text that may still become the sentinel", () => {
    const messages = [message("a", "NO_"), message("b", "NOTE")];
    expect(visibleBotMessages(turn({ wake, messages }), true)).toEqual([message("b", "NOTE")]);
    expect(visibleBotMessages(turn({ wake, messages }), false)).toEqual(messages);
  });
});

describe("notificationKindLabel", () => {
  it("labels unknown kinds as a generic update", () => {
    expect(notificationKindLabel("future_kind", (key) => key)).toBe(
      "bots.notifications.kind.other",
    );
  });
});
