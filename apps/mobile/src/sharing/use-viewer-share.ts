import { useMemo } from "react";
import type { HubShare } from "@ait/client/internal/hub";
import type { SharePermission } from "@ait/protocol/messages";
import { useHosts } from "@/runtime/host-runtime";
import { useHubServices } from "@/runtime/hub-service-store";

/** The center supplies metadata. Each grant has a separate Host handshake. */
export function useSharePermissions() {
  const hosts = useHosts();
  return useMemo(() => {
    const grants = new Map<string, SharePermission>();
    for (const host of hosts) {
      for (const connection of host.connections) {
        if (connection.type === "accountRelay" && connection.shareId && connection.sharePermission)
          grants.set(connection.shareId, connection.sharePermission);
      }
    }
    return grants;
  }, [hosts]);
}

export function openableShare(share: HubShare | undefined, permission?: SharePermission) {
  if (!share || !permission || (permission !== "submitter" && share.resourceKind !== "agent"))
    return;
  return { ...share, permission };
}

/** Resolve only this share without attaching a grant from a sibling connection. */
export function useGuestShare(serverId: string) {
  const hosts = useHosts();
  const connection = serverId.startsWith("shared:")
    ? hosts.find((host) => host.serverId === serverId)?.connections[0]
    : undefined;
  const permission = connection?.type === "accountRelay" ? connection.sharePermission : undefined;
  const metadata = useHubServices((state) =>
    permission
      ? state.snapshot?.shares?.find((share) => `shared:${share.shareId}` === serverId)
      : undefined,
  );
  return useMemo(
    () => (metadata && permission ? { ...metadata, permission } : undefined),
    [metadata, permission],
  );
}

export function useViewerShare(serverId: string) {
  const guest = useGuestShare(serverId);
  return guest?.permission === "viewer" ? guest : undefined;
}
