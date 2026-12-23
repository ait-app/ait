import { describe, expect, test } from "vitest";
import {
  MutableDaemonConfigPatchSchema,
  MutableDaemonConfigSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

describe("Daemon pairing offer removal", () => {
  test("rejects the retired request while retaining daemon status queries", () => {
    const request = { type: "daemon.get_pairing_offer.request", requestId: "retired" };
    expect(SessionInboundMessageSchema.safeParse(request).success).toBe(false);
    expect(
      SessionInboundMessageSchema.safeParse({ ...request, type: "daemon.get_status.request" })
        .success,
    ).toBe(true);
  });

  test("rejects the retired response in Zod and the compiled transport validator", () => {
    const message = {
      type: "daemon.get_pairing_offer.response",
      payload: { requestId: "retired", url: "", qr: null, relayEnabled: false },
    };
    expect(SessionOutboundMessageSchema.safeParse(message).success).toBe(false);
    expect(validateWSOutboundMessage({ type: "session", message }).success).toBe(false);
  });
});

describe("Provider launch command", () => {
  test("round-trips a command and its reset in patches and snapshots", () => {
    for (const launchCommand of ["dsh", "npx @deepseek-ai/dsh", ""]) {
      const patch = { providers: { "deepseek-harness": { launchCommand } } };
      expect(MutableDaemonConfigPatchSchema.parse(patch)).toEqual(patch);
      expect(
        MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: true }, ...patch }),
      ).toMatchObject(patch);
    }
    for (const launchCommand of [null, 1, "dsh\0", "dsh\nother", "x".repeat(4097)]) {
      const patch = { providers: { "deepseek-harness": { launchCommand } } };
      expect(MutableDaemonConfigPatchSchema.safeParse(patch).success).toBe(false);
    }
  });
});

describe("Daemon config gitWorktreeSubcommand", () => {
  test("keeps the setting absent on older hosts and accepts a single subcommand", () => {
    const config = { mcp: { injectIntoAgents: true } };
    expect(MutableDaemonConfigSchema.parse(config).gitWorktreeSubcommand).toBeUndefined();
    for (const gitWorktreeSubcommand of ["worktree", "cow", "cow-v2", "custom_1.2"]) {
      const patch = { gitWorktreeSubcommand };
      expect(MutableDaemonConfigPatchSchema.parse(patch)).toEqual(patch);
      expect(MutableDaemonConfigSchema.parse({ ...config, ...patch })).toMatchObject(patch);
    }
  });

  test("rejects commands with arguments, options, paths and empty names", () => {
    for (const gitWorktreeSubcommand of ["git cow", "cow add", "--help", "../cow", "", null]) {
      const patch = { gitWorktreeSubcommand };
      expect(MutableDaemonConfigPatchSchema.safeParse(patch).success).toBe(false);
      expect(
        MutableDaemonConfigSchema.safeParse({ mcp: { injectIntoAgents: true }, ...patch }).success,
      ).toBe(false);
    }
  });
});

describe("Daemon config mcp.acceptPeers", () => {
  test("accepts a daemon config with and without mcp.acceptPeers", () => {
    const without = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: true } });
    expect(without.mcp.acceptPeers).toBeUndefined();

    const withValue = MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: true, acceptPeers: true },
    });
    expect(withValue.mcp.acceptPeers).toBe(true);
  });

  test("accepts a patch that sets mcp.acceptPeers alone", () => {
    expect(MutableDaemonConfigPatchSchema.parse({ mcp: { acceptPeers: true } }).mcp).toEqual({
      acceptPeers: true,
    });
    expect(MutableDaemonConfigPatchSchema.parse({ mcp: { acceptPeers: false } }).mcp).toEqual({
      acceptPeers: false,
    });
  });

  test("rejects a non-boolean mcp.acceptPeers", () => {
    expect(
      MutableDaemonConfigSchema.safeParse({
        mcp: { injectIntoAgents: true, acceptPeers: "yes" },
      }).success,
    ).toBe(false);
    expect(MutableDaemonConfigPatchSchema.safeParse({ mcp: { acceptPeers: "yes" } }).success).toBe(
      false,
    );
  });
});
