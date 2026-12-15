import { describe, expect, test } from "vitest";
import {
  AgentAttachmentSchema,
  ServerInfoStatusPayloadSchema,
  SubscribeCheckoutDiffRequestSchema,
} from "./messages.js";

function subscribe(compare: Record<string, unknown>) {
  return SubscribeCheckoutDiffRequestSchema.safeParse({
    type: "checkout.diff.subscribe.request",
    cwd: "/workspace",
    compare,
    requestId: "request-1",
  });
}

describe("checkout diff comparison", () => {
  test("accepts the uncommitted, base and all comparisons and no other", () => {
    for (const mode of ["uncommitted", "base", "all"]) {
      expect(subscribe({ mode, baseRef: "main" }).success, mode).toBe(true);
    }
    expect(subscribe({ mode: "staged" }).success).toBe(false);
  });

  test("keeps the all-comparison capability optional and preserves advertised support", () => {
    const legacy = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "server-1",
      features: {},
    });
    expect(legacy.features?.checkoutDiffAll).toBeUndefined();

    const current = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "server-1",
      features: { checkoutDiffAll: true },
    });
    expect(current.features?.checkoutDiffAll).toBe(true);
  });

  test("carries a review made in the all comparison", () => {
    const review = {
      type: "review",
      mimeType: "application/paseo-review",
      cwd: "/workspace",
      mode: "all",
      baseRef: "main",
      comments: [],
    };
    expect(AgentAttachmentSchema.parse(review)).toEqual(review);
  });
});
