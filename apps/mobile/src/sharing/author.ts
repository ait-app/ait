import type { MessageAuthor } from "@ait/protocol/agent-types";
import type { HubShare } from "@ait/client/internal/hub";
import type { TFunction } from "i18next";

// A guest can choose their own display name. Keep the role and the authenticated
// ID visible even when the guest has the same name as the owner.
export function authorLabel(
  author: MessageAuthor,
  owner: HubShare["owner"] | undefined,
  t: TFunction,
): string {
  if (author.kind === "owner") {
    return [t("sharing.owner"), owner?.displayName || owner?.username, owner?.userId.slice(0, 8)]
      .filter(Boolean)
      .join(" · ");
  }
  return [
    t("sharing.guestBy", { id: author.userId.slice(0, 8) }),
    author.displayName,
    author.groupName || author.groupId?.slice(0, 8),
    author.deviceName || author.deviceId?.slice(0, 8),
  ]
    .filter(Boolean)
    .join(" · ");
}
