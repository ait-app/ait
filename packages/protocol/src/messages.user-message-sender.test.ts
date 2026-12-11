import { expect, it } from "vitest";
import type { UserMessageSender } from "./agent-types.js";
import { AgentTimelineItemPayloadSchema, WSOutboundMessageSchema } from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

const senders: UserMessageSender[] = [
  { kind: "owner" },
  { kind: "owner", userId: "u-owner" },
  { kind: "guest", userId: "u-vera" },
  {
    kind: "guest",
    userId: "u-vera",
    username: "vera",
    displayName: "Vera",
    groupId: "g-team",
    groupName: "Team",
    shareId: "s1",
  },
];

it.each(senders)("preserves the sender through compiled stream validation: %j", (sender) => {
  const item = { type: "user_message", text: "Run the tests", messageId: "m1", sender };

  expect(AgentTimelineItemPayloadSchema.parse(item)).toEqual(item);
  expect(WSOutboundMessageSchema.parse(stream(item))).toEqual(stream(item));
  expect(validateWSOutboundMessage(stream(item))).toEqual({ success: true, data: stream(item) });
});

it("accepts a user message without a sender and adds none", () => {
  const item = { type: "user_message", text: "Run the tests", messageId: "m1" };

  expect(AgentTimelineItemPayloadSchema.parse(item)).toEqual(item);
  const validated = validateWSOutboundMessage(stream(item));
  expect(validated).toEqual({ success: true, data: stream(item) });
  expect(senderOf(validated)).toBeUndefined();
});

it.each([
  ["a kind a newer daemon added", { kind: "agent", agentId: "a1" }],
  ["a known kind with a malformed field", { kind: "guest", userId: 7 }],
  ["a value that is not an object", "vera"],
  ["null", null],
])("leaves the item unlabelled for %s, without failing its message", (_, sender) => {
  const item = { type: "user_message", text: "Run the tests", messageId: "m1", sender };
  const unlabelled = { type: "user_message", text: "Run the tests", messageId: "m1" };

  expect(AgentTimelineItemPayloadSchema.parse(item)).toEqual(unlabelled);
  const validated = validateWSOutboundMessage(stream(item));
  expect(validated).toEqual({ success: true, data: stream(unlabelled) });
  expect(senderOf(validated)).toBeUndefined();
});

it("drops fields of a sender this client does not know", () => {
  const item = {
    type: "user_message",
    text: "Run the tests",
    sender: { kind: "guest", userId: "u-vera", avatarUrl: "https://example.invalid/a.png" },
  };

  expect(AgentTimelineItemPayloadSchema.parse(item)).toEqual({
    ...item,
    sender: { kind: "guest", userId: "u-vera" },
  });
});

function senderOf(validated: ReturnType<typeof validateWSOutboundMessage>): unknown {
  if (!validated.success) throw new Error("expected the message to validate");
  const message = validated.data as ReturnType<typeof stream>;
  return (message.message.payload.event.item as { sender?: unknown }).sender;
}

function stream(item: Record<string, unknown>) {
  return {
    type: "session",
    message: {
      type: "agent.stream",
      payload: {
        agentId: "agent",
        timestamp: "2026-11-13T00:00:00.000Z",
        event: { type: "timeline", provider: "codex", item },
      },
    },
  };
}
