import { describe, expect, it } from "vitest";
import { createUserMessage, type UserMessageItem } from "@/types/stream";
import type { UserMessageSender } from "@ait/protocol/agent-types";
import {
  continuesUserMessageGroup,
  isOwnUserMessage,
  userMessageSenderKey,
  userMessageSenderName,
} from "./message-sender";

const owner: UserMessageSender = { kind: "owner" };
const vera: UserMessageSender = {
  kind: "guest",
  userId: "u-vera",
  username: "vera",
  displayName: "Vera",
  groupId: "g-team",
  groupName: "Team",
};

/** A message the daemon has confirmed, sent by `sender`. */
function confirmed(id: string, sender?: UserMessageSender): UserMessageItem {
  return createUserMessage({ messageId: id, text: id, timestamp: new Date(1), sender });
}

/** A message this client submitted and the daemon has not confirmed yet. */
function submitted(id: string): UserMessageItem {
  return createUserMessage({ clientMessageId: id, text: id, timestamp: new Date(1) });
}

describe("isOwnUserMessage", () => {
  const ownerViewer = { guest: false, accountId: "u-owner" };
  const veraViewer = { guest: true, accountId: "u-vera" };

  it("says nothing about a confirmed message without a sender", () => {
    expect(isOwnUserMessage(confirmed("old"), ownerViewer)).toBeUndefined();
    expect(isOwnUserMessage(confirmed("old"), veraViewer)).toBeUndefined();
  });

  it("gives the owner's messages to whoever reaches the Host as its owner", () => {
    expect(isOwnUserMessage(confirmed("m", owner), ownerViewer)).toBe(true);
    // A local connection has no signed-in account and is the owner all the same.
    expect(isOwnUserMessage(confirmed("m", owner), { guest: false })).toBe(true);
    expect(isOwnUserMessage(confirmed("m", owner), veraViewer)).toBe(false);
    // The account ID does not decide it: a visitor is never the owner of the Host they visit.
    expect(isOwnUserMessage(confirmed("m", { kind: "owner", userId: "u-vera" }), veraViewer)).toBe(
      false,
    );
  });

  it("gives a visitor's messages to the account that sent them", () => {
    expect(isOwnUserMessage(confirmed("m", vera), veraViewer)).toBe(true);
    expect(isOwnUserMessage(confirmed("m", vera), ownerViewer)).toBe(false);
    expect(isOwnUserMessage(confirmed("m", vera), { guest: true, accountId: "u-other" })).toBe(
      false,
    );
    expect(isOwnUserMessage(confirmed("m", vera), { guest: false })).toBe(false);
    // Without an account ID on either side nothing ties the message to the viewer.
    expect(isOwnUserMessage(confirmed("m", { kind: "guest" }), { guest: true })).toBe(false);
  });

  it("treats a submission the daemon has not confirmed as the viewer's own", () => {
    expect(isOwnUserMessage(submitted("pending"), veraViewer)).toBe(true);
    expect(isOwnUserMessage(submitted("pending"), ownerViewer)).toBe(true);
  });
});

describe("grouping", () => {
  it("keys every owner message alike, with or without the account ID", () => {
    expect(userMessageSenderKey(owner)).toBe(userMessageSenderKey({ kind: "owner", userId: "u" }));
    expect(userMessageSenderKey(undefined)).toBeNull();
    expect(userMessageSenderKey(vera)).not.toBe(
      userMessageSenderKey({ kind: "guest", userId: "u-other" }),
    );
  });

  it("continues a group only for the same sender", () => {
    expect(continuesUserMessageGroup(confirmed("a", owner), confirmed("b", owner))).toBe(true);
    expect(continuesUserMessageGroup(confirmed("a", vera), confirmed("b", { ...vera }))).toBe(true);
    expect(continuesUserMessageGroup(confirmed("a"), confirmed("b"))).toBe(true);
    expect(continuesUserMessageGroup(confirmed("a", owner), confirmed("b", vera))).toBe(false);
    expect(continuesUserMessageGroup(confirmed("a"), confirmed("b", vera))).toBe(false);
  });

  it("keeps an unconfirmed submission with its neighbour", () => {
    expect(continuesUserMessageGroup(confirmed("a", owner), submitted("b"))).toBe(true);
    expect(continuesUserMessageGroup(submitted("a"), confirmed("b", vera))).toBe(true);
  });
});

describe("userMessageSenderName", () => {
  it("prefers the display name, then the handle", () => {
    expect(userMessageSenderName(vera)).toBe("Vera");
    expect(userMessageSenderName({ ...vera, displayName: "  " })).toBe("@vera");
    expect(userMessageSenderName({ kind: "guest", userId: "u" })).toBeNull();
  });

  it("names the owner from the viewer's share when the daemon knows no name", () => {
    expect(userMessageSenderName(owner, { displayName: "Olga", username: "olga" })).toBe("Olga");
    expect(userMessageSenderName(owner, { displayName: null, username: "olga" })).toBe("@olga");
    expect(userMessageSenderName(owner, { displayName: null })).toBeNull();
    expect(userMessageSenderName(owner)).toBeNull();
    // The share names its owner, never a fellow visitor.
    expect(
      userMessageSenderName({ kind: "guest", userId: "u" }, { displayName: "Olga" }),
    ).toBeNull();
  });
});
