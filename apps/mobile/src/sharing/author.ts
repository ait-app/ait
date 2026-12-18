import type { MessageAuthor } from "@ait/protocol/agent-types";
import type { HubShare } from "@ait/client/internal/hub";
import type { TFunction } from "i18next";

interface VisitorIdentity {
  userId: string;
  displayName?: string | null;
}

export function duplicateNames(visitors: Iterable<VisitorIdentity>) {
  const seen = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const visitor of visitors) {
    const name = visitor.displayName?.trim();
    if (!name) continue;
    if (seen.has(name) && seen.get(name) !== visitor.userId) duplicates.add(name);
    seen.set(name, visitor.userId);
  }
  return duplicates;
}

export function visitorName(
  visitor: VisitorIdentity,
  duplicates: ReadonlySet<string>,
  t: TFunction,
) {
  const name = visitor.displayName?.trim();
  if (!name) return t("sharing.guest");
  return duplicates.has(name) ? name + " · " + visitor.userId.slice(0, 8) : name;
}

// The Host speaks as owner. A guest can recognize only their own verified account.
export function shouldShowAuthor(
  author: MessageAuthor | undefined,
  guestView: boolean,
  centerUserId?: string,
): author is MessageAuthor {
  if (!author) return false;
  if (author.kind === "owner") return guestView;
  return author.kind === "agent" || !guestView || !centerUserId || author.userId !== centerUserId;
}

// Spoken labels retain authenticated identity even when an account changes its display name.
export function authorLabel(
  author: MessageAuthor,
  owner: HubShare["owner"] | undefined,
  t: TFunction,
): string {
  if (author.kind === "agent") return `Agent · ${author.shortId}`;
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
