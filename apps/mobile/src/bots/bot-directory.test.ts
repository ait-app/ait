import { describe, expect, it } from "vitest";
import type { BotView } from "@ait/protocol/bot/types";
import { buildBotDirectoryRows, type BotDirectoryWorkspace } from "./bot-directory";

function workspace(
  workspaceId: string,
  overrides: Partial<BotDirectoryWorkspace> = {},
): BotDirectoryWorkspace {
  return {
    serverId: "local",
    serverName: "Studio Mac",
    workspaceId,
    name: workspaceId,
    projectName: "ait",
    ...overrides,
  };
}

function bot(workspaceId: string, state: BotView["state"] = { kind: "active" }): BotView {
  return {
    workspaceId,
    execution: { provider: "codex", model: null, modeId: null, thinking: null },
    builtinChannelId: "00000000-0000-4000-8000-000000000000",
    state,
    createdAt: "2026-11-01T00:00:00Z",
  };
}

function rows(workspaces: BotDirectoryWorkspace[], bots: Record<string, BotView | null>) {
  return buildBotDirectoryRows(workspaces, (entry) => bots[entry.workspaceId]);
}

describe("buildBotDirectoryRows", () => {
  it("lists only workspaces that have a Bot that was not removed", () => {
    const listed = rows(
      [workspace("with"), workspace("without"), workspace("unanswered"), workspace("removed")],
      {
        with: bot("with"),
        without: null,
        removed: bot("removed", { kind: "retired", at: "2026-11-02T00:00:00Z" }),
      },
    );

    expect(listed.map((row) => row.workspaceId)).toEqual(["with"]);
    expect(listed[0]).toMatchObject({ serverName: "Studio Mac", projectName: "ait", active: true });
  });

  it("puts active Bots before paused ones, then orders by host and workspace name", () => {
    const remote = { serverId: "remote", serverName: "Build box" };
    const listed = rows(
      [
        workspace("paused", { name: "alpha" }),
        workspace("zeta", { name: "zeta" }),
        workspace("beta", { name: "Beta" }),
        workspace("remote-one", { ...remote, name: "omega" }),
        workspace("missing", { ...remote, name: "aardvark" }),
      ],
      {
        paused: bot("paused", { kind: "paused", reason: "user" }),
        zeta: bot("zeta"),
        beta: bot("beta"),
        "remote-one": bot("remote-one"),
        missing: bot("missing", { kind: "paused", reason: "directory_missing" }),
      },
    );

    expect(listed.map((row) => [row.workspaceId, row.active])).toEqual([
      ["remote-one", true],
      ["beta", true],
      ["zeta", true],
      ["missing", false],
      ["paused", false],
    ]);
  });
});
