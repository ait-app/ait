import { describe, expect, it } from "vitest";
import { canDriveResource } from "./resource-access";

describe("resource control on a shared Host", () => {
  const account = { status: "online" as const, accountId: "guest", center: "https://center.test" };
  const creator = { shareId: "share", userId: "guest" };
  const connection = {
    id: "id",
    type: "accountRelay" as const,
    shareId: "share",
    hostId: "host",
    center: account.center,
    shareResourceKind: "node" as const,
  };
  it("downgrades restored terminals and grants no broad control to new node shares", () => {
    expect(canDriveResource({ ...connection, sharePermission: "read" }, account, creator)).toBe(
      false,
    );
    expect(
      canDriveResource({ ...connection, sharePermission: "read_write" }, account, creator),
    ).toBe(true);
    expect(
      canDriveResource({ ...connection, sharePermission: "read_write" }, account, undefined),
    ).toBe(false);
    expect(
      canDriveResource({ ...connection, sharePermission: "operate" }, account, undefined),
    ).toBe(true);
  });
});
