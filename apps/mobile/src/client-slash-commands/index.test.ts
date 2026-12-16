import { describe, expect, it } from "vitest";
import {
  CLIENT_SLASH_COMMANDS,
  buildDraftAgentSetup,
  resolveClientSlashCommand,
  visibleNativeCommands,
  commandOwnershipAmbiguous,
  selectedClientCommandName,
} from "@/client-slash-commands";
import type { Agent } from "@/stores/session-store";

function createAgent(overrides: Partial<Agent> = {}): Agent {
  const now = new Date("2026-05-15T00:00:00.000Z");
  return {
    serverId: "server-1",
    id: "agent-1",
    provider: "codex",
    status: "idle",
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: now,
    lastActivityAt: now,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    currentModeId: "mode-current",
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    runtimeInfo: {
      provider: "codex",
      sessionId: "session-1",
      model: "runtime-model",
      modeId: "runtime-mode",
      thinkingOptionId: "runtime-thinking",
    },
    title: "Agent",
    cwd: "/repo",
    model: "agent-model",
    thinkingOptionId: "think-hard",
    features: [
      { type: "toggle", id: "web-search", label: "Web search", value: true },
      {
        type: "select",
        id: "effort",
        label: "Effort",
        value: "high",
        options: [{ id: "high", label: "High" }],
      },
    ],
    parentAgentId: null,
    labels: {},
    ...overrides,
    turn: overrides.turn ?? { phase: "idle", cancellationRequestId: null },
  };
}

