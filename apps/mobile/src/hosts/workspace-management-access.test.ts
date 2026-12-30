import type { SharePermission } from "@ait/protocol/messages";
import { describe, expect, it } from "vitest";
import {
  createAccountRelayHostConnection,
  type AccountRelayHostConnection,
} from "@/types/host-connection";
import { canManageWorkspaces } from "./workspace-management-access";

function guest(
  shareResourceKind: AccountRelayHostConnection["shareResourceKind"],
  sharePermission?: SharePermission,
) {
  const connection = createAccountRelayHostConnection({
    center: "https://center.test/api",
    hostId: "11111111-1111-4111-8111-111111111111",
    shareId: "22222222-2222-4222-8222-222222222222",
    nodeId: "node",
    shareResourceKind,
    sharePermission,
  });
  return { serverId: "shared:grant", label: "Shared", connections: [connection] };
}

describe("workspace management access", () => {
  it("allows the owner and rejects unknown hosts and grants", () => {
    expect(canManageWorkspaces({ serverId: "owner", label: "Mine" })).toBe(true);
    expect(canManageWorkspaces(undefined)).toBe(false);
    expect(canManageWorkspaces({ serverId: "shared:grant", label: "Shared" })).toBe(false);
  });

  it.each([
    ["node", "operate", true],
    ["project", "collaborator", true],
    ["workspace", "operate", false],
    ["agent", "collaborator", false],
    ["node", "viewer", false],
    ["node", "submitter", false],
    ["project", undefined, false],
  ] as const)("gives a %s grant with role %s the answer %s", (kind, permission, expected) => {
    expect(canManageWorkspaces(guest(kind, permission))).toBe(expected);
  });
});
