import { describe, expect, test } from "vitest";

import {
  ListTerminalsResponseSchema,
  ServerInfoStatusPayloadSchema,
  SubscribeTerminalRequestSchema,
} from "./messages.js";

describe("terminal restore schemas", () => {
  test("preserves terminal creation grants while accepting older lists", () => {
    const createdBy = {
      userId: "63b48039-19a6-4d8d-8c6f-9552b9269b30",
      shareId: "9a2f0797-e861-4e2e-b6af-15940839d387",
    };
    const terminals = [
      { id: "old", name: "shell" },
      { id: "guest", name: "work", createdBy },
    ];
    const response = { type: "terminal.list.response", payload: { terminals, requestId: "r" } };
    expect(ListTerminalsResponseSchema.parse(response).payload.terminals).toEqual(terminals);
    expect(
      ListTerminalsResponseSchema.safeParse({
        ...response,
        payload: {
          requestId: "r",
          terminals: [{ ...terminals[1], createdBy: { userId: createdBy.userId } }],
        },
      }).success,
    ).toBe(false);
  });

  test("accepts legacy terminal subscribe requests without restore options", () => {
    expect(
      SubscribeTerminalRequestSchema.parse({
        type: "terminal.subscribe.request",
        terminalId: "term-1",
        requestId: "req-1",
      }),
    ).toEqual({
      type: "terminal.subscribe.request",
      terminalId: "term-1",
      requestId: "req-1",
    });
  });

  test("accepts kebab-case terminal restore modes", () => {
    for (const mode of ["live", "visible-snapshot", "full-snapshot"] as const) {
      expect(
        SubscribeTerminalRequestSchema.parse({
          type: "terminal.subscribe.request",
          terminalId: "term-1",
          requestId: `req-${mode}`,
          restore: {
            mode,
            scrollbackLines: 200,
            size: { rows: 24, cols: 80 },
          },
        }).restore?.mode,
      ).toBe(mode);
    }
  });

  test("rejects camel-case terminal restore modes", () => {
    expect(() =>
      SubscribeTerminalRequestSchema.parse({
        type: "terminal.subscribe.request",
        terminalId: "term-1",
        requestId: "req-1",
        restore: {
          mode: "visibleSnapshot",
        },
      }),
    ).toThrow();
  });

  test("accepts terminal restore mode feature metadata", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: {
          "terminal-restore-modes": true,
        },
      }).features?.["terminal-restore-modes"],
    ).toBe(true);
  });

  test("keeps terminal input mode replay metadata optional for older daemons", () => {
    const parsed = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "server-1",
      features: {
        "terminal-restore-modes": true,
      },
    });

    expect(parsed.features?.["terminal-input-mode-replay"]).toBeUndefined();
  });

  test("accepts terminal input mode replay feature metadata", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: {
          "terminal-input-mode-replay": true,
        },
      }).features?.["terminal-input-mode-replay"],
    ).toBe(true);
  });
});
