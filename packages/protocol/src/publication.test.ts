import { describe, expect, it } from "vitest";
import { PublicationStatusSchema } from "./publication";

const status = {
  serverId: "stable",
  instanceId: "instance",
  platform: "linux",
  hub: { status: { online: true, connecting: false, rejected: null, error: null } },
};

describe("Publication status", () => {
  it("preserves the optional management declaration and rejects unknown modes", () => {
    expect(PublicationStatusSchema.parse(status).management).toBeUndefined();
    expect(
      PublicationStatusSchema.parse({
        ...status,
        management: { mode: "managed", phase: "running", binding: null },
      }).management,
    ).toEqual({ mode: "managed", phase: "running", binding: null });
    expect(
      PublicationStatusSchema.safeParse({ ...status, management: { mode: "unknown" } }).success,
    ).toBe(false);
  });

  it("uses Hub status and drops the retired Relay placeholder from older responses", () => {
    const relay = { online: false, connecting: false, epoch: null, error: null };
    expect(PublicationStatusSchema.parse({ ...status, relay })).toEqual(status);
    expect(PublicationStatusSchema.safeParse({ ...status, hub: undefined, relay }).success).toBe(
      false,
    );
  });
});
