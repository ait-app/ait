import { describe, expect, it } from "vitest";
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import {
  applyBotPermissionLevel,
  botPermissionLevel,
  botSessionNotes,
  defaultAgentMode,
  defaultBotPermissions,
} from "./permissions";

const claude: ProviderSnapshotEntry = {
  provider: "claude",
  status: "ready",
  enabled: true,
  defaultModeId: "default",
  modes: [
    { id: "plan", label: "Plan", colorTier: "planning" },
    { id: "default", label: "Ask", colorTier: "safe" },
    { id: "acceptEdits", label: "Edits", colorTier: "moderate" },
    { id: "bypassPermissions", label: "Bypass", colorTier: "dangerous" },
  ],
};
const codex: ProviderSnapshotEntry = {
  provider: "codex",
  status: "ready",
  enabled: true,
  defaultModeId: "auto",
  modes: [
    { id: "auto", label: "Default", colorTier: "moderate" },
    { id: "full-access", label: "Full", colorTier: "dangerous" },
  ],
};

describe("bot permissions defaults", () => {
  it("selects the provider's default attended mode", () => {
    expect(defaultAgentMode(claude)).toBe("default");
    expect(defaultAgentMode(codex)).toBe("auto");
  });

  it("falls back to the first attended mode without a default", () => {
    expect(defaultAgentMode({ ...codex, defaultModeId: null })).toBe("auto");
    expect(defaultAgentMode({ ...codex, modes: [] })).toBeUndefined();
  });

  it("builds default groups and omits providers that are not ready", () => {
    const profile = defaultBotPermissions([
      claude,
      codex,
      { ...codex, provider: "opencode", status: "unavailable" },
    ]);
    expect(profile.groups).toEqual([
      "observe",
      "create_agents",
      "manage_agents",
      "stop",
      "schedules",
    ]);
    expect(profile.modes).toEqual({ claude: ["default"], codex: ["auto"] });
  });

  it("keeps the single agents group for hosts without separate agent groups", () => {
    expect(defaultBotPermissions([claude], { legacyGroups: true }).groups).toEqual([
      "observe",
      "agents",
      "stop",
      "schedules",
    ]);
  });

  it("bot_session_notes_describe_degraded_capabilities", () => {
    expect(
      botSessionNotes({
        instructions: "system_prompt",
        readOnlyMode: "read-only",
        toolPreapproval: true,
        aitTools: true,
      }),
    ).toEqual([]);
    expect(botSessionNotes(undefined)).toEqual([]);
    expect(
      botSessionNotes({
        instructions: "turn_prefix",
        readOnlyMode: null,
        toolPreapproval: false,
        aitTools: true,
      }),
    ).toEqual(["instructionsInInput", "noReadOnlyMode", "toolsNeedApproval"]);
    const none = botSessionNotes({
      instructions: "turn_prefix",
      readOnlyMode: null,
      toolPreapproval: false,
      aitTools: false,
    });
    expect(none).toContain("noAitTools");
    expect(none).not.toContain("toolsNeedApproval");
  });
});

describe("bot permission levels with a management scope", () => {
  const assistant = {
    groups: ["observe", "create_agents", "manage_agents", "stop", "schedules"] as const,
    modes: {},
  };
  const support = { manageScope: true };

  it("defaults new Bots to managing only their own Agents where the host knows the scope", () => {
    expect(defaultBotPermissions([claude], support).manageScope).toBe("bot");
    expect(defaultBotPermissions([claude])).not.toHaveProperty("manageScope");
  });

  it("matches Assistant to the Bot's own Agents and Manager to all of them", () => {
    const groups = [...assistant.groups];
    expect(botPermissionLevel({ groups, modes: {}, manageScope: "bot" }, support)).toBe(
      "assistant",
    );
    // A saved profile without the field manages every Agent, which no longer is Assistant.
    expect(botPermissionLevel({ groups, modes: {} }, support)).toBe("custom");
    expect(botPermissionLevel({ groups, modes: {} })).toBe("assistant");
    const manager = [...groups, "create_workspaces" as const, "scripts" as const];
    expect(botPermissionLevel({ groups: manager, modes: {} }, support)).toBe("manager");
    expect(botPermissionLevel({ groups: manager, modes: {}, manageScope: "bot" }, support)).toBe(
      "custom",
    );
  });

  it("applies a level's scope only where the host knows it", () => {
    const groups = [...assistant.groups];
    const current = { groups, modes: { claude: ["default"] }, manageScope: "bot" as const };
    expect(applyBotPermissionLevel(current, "manager", [], support).manageScope).toBe("all");
    expect(applyBotPermissionLevel(current, "assistant", [], support).manageScope).toBe("bot");
    expect(applyBotPermissionLevel(current, "observe", [], support).manageScope).toBe("bot");
    expect(applyBotPermissionLevel(current, "manager", [])).not.toHaveProperty("manageScope");
  });
});
