import { isSharedResourceServerId, sharedResourceServerId } from "@/runtime/host-runtime";
import { useHubServices } from "@/runtime/hub-service-store";
import type { UserMessageItem } from "@/types/stream";
import type { HubAccountSnapshot, HubShare } from "@ait/client/internal/hub";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { isOwnUserMessage, userMessageSenderName } from "./message-sender";

function shareOwner(
  snapshot: HubAccountSnapshot | null,
  guest: boolean,
  serverId: string,
): HubShare["owner"] | undefined {
  if (!guest) return undefined;
  return snapshot?.shares?.find((share) => sharedResourceServerId(share.shareId) === serverId)
    ?.owner;
}

/**
 * Labels the messages of a timeline that someone other than the viewer sent.
 *
 * @param serverId - Runtime the timeline is read from; a shared one makes the viewer a visitor
 * @returns A function giving the label for a message, or `undefined` for the viewer's own
 * messages and for messages without a sender
 */
export function useUserMessageSenderLabel(
  serverId: string,
): (message: UserMessageItem) => string | undefined {
  const { t } = useTranslation();
  // The account's ID at the center. The access token's `sub` is a different string.
  const userId = useHubServices((state) => state.snapshot?.userId ?? undefined);
  const guest = isSharedResourceServerId(serverId);
  // Select the two strings, not the share: every Hub snapshot carries new share objects.
  const ownerDisplayName = useHubServices(
    (state) => shareOwner(state.snapshot, guest, serverId)?.displayName,
  );
  const ownerUsername = useHubServices(
    (state) => shareOwner(state.snapshot, guest, serverId)?.username,
  );

  return useCallback(
    (message) => {
      const sender = message.sender;
      if (!sender || isOwnUserMessage(message, { guest, userId }) !== false) return undefined;
      const name =
        userMessageSenderName(sender, {
          displayName: ownerDisplayName,
          username: ownerUsername,
        }) ?? t(sender.kind === "owner" ? "message.sender.owner" : "message.sender.guest");
      return sender.groupName
        ? t("message.sender.withGroup", { name, group: sender.groupName })
        : name;
    },
    [userId, guest, ownerDisplayName, ownerUsername, t],
  );
}
