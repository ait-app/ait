import { describe, expect, it } from "vitest";
import {
  ProviderUsageGetResponseMessageSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  type ProviderUsageGetResponseMessage,
} from "./messages.js";

function response(): ProviderUsageGetResponseMessage {
  return {
    type: "provider.usage.get.response",
    payload: {
      requestId: "quota",
      provider: "antigravity",
      model: "exact/model-id",
      cwd: "/workspace",
      scope: "live_agent",
      mapping: { status: "unknown", poolIds: [], source: null },
      health: { status: "unknown", reason: "model_pool_mapping_unknown" },
      fetchedAt: "2030-01-01T12:00:00Z",
      freshness: { status: "fresh", ageSeconds: 60, nextRefreshAt: null },
      pools: [
        {
          id: "third-party",
          label: "Claude and GPT models",
          modelIds: [],
          mappingSource: null,
          health: "limited",
          windows: [
            {
              id: "3p-5h",
              label: "5 hours",
              unit: "percent",
              total: 100,
              absoluteTotal: null,
              remaining: 0,
              resetsAt: "2030-01-01T15:00:00Z",
              consumptionRate: {
                perHour: 20,
                unit: "percentage_points",
                sampledFrom: "2030-01-01T11:30:00Z",
                sampledTo: "2030-01-01T12:00:00Z",
              },
            },
          ],
        },
      ],
      unmappedWindows: [],
    },
  };
}

describe("directed provider quota protocol", () => {
  it("accepts the target and optional account context in the inbound union", () => {
    for (const context of [{}, { model: "exact/model-id", cwd: "/workspace", agentId: "owner" }]) {
      const message = {
        type: "provider.usage.get.request",
        requestId: "quota",
        providerId: "antigravity",
        ...context,
      };
      expect(SessionInboundMessageSchema.parse(message)).toEqual(message);
    }
    for (const invalid of [
      {},
      { providerId: "" },
      { providerId: "antigravity", model: null },
      { providerId: "antigravity", cwd: "" },
      { providerId: "antigravity", agentId: 42 },
    ]) {
      expect(
        SessionInboundMessageSchema.safeParse({
          type: "provider.usage.get.request",
          requestId: "quota",
          ...invalid,
        }).success,
      ).toBe(false);
    }
  });

  it("preserves shared pool facts without making an unknown model healthy", () => {
    const message = response();
    expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
    expect(ProviderUsageGetResponseMessageSchema.parse(message).payload.health.status).toBe(
      "unknown",
    );
  });

  it("retains explicit missing samples and unknown absolute totals", () => {
    const message = response();
    const window = message.payload.pools[0]!.windows[0]!;
    window.id = null;
    window.label = null;
    window.unit = "unknown";
    window.total = null;
    window.remaining = null;
    window.resetsAt = null;
    window.consumptionRate = {
      perHour: null,
      unit: "percentage_points",
      sampledFrom: null,
      sampledTo: null,
    };
    message.payload.unmappedWindows = [window];
    message.payload.pools = [];
    message.payload.model = null;
    message.payload.fetchedAt = null;
    message.payload.freshness = { status: "unknown", ageSeconds: null, nextRefreshAt: null };
    expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
  });

  it("rejects invented units and out-of-range quota values", () => {
    const message = response();
    for (const invalid of [
      { remaining: -1 },
      { remaining: 101 },
      { unit: "tokens" },
      { absoluteTotal: 100000 },
      {
        consumptionRate: {
          perHour: -1,
          unit: "percentage_points",
          sampledFrom: null,
          sampledTo: null,
        },
      },
    ]) {
      const payload = structuredClone(message);
      Object.assign(payload.payload.pools[0]!.windows[0]!, invalid);
      expect(ProviderUsageGetResponseMessageSchema.safeParse(payload).success).toBe(false);
    }
  });
});