describe("resolveClientSlashCommand", () => {
  it("declares the exact canonical client commands with their aliases", () => {
    expect(
      CLIENT_SLASH_COMMANDS.map((command) => [
        command.name,
        [...command.aliases],
        command.execution,
      ]),
    ).toEqual([
      ["exit", ["quit", "q"], "immediate"],
      ["clear", ["new"], "immediate"],
    ]);
  });

  it("resolves canonical names and aliases after trimming", () => {
    expect(resolveClientSlashCommand({ text: " /quit ", hasAttachments: false })).toMatchObject({
      name: "exit",
      kind: "archive-agent",
      execution: "immediate",
    });
    expect(resolveClientSlashCommand({ text: "/exit", hasAttachments: false })).toMatchObject({
      name: "exit",
      kind: "archive-agent",
    });
    expect(resolveClientSlashCommand({ text: "/q", hasAttachments: false })).toMatchObject({
      name: "exit",
      kind: "archive-agent",
    });
    expect(resolveClientSlashCommand({ text: "/clear", hasAttachments: false })).toMatchObject({
      name: "clear",
      kind: "replace-agent-with-draft",
    });
    expect(resolveClientSlashCommand({ text: "/new", hasAttachments: false })).toMatchObject({
      name: "clear",
      kind: "replace-agent-with-draft",
    });
  });

  it("leaves provider commands, arguments, ordinary messages, and attachment submits alone", () => {
    expect(resolveClientSlashCommand({ text: "/clear now", hasAttachments: false })).toBeNull();
    expect(resolveClientSlashCommand({ text: "/quit now", hasAttachments: false })).toBeNull();
    expect(
      resolveClientSlashCommand({ text: "/provider-command", hasAttachments: false }),
    ).toBeNull();
    expect(resolveClientSlashCommand({ text: "hello /quit", hasAttachments: false })).toBeNull();
    expect(resolveClientSlashCommand({ text: "/quit", hasAttachments: true })).toBeNull();
  });

  it("honors hidden, aliased, and unknown-source native ownership without trusting an incomplete catalog", () => {
    const input = { text: "/clear", hasAttachments: false };
    expect(resolveClientSlashCommand({ ...input, ownership: { kind: "unavailable" } })).toBeNull();
    expect(resolveClientSlashCommand({ ...input, ownership: { kind: "legacy" } })?.name).toBe(
      "clear",
    );
    expect(
      resolveClientSlashCommand({ ...input, ownership: { kind: "complete", commands: [] } })?.name,
    ).toBe("clear");
    expect(
      resolveClientSlashCommand({
        ...input,
        ownership: {
          kind: "complete",
          commands: [{ name: "clear", source: "builtin", menuVisible: false }],
        },
      })?.name,
    ).toBe("clear");
    for (const command of [
      { name: "clear", source: "extension" },
      { name: "other", aliases: ["clear:"], source: "skill", menuAliases: [] },
      { name: "clear", source: "builtin", menuVisible: true },
      { name: "other", aliases: ["clear"], source: "builtin", menuVisible: true },
      { name: "clear" },
    ]) {
      expect(
        resolveClientSlashCommand({
          ...input,
          ownership: { kind: "complete", commands: [command] },
        }),
      ).toBeNull();
    }
  });

  it("retains a shortcut alias owned solely by a GUI-managed native builtin", () => {
    const ownership = {
      kind: "complete" as const,
      commands: [{ name: "clear", aliases: ["new"], source: "builtin", menuVisible: false }],
    };
    expect(
      resolveClientSlashCommand({ text: "/clear", hasAttachments: false, ownership })?.name,
    ).toBe("clear");
    expect(
      resolveClientSlashCommand({ text: "/new", hasAttachments: false, ownership })?.name,
    ).toBe("clear");
    expect(
      resolveClientSlashCommand({
        text: "/new",
        hasAttachments: false,
        ownership: {
          ...ownership,
          commands: [...ownership.commands, { name: "new", source: "extension" }],
        },
      }),
    ).toBeNull();
    const clear = CLIENT_SLASH_COMMANDS.find((command) => command.name === "clear")!;
    expect(selectedClientCommandName(clear, "new")).toBe("new");
    expect(selectedClientCommandName(clear, "ne")).toBe("clear");
    expect(
      resolveClientSlashCommand({
        text: "/new",
        hasAttachments: false,
        ownership: {
          kind: "complete",
          commands: [{ name: "delete", aliases: ["new"], source: "builtin", menuVisible: false }],
        },
      }),
    ).toBeNull();
  });

  it("shows one native row for duplicate claimants without losing ownership information", () => {
    const builtin = { name: "clear", source: "builtin" };
    const extension = { name: "clear", source: "extension" };
    const hidden = { name: "exit", source: "builtin", menuVisible: false };
    expect(visibleNativeCommands([builtin, extension, hidden])).toEqual([
      { ...extension, menuAliases: [] },
    ]);
    expect(visibleNativeCommands([extension, builtin, hidden])).toEqual([
      { ...extension, menuAliases: [] },
    ]);
    expect(
      visibleNativeCommands([
        { ...extension, menuAliases: ["one"] },
        { ...extension, menuAliases: ["two"] },
      ])[0].menuAliases,
    ).toEqual(["one", "two"]);
    expect(
      resolveClientSlashCommand({
        text: "/clear",
        hasAttachments: false,
        ownership: { kind: "complete", commands: [builtin, extension, hidden] },
      }),
    ).toBeNull();
    expect(
      commandOwnershipAmbiguous("/clear", { kind: "complete", commands: [builtin, extension] }),
    ).toBe(true);
    expect(commandOwnershipAmbiguous("/clear", { kind: "complete", commands: [extension] })).toBe(
      false,
    );
    expect(commandOwnershipAmbiguous("/exit", { kind: "complete", commands: [hidden] })).toBe(
      false,
    );
  });
});

describe("buildDraftAgentSetup", () => {
  it("does not copy AIT YOLO into a fresh draft", () => {
    const agent = createAgent({ provider: "ait-agent", currentModeId: "yolo" });
    expect(buildDraftAgentSetup(agent)).toMatchObject({ modeId: null, model: "agent-model" });
  });

  it("builds draft setup from the active agent snapshot", () => {
    expect(buildDraftAgentSetup(createAgent())).toEqual({
      provider: "codex",
      cwd: "/repo",
      modeId: "mode-current",
      model: "agent-model",
      thinkingOptionId: "think-hard",
      featureValues: {
        "web-search": true,
        effort: "high",
      },
    });
  });

  it("falls back to runtime model setup when top-level fields are absent", () => {
    expect(
      buildDraftAgentSetup(
        createAgent({
          currentModeId: null,
          model: null,
          thinkingOptionId: null,
        }),
      ),
    ).toMatchObject({
      modeId: "runtime-mode",
      model: "runtime-model",
      thinkingOptionId: "runtime-thinking",
    });
  });
});
