import { describe, expect, it } from "vitest";
import { AgentConfigSetResultSchema, SessionOutboundMessageSchema } from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

const configurationResponses = [
  "agent.config.apply.response",
  "agent.mode.set.response",
  "agent.model.set.response",
  "agent.thinking.set.response",
  "agent.feature.set.response",
] as const;

describe("configuration change receipts", () => {
  it("preserves next-turn configuration separately from the live native mode", () => {
    for (const type of configurationResponses) {
      const message = {
        type,
        payload: {
          requestId: "configuration",
          agentId: "child",
          accepted: true,
          error: null,
          notice: { type: "warning", message: "Configuration applies next turn" },
          appliesTo: "next_turn",
          configuredModeId: "auto",
          nativeModeId: "read-only",
        },
      };
      expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
      const envelope = { type: "session", message };
      expect(validateWSOutboundMessage(envelope)).toEqual({ success: true, data: envelope });
    }
  });

  it("keeps missing native mode explicit and accepts receipts from older daemons", () => {
    const legacy = { requestId: "configuration", agentId: "child", accepted: true, error: null };
    expect(AgentConfigSetResultSchema.parse(legacy)).toEqual(legacy);
    const unknown = {
      ...legacy,
      appliesTo: "next_turn",
      configuredModeId: null,
      nativeModeId: null,
    };
    expect(AgentConfigSetResultSchema.parse(unknown)).toEqual(unknown);
    const refused = { ...unknown, accepted: false, error: "Unsupported mode", appliesTo: null };
    expect(AgentConfigSetResultSchema.parse(refused)).toEqual(refused);
  });

  it("rejects unsupported timing claims and non-string mode reports", () => {
    const payload = { requestId: "configuration", agentId: "child", accepted: true, error: null };
    for (const invalid of [
      { appliesTo: "immediate" },
      { nativeModeId: true },
      { configuredModeId: 7 },
    ]) {
      expect(AgentConfigSetResultSchema.safeParse({ ...payload, ...invalid }).success).toBe(false);
    }
  });
});
