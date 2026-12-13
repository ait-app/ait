import { sameAccountService } from "@ait/client/internal/account-session";
import type { AccountState } from "@/runtime/account-state";
import type { HostConnection } from "@/types/host-connection";

interface CreationGrant {
  shareId: string | undefined;
  userId: string | undefined;
}

/** The daemon enforces control. A second grant to the same person only permits watching. */
export function canDriveResource(
  connection: HostConnection | undefined,
  account: Pick<AccountState, "status" | "center" | "accountId">,
  creator: CreationGrant | undefined,
): boolean {
  if (!connection) return false;
  if (connection.type !== "accountRelay" || !connection.shareId) return true;
  if (connection.sharePermission === "read" || connection.sharePermission === "write") return false;
  if (
    connection.shareResourceKind === "node" &&
    (!connection.sharePermission || connection.sharePermission === "operate")
  )
    return true;
  return (
    (connection.shareResourceKind === "workspace" ||
      connection.shareResourceKind === "project" ||
      connection.shareResourceKind === "node") &&
    account.status === "online" &&
    sameAccountService(account.center, connection.center) &&
    Boolean(account.accountId) &&
    creator?.shareId === connection.shareId &&
    creator.userId === account.accountId
  );
}
