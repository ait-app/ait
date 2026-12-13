import type { HubShare } from "@ait/client/internal/hub";
import type { TFunction } from "i18next";

export function sharedHostLabel(share: HubShare, t: TFunction) {
  const user = share.owner.username?.trim();
  const owner = share.owner.displayName?.trim() || (user ? "@" + user : "");
  return owner ? t("sharing.ownerHost", { owner, host: share.hostName }) : share.hostName;
}
