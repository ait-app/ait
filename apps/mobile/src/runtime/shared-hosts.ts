import { sharedHostLabel } from "@/sharing/host-label";
import { i18n } from "@/i18n/i18next";
import type { HubAccountConnection, HubShare } from "@ait/client/internal/hub";
import {
  isSharedHostEnabled,
  useSharedHostPreferences,
  type SharedHostAccount,
} from "@/stores/shared-host-preferences-store";
import type { HostRuntimeStore } from "./host-runtime";

interface IncomingSharedHost {
  hostId: string;
  label: string;
  groupNames: (string | null)[];
}

/** Several grants from one Host share a single local visibility preference. */
export function groupIncomingSharedHosts(
  shares: readonly HubShare[],
  t: typeof i18n.t,
): IncomingSharedHost[] {
  const hosts = new Map<string, IncomingSharedHost>();
  for (const share of shares) {
    const existing = hosts.get(share.hostId);
    if (existing) {
      if (!existing.groupNames.includes(share.groupName)) existing.groupNames.push(share.groupName);
      continue;
    }
    hosts.set(share.hostId, {
      hostId: share.hostId,
      label: sharedHostLabel(share, t),
      groupNames: [share.groupName],
    });
  }
  return [...hosts.values()];
}

/** Keep the raw Hub snapshot intact so hidden Hosts can still be enabled again. */
export function bindSharedHosts(
  hub: Pick<HubAccountConnection, "snapshot" | "subscribe">,
  runtime: Pick<HostRuntimeStore, "setSharedAccountRelayResources">,
  account: SharedHostAccount,
  preferences = useSharedHostPreferences,
): () => void {
  const sync = () => {
    const snapshot = hub.snapshot();
    const state = preferences.getState();
    // Wait for persisted choices before creating any shared connections.
    const shares = state.hydrated
      ? (snapshot.shares ?? []).filter((share) => isSharedHostEnabled(state, account, share.hostId))
      : [];
    runtime.setSharedAccountRelayResources(shares, snapshot.centerUrl);
  };
  const stopHub = hub.subscribe(sync);
  i18n.on("languageChanged", sync);
  const stopPreferences = preferences.subscribe(sync);
  sync();
  return () => {
    stopHub();
    i18n.off("languageChanged", sync);
    stopPreferences();
    runtime.setSharedAccountRelayResources([], null);
  };
}
