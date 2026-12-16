import { describe, expect, it } from "vitest";
import {
  applyBotPermissionLevel,
  botPermissionLevel,
  botSessionNotes,
  defaultBotPermissions,
} from "./permissions";

describe("bot permissions defaults", () => {
  it("grants no launches on setup or on switching levels", () => {
    const profile = defaultBotPermissions();
    for (const level of ["observe", "assistant", "manager"] as const) {
      expect(applyBotPermissionLevel(profile, level).modes).toEqual({});
    }
    expect(profile.groups).toEqual([
      "observe",
      "create_agents",
      "manage_agents",
      "stop",
      "schedules",
    ]);
    expect(profile.modes).toEqual({});
  });

  it("keeps the single agents group for hosts without separate agent groups", () => {
    expect(defaultBotPermissions({ legacyGroups: true }).groups).toEqual([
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
    expect(defaultBotPermissions(support).manageScope).toBe("bot");
    expect(defaultBotPermissions()).not.toHaveProperty("manageScope");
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
    expect(applyBotPermissionLevel(current, "manager", support).manageScope).toBe("all");
    expect(applyBotPermissionLevel(current, "assistant", support).manageScope).toBe("bot");
    expect(applyBotPermissionLevel(current, "observe", support).manageScope).toBe("bot");
    expect(applyBotPermissionLevel(current, "manager")).not.toHaveProperty("manageScope");
  });
});
