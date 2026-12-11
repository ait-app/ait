import { isUnreconciledLocalUserMessage, type UserMessageItem } from "@/types/stream";
import type { UserMessageSender } from "@ait/protocol/agent-types";

/** Who is reading a timeline, as far as telling their own messages apart needs. */
export interface MessageViewer {
  /** Whether this Host is reached through a share another account granted. */
  guest: boolean;
  /** The viewer's account ID at the center, as the Hub named it; unknown before it does. */
  userId?: string;
}

/** The name the client already holds for the account that shares a Host with the viewer. */
export interface ShareOwnerName {
  displayName?: string | null;
  username?: string | null;
}

/**
 * Whether the viewer's account sent `message`. This is per account, not per device: a message
 * sent from the viewer's other device is theirs too.
 *
 * @returns `undefined` when nothing says who sent it, so it renders as it did before senders.
 */
export function isOwnUserMessage(
  message: UserMessageItem,
  viewer: MessageViewer,
): boolean | undefined {
  // Only this client writes a row the daemon has not confirmed yet.
  if (isUnreconciledLocalUserMessage(message)) return true;
  const sender = message.sender;
  if (!sender) return undefined;
  if (sender.kind === "owner") return !viewer.guest;
  return sender.userId !== undefined && sender.userId === viewer.userId;
}

/**
 * Identity of a sender for grouping consecutive messages. A Host has one owner, whose account ID
 * the daemon may learn only later, so every owner message shares a key.
 *
 * @returns `null` for a message without a sender.
 */
export function userMessageSenderKey(sender: UserMessageSender | undefined): string | null {
  if (!sender) return null;
  return sender.kind === "owner" ? "owner" : `guest:${sender.userId ?? ""}`;
}

/**
 * Whether two adjacent user messages belong to one visual group. A local submission has no
 * sender until the daemon confirms it, so it stays with its neighbour instead of regrouping twice.
 */
export function continuesUserMessageGroup(above: UserMessageItem, below: UserMessageItem): boolean {
  if (isUnreconciledLocalUserMessage(above) || isUnreconciledLocalUserMessage(below)) return true;
  return userMessageSenderKey(above.sender) === userMessageSenderKey(below.sender);
}

function named(displayName?: string | null, username?: string | null): string | null {
  return displayName?.trim() || (username ? `@${username}` : null);
}

/**
 * The name to show for a sender: their display name, else their handle. For the Host's owner the
 * daemon may know neither, so a visitor falls back to the name their share lists for the owner.
 *
 * @returns `null` when no name is known; the caller then shows a generic label.
 */
export function userMessageSenderName(
  sender: UserMessageSender,
  shareOwner?: ShareOwnerName | null,
): string | null {
  return (
    named(sender.displayName, sender.username) ??
    (sender.kind === "owner" ? named(shareOwner?.displayName, shareOwner?.username) : null)
  );
}
