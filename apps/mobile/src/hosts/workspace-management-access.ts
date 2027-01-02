import { getSharedHostScope, type HostChoice } from "./host-groups";

/**
 * Whether the user may create workspaces on this host and replace their files. Among guests these
 * need a role that writes on a node or project grant; the host decides again for every request.
 */
export function canManageWorkspaces(host: HostChoice | undefined): boolean {
  if (!host) return false;
  const scope = getSharedHostScope(host);
  if (scope === null) return !host.serverId.startsWith("shared:");
  return (
    scope !== "workspace" &&
    Boolean(
      host.connections?.some(
        (connection) =>
          connection.type === "accountRelay" &&
          connection.shareId !== undefined &&
          (connection.sharePermission === "collaborator" ||
            connection.sharePermission === "operate"),
      ),
    )
  );
}
